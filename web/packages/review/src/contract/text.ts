// Text rules of the review guide contract, the same as internal/review's:
// lengths in code points, one-line and multiline text, repository paths,
// ids and timestamps.

/** Unicode code points (scalar values for valid text), as Go counts runes. */
export function codePoints(text: string): number {
  let count = text.length
  for (let index = 0; index < text.length - 1; index++) {
    const unit = text.charCodeAt(index)
    const next = text.charCodeAt(index + 1)
    if (unit >= 0xd800 && unit <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      count--
      index++
    }
  }
  return count
}

/**
 * Characters a reader may not see as they are: controls (C0, DEL, C1), line and paragraph
 * separators, invisible format characters, tag characters and bidirectional controls (the
 * same set as internal/textsafe.Unsafe).
 */
// eslint-disable-next-line no-control-regex -- matching controls is the point
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u180e\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/u
// eslint-disable-next-line no-control-regex -- matching controls is the point
const UNSAFE_MULTILINE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u180e\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/u
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/

/** One line without controls, invisible or bidirectional characters: titles and labels. */
export function isSingleLine(text: string): boolean {
  return !UNSAFE.test(text) && !LONE_SURROGATE.test(text)
}

/** Text whose only controls are line feeds and tabs: Markdown, notes and questions. */
export function isMultiline(text: string): boolean {
  return !UNSAFE_MULTILINE.test(text) && !LONE_SURROGATE.test(text)
}

// The characters internal/textsafe.Clean removes besides line breaks and tabs: controls,
// invisible characters, tag characters and every bidirectional control (unicode.Bidi_Control).
// eslint-disable-next-line no-control-regex -- matching controls is the point
const REMOVED = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u0084\u0086-\u009f\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029\u0085]/g
const LONE_SURROGATES = new RegExp(LONE_SURROGATE.source, 'g')

/**
 * internal/textsafe.Clean: well-formed text without controls, invisible or bidirectional
 * characters. Multiline text keeps tabs and turns every line break into \n; single-line text
 * has none.
 */
export function cleanText(text: string, multiline: boolean): string {
  return text
    .replace(LONE_SURROGATES, '\ufffd')
    .replace(LINE_BREAK, multiline ? '\n' : '')
    .replace(REMOVED, '')
    .replace(/\t/g, multiline ? '\t' : '')
}

/**
 * Committed text as the page shows it, the way internal/review reads a stored event: cleaned
 * and trimmed. Text the server accepted under an older rule that now cleans to nothing reads as
 * one U+FFFD, so one field never stops a round from loading.
 */
export function storedText(text: string, multiline: boolean): string {
  const clean = cleanText(text, multiline).trim()
  return clean === '' && text !== '' ? '\ufffd' : clean
}

export function isBlank(text: string): boolean {
  return text.trim() === ''
}

/**
 * A repository-relative path that is safe to show and compare: relative, slash-separated, no
 * empty, "." or ".." segment, no backslash, no unsafe character. Nothing is normalized.
 */
export function isRepositoryPath(path: string, maxChars: number): boolean {
  if (path === '' || codePoints(path) > maxChars || path.includes('\\') || !isSingleLine(path)) return false
  return path.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..')
}

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/
export const isGuideId = (value: string): boolean => ID.test(value)

const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$/

function daysIn(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}

/** RFC 3339 with Z or an offset, naming a real date and time (no leap seconds). */
export function isTimestamp(value: string): boolean {
  const match = TIMESTAMP.exec(value)
  if (!match) return false
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [number, number, number, number, number, number]
  if (month < 1 || month > 12 || day < 1 || day > daysIn(year, month) || hour > 23 || minute > 59 || second > 59) return false
  return match[7] === undefined || (Number(match[8]) <= 23 && Number(match[9]) <= 59)
}

/** 22 random base64url characters: event and comment ids. */
const EVENT_ID = /^[A-Za-z0-9_-]{22}$/
export const isEventId = (value: string): boolean => EVENT_ID.test(value)
