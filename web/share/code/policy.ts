// The limits come from web/design/preview-policy.json, the one source shared
// with the Go server (npm run gen:policy).
export { PREVIEW_LIMITS } from './preview-policy.gen.ts'

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength
}
