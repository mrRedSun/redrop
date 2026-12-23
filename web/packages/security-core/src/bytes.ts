// Byte helpers for the decryptor. Bytes is a Uint8Array over a plain
// ArrayBuffer, the type WebCrypto accepts as a BufferSource.

export type Bytes = Uint8Array<ArrayBuffer>

export const utf8 = new TextEncoder()

export function concat(a: Uint8Array, b: Uint8Array): Bytes {
  const out = new Uint8Array(a.length + b.length)
  out.set(a, 0)
  out.set(b, a.length)
  return out
}

// fromBase64url decodes unpadded base64url. atob throws on characters outside
// the alphabet; callers check the text's form first.
export function fromBase64url(text: string): Bytes {
  let b64 = text.replace(/-/g, '+').replace(/_/g, '/')
  while (b64.length % 4) b64 += '='
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

export function toBase64url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
