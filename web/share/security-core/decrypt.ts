// Decryption of format 1 objects (DESIGN.md "Format (version 1)"):
//
//   object  = magic salt segment*
//   magic   = 0x52 0x44 0x45 0x01, salt = 16 random bytes
//   segment = AES-256-GCM of up to 65536 plaintext bytes, then its 16-byte tag
//
// Segment i uses the nonce uint88(i) ‖ last, and every segment of an object
// authenticates the same data: the header, the object's type, artifact,
// version and path. So a dropped, added, reordered or truncated segment, and
// an object served for another artifact, version, path or as the manifest,
// fails. Released plaintext is always authenticated; openBytes releases
// nothing until the whole object has passed.
import { concat, utf8, type Bytes } from './bytes.ts'
import { E2EError } from './errors.ts'
import { objectKey, subtle } from './keys.ts'

const MAGIC = [0x52, 0x44, 0x45, 0x01]
const SALT = 16
const HEADER = MAGIC.length + SALT
export const SEGMENT = 65536
const TAG = 16
const CHUNK = SEGMENT + TAG
const TYPE_MANIFEST = 1
const TYPE_FILE = 2
const MAX_U16 = 0xffff
const MAX_U32 = 0xffffffff

// Objects up to this size are decrypted whole before any byte is released;
// larger ones (video) stream, one authenticated segment at a time.
export const BUFFER_LIMIT = 64 * 1024 * 1024

// Binding is what an object is bound to by its authenticated data.
export interface Binding {
  type: number
  artifact: string
  version: number
  path: string
}

export function manifestBinding(artifact: string, version: number): Binding {
  return { type: TYPE_MANIFEST, artifact, version, path: '' }
}

export function fileBinding(artifact: string, version: number, path: string): Binding {
  return { type: TYPE_FILE, artifact, version, path }
}

// aad is header ‖ type ‖ u16 len ‖ artifact ‖ u32 version ‖ u16 len ‖ path.
function aad(header: Bytes, b: Binding): Bytes {
  const id = utf8.encode(b.artifact)
  const path = utf8.encode(b.path)
  if (b.type !== TYPE_MANIFEST && b.type !== TYPE_FILE) throw new E2EError('format', 'unknown object type')
  if (!(b.version >= 1 && b.version <= MAX_U32) || id.length > MAX_U16 || path.length > MAX_U16) {
    throw new E2EError('format', 'binding out of range')
  }
  const out = new Uint8Array(header.length + 1 + 2 + id.length + 4 + 2 + path.length)
  const view = new DataView(out.buffer)
  let at = 0
  out.set(header, at)
  at += header.length
  out[at++] = b.type
  view.setUint16(at, id.length)
  at += 2
  out.set(id, at)
  at += id.length
  view.setUint32(at, b.version)
  at += 4
  view.setUint16(at, path.length)
  at += 2
  out.set(path, at)
  return out
}

// nonce is uint88(i) ‖ last.
function nonce(i: number, last: boolean): Bytes {
  const n = new Uint8Array(12)
  const view = new DataView(n.buffer)
  view.setUint32(3, Math.floor(i / 0x100000000))
  view.setUint32(7, i >>> 0)
  n[11] = last ? 1 : 0
  return n
}

// Read returns the next piece of an object, like a ReadableStream reader.
export type Read = () => Promise<{ done: boolean; value?: Uint8Array }>

// segments yields an object's plaintext, one authenticated segment at a
// time. It keeps at most one segment and one read in memory; a whole object
// read at once is never copied.
async function* segments(read: Read, key: CryptoKey, b: Binding): AsyncGenerator<Bytes> {
  let buf: Uint8Array = new Uint8Array(0)
  let off = 0 // buf[off:] is read but not yet used
  let done = false
  const available = () => buf.length - off
  const fill = async (n: number) => {
    while (available() < n && !done) {
      const r = await read()
      if (r.done) {
        done = true
      } else if (r.value && r.value.length) {
        buf = concat(buf.subarray(off), r.value)
        off = 0
      }
    }
  }
  // take returns a view of the next n bytes, not a copy. fill only ever
  // replaces buf with a fresh concatenation, so a view stays valid.
  const take = (n: number): Bytes => {
    const piece = buf.subarray(off, off + n) as Bytes
    off += piece.length
    return piece
  }

  await fill(HEADER)
  if (available() < HEADER) throw new E2EError('format', 'not an encrypted object')
  const header = take(HEADER).slice()
  for (let m = 0; m < MAGIC.length; m++) {
    if (header[m] !== MAGIC[m]) throw new E2EError('format', 'not an encrypted object')
  }
  const data = aad(header, b)
  const k = await objectKey(key, header.subarray(MAGIC.length))
  for (let i = 0; ; i++) {
    // One byte beyond a full chunk tells whether this segment is the last.
    await fill(CHUNK + 1)
    const last = available() <= CHUNK
    const segment = take(CHUNK)
    if (segment.length < TAG) throw new E2EError('auth', 'truncated object')
    let plain: ArrayBuffer
    try {
      plain = await subtle().decrypt({ name: 'AES-GCM', iv: nonce(i, last), additionalData: data, tagLength: 128 }, k, segment)
    } catch {
      throw new E2EError('auth', 'the object failed authentication')
    }
    // Only an empty object has an empty segment, and then it is the only one.
    if (last && plain.byteLength === 0 && i > 0) throw new E2EError('auth', 'empty final segment')
    yield new Uint8Array(plain)
    if (last) return
  }
}

function bytesReader(bytes: Uint8Array): Read {
  let given = false
  return () => {
    if (given) return Promise.resolve({ done: true })
    given = true
    return Promise.resolve({ done: false, value: bytes })
  }
}

// openBytes decrypts a whole object: all of it, or an error and nothing.
export async function openBytes(bytes: Uint8Array, key: CryptoKey, b: Binding): Promise<Bytes> {
  const parts: Bytes[] = []
  let total = 0
  for await (const part of segments(bytesReader(bytes), key, b)) {
    parts.push(part)
    total += part.length
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

// openStream decrypts a ReadableStream of an object into a ReadableStream of
// plaintext. A damaged object ends it with an error after its last
// authenticated segment, so a consumer never sees unauthenticated bytes.
export function openStream(stream: ReadableStream<Uint8Array>, key: CryptoKey, b: Binding): ReadableStream<Bytes> {
  const reader = stream.getReader()
  const plain = segments(() => reader.read(), key, b)
  return new ReadableStream<Bytes>({
    async pull(controller) {
      let r: IteratorResult<Bytes>
      try {
        r = await plain.next()
      } catch (error) {
        reader.cancel().catch(() => {})
        controller.error(error)
        return
      }
      if (r.done) controller.close()
      else controller.enqueue(r.value)
    },
    cancel() {
      return reader.cancel()
    },
  })
}
