// Rendered Markdown on a file view or below a listing. The escaped source
// Go rendered stays until a sanitized rendering is ready, and stays for
// good if the source is too large, the worker fails or times out, or the
// lazy chunk does not load. Without JS the source is all there is.
import { PREVIEW_LIMITS } from '../preview/policy.gen.ts'
import { loadSource } from '../code/source-stream.ts'
import type { CreateWorker } from '../preview/worker-job.ts'
import type { Timers } from '../lifecycle.ts'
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
  readonly signal: AbortSignal
  readonly say: (message: string) => void
}

async function markdownSource(options: MarkdownViewOptions): Promise<string | null> {
  const inline = options.text.complete ? options.inline() : null
  if (inline !== null) return inline
  if (options.text.size > PREVIEW_LIMITS.markdownBytes) return null
  const result = await loadSource(
    { url: options.text.source, etag: options.text.etag, size: options.text.size, maxBytes: PREVIEW_LIMITS.markdownBytes },
    { fetch: options.fetch, timers: options.timers, signal: options.signal },
  )
  return result.kind === 'complete' ? result.text : null
}

/** Render once; resolves true when the rendering replaced the source. */
export async function mountMarkdownView(options: MarkdownViewOptions): Promise<boolean> {
  const source = await markdownSource(options)
  if (source === null) {
    if (!options.signal.aborted) options.say('This Markdown file is too large to render, so its source is shown.')
    return false
  }
  try {
    const { renderMarkdown, showRendered } = await import('../markdown/render-client.ts')
    const outcome = await renderMarkdown(source, {
      create: options.worker,
      timers: options.timers,
      window: options.win,
      signal: options.signal,
      context: { path: options.text.name, version: options.version, files: options.slot.images, namespace: options.namespace },
    })
    if (!outcome.ok) {
      if (outcome.reason !== 'cancelled') options.say('The rendered view is not available, so the source is shown.')
      return false
    }
    showRendered(options.slot.slot, outcome.fragment)
    for (const element of options.replaces) element.hidden = true
    return true
  } catch {
    // The lazy chunk failed to load (offline, or refused by policy).
    options.say('The rendered view is not available, so the source is shown.')
    return false
  }
}
