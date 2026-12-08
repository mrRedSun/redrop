// One job in a dedicated worker, bounded twice: the worker must answer
// `ready` within the start budget (loading its code and grammar), and then
// finish within the job deadline. The worker is terminated when the job ends
// for any reason, so a runaway lexer or parser never outlives its deadline.
// A worker is started per job; nothing is kept between jobs.
import type { Timers } from '../lifecycle.ts'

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
