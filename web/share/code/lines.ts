/**
 * The one definition of a display line break. CRLF is a single break; a lone CR or LF is a
 * break too. The Go-rendered source lines must number lines the same way for `#L10` to agree.
 */
export const LINE_BREAK = /\r\n|\r|\n/

export interface SourceLine {
  /** 1-based, matching `#L<number>` anchors. */
  readonly number: number
  /** UTF-16 offsets into `SourceLines.source`; the break that ends the line is excluded. */
  readonly start: number
  readonly end: number
  readonly text: string
}

export interface SourceLines {
  /** Never normalized: this buffer is what "copy file" must return. */
  readonly source: string
  /** Always at least one line; text ending in a break has a final empty line. */
  readonly lines: readonly SourceLine[]
}

export function splitSourceLines(source: string): SourceLines {
  const lines: SourceLine[] = []
  let start = 0
  for (const lineBreak of source.matchAll(new RegExp(LINE_BREAK, 'g'))) {
    lines.push(sourceLine(lines.length + 1, source, start, lineBreak.index))
    start = lineBreak.index + lineBreak[0].length
  }
  lines.push(sourceLine(lines.length + 1, source, start, source.length))
  return { source, lines }
}

function sourceLine(number: number, source: string, start: number, end: number): SourceLine {
  return { number, start, end, text: source.slice(start, end) }
}

/**
 * Text of lines `first` through `last`, taken from the original buffer so internal breaks keep
 * their original CR/LF form. Line numbers are decoration and never part of the result.
 */
export function copyLineRange(document: SourceLines, first: number, last = first): string {
  const lineCount = document.lines.length
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first || last > lineCount) {
    throw new RangeError('Line range is outside the loaded source')
  }
  return document.source.slice(document.lines[first - 1]!.start, document.lines[last - 1]!.end)
}

export function copyLine(document: SourceLines, line: number): string {
  return copyLineRange(document, line)
}

/** Callers label this "Copy file" only for a fully loaded file, otherwise "Copy loaded text". */
export function copyLoadedText(document: SourceLines): string {
  return document.source
}
