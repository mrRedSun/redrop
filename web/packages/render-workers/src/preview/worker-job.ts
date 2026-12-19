// One job in a dedicated worker, bounded twice: the worker must answer
// `ready` within the start budget (loading its code and grammar), and then
// finish within the job deadline. The worker is terminated when the job ends
// for any reason, so a runaway lexer or parser never outlives its deadline.
// A worker is started per job; nothing is kept between jobs.
import type { Decoded } from '../codec.ts'
import type { Timers } from '../lifecycle.ts'
import { PREVIEW_LIMITS } from '@redrop/design/preview-policy'

/** The part of a Worker a job uses, so tests can pass a fake. */
export interface JobWorker {
  postMessage(message: unknown): void
  terminate(): void
  onmessage: ((event: MessageEvent<unknown>) => void) | null
  onerror: ((event: Event) => void) | null
  onmessageerror: ((event: MessageEvent<unknown>) => void) | null
}

export type CreateWorker = () => JobWorker

/** Decoded worker replies: `ready`, the final answer, or an invalid message. */
export type JobMessage<T> = { readonly kind: 'ready' } | { readonly kind: 'done'; readonly value: T } | { readonly kind: 'invalid' }

export type JobFailure = 'start-failed' | 'start-timeout' | 'deadline' | 'crashed' | 'invalid-reply' | 'cancelled'
export type JobResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: JobFailure }

export interface JobOptions<T> {
  readonly create: CreateWorker
  readonly request: unknown
  readonly decode: (message: unknown) => JobMessage<T>
  readonly startMs: number
  readonly deadlineMs: number
  readonly timers: Timers
  readonly signal?: AbortSignal
}

/** Run one job. The promise always settles, and the worker is gone when it does. */
export function runWorkerJob<T>(options: JobOptions<T>): Promise<JobResult<T>> {
  return new Promise(resolve => {
    let worker: JobWorker | null = null
    let timer = 0
    const finish = (result: JobResult<T>) => {
      if (timer) options.timers.clearTimeout(timer)
      timer = 0
      options.signal?.removeEventListener('abort', abort)
      if (worker) {
        worker.onmessage = worker.onerror = worker.onmessageerror = null
        worker.terminate()
        worker = null
      }
      resolve(result)
    }
    const abort = () => finish({ ok: false, reason: 'cancelled' })
    const arm = (ms: number, reason: JobFailure) => {
      if (timer) options.timers.clearTimeout(timer)
      timer = options.timers.setTimeout(() => finish({ ok: false, reason }), ms)
    }
    if (options.signal?.aborted) {
      resolve({ ok: false, reason: 'cancelled' })
      return
    }
    try {
      worker = options.create()
    } catch {
      // A CSP refusal or an unsupported module worker.
      resolve({ ok: false, reason: 'start-failed' })
      return
    }
    options.signal?.addEventListener('abort', abort)
    let ready = false
    worker.onmessage = event => {
      const message = options.decode(event.data)
      if (message.kind === 'invalid' || (message.kind === 'ready' && ready)) {
        finish({ ok: false, reason: 'invalid-reply' })
      } else if (message.kind === 'ready') {
        ready = true
        arm(options.deadlineMs, 'deadline')
      } else {
        // The final answer; one before `ready` is an early error reply.
        finish({ ok: true, value: message.value })
      }
    }
    worker.onerror = () => finish({ ok: false, reason: 'crashed' })
    worker.onmessageerror = () => finish({ ok: false, reason: 'invalid-reply' })
    arm(options.startMs, 'start-timeout')
    try {
      worker.postMessage(options.request)
    } catch {
      finish({ ok: false, reason: 'start-failed' })
    }
  })
}

/** A module worker from a manifest URL. The page's worker-src names it exactly. */
export function moduleWorker(url: string): CreateWorker {
  return () => new Worker(url, { type: 'module', name: 'redrop-preview' }) as unknown as JobWorker
}

/**
 * A preview worker's reply to one request: `ready` once its code is loaded
 * (the job deadline starts there), then the result or an error.
 */
export type JobReply<R, F> =
  | { readonly type: 'ready'; readonly id: number }
  | ResultReply<R>
  | { readonly type: 'error'; readonly id: number; readonly reason: F }

export type ResultReply<R> = { readonly type: 'result'; readonly id: number } & R

export interface ProtocolJobOptions<Q, R, F> {
  readonly create: CreateWorker
  readonly request: Q
  /** Validates an untrusted reply to request; anything else ends the job. */
  readonly decode: (message: unknown, request: Q) => Decoded<JobReply<R, F>, unknown>
  readonly deadlineMs: number
  readonly timers: Timers
  readonly signal?: AbortSignal
}

let nextJob = 1

/** A new job id for this page. */
export function nextJobId(): number {
  return nextJob++
}

/**
 * Run one request of a preview protocol in its worker, within the worker
 * start budget and the job's deadline. Resolves to the worker's result, or
 * to its error reason or the job's failure.
 */
export async function runProtocolJob<Q, R, F>(options: ProtocolJobOptions<Q, R, F>): Promise<Decoded<ResultReply<R>, F | JobFailure>> {
  const result = await runWorkerJob<Decoded<ResultReply<R>, F>>({
    create: options.create,
    request: options.request,
    decode: message => {
      const reply = options.decode(message, options.request)
      if (!reply.ok) return { kind: 'invalid' }
      const value = reply.value
      if (value.type === 'ready') return { kind: 'ready' }
      if (value.type === 'error') return { kind: 'done', value: { ok: false, reason: value.reason } }
      return { kind: 'done', value: { ok: true, value } }
    },
    startMs: PREVIEW_LIMITS.workerStartMs,
    deadlineMs: options.deadlineMs,
    timers: options.timers,
    signal: options.signal,
  })
  return result.ok ? result.value : result
}
