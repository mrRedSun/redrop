// Guide Markdown (overview, stop summaries, note bodies) through redrop's
// Markdown pipeline: markdown-it with raw HTML off, in the bounded Markdown
// worker, then DOMPurify at the insertion boundary. A guide has no files of
// its own, so images become their alt text, and only web and mail links stay
// links; every other link keeps its text.
import type { WindowLike } from 'dompurify'
import type { Timers } from '@redrop/render-workers/lifecycle'
import type { CreateWorker } from '@redrop/render-workers/preview/worker-job'
import { renderMarkdown } from '@redrop/render-workers/markdown/render-client'

export type MarkdownOutcome =
  | { readonly ok: true; readonly fragment: DocumentFragment }
  | { readonly ok: false; readonly reason: string }

export interface GuideMarkdownOptions {
  readonly create: CreateWorker
  readonly timers: Timers
  readonly window: WindowLike
}

const KEPT_LINK = /^(?:https?:\/\/|mailto:)/i

/** Replace every anchor that is not a web or mail link with its text, in place. */
export function confineGuideLinks(fragment: DocumentFragment): void {
  for (const anchor of [...fragment.querySelectorAll('a')]) {
    if (KEPT_LINK.test(anchor.getAttribute('href') ?? '')) continue
    const text = fragment.ownerDocument.createElement('span')
    text.append(...anchor.childNodes)
    anchor.replaceWith(text)
  }
}

let namespaceCounter = 0

/**
 * Render guide Markdown to a sanitized fragment. Each call gets its own heading namespace, so two
 * blocks on one page never share an id. On any failure the caller shows the source as text.
 */
export async function renderGuideMarkdown(source: string, options: GuideMarkdownOptions, signal?: AbortSignal): Promise<MarkdownOutcome> {
  const rendered = await renderMarkdown(source, {
    ...options,
    signal,
    context: { path: 'guide.md', version: 1, files: new Set(), namespace: `guide-${++namespaceCounter}` },
  })
  if (!rendered.ok) return rendered
  confineGuideLinks(rendered.fragment)
  return rendered
}

/**
 * A cache of rendered Markdown by source, shared by every block on the page. Consumers insert a
 * clone, since a fragment can be inserted only once.
 */
export function createMarkdownCache(options: GuideMarkdownOptions) {
  const entries = new Map<string, Promise<MarkdownOutcome>>()
  return (source: string): Promise<MarkdownOutcome> => {
    let entry = entries.get(source)
    if (!entry) {
      entry = renderGuideMarkdown(source, options)
      entries.set(source, entry)
    }
    return entry
  }
}

export type MarkdownCache = ReturnType<typeof createMarkdownCache>
