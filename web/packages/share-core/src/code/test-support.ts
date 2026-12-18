// Test support for the code browser modules: a manual clock and a scripted
// worker. Only tests import this file; no entry reaches it.
import type { Timers } from '../lifecycle.ts'
import type { JobWorker } from '../preview/worker-job.ts'

export interface ManualTimers extends Timers {
  /** Run timers due within `ms`, in order. */
  advance(ms: number): void
  pending(): number
}

export function manualTimers(): ManualTimers {
  let now = 0
  let next = 1
  const due = new Map<number, { at: number; fn: () => void }>()
  return {
    setTimeout(fn, ms) {
      const id = next++
      due.set(id, { at: now + ms, fn })
      return id
    },
    clearTimeout(id) { due.delete(id) },
    setInterval() { throw new Error('no intervals') },
    clearInterval() {},
    advance(ms) {
      const until = now + ms
      for (;;) {
        const [id, timer] = [...due].sort((a, b) => a[1].at - b[1].at)[0] ?? []
        if (!timer || timer.at > until) break
        due.delete(id!)
        now = timer.at
        timer.fn()
      }
      now = until
    },
    pending: () => due.size,
  }
}

/** A worker whose replies the test sends; it records posts and termination. */
export class ScriptedWorker implements JobWorker {
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  onmessageerror: ((event: MessageEvent<unknown>) => void) | null = null
  posted: unknown[] = []
  terminated = 0

  postMessage(message: unknown): void {
    this.posted.push(message)
  }

  terminate(): void {
    this.terminated++
  }

  reply(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent<unknown>)
  }

  crash(): void {
    this.onerror?.(new Event('error'))
  }
}

/** A worker that answers each request with `answer(request)` messages. */
export function answeringWorker(answer: (request: { id: number } & Record<string, unknown>) => unknown[]): { create: () => ScriptedWorker; workers: ScriptedWorker[] } {
  const workers: ScriptedWorker[] = []
  return {
    workers,
    create() {
      const worker = new ScriptedWorker()
      const post = worker.postMessage.bind(worker)
      worker.postMessage = (message: unknown) => {
        post(message)
        queueMicrotask(() => {
          for (const reply of answer(message as { id: number } & Record<string, unknown>)) worker.reply(reply)
        })
      }
      workers.push(worker)
      return worker
    },
  }
}

/** A fetch Response whose body arrives in the given chunks. */
export function streamedResponse(chunks: readonly (string | Uint8Array)[], init: ResponseInit = {}): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk)
      controller.close()
    },
  })
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, ...init })
}
