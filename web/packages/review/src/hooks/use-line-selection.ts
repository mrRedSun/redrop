import { createContext, useContext, useId, useState, type KeyboardEvent } from 'react'
import { REVIEW_LIMITS } from '@redrop/design/review-limits'
import { selectLine, type LinePick, type LineSelection } from '../diff/selection.ts'
import { lineAnchor, type DiffLine } from '../diff/types.ts'

interface ActiveRange {
  table: string
  segment: number
  range: LineSelection
  composer: HTMLButtonElement | null
}

export function useLineSelectionState() {
  const [active, setActive] = useState<ActiveRange | null>(null)
  return { active, setActive }
}

export const LineSelectionContext = createContext<ReturnType<typeof useLineSelectionState> | null>(null)

export function useLineSelection() {
  const state = useContext(LineSelectionContext)
  if (!state) throw new Error('Missing line selection provider')
  return state
}

/** One roving tab stop per table. A keyboard range is a preview until Enter/Space. */
export function useGutter(path: string, segments: readonly { lines: readonly DiffLine[] }[]) {
  const table = useId()
  const { active, setActive } = useLineSelection()
  const here = active?.table === table ? active : null
  const [row, setRow] = useState(0)
  const [error, setError] = useState('')
  // Resolve an offset only for a key press or click, not once per rendered line.
  const offsets = [0]
  for (const { lines } of segments) offsets.push(offsets.at(-1)! + lines.length)
  function at(index: number): { segment: number; target: LinePick } {
    const segment = offsets.findLastIndex((start) => start <= index)
    const line = segments[segment]!.lines[index - offsets[segment]!]!
    return { segment, target: { path, ...lineAnchor(line) } }
  }

  function pick(index: number, button: HTMLButtonElement, extend: boolean, preview = false) {
    const { segment, target } = at(index)
    const base = extend ? (here?.range ?? selectLine(null, at(row).target, false)) : null
    if (
      base &&
      (base.side !== target.side ||
        segment !== (here?.segment ?? at(row).segment) ||
        Math.abs(base.anchor - target.line) >= REVIEW_LIMITS.commentLines)
    ) {
      setError(`Choose up to ${REVIEW_LIMITS.commentLines} lines on one side of the same hunk.`)
      return
    }
    setRow(index)
    setError('')
    setActive({ table, segment, range: selectLine(base, target, extend), composer: preview ? null : button })
    if (preview) button.focus()
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return
    const button = event.currentTarget
    if (event.key === 'Escape') {
      setActive(null)
      setError('')
      return
    }
    const next = new Map([
      ['ArrowUp', index - 1],
      ['ArrowDown', index + 1],
      ['Home', 0],
      ['End', offsets.at(-1)! - 1],
    ]).get(event.key)
    if (next === undefined) return // Native button activation handles Enter and Space.
    event.preventDefault()
    if (next < 0 || next >= offsets.at(-1)!) return
    const dest = button.closest('table')?.querySelectorAll<HTMLButtonElement>('[data-gutter]')[next]
    if (!dest) return
    if (event.shiftKey) pick(next, dest, true, true)
    else {
      setActive(null)
      setError('')
      dest.focus()
    }
  }

  return {
    table,
    offsets,
    error,
    selection: here?.range ?? null,
    props(index: number) {
      return {
        tabIndex: row === index ? 0 : -1,
        onFocus: () => setRow(index),
        onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => onKeyDown(event, index),
        onPick: (button: HTMLButtonElement, shift: boolean, keyboard: boolean) => {
          if (keyboard && here && !here.composer && row === index) setActive({ ...here, composer: button })
          else pick(index, button, shift)
        },
      }
    },
  }
}
