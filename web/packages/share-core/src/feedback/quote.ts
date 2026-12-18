// Selection adapter: turns a window's selection into a W3C text quote. On
// the viewer page that window is the artifact frame's, and it is only read:
// getSelection, the range's text and positions, and the document's body.
// Nothing is written to it and no listener is added to it.
import { LIMITS } from '@redrop/design/contract'
import type { TextQuote } from '../transport/feedback.ts'

// The server's limits, in code points.
export const MAX_EXACT = LIMITS.quoteExactChars
export const CONTEXT = LIMITS.quoteContextChars

export interface Selectable {
  getSelection(): Selection | null
}

export interface Skippable {
  contains(node: Node | null): boolean
}

// headCodePoints returns the first n code points of s, cutting s in UTF-16 units
// first so the array stays small however long s is: n code points never
// need more than 2n units.
function headCodePoints(s: string, n: number): string[] {
  return Array.from(s.slice(0, 2 * n)).slice(0, n)
}

function tailCodePoints(s: string, n: number): string[] {
  return Array.from(s.slice(-2 * n)).slice(-n)
}

// quoteOf returns win's selection as a text quote, or null when nothing (or
// only whitespace) is selected, or the selection is inside skip. A long
// selection is shortened and its suffix taken after the shortened text, so
// the quote still anchors.
export function quoteOf(win: Selectable, skip: Skippable | null): TextQuote | null {
  const selection = win.getSelection()
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null
  const range = selection.getRangeAt(0)
  if (skip && skip.contains(range.commonAncestorContainer)) return null
  const selected = range.toString()
  if (!/\S/.test(selected)) return null
  const head = headCodePoints(selected, MAX_EXACT + CONTEXT)
  const doc = range.startContainer.ownerDocument ?? (range.startContainer as Document)
  const root = doc.body ?? doc.documentElement
  const before = doc.createRange()
  before.setStart(root, 0)
  before.setEnd(range.startContainer, range.startOffset)
  let rest = head.slice(MAX_EXACT)
  if (rest.length < CONTEXT) {
    const after = doc.createRange()
    after.setStart(range.endContainer, range.endOffset)
    after.setEnd(root, root.childNodes.length)
    rest = rest.concat(headCodePoints(after.toString(), CONTEXT))
  }
  return {
    exact: head.slice(0, MAX_EXACT).join(''),
    prefix: tailCodePoints(before.toString(), CONTEXT).join(''),
    suffix: rest.slice(0, CONTEXT).join(''),
  }
}
