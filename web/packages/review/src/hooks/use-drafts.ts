import { createContext, useContext, useSyncExternalStore } from 'react'
import type { ReviewCommand } from '../responses/commands.ts'

type DraftCommand = Extract<ReviewCommand, { type: 'add-comment' | 'edit-comment' | 'set-answer' }>
export interface Draft {
  readonly label: string
  readonly text: string
  readonly command?: DraftCommand // The finish summary has no standalone send action.
}

/** One per mounted review. A keystroke must not repaint every line in the diff. */
export function createDrafts() {
  let entries: ReadonlyMap<string, Draft> = new Map()
  const listeners = new Set<() => void>()
  return {
    read: () => entries,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set(key: string, draft: Draft | null) {
      const next = new Map(entries)
      if (draft) next.set(key, draft)
      else next.delete(key)
      entries = next
      for (const notify of listeners) notify()
    },
  }
}

export const DraftContext = createContext<ReturnType<typeof createDrafts> | null>(null)

function useStore() {
  const store = useContext(DraftContext)
  if (!store) throw new Error('Missing draft provider')
  return store
}

export function useDrafts() {
  const store = useStore()
  return { entries: useSyncExternalStore(store.subscribe, store.read), set: store.set }
}

export function useDraft(key: string) {
  const store = useStore()
  const draft = useSyncExternalStore(store.subscribe, () => store.read().get(key))
  return { draft, write: (value: Draft | null) => store.set(key, value) }
}
