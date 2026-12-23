// The page side of highlighting: one bounded job in the dedicated worker per
// source. Every failure (timeout, crash, CSP refusal, unsupported language,
// oversized input) is a reason to keep the escaped plain source.
import type { Timers } from '../lifecycle.ts'
import { PREVIEW_LIMITS } from '@redrop/design/preview-policy'
import { nextJobId, runProtocolJob, type CreateWorker, type JobFailure } from '../preview/worker-job.ts'
import { decodeHighlightResponse, encodeHighlightRequest, highlightInputFailure, type HighlightFailure, type TokenSpan } from './highlight-protocol.ts'
import type { LanguageId } from './languages.ts'

export type HighlightOutcome =
  | { readonly ok: true; readonly spans: readonly TokenSpan[] }
  | { readonly ok: false; readonly reason: HighlightFailure | JobFailure | 'plain-text' }

export interface HighlightOptions {
  readonly create: CreateWorker
  readonly timers: Timers
  readonly signal?: AbortSignal
}

export async function highlight(source: string, language: LanguageId, options: HighlightOptions): Promise<HighlightOutcome> {
  if (language === 'plaintext') return { ok: false, reason: 'plain-text' }
  const tooLarge = highlightInputFailure(source)
  if (tooLarge) return { ok: false, reason: tooLarge }
  const result = await runProtocolJob({
    create: options.create,
    request: encodeHighlightRequest({ type: 'highlight', id: nextJobId(), language, source }),
    decode: decodeHighlightResponse,
    deadlineMs: PREVIEW_LIMITS.highlightDeadlineMs,
    timers: options.timers,
    signal: options.signal,
  })
  return result.ok ? { ok: true, spans: result.value.spans } : result
}
