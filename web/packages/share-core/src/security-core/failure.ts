// How the encrypted pages fail (DESIGN.md "Viewing": errors are fixed text on
// the page, never any part of the address, the key or the server's answer).
// Every step of the viewer and of the encrypted code browser throws or maps
// to one FailureCode, and the page then shows nothing it decrypted.
import { codeOf } from './errors.ts'
import type { FailureCode } from './messages.ts'

export interface Failure {
  code: FailureCode
}

export class PageFailure extends Error {
  readonly failure: Failure
  constructor(code: FailureCode) {
    super(code)
    this.failure = { code }
  }
}

export const fail = (code: FailureCode) => new PageFailure(code)

// failureOf maps anything a step threw to what the page says. Every
// authentication or format error is an integrity failure: tampered,
// truncated and swapped objects all fail closed the same way.
export function failureOf(error: unknown): Failure {
  if (error instanceof PageFailure) return error.failure
  const code = codeOf(error)
  if (code === 'auth' || code === 'format' || code === 'manifest') return { code: 'integrity' }
  if (code === 'key' || code === 'storage') return { code }
  return { code: 'other' }
}

// httpFailure is the failure of a refused ciphertext request: 403 when the
// visit ended (a gate, a used-up view), 404 for the uniform miss (revoked,
// expired, deleted, or an older version viewers may no longer open).
export function httpFailure(status: number): PageFailure {
  if (status === 403) return fail('ended')
  if (status === 404) return fail('gone')
  return fail('other')
}
