import { sha256 as sha256Hash } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { SourceChangedError, tarStream, type TarEntry } from './tar'

/**
 * Reading and hashing an upload's source: the work hash.worker.ts runs off
 * the main thread. Nothing here touches the DOM, so the worker, the
 * main-thread fallback and the Node tests run the same code.
 */

/** What to hash: one file as is, or a bundle's files as the tar.gz the upload sends. */
export type HashSource =
  | { readonly kind: 'file'; readonly file: Blob }
  | { readonly kind: 'bundle'; readonly files: ReadonlyArray<TarEntry> }

export interface Digest {
  /** Lowercase hex SHA-256 of the upload bytes. */
  readonly sha256: string
  /** Upload bytes: the file's size, or the size of the bundle's tar.gz. */
  readonly size: number
}

/** Receives the number of source bytes read so far. */
export type OnRead = (bytesRead: number) => void

export const abortError = () => new DOMException('The upload was cancelled', 'AbortError')

/** The gzip-compressed tar of a bundle's files. Deterministic for the same files. */
export const bundleStream = (files: ReadonlyArray<TarEntry>, onRead?: (n: number) => void) =>
  tarStream(files, onRead).pipeThrough(new CompressionStream('gzip') as ReadableWritablePair<Uint8Array, Uint8Array>)

/** Hashes a stream to its end. */
async function digest(stream: ReadableStream<Uint8Array>, signal: AbortSignal | undefined, onBytes?: (n: number) => void): Promise<Digest> {
  const hasher = sha256Hash.create()
  const reader = stream.getReader()
  const abort = () => void reader.cancel(abortError()).catch(() => undefined)
  signal?.addEventListener('abort', abort, { once: true })
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (signal?.aborted) throw abortError()
      if (done) return { sha256: bytesToHex(hasher.digest()), size }
      hasher.update(value)
      size += value.length
      onBytes?.(size)
    }
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}

/** Reads a source once, reporting source bytes read, and returns the upload's hash and size. */
export async function hashSource(source: HashSource, onRead: OnRead, signal?: AbortSignal): Promise<Digest> {
  if (source.kind === 'file') {
    const { file } = source
    const result = await digest(file.stream(), signal, onRead)
    if (result.size !== file.size) throw new SourceChangedError(file instanceof File ? file.name : 'The file', 'changed while it was read')
    return result
  }
  let read = 0
  return digest(bundleStream(source.files, (n) => onRead((read += n))), signal)
}

/**
 * Sequential chunks of a stream that can be rebuilt from the start. Reading
 * at the current position continues the stream; any other offset (a resume
 * below what was sent) rebuilds it and skips ahead. Everything read is
 * hashed in order, so `sha256()` covers the bytes [0, position).
 */
export class StreamChunks {
  private reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  private hasher: ReturnType<typeof sha256Hash.create> | undefined
  private leftover: Uint8Array = new Uint8Array(0)
  private position = 0
  private readonly open: () => ReadableStream<Uint8Array>

  constructor(open: () => ReadableStream<Uint8Array>) {
    this.open = open
  }

  private async take(n: number, keep: boolean): Promise<Uint8Array[]> {
    const parts: Uint8Array[] = []
    let left = n
    while (left > 0) {
      if (this.leftover.length === 0) {
        const { value, done } = await this.reader!.read()
        if (done) throw new SourceChangedError('The bundle', 'ended early while it was rebuilt for the upload')
        this.leftover = value
      }
      const piece = this.leftover.subarray(0, left)
      this.leftover = this.leftover.subarray(piece.length)
      this.hasher!.update(piece)
      if (keep) parts.push(piece.slice())
      left -= piece.length
      this.position += piece.length
    }
    return parts
  }

  readonly read = async (offset: number, n: number): Promise<Blob> => {
    if (!this.reader || offset !== this.position) {
      await this.close()
      this.reader = this.open().getReader()
      this.hasher = sha256Hash.create()
      this.leftover = new Uint8Array(0)
      this.position = 0
      await this.take(offset, false)
    }
    return new Blob((await this.take(n, true)) as BlobPart[])
  }

  /**
   * Hex digest of everything read so far. Digests a clone, because
   * digesting finalizes a hasher: reading can continue and this can be
   * called again.
   */
  readonly sha256 = (): string => (this.hasher ? bytesToHex(this.hasher.clone().digest()) : '')

  readonly close = async (): Promise<void> => {
    const reader = this.reader
    this.reader = undefined
    await reader?.cancel().catch(() => undefined)
  }
}

/**
 * The reading an upload needs, in the order it needs it: `hash` once, then
 * for a bundle `chunk` for each piece to send (the bundle is built again,
 * see StreamChunks) and `sent` for the hash of what was sent. A single
 * file's chunks are slices of the File, which need no hasher.
 */
export interface Hasher {
  /** Rejects with an AbortError once `signal` aborts. */
  readonly hash: (source: HashSource, onRead: OnRead, signal: AbortSignal) => Promise<Digest>
  /** Bytes [offset, offset + n) of the bundle hashed last. */
  readonly chunk: (offset: number, n: number) => Promise<Blob>
  /** Hex SHA-256 of the bundle bytes from 0 to the end of the last chunk. */
  readonly sent: () => Promise<string>
  /** Stops any read still open; the hasher is not used afterwards. */
  readonly close: () => Promise<void>
}

/** A Hasher on the calling thread: the hash worker's engine, and the fallback where there are no workers. */
export function localHasher(): Hasher {
  let chunks: StreamChunks | undefined
  return {
    hash: async (source, onRead, signal) => {
      await chunks?.close()
      chunks = undefined
      const result = await hashSource(source, onRead, signal)
      if (source.kind === 'bundle') chunks = new StreamChunks(() => bundleStream(source.files))
      return result
    },
    chunk: (offset, n) => (chunks ? chunks.read(offset, n) : Promise.reject(new Error('No bundle was hashed to send'))),
    sent: () => Promise.resolve(chunks?.sha256() ?? ''),
    close: async () => {
      await chunks?.close()
      chunks = undefined
    },
  }
}
