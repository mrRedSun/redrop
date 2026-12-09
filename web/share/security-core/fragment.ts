// Link fragments and key attempts (DESIGN.md "Keys and links", "Key
// attempts"). The rule here and internal/e2e's SplitFragment, KeyAttempt,
// QueryKeyAttempt and HasEncodedFragment are one rule:
// internal/e2e/testdata/fragments.json holds the cases both sides are tested
// against. Anything that could hold a key is a key attempt, and a key attempt
// that is not exactly a link's own form is damaged: no part of it may reach
// the frame, the key store, or a request.

import { E2E_PARAM, INFO_PARAM, KEY_CHARS, VERSION_PARAM } from './protocol.ts'

// The key's text in a link: 43 unpadded base64url characters.
export const KEY_TEXT_LENGTH = 43

export interface Fragment {
  key: string | null // the key's text, when the fragment is a link's own form
  rest: string // the page or the artifact's own fragment
  damaged: boolean // a key attempt that is not a link's own form
}

const DAMAGED: Fragment = { key: null, rest: '', damaged: true }

// splitFragment splits a link fragment (without "#") into the key text and
// the rest: "k=<43 characters>", optionally followed by "&" and the rest. A
// fragment without a key is all rest. Unless it is exactly that form, a
// fragment holding a key attempt is damaged and gives no rest (review 33
// re-check B-2b'). A rest that holds any 12 characters of the key in a row,
// in either case and however split, is damaged too: a second, damaged copy
// of the link.
export function splitFragment(fragment: string): Fragment {
  const key = fragment.slice(2, 2 + KEY_TEXT_LENGTH)
  const rest = fragment.slice(2 + KEY_TEXT_LENGTH)
  if (fragment.slice(0, 2) === 'k=' && key.length === KEY_TEXT_LENGTH && KEY_CHARS.test(key)) {
    if (rest === '') return { key, rest: '', damaged: false }
    const own = rest.slice(1)
    if (rest.charAt(0) === '&' && !keyAttempt(own) && !holdsKeyText(own, key)) return { key, rest: own, damaged: false }
    return { ...DAMAGED }
  }
  if (keyAttempt(fragment)) return { ...DAMAGED }
  return { key: null, rest: fragment, damaged: false }
}

// decodeLenient percent-decodes s as often as that changes it, at most
// MAX_DECODES times. Only escapes of ASCII characters are decoded; any other
// "%" is kept, so a malformed escape doesn't stop the rest from decoding.
const MAX_DECODES = 8
const ASCII_ESCAPE = /%([0-7][0-9A-Fa-f])/g

export function decodeLenient(s: string): string {
  for (let i = 0; i < MAX_DECODES; i++) {
    const decoded = s.replace(ASCII_ESCAPE, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    if (decoded === s) break
    s = decoded
  }
  return s
}

// keyText is s as keyAttempt reads it: decoded, with every non-ASCII
// character, and every escape of a non-ASCII byte left, read as a space.
// eslint-disable-next-line no-control-regex -- the whole ASCII range, as internal/e2e reads it
const NON_ASCII = /%[89A-Fa-f][0-9A-Fa-f]|[^\x00-\x7F]/gu

function keyText(s: string): string {
  return decodeLenient(s).replace(NON_ASCII, ' ')
}

// keyAttempt reports whether s could hold a key, whole or damaged: in
// keyText, "k" in either case at the start or after a character that is not
// a letter or digit, then up to 3 characters that are neither, then "=" or
// ":"; or a run of at least MIN_KEY_RUN key characters with both upper and
// lower case letters (a key that lost its "k="). Lower-case anchors and file
// names of any length don't match.
const MIN_KEY_RUN = 40
const K_PARAM = /(^|[^A-Za-z0-9])[kK][^A-Za-z0-9=:]{0,3}[=:]/
const KEY_RUN = /[A-Za-z0-9_-]{40,}/g

export function keyAttempt(s: string): boolean {
  const decoded = keyText(s)
  if (K_PARAM.test(decoded)) return true
  for (const run of decoded.match(KEY_RUN) ?? []) {
    if (run.length >= MIN_KEY_RUN && /[A-Z]/.test(run) && /[a-z]/.test(run)) return true
  }
  return false
}

// holdsKeyText reports whether s, read as keyAttempt reads it, holds any 12
// characters of key in a row, in either case.
const KEY_PIECE = 12

function holdsKeyText(s: string, key: string): boolean {
  const decoded = keyText(s).toLowerCase()
  const lower = key.toLowerCase()
  for (let i = 0; i + KEY_PIECE <= lower.length; i++) {
    if (decoded.includes(lower.slice(i, i + KEY_PIECE))) return true
  }
  return false
}

// queryKeyAttempt reports whether a raw query (without "?") could hold a
// key, once redrop's own parameters are taken out: a link whose "#" became
// "?" (review 33 re-check B-2b″).
const OWN_PARAMS = new Set([E2E_PARAM, VERSION_PARAM, INFO_PARAM])

export function queryKeyAttempt(raw: string): boolean {
  const others = raw.split('&').filter(part => !OWN_PARAMS.has(part.split('=')[0]!))
  return keyAttempt(others.join('&'))
}

// hasEncodedFragment reports a path that holds a "#", encoded once or more:
// a link whose fragment, key included, went into the path (review 33
// re-check M3).
export function hasEncodedFragment(path: string): boolean {
  return decodeLenient(path).includes('#')
}
