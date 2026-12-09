// Keys (DESIGN.md "Keys and links", "Format"). An artifact's key exists in
// the browser only as a non-extractable HKDF CryptoKey: importKey makes one
// from the link's text on the app origin, and everything else derives from
// it without ever reading its bytes.
import { fromBase64url, toBase64url, utf8, concat, type Bytes } from './bytes.ts'
import { E2EError } from './errors.ts'
import { KEY_TEXT_LENGTH } from './fragment.ts'
import { KEY_CHARS } from './protocol.ts'

const KEY_BYTES = 32
const KEY_CHECK_INFO = 'redrop-e2e/1 key-check\0'
const OBJECT_INFO = 'redrop-e2e/1 object'

// subtle returns WebCrypto, read when used like the legacy decryptor did.
// Browsers expose it to secure contexts only.
export function subtle(): SubtleCrypto {
  const c = globalThis.crypto as Crypto | undefined
  if (!c || !c.subtle) throw new E2EError('unsupported', 'WebCrypto is not available here')
  return c.subtle
}

// importKey turns a key in its link form into a non-extractable HKDF key.
// Only the canonical form is accepted: the last of 43 characters holds two
// unused bits, which must be zero, so one key has exactly one text.
export async function importKey(text: unknown): Promise<CryptoKey> {
  if (typeof text !== 'string' || text.length !== KEY_TEXT_LENGTH || !KEY_CHARS.test(text)) {
    throw new E2EError('key', 'malformed key')
  }
  const raw = fromBase64url(text)
  if (raw.length !== KEY_BYTES || toBase64url(raw) !== text) throw new E2EError('key', 'malformed key')
  // extractable=false: no script, ours or the artifact's, can read it back.
  return subtle().importKey('raw', raw, 'HKDF', false, ['deriveBits', 'deriveKey'])
}

// keyCheck is the value the server stores to recognise the artifact's key:
// HKDF-SHA256(key, salt "", info "redrop-e2e/1 key-check" 0x00 artifact), 16
// bytes, as unpadded base64url. It reveals nothing about the key.
export async function keyCheck(key: CryptoKey, artifact: string): Promise<string> {
  const info = concat(utf8.encode(KEY_CHECK_INFO), utf8.encode(artifact))
  const bits = await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info }, key, 128)
  return toBase64url(new Uint8Array(bits))
}

// objectKey is one object's AES-256-GCM key: HKDF-SHA256(key, salt, info
// "redrop-e2e/1 object"). Non-extractable and decrypt-only.
export function objectKey(key: CryptoKey, salt: Bytes): Promise<CryptoKey> {
  return subtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: utf8.encode(OBJECT_INFO) },
    key,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  )
}
