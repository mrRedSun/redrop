// Comments sent from the hero's info panel. The panel's feedback form posts
// through local-feedback.ts, which announces each comment as an `mk:comment`
// event on the document; this store keeps them, so the comment thread (a
// lazy island) shows every one, including those sent before it mounted.
// Nothing leaves the page.

export interface SentComment {
  readonly id: string
  readonly version: number
  readonly page: string
  readonly body: string
  readonly name: string
  readonly quote: { readonly exact: string; readonly prefix: string; readonly suffix: string } | null
  readonly created_at: Date
  readonly resolved_at: null
}

export const COMMENT_EVENT = 'mk:comment'

export interface CommentStore {
  list(): readonly SentComment[]
  /** Calls fn after every new comment; returns the unsubscribe. */
  subscribe(fn: () => void): () => void
}

/** A store fed by `mk:comment` events on target. */
export function commentStore(target: EventTarget): CommentStore {
  let comments: readonly SentComment[] = []
  const listeners = new Set<() => void>()
  target.addEventListener(COMMENT_EVENT, event => {
    const detail = (event as CustomEvent<SentComment>).detail
    comments = [...comments, detail]
    for (const fn of [...listeners]) fn()
  })
  return {
    list: () => comments,
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
}
