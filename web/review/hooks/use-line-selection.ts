// The lines picked for a new comment, shared by every diff in one stop so
// only one comment is being written at a time.
import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import { selectLine, type LinePick, type LineSelection } from '../diff/selection.ts'

export interface LineSelectionState {
  readonly selection: LineSelection | null
  readonly pick: (pick: LinePick, extend: boolean) => void
  readonly clear: () => void
}

export const LineSelectionContext = createContext<LineSelectionState | null>(null)

/** Owned by the stop view; reset when the stop changes. */
export function useLineSelectionState(): LineSelectionState {
  const [selection, setSelection] = useState<LineSelection | null>(null)
  const pick = useCallback((target: LinePick, extend: boolean) => setSelection(current => selectLine(current, target, extend)), [])
  const clear = useCallback(() => setSelection(null), [])
  return useMemo(() => ({ selection, pick, clear }), [selection, pick, clear])
}

export function useLineSelection(): LineSelectionState {
  const state = useContext(LineSelectionContext)
  if (!state) throw new Error('useLineSelection needs a LineSelectionContext provider')
  return state
}
