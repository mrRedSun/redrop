// The hero panel's feedback endpoint, in the page: the real feedback form
// (share/feedback/form.ts) posts here instead of to a server. It accepts what
// the server would accept, answers 201, and announces the comment as an
// `mk:comment` event (comments.ts). The landing page has no connect-src, so
// a real request could not leave it anyway.
import { LIMITS } from '@redrop/design/contract'
import { PATHS } from '@redrop/share-core/routes'
import { COMMENT_EVENT, type SentComment } from './comments.ts'

const chars = (text: string) => [...text].length

function isQuote(value: unknown): value is SentComment['quote'] & object {
  if (typeof value !== 'object' || value === null) return false
  const q = value as Record<string, unknown>
  return typeof q.exact === 'string' && typeof q.prefix === 'string' && typeof q.suffix === 'string'
}

/** A fetch for PATHS.feedback only. Every other request is refused as offline. */
export function localFeedback(target: EventTarget, now: () => number): typeof fetch {
  let sent = 0
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url !== PATHS.feedback || init?.method !== 'POST' || typeof init.body !== 'string') throw new TypeError('offline')
    let post: Record<string, unknown>
    try {
      post = JSON.parse(init.body) as Record<string, unknown>
    } catch {
      return new Response(JSON.stringify({ error: 'invalid request' }), { status: 400 })
    }
    const { body, name, version, page, quote } = post
    if (typeof body !== 'string' || !body.trim() || chars(body) > LIMITS.commentBodyChars || typeof name !== 'string' || chars(name) > LIMITS.commentNameChars ||
      typeof version !== 'number' || typeof page !== 'string') {
      return new Response(JSON.stringify({ error: `Write a comment of at most ${LIMITS.commentBodyChars} characters.` }), { status: 400 })
    }
    sent += 1
    const comment: SentComment = {
      id: `local-${sent}`, version, page, body, name, quote: isQuote(quote) ? quote : null,
      created_at: new Date(now()), resolved_at: null,
    }
    target.dispatchEvent(new CustomEvent(COMMENT_EVENT, { detail: comment }))
    return new Response('{}', { status: 201, headers: { 'Content-Type': 'application/json' } })
  }
}
