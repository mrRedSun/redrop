// Where a guide's excerpts, notes and files land in the parsed change. A
// guide is written by an agent and may point at lines the diff does not
// show, or at files it does not touch; those resolve to a status the page
// shows rather than to an error.
import type { Excerpt, Note, Side, StopFile } from '../contract/guide.ts'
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

/** The file a guide path names on one side: the old path for old lines, the new path otherwise. */
export function findFile(diff: ParsedDiff, path: string, side: Side = 'new'): DiffFile | null {
  const onSide = diff.files.find(file => (side === 'old' ? file.oldPath : file.newPath) === path)
  return onSide ?? diff.files.find(file => file.path === path || file.oldPath === path || file.newPath === path) ?? null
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
  const file = findFile(diff, excerpt.path, excerpt.side)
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

export function resolveNote(diff: ParsedDiff, note: Note): ResolvedNote {
  const file = findFile(diff, note.path, note.side)
  if (!file) return { note, file, line: null, status: 'missing-file' }
  for (const hunk of file.hunks) {
    const line = hunk.lines.find(candidate => lineNumberOn(candidate, note.side) === note.line)
    if (line) return { note, file, line, status: 'ok' }
  }
  return { note, file, line: null, status: 'missing-line' }
}

export function resolveStopFile(diff: ParsedDiff, entry: StopFile): ResolvedStopFile {
  return { entry, file: findFile(diff, entry.path) }
}
