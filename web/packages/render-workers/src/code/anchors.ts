import { hasUnsafeUrlCharacter } from '../url-safety'
import { PREVIEW_LIMITS } from '@redrop/design/preview-policy'

export interface LineRange {
  readonly start: number
  readonly end: number
}
export type AnchorReason =
  | 'invalid-line-count'
  | 'invalid-format'
  | 'unsafe-integer'
  | 'out-of-bounds'
  | 'range-too-large'
export type LineAnchorResult =
  | { readonly ok: true; readonly range: LineRange }
  | { readonly ok: false; readonly reason: AnchorReason }

// No leading zeros, signs or decimals: one spelling per line, so links compare equal.
const LINE_ANCHOR = /^#L([1-9][0-9]*)(?:-L([1-9][0-9]*))?$/

/** Sorted range, or null unless both ends are positive safe integers. */
function orderedRange(first: number, second: number): LineRange | null {
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(second) || first < 1 || second < 1) return null
  return { start: Math.min(first, second), end: Math.max(first, second) }
}

function exceedsSelectionLimit(range: LineRange): boolean {
  return range.end - range.start + 1 > PREVIEW_LIMITS.selectedLines
}

/** Parse a location hash against the number of lines in the loaded file. */
export function parseLineAnchor(fragment: string, lineCount: number): LineAnchorResult {
  if (!Number.isSafeInteger(lineCount) || lineCount < 0) return { ok: false, reason: 'invalid-line-count' }
  const match = LINE_ANCHOR.exec(fragment)
  if (!match) return { ok: false, reason: 'invalid-format' }
  const range = orderedRange(Number(match[1]), Number(match[2] ?? match[1]))
  if (!range) return { ok: false, reason: 'unsafe-integer' }
  if (range.end > lineCount) return { ok: false, reason: 'out-of-bounds' }
  if (exceedsSelectionLimit(range)) return { ok: false, reason: 'range-too-large' }
  return { ok: true, range }
}

/** Whether a fragment names lines (#L10, #L10-L20), valid or not. */
export function isLineFragment(hash: string): boolean {
  return /^#L\d/.test(hash)
}

/** Throws RangeError for a selection the UI should never produce. Reversed ranges are normalized. */
export function formatLineAnchor(range: LineRange): string {
  const ordered = orderedRange(range.start, range.end)
  if (!ordered || exceedsSelectionLimit(ordered)) throw new RangeError('Line range is not a valid selection')
  return ordered.start === ordered.end ? `#L${ordered.start}` : `#L${ordered.start}-L${ordered.end}`
}

/**
 * Append the line fragment to an origin-relative view URL, keeping its path and query (so the
 * selected `redrop-version` survives) and replacing any old fragment. Callers decide whether a
 * version-pinned link may be offered at all.
 */
export function formatLinePermalink(view: string, range: LineRange): string {
  const originRelative = view.startsWith('/') && !view.startsWith('//')
  if (!originRelative || /\s/.test(view) || hasUnsafeUrlCharacter(view)) {
    throw new TypeError('Permalink must be an origin-relative view URL')
  }
  const hashAt = view.indexOf('#')
  const withoutFragment = hashAt < 0 ? view : view.slice(0, hashAt)
  return withoutFragment + formatLineAnchor(range)
}
