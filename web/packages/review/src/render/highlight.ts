// Syntax highlighting for diff lines, through redrop's bounded highlight
// worker. Each side of a file is highlighted as one source (its lines across
// all hunks, in order), and the spans are split back into lines. Anything
// that fails leaves the lines as plain text.
import type { Timers } from '@redrop/render-workers/lifecycle'
import type { CreateWorker } from '@redrop/render-workers/preview/worker-job'
import { highlight } from '@redrop/render-workers/code/highlight-client'
import type { TokenSpan } from '@redrop/render-workers/code/highlight-protocol'
import { languageForFilename } from '@redrop/render-workers/code/languages'
import { lineNumberOn, type DiffFile, type DiffSide } from '../diff/types.ts'

export type { TokenSpan }

/** Spans per line number, for each side. */
export interface HighlightedFile {
  readonly old: ReadonlyMap<number, readonly TokenSpan[]>
  readonly new: ReadonlyMap<number, readonly TokenSpan[]>
}

export interface SideSource {
  readonly source: string
  /** The line number of each line of `source`, in order. */
  readonly numbers: readonly number[]
}

/** The lines of one side of a file, as the diff shows them. */
export function sideSource(file: DiffFile, side: DiffSide): SideSource {
  const texts: string[] = []
  const numbers: number[] = []
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      const number = lineNumberOn(line, side)
      if (number === null) continue
      texts.push(line.text)
      numbers.push(number)
    }
  }
  return { source: texts.join('\n'), numbers }
}

/** Split spans of a `\n`-joined source into one span list per line. */
export function splitSpansByLine(spans: readonly TokenSpan[], lineCount: number): TokenSpan[][] {
  const lines: TokenSpan[][] = [[]]
  for (const span of spans) {
    const parts = span.text.split('\n')
    parts.forEach((part, index) => {
      if (index > 0) lines.push([])
      if (part !== '') lines[lines.length - 1]!.push({ role: span.role, text: part })
    })
  }
  while (lines.length < lineCount) lines.push([])
  return lines
}

export interface HighlightOptions {
  readonly create: CreateWorker
  readonly timers: Timers
}

async function highlightSide(file: DiffFile, side: DiffSide, options: HighlightOptions): Promise<ReadonlyMap<number, readonly TokenSpan[]>> {
  const { source, numbers } = sideSource(file, side)
  if (numbers.length === 0) return new Map()
  const outcome = await highlight(source, languageForFilename(file.path), options)
  if (!outcome.ok) return new Map()
  const lines = splitSpansByLine(outcome.spans, numbers.length)
  return new Map(numbers.map((number, index) => [number, lines[index] ?? []]))
}

/** A cache of highlighted files, shared by every view of a file on the page. */
export function createHighlightCache(options: HighlightOptions) {
  const entries = new WeakMap<DiffFile, Promise<HighlightedFile | null>>()
  return (file: DiffFile): Promise<HighlightedFile | null> => {
    let entry = entries.get(file)
    if (!entry) {
      entry = file.binary || languageForFilename(file.path) === 'plaintext'
        ? Promise.resolve(null)
        : Promise.all([highlightSide(file, 'old', options), highlightSide(file, 'new', options)]).then(([old, next]) => ({ old, new: next }))
      entries.set(file, entry)
    }
    return entry
  }
}

export type HighlightCache = ReturnType<typeof createHighlightCache>
