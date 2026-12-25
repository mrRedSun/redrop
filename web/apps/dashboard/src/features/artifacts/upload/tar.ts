/**
 * A streaming tar writer for bundles, laid out like the CLI's packer
 * (`addBundleFile` in internal/client/bundle.go): one regular-file entry per
 * file, mode 0644, uid/gid 0, mtime 0, no directory or link entries, then
 * two zero blocks. A path that fits ustar (ASCII, name <= 100 bytes or
 * split at a slash into prefix <= 155 and name <= 100) gets a plain ustar
 * header, as Go's archive/tar writes it; any other path gets a PAX `path`
 * record first. File bodies are read as streams, one file at a time.
 */

const BLOCK = 512
/** The largest size an 11-digit octal field holds (8 GiB - 1); larger would need PAX `size`, which the server refuses. */
export const MAX_ENTRY_SIZE = 0o77777777777

const encoder = new TextEncoder()

export interface TarEntry {
  readonly path: string
  readonly file: Blob
}

/** A file whose bytes did not match its listed size while it was read: it changed, or can no longer be read. */
export class SourceChangedError extends Error {
  readonly path: string
  readonly detail: string
  constructor(path: string, detail: string) {
    super(`${path} ${detail}. Pick it again and retry.`)
    this.path = path
    this.detail = detail
  }
}

function put(block: Uint8Array, offset: number, width: number, value: string | Uint8Array) {
  const bytes = typeof value === 'string' ? encoder.encode(value) : value
  if (bytes.length > width) throw new Error(`tar field overflow at ${offset}`)
  block.set(bytes, offset)
}

/** NUL-terminated octal, zero-padded to fill the field, as archive/tar formats numbers. */
const octal = (n: number, width: number) => n.toString(8).padStart(width - 1, '0') + '\0'

const isASCII = (s: string) => [...s].every((c) => c.charCodeAt(0) < 0x80)

/** The ustar name fields for a path, as Go's archive/tar chooses them, or undefined when it needs PAX. */
export function splitUstarPath(name: string): { prefix: string; name: string } | undefined {
  if (!isASCII(name)) return undefined // archive/tar writes ustar names in ASCII only, anything else via PAX
  if (name.length <= 100) return { prefix: '', name }
  let length = name.length
  if (length > 156) length = 156
  else if (name[length - 1] === '/') length--
  const i = name.lastIndexOf('/', length - 1)
  const nlen = name.length - i - 1
  if (i <= 0 || nlen > 100 || nlen === 0 || i > 155) return undefined
  return { prefix: name.slice(0, i), name: name.slice(i + 1) }
}

function header(name: string, prefix: string, size: number, type: '0' | 'x', mode: number): Uint8Array {
  const h = new Uint8Array(BLOCK)
  put(h, 0, 100, name)
  put(h, 100, 8, octal(mode, 8))
  put(h, 108, 8, octal(0, 8))
  put(h, 116, 8, octal(0, 8))
  put(h, 124, 12, octal(size, 12))
  put(h, 136, 12, octal(0, 12))
  put(h, 148, 8, '        ')
  put(h, 156, 1, type)
  put(h, 257, 6, 'ustar\0')
  put(h, 263, 2, '00')
  if (type === '0') {
    // archive/tar fills the device numbers of file headers only, not of its PAX headers.
    put(h, 329, 8, octal(0, 8))
    put(h, 337, 8, octal(0, 8))
  }
  put(h, 345, 155, prefix)
  let sum = 0
  for (const b of h) sum += b
  put(h, 148, 8, sum.toString(8).padStart(6, '0') + '\0 ')
  return h
}

/** One PAX record, `"%d path=%s\n"`, whose length counts its own digits. */
export function paxRecord(key: string, value: string): Uint8Array {
  const body = encoder.encode(` ${key}=${value}\n`).length
  let length = body + String(body).length
  if (String(length).length !== String(length - body).length) length = body + String(length).length
  return encoder.encode(`${length} ${key}=${value}\n`)
}

const padding = (size: number) => new Uint8Array((BLOCK - (size % BLOCK)) % BLOCK)

/** archive/tar's stand-in for a name field when a PAX record carries the real path: ASCII characters only, cut to 100 bytes. */
const asciiName = (path: string) => [...path].filter((c) => c.charCodeAt(0) < 0x80 && c !== '\0').join('').slice(0, 100)

/** Header blocks (a PAX header and its record first, when needed) for a regular file. */
export function fileHeader(path: string, size: number): Uint8Array[] {
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_ENTRY_SIZE) throw new Error(`${path} is too large for a bundle`)
  const split = splitUstarPath(path)
  if (split) return [header(split.name, split.prefix, size, '0', 0o644)]
  const record = paxRecord('path', path)
  const slash = path.lastIndexOf('/')
  const paxName = slash < 0 ? `PaxHeaders.0/${path}` : `${path.slice(0, slash)}/PaxHeaders.0/${path.slice(slash + 1)}`
  return [header(asciiName(paxName), '', record.length, 'x', 0), record, padding(record.length), header(asciiName(path), '', size, '0', 0o644)]
}

/** The end-of-archive marker: two zero blocks. */
export const trailer = () => new Uint8Array(2 * BLOCK)

/**
 * The uncompressed tar of `entries`, produced on demand. `onRead` receives
 * the number of source bytes as each piece of a file is read. A file that
 * ends before, or runs past, its listed size fails the stream with
 * SourceChangedError: the archive would not be one consistent version.
 */
export function tarStream(entries: ReadonlyArray<TarEntry>, onRead?: (bytes: number) => void): ReadableStream<Uint8Array> {
  async function* blocks(): AsyncGenerator<Uint8Array> {
    for (const { path, file } of entries) {
      yield* fileHeader(path, file.size)
      let read = 0
      let finished = false
      const reader = file.stream().getReader()
      try {
        for (;;) {
          let next: ReadableStreamReadResult<Uint8Array>
          try {
            next = await reader.read()
          } catch {
            throw new SourceChangedError(path, 'could not be read; it may have changed since it was picked')
          }
          if (next.done) {
            finished = true
            break
          }
          read += next.value.length
          if (read > file.size) throw new SourceChangedError(path, 'grew while it was read')
          onRead?.(next.value.length)
          yield next.value
        }
      } finally {
        if (finished) reader.releaseLock()
        else await reader.cancel().catch(() => undefined)
      }
      if (read !== file.size) throw new SourceChangedError(path, 'shrank while it was read')
      yield padding(file.size)
    }
    yield trailer()
  }
  const it = blocks()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      // Enqueue something (or close) on every pull: an empty pull would leave the reader waiting.
      for (;;) {
        const { value, done } = await it.next()
        if (done) return controller.close()
        if (value.length > 0) return controller.enqueue(value)
      }
    },
    async cancel() {
      await it.return(undefined)
    },
  })
}
