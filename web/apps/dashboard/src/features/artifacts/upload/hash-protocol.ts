import { abortError, type Digest, type HashSource, type Hasher, type OnRead } from './hashing'
import { SourceChangedError } from './tar'

/**
 * A Hasher in a dedicated worker (hash.worker.ts), so the dashboard keeps
 * painting while hundreds of megabytes are read, packed and hashed. The
 * page sends one request at a time and waits for its result; Files and
 * Blobs cross by reference, not by copying their bytes, and so do the
 * chunk Blobs the worker builds. While hashing, the worker also posts
 * throttled `read` counts. Cancelling terminates the worker, which stops
 * every read it has open.
 */

export type HashRequest =
  | { readonly type: 'hash'; readonly source: HashSource }
  | { readonly type: 'chunk'; readonly offset: number; readonly n: number }
  | { readonly type: 'sent' }

/** A failure that crosses the worker boundary. A SourceChangedError keeps its type, anything else its message. */
export type WireError =
  | { readonly name: 'SourceChangedError'; readonly path: string; readonly detail: string }
  | { readonly name: 'Error'; readonly message: string }

/** The result of each request type. */
interface Results {
  readonly hash: Digest
  readonly chunk: Blob
  readonly sent: string
}
type Request<K extends HashRequest['type']> = Extract<HashRequest, { type: K }>

export type HashReply =
  | { readonly type: 'read'; readonly bytes: number }
  | { readonly type: 'result'; readonly result: Results[HashRequest['type']] }
  | { readonly type: 'failed'; readonly error: WireError }

export const toWire = (e: unknown): WireError =>
  e instanceof SourceChangedError
    ? { name: 'SourceChangedError', path: e.path, detail: e.detail }
    : { name: 'Error', message: e instanceof Error ? e.message : 'A picked file could not be read. Pick it again and retry.' }

export const fromWire = (e: WireError): Error => (e.name === 'SourceChangedError' ? new SourceChangedError(e.path, e.detail) : new Error(e.message))

/** At most one read count per `interval` ms, so a fast read does not flood the page with messages. */
export function throttled(emit: OnRead, interval = 100, now: () => number = () => performance.now()): OnRead {
  let last = -Infinity
  return (bytes) => {
    const t = now()
    if (t - last < interval) return
    last = t
    emit(bytes)
  }
}

/** The worker side, as much of DedicatedWorkerGlobalScope as it uses. */
export interface HashScope {
  onmessage: ((event: MessageEvent<HashRequest>) => void) | null
  postMessage(reply: HashReply): void
}

/** Serves `hasher` to the page. Terminating the worker is the only cancel, so the hash itself runs unaborted. */
export function serveHasher(scope: HashScope, hasher: Hasher, now?: () => number): void {
  const never = new AbortController().signal
  const handlers: { readonly [K in HashRequest['type']]: (request: Request<K>) => Promise<Results[K]> } = {
    hash: (r) => hasher.hash(r.source, throttled((bytes) => scope.postMessage({ type: 'read', bytes }), 100, now), never),
    chunk: (r) => hasher.chunk(r.offset, r.n),
    sent: () => hasher.sent(),
  }
  scope.onmessage = ({ data }) => {
    const handle = handlers[data.type] as (request: HashRequest) => Promise<Results[HashRequest['type']]>
    handle(data).then(
      (result) => scope.postMessage({ type: 'result', result }),
      (e: unknown) => scope.postMessage({ type: 'failed', error: toWire(e) }),
    )
  }
}

/** The page side, as much of Worker as it uses. */
export interface HashWorker {
  onmessage: ((event: MessageEvent<HashReply>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  onmessageerror: ((event: MessageEvent) => void) | null
  postMessage(request: HashRequest): void
  terminate(): void
}

/**
 * A Hasher that runs in `worker`. Requests run one at a time, as the upload
 * makes them. Any failure to talk to the worker (it could not start, or a
 * message could not be read), an abort, or `close` terminates it, and every
 * later request fails with the same error.
 */
export function workerHasher(worker: HashWorker): Hasher {
  let pending: { readonly settle: (reply: Exclude<HashReply, { type: 'read' }>) => void; readonly onRead?: OnRead; readonly fail: (e: Error) => void } | undefined
  let dead: Error | undefined
  const stop = (e: Error) => {
    dead ??= e
    worker.onmessage = worker.onerror = worker.onmessageerror = null
    worker.terminate()
    const p = pending
    pending = undefined
    p?.fail(e)
  }
  worker.onmessage = ({ data }) => {
    if (data.type === 'read') return pending?.onRead?.(data.bytes)
    const p = pending
    pending = undefined
    p?.settle(data)
  }
  worker.onerror = () => stop(new Error('The browser could not start reading the files. Reload the page and retry.'))
  worker.onmessageerror = () => stop(new Error('The browser could not pass the files to the reader. Reload the page and retry.'))

  function call<K extends HashRequest['type']>(request: Request<K>, onRead?: OnRead, signal?: AbortSignal): Promise<Results[K]> {
    return new Promise<Results[K]>((resolve, reject) => {
      if (dead) return reject(dead)
      if (pending) return reject(new Error('The file reader is busy'))
      if (signal?.aborted) return reject(abortError())
      const abort = () => stop(abortError())
      signal?.addEventListener('abort', abort, { once: true })
      const done = () => signal?.removeEventListener('abort', abort)
      pending = {
        onRead,
        // Replies answer the request in flight, so a result has the type its request asked for.
        settle: (reply) => (done(), reply.type === 'result' ? resolve(reply.result as Results[K]) : reject(fromWire(reply.error))),
        fail: (e) => (done(), reject(e)),
      }
      try {
        worker.postMessage(request)
      } catch {
        stop(new Error('The browser could not pass the files to the reader. Reload the page and retry.'))
      }
    })
  }
  return {
    hash: (source, onRead, signal) => call({ type: 'hash', source }, onRead, signal),
    chunk: (offset, n) => call({ type: 'chunk', offset, n }),
    sent: () => call({ type: 'sent' }),
    close: async () => stop(new Error('The file reader was closed')),
  }
}
