// Test-only encryptor for format 1, so a test can make objects the Go
// vectors don't cover (a manifest whose file streams). It follows DESIGN.md
// "Format (version 1)" independently of the decryptor; the Go vectors pin
// both to internal/e2e. Never imported by an entry.
import { concat, fromBase64url, utf8, type Bytes } from './bytes.ts'
import type { Binding } from './decrypt.ts'

const MAGIC = [0x52, 0x44, 0x45, 0x01]
const SEGMENT = 65536

function aad(header: Uint8Array, b: Binding): Bytes {
  const id = utf8.encode(b.artifact)
  const path = utf8.encode(b.path)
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

// sealObject encrypts plain under the link key text for binding b.
export async function sealObject(keyText: string, plain: Uint8Array, b: Binding): Promise<Bytes> {
  const raw = fromBase64url(keyText)
  const master = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey'])
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: utf8.encode('redrop-e2e/1 object') },
    master, { name: 'AES-GCM', length: 256 }, false, ['encrypt'])
  const header = concat(new Uint8Array(MAGIC), salt)
  const data = aad(header, b)
  let out: Bytes = header
  const count = Math.max(1, Math.ceil(plain.length / SEGMENT))
  for (let i = 0; i < count; i++) {
    const nonce = new Uint8Array(12)
    new DataView(nonce.buffer).setUint32(7, i)
    nonce[11] = i === count - 1 ? 1 : 0
    const part = plain.slice(i * SEGMENT, (i + 1) * SEGMENT)
    const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: data }, key, part)
    out = concat(out, new Uint8Array(sealed))
  }
  return out
}
