// Where a guide's excerpts, notes and files land in the parsed change. Guides
// name a file by its canonical key, the new path or the old path of a
// deleted file, on both sides (the old lines of a renamed file too). A guide
// that does not land is refused when it loads (anchorProblems), as the
// server refuses it at publication; the statuses below let the page say
// precisely what went wrong if it ever meets one.
import type { Excerpt, Note, Side, StopFile } from '../contract/guide.ts'
import { REVIEW_LIMITS } from '@redrop/design/review-limits'
import { lineAnchor, lineNumberOn, type DiffFile, type DiffLine, type ParsedDiff } from '../diff/types.ts'

export interface LineRange {
  readonly start: number
  readonly end: number
}

export type ExcerptStatus = 'ok' | 'partial' | 'missing-file' | 'binary' | 'missing-lines'

export interface ResolvedExcerpt {
  readonly excerpt: Excerpt
  readonly file: DiffFile | null
  readonly status: ExcerptStatus
  /** Runs of consecutive diff lines, one per hunk the excerpt touches. */
  readonly chunks: readonly (readonly DiffLine[])[]
  /** Lines of the excerpt's side that the diff does not show. */
  readonly missing: readonly LineRange[]
}

export type NoteStatus = 'ok' | 'missing-file' | 'missing-line'

export interface ResolvedNote {
  readonly note: Note
  readonly file: DiffFile | null
  readonly line: DiffLine | null
  readonly status: NoteStatus
}

export interface ResolvedStopFile {
  readonly entry: StopFile
  readonly file: DiffFile | null
}

/** One key per line a reader can point at: its file and its canonical side and number. */
export function anchorKey(path: string, side: Side, line: number): string {
  return `${path}\u0000${side}:${line}`
}

/** The anchor key of a diff line, from its canonical side (see `lineAnchor`). */
export function lineKey(file: DiffFile, line: DiffLine): string {
  const anchor = lineAnchor(line)
  return anchorKey(file.path, anchor.side, anchor.line)
}

const fileIndex = new WeakMap<ParsedDiff, ReadonlyMap<string, DiffFile>>()

/** The file whose canonical key is `path`. The parser has refused two files with one key. */
export function findFile(diff: ParsedDiff, path: string): DiffFile | null {
  let index = fileIndex.get(diff)
  if (!index) {
    index = new Map(diff.files.map(file => [file.path, file]))
    fileIndex.set(diff, index)
  }
  return index.get(path) ?? null
}

/** Collapse a sorted list of numbers into inclusive ranges. */
export function toRanges(numbers: readonly number[]): LineRange[] {
  const ranges: LineRange[] = []
  for (const number of numbers) {
    const last = ranges[ranges.length - 1]
    if (last && last.end + 1 === number) ranges[ranges.length - 1] = { start: last.start, end: number }
    else ranges.push({ start: number, end: number })
  }
  return ranges
}

/**
 * The lines of an excerpt, hunk by hunk. Within a hunk, everything from the first to the last line
 * in range is kept, so lines removed (or added) between them stay visible.
 */
export function resolveExcerpt(diff: ParsedDiff, excerpt: Excerpt): ResolvedExcerpt {
  const file = findFile(diff, excerpt.path)
  if (!file) return { excerpt, file, status: 'missing-file', chunks: [], missing: [] }
  if (file.binary) return { excerpt, file, status: 'binary', chunks: [], missing: [] }
  const inRange = (line: DiffLine) => {
    const number = lineNumberOn(line, excerpt.side)
    return number !== null && number >= excerpt.start && number <= excerpt.end
  }
  const shown = new Set<number>()
  const chunks: DiffLine[][] = []
  for (const hunk of file.hunks) {
    const first = hunk.lines.findIndex(inRange)
    if (first < 0) continue
    const last = hunk.lines.findLastIndex(inRange)
    const chunk = hunk.lines.slice(first, last + 1)
    for (const line of chunk) {
      const number = lineNumberOn(line, excerpt.side)
      if (number !== null) shown.add(number)
    }
    chunks.push(chunk)
  }
  const absent: number[] = []
  for (let number = excerpt.start; number <= excerpt.end; number++) if (!shown.has(number)) absent.push(number)
  const missing = toRanges(absent)
  const status: ExcerptStatus = chunks.length === 0 ? 'missing-lines' : missing.length > 0 ? 'partial' : 'ok'
  return { excerpt, file, status, chunks, missing }
}

/** The diff line numbered `line` on `side`, or null. */
export function lineOn(file: DiffFile, side: Side, line: number): DiffLine | null {
  for (const hunk of file.hunks) {
    const found = hunk.lines.find(candidate => lineNumberOn(candidate, side) === line)
    if (found) return found
  }
  return null
}

export function resolveNote(diff: ParsedDiff, note: Note): ResolvedNote {
  const file = findFile(diff, note.path)
  if (!file) return { note, file, line: null, status: 'missing-file' }
  const line = file.binary ? null : lineOn(file, note.side, note.line)
  return line ? { note, file, line, status: 'ok' } : { note, file, line: null, status: 'missing-line' }
}

export function resolveStopFile(diff: ParsedDiff, entry: StopFile): ResolvedStopFile {
  return { entry, file: findFile(diff, entry.path) }
}

/** Rows a stop's resolved excerpts show, rows of the other side included. */
export function excerptRows(excerpts: readonly ResolvedExcerpt[]): number {
  return excerpts.reduce((sum, excerpt) => sum + excerpt.chunks.reduce((rows, chunk) => rows + chunk.length, 0), 0)
}

/** The quote of a line comment: the server derives the same from the stored diff. */
export interface LineQuote {
  readonly text: string
  readonly truncated: boolean
}

/**
 * Lines start..end of one side of a file, joined by line feeds, as a quote; null unless every line
 * is a real line of that side the diff shows. Cut at REVIEW_LIMITS.quoteBytes on a character
 * boundary, like internal/review.QuoteLines.
 */
export function quoteLines(file: DiffFile, side: Side, start: number, end: number): LineQuote | null {
  if (file.binary || start < 1 || end < start || end - start >= REVIEW_LIMITS.commentLines) return null
  const texts: string[] = []
  for (let number = start; number <= end; number++) {
    const line = lineOn(file, side, number)
    if (!line) return null
    texts.push(line.text)
  }
  const encoder = new TextEncoder()
  const bytes = encoder.encode(texts.join('\n'))
  if (bytes.byteLength <= REVIEW_LIMITS.quoteBytes) return { text: texts.join('\n'), truncated: false }
  let cut = REVIEW_LIMITS.quoteBytes
  while (cut > 0 && (bytes[cut]! & 0xc0) === 0x80) cut--
  return { text: new TextDecoder().decode(bytes.subarray(0, cut)), truncated: true }
}
