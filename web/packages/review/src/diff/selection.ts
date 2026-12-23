// Choosing lines to comment on: a click picks one line, a shift-click
// extends from the first pick on the same file and side. The selection is
// the target of the comment being written.
import { REVIEW_LIMITS } from '@redrop/design/review-limits'
import type { DiffSide } from './types.ts'

export interface LinePick {
  readonly path: string
  readonly side: DiffSide
  readonly line: number
}

export interface LineSelection {
  readonly path: string
  readonly side: DiffSide
  /** The first line picked; a shift-click extends from it. */
  readonly anchor: number
  readonly start: number
  readonly end: number
}

export function selectLine(current: LineSelection | null, pick: LinePick, extend: boolean): LineSelection {
  if (extend && current && current.path === pick.path && current.side === pick.side) {
    const start = Math.min(current.anchor, pick.line)
    const end = Math.max(current.anchor, pick.line)
    // A range longer than a comment may cover starts over at the new line.
    if (end - start < REVIEW_LIMITS.commentLines) return { ...current, start, end }
  }
  return { path: pick.path, side: pick.side, anchor: pick.line, start: pick.line, end: pick.line }
}

export function isSelected(selection: LineSelection | null, path: string, side: DiffSide, line: number): boolean {
  return selection !== null && selection.path === path && selection.side === side && line >= selection.start && line <= selection.end
}

/** Whether the selection ends on this line: the composer is shown under it. */
export function endsAt(selection: LineSelection | null, path: string, side: DiffSide, line: number): boolean {
  return selection !== null && selection.path === path && selection.side === side && selection.end === line
}
