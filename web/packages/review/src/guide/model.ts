// The review model: a decoded guide resolved against its parsed change,
// with the totals the overview shows. Built once per load; read-only.
import type { AttentionKind, Guide, Stop } from '../contract/guide.ts'
import type { DiffFile, ParsedDiff } from '../diff/types.ts'
import {
  lineKey, resolveExcerpt, resolveNote, resolveStopFile,
  type ResolvedExcerpt, type ResolvedNote, type ResolvedStopFile,
} from './anchors.ts'

export interface ResolvedStop {
  readonly stop: Stop
  /** 0-based position in the tour. */
  readonly index: number
  readonly minutes: number
  readonly excerpts: readonly ResolvedExcerpt[]
  readonly files: readonly ResolvedStopFile[]
  readonly notes: readonly ResolvedNote[]
  /** Excerpts, notes and files that did not land in the change. */
  readonly unresolved: number
}

export interface PlacedNote {
  readonly stopId: string
  readonly note: ResolvedNote
}

export interface AttentionCount {
  readonly kind: AttentionKind
  readonly count: number
}

export interface ReviewModel {
  readonly guide: Guide
  readonly diff: ParsedDiff
  readonly stops: readonly ResolvedStop[]
  /** Placed notes by the anchor key of their line, shown under it wherever it is shown. */
  readonly notesByLine: ReadonlyMap<string, readonly PlacedNote[]>
  /** Each attention kind the guide uses, in the order of first use. */
  readonly attention: readonly AttentionCount[]
  readonly unresolved: number
}

// Reading estimate: 200 prose words or 20 diff lines a minute, plus time to answer.
// Count the rendered runs (including intervening deletions), not the requested range.
function readingMinutes(stop: Stop, excerpts: readonly ResolvedExcerpt[]): number {
  const prose = [stop.headline, stop.summary, stop.attention?.note,
    ...stop.questions.flatMap(q => [q.text, q.context, ...q.options.flatMap(o => [o.label, o.consequence])]),
    ...stop.excerpts.map(e => e.caption), ...stop.notes.map(note => note.body)]
  const words = prose.join(' ').trim().split(/\s+/u).length
  const lines = excerpts.flatMap(e => e.chunks).reduce((sum, run) => sum + run.length, 0)
  return Math.max(1, Math.round(words / 200 + lines / 20 + stop.questions.length / 2))
}

function resolveStop(diff: ParsedDiff, stop: Stop, index: number): ResolvedStop {
  const excerpts = stop.excerpts.map(excerpt => resolveExcerpt(diff, excerpt))
  const files = stop.files.map(entry => resolveStopFile(diff, entry))
  const notes = stop.notes.map(note => resolveNote(diff, note))
  const unresolved =
    excerpts.filter(excerpt => excerpt.status !== 'ok').length +
    files.filter(file => file.file === null).length +
    notes.filter(note => note.status !== 'ok').length
  return { stop, index, excerpts, files, notes, unresolved, minutes: readingMinutes(stop, excerpts) }
}

export function buildReview(guide: Guide, diff: ParsedDiff): ReviewModel {
  const stops = guide.stops.map((stop, index) => resolveStop(diff, stop, index))
  const notesByLine = new Map<string, PlacedNote[]>()
  const attention = new Map<AttentionKind, number>()
  for (const resolved of stops) {
    for (const note of resolved.notes) {
      if (!note.file || !note.line) continue
      const key = lineKey(note.file, note.line)
      notesByLine.set(key, [...(notesByLine.get(key) ?? []), { stopId: resolved.stop.id, note }])
    }
    const kind = resolved.stop.attention?.kind
    if (kind) attention.set(kind, (attention.get(kind) ?? 0) + 1)
  }
  return {
    guide,
    diff,
    stops,
    notesByLine,
    attention: [...attention].map(([kind, count]) => ({ kind, count })),
    unresolved: stops.reduce((sum, stop) => sum + stop.unresolved, 0),
  }
}

/** The stop with this id, or null. */
export function stopById(review: ReviewModel, id: string): ResolvedStop | null {
  return review.stops.find(resolved => resolved.stop.id === id) ?? null
}

/** Files of the change that no stop lists: shown on the overview so nothing goes unseen. */
export function filesOutsideStops(review: ReviewModel): readonly DiffFile[] {
  const listed = new Set(review.stops.flatMap(stop => stop.files.flatMap(entry => (entry.file ? [entry.file] : []))))
  return review.diff.files.filter(file => !listed.has(file))
}
