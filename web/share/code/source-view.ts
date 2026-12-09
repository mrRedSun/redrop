// The numbered source block (browse.html): read what Go rendered, append
// more lines and paint verified token spans. Every node is created with
// createElement and text nodes; no string ever becomes markup.
import type { TokenSpan, SyntaxRole } from './highlight-protocol.ts'
import { splitSourceLines, type SourceLines } from './lines.ts'

/** Lines a view displays: a final line break does not start an empty line. */
export function displayLineCount(doc: SourceLines): number {
  if (doc.source === '') return 0
  const last = doc.lines[doc.lines.length - 1]!
  return last.start === last.end && last.start === doc.source.length ? doc.lines.length - 1 : doc.lines.length
}

/** Text of display line `index` (0-based) with its own line break, as Go renders it. */
export function displayLineText(doc: SourceLines, index: number): string {
  const line = doc.lines[index]!
  const next = doc.lines[index + 1]
  return doc.source.slice(line.start, next ? next.start : doc.source.length)
}

/** The source Go rendered: the concatenated text of every line, breaks included. */
export function readRenderedSource(code: Element): SourceLines {
  let source = ''
  for (const content of code.querySelectorAll('.rd-line > .rd-lc')) source += content.textContent ?? ''
  return splitSourceLines(source)
}

export function lineElements(code: Element): HTMLElement[] {
  return [...code.querySelectorAll<HTMLElement>(':scope > .rd-line')]
}

/** One line in Go's markup: an aria-hidden number link and the line's text. */
export function createLine(doc: Document, number: number, text: string): HTMLElement {
  const line = doc.createElement('span')
  line.className = 'rd-line'
  line.id = `L${number}`
  const anchor = doc.createElement('a')
  anchor.className = 'rd-ln'
  anchor.href = `#L${number}`
  anchor.tabIndex = -1
  anchor.setAttribute('aria-hidden', 'true')
  anchor.dataset.n = String(number)
  const content = doc.createElement('span')
  content.className = 'rd-lc'
  content.textContent = text
  line.append(anchor, content)
  return line
}

/**
 * Make the block show display lines 1..`count` of `source`, reusing existing
 * elements. A previously partial last line gets its full text.
 */
export function showLines(code: HTMLElement, source: SourceLines, count: number): void {
  const existing = lineElements(code)
  const doc = code.ownerDocument
  const fragment = doc.createDocumentFragment()
  for (let index = 0; index < count; index++) {
    const text = displayLineText(source, index)
    const element = existing[index]
    if (!element) {
      fragment.append(createLine(doc, index + 1, text))
      continue
    }
    const content = element.querySelector(':scope > .rd-lc')
    if (content && content.textContent !== text) content.textContent = text
  }
  code.append(fragment)
}

function tokenNode(doc: Document, role: SyntaxRole, text: string): Node {
  if (role === 'plain') return doc.createTextNode(text)
  const span = doc.createElement('span')
  span.className = `rd-tok-${role}`
  span.textContent = text
  return span
}

/**
 * Split spans, which cover `source` exactly, into per-line pieces for display
 * lines `from`..`to` (0-based, exclusive end).
 */
export function spansByLine(source: SourceLines, spans: readonly TokenSpan[], from: number, to: number): TokenSpan[][] {
  const out: TokenSpan[][] = []
  let spanIndex = 0
  let spanStart = 0
  for (let index = 0; index < to; index++) {
    const line = source.lines[index]!
    const next = source.lines[index + 1]
    const lineEnd = next ? next.start : source.source.length
    const pieces: TokenSpan[] = []
    let offset = line.start
    while (offset < lineEnd && spanIndex < spans.length) {
      const span = spans[spanIndex]!
      const spanEnd = spanStart + span.text.length
      if (spanEnd <= offset) {
        spanStart = spanEnd
        spanIndex++
        continue
      }
      const cut = Math.min(spanEnd, lineEnd)
      pieces.push({ role: span.role, text: span.text.slice(offset - spanStart, cut - spanStart) })
      offset = cut
    }
    if (index >= from) out.push(pieces)
  }
  return out
}

/**
 * Paint lines `from`..`to` with their pieces. A line whose pieces do not
 * spell its current text exactly is left as it is.
 */
export function paintLines(code: HTMLElement, pieces: readonly TokenSpan[][], from: number): void {
  const elements = lineElements(code)
  const doc = code.ownerDocument
  pieces.forEach((linePieces, offset) => {
    const content = elements[from + offset]?.querySelector(':scope > .rd-lc')
    if (!content || linePieces.map(piece => piece.text).join('') !== content.textContent) return
    content.replaceChildren(...linePieces.map(piece => tokenNode(doc, piece.role, piece.text)))
  })
}
