// Rendered Markdown on a file view or below a listing. The escaped source
// Go rendered stays until a sanitized rendering is ready, and stays for
// good if the source is too large or cannot be loaded, the worker fails or
// times out, or the lazy chunk does not load. Without JS the source is all
// there is.
import { loadSource, sourceMessage } from '@redrop/render-workers/code/source-stream'
import type { Dispose, Timers } from '@redrop/render-workers/lifecycle'
import { PREVIEW_LIMITS } from '@redrop/design/preview-policy'
import type { CreateWorker } from '@redrop/render-workers/preview/worker-job'
import type { MarkdownSlot, TextData } from './page-data.ts'

export interface MarkdownViewOptions {
  readonly text: TextData
  readonly slot: MarkdownSlot
  /** The complete source when the page holds it, else null to fetch it. */
  readonly inline: () => string | null
  /** Elements the rendering replaces: the source block and its notes. */
  readonly replaces: readonly HTMLElement[]
  readonly version: number
  readonly namespace: string
  readonly worker: CreateWorker
  readonly win: Window & typeof globalThis
  readonly timers: Timers
  readonly fetch: typeof fetch
  readonly say: (message: string) => void
  /** Map local links before insertion, for the encrypted browser's fragment routes. */
  readonly beforeShow?: (fragment: DocumentFragment) => void
}

export const MARKDOWN_MESSAGES = {
  tooLarge: 'This Markdown file is too large to render, so its source is shown.',
  unavailable: 'The rendered view is not available, so the source is shown.',
} as const

type Source = { readonly text: string } | { readonly message: string }

async function markdownSource(options: MarkdownViewOptions, signal: AbortSignal): Promise<Source> {
  const inline = options.text.complete ? options.inline() : null
  if (inline !== null) return { text: inline }
  if (options.text.size > PREVIEW_LIMITS.markdownBytes) return { message: MARKDOWN_MESSAGES.tooLarge }
  const result = await loadSource(
    { url: options.text.source, etag: options.text.etag, size: options.text.size, maxBytes: PREVIEW_LIMITS.markdownBytes },
    { fetch: options.fetch, timers: options.timers, signal },
  )
  if (result.kind === 'complete') return { text: result.text }
  return { message: result.kind === 'capped' ? MARKDOWN_MESSAGES.tooLarge : sourceMessage(result) }
}

async function render(options: MarkdownViewOptions, signal: AbortSignal): Promise<void> {
  const source = await markdownSource(options, signal)
  if (signal.aborted) return
  if ('message' in source) {
    options.say(source.message)
    return
  }
  try {
    const { renderMarkdown, showRendered } = await import('@redrop/render-workers/markdown/render-client')
    const outcome = await renderMarkdown(source.text, {
      create: options.worker,
      timers: options.timers,
      window: options.win,
      signal,
      context: { path: options.text.name, version: options.version, files: options.slot.images, namespace: options.namespace },
    })
    if (signal.aborted) return
    if (!outcome.ok) {
      options.say(MARKDOWN_MESSAGES.unavailable)
      return
    }
    options.beforeShow?.(outcome.fragment)
    showRendered(options.slot.slot, outcome.fragment)
    for (const element of options.replaces) element.hidden = true
  } catch {
    // The lazy chunk failed to load (offline, or refused by policy).
    if (!signal.aborted) options.say(MARKDOWN_MESSAGES.unavailable)
  }
}

/**
 * Render once, in the background. The disposer cancels a rendering still in
 * progress; a finished rendering stays, so a page restored from the
 * back/forward cache keeps it.
 */
export function mountMarkdownView(options: MarkdownViewOptions): Dispose {
  if (!options.slot.slot.hidden) return () => {}
  const aborter = new AbortController()
  void render(options, aborter.signal)
  return () => aborter.abort()
}
