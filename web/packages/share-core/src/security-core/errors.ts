// Errors of redrop's end-to-end decryption (DESIGN.md "End-to-end encrypted
// links"). Callers decide by code, never by message, so a code is the whole
// contract: every failure is closed, and none of them carries key material.

export type E2EErrorCode =
  | 'format' // not an object of format 1, or a binding out of range
  | 'auth' // an object failed authentication: tampered, truncated or swapped
  | 'key' // key text that is not 43 canonical base64url characters
  | 'manifest' // a manifest that does not decode or check
  | 'storage' // IndexedDB is missing or refused
  | 'unsupported' // WebCrypto is not available here

export class E2EError extends Error {
  readonly code: E2EErrorCode

  constructor(code: E2EErrorCode, message: string) {
    super(message)
    this.name = 'E2EError'
    this.code = code
  }
}

// codeOf returns the code of an E2EError, or null for any other value.
export function codeOf(error: unknown): E2EErrorCode | null {
  return error instanceof E2EError ? error.code : null
}
