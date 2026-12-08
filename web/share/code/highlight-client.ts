// The page side of highlighting: one bounded job in the dedicated worker per
// source. Every failure (timeout, crash, CSP refusal, unsupported language,
// oversized input) is a reason to keep the escaped plain source.
import type { Timers } from '../lifecycle.ts'
import type { LanguageId } from './languages.ts'
import {
  decodeHighlightResponse,
  encodeHighlightRequest,
  highlightInputFailure,
  type HighlightFailure,
  type HighlightRequest,
  type TokenSpan,
} from './highlight-protocol.ts'
import { PREVIEW_LIMITS } from './policy.ts'
import { runWorkerJob, type CreateWorker, type JobFailure, type JobMessage } from './worker-job.ts'

export type HighlightOutcome =
  | { readonly ok: true; readonly spans: readonly TokenSpan[] }
  | { readonly ok: false; readonly reason: HighlightFailure | JobFailure | 'plain-text' }

export interface HighlightOptions {
  readonly create: CreateWorker
  readonly timers: Timers
  readonly signal?: AbortSignal
}

let nextJob = 1

export async function highlight(source: string, language: LanguageId, options: HighlightOptions): Promise<HighlightOutcome> {
  if (language === 'plaintext') return { ok: false, reason: 'plain-text' }
  const tooLarge = highlightInputFailure(source)
  if (tooLarge) return { ok: false, reason: tooLarge }
  const request: HighlightRequest = encodeHighlightRequest({ type: 'highlight', id: nextJob++, language, source })
  const decode = (message: unknown): JobMessage<HighlightOutcome> => {
    const reply = decodeHighlightResponse(message, request)
    if (!reply.ok) return { kind: 'invalid' }
    switch (reply.value.type) {
      case 'ready': return { kind: 'ready' }
      case 'result': return { kind: 'done', value: { ok: true, spans: reply.value.spans } }
      case 'error': return { kind: 'done', value: { ok: false, reason: reply.value.reason } }
    }
  }
  const result = await runWorkerJob({
    create: options.create,
    request,
    decode,
    startMs: PREVIEW_LIMITS.workerStartMs,
    deadlineMs: PREVIEW_LIMITS.highlightDeadlineMs,
    timers: options.timers,
    signal: options.signal,
  })
  return result.ok ? result.value : { ok: false, reason: result.reason }
}
