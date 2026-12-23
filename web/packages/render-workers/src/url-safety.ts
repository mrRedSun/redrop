/**
 * Characters that never belong in a URL a redrop page builds or accepts: backslashes (browsers
 * read them as slashes), C0/C1 controls (browsers strip tab and newline, enabling `java\tscript:`)
 * and the Unicode line and paragraph separators.
 */
const UNSAFE_URL_CHARACTER = /[\\\p{Cc}\p{Zl}\p{Zp}]/u

export function hasUnsafeUrlCharacter(value: string): boolean {
  return UNSAFE_URL_CHARACTER.test(value)
}
