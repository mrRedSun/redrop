import { Duration, Effect, Option, Result, Schema } from 'effect'
import { ProblemCode, offline, type ApiError } from '@/api/errors'
import * as endpoints from '../endpoints'
import type { Artifact, PublishedContent } from '../schemas'
import { prepareContent, type Content } from './content'
import type { Report } from './progress'
import type { Plan } from './selection'

/**
 * The resumable upload protocol, as the CLI drives it (internal/client
 * UploadFileFor and publish; DESIGN.md "Uploads"): declare the size, PUT
 * chunks sequentially at the server's chunk size, and after a network
 * error, a conflict (409) or a server error ask the server how much it
 * holds and resume from there, with backoff and at most five failures in a
 * row. Finalizing retries while another publication by the same account is
 * in progress. Cancelling interrupts the fiber, which aborts the request in
 * flight through the fetch client's AbortController.
 */

export class SourceError extends Schema.TaggedError<SourceError>()('SourceError', { message: Schema.String }) {}

export interface EngineOptions {
  /** Wait before resuming after the nth failure in a row. */
  readonly retryDelay: (failures: number) => Duration.Input
  readonly maxFailures: number
  /** Retry delays and overall wait while the account's previous publication finishes. */
  readonly busyDelay: Duration.Input
  readonly busyMaxDelay: Duration.Input
  readonly busyWait: Duration.Input
}

/** The CLI's values: 1, 4, 9, 16, 25 s; publication busy 250 ms doubling to 5 s, for up to 5 minutes. */
export const defaultOptions: EngineOptions = {
  retryDelay: (n) => Duration.seconds(n * n),
  maxFailures: 5,
  busyDelay: Duration.millis(250),
  busyMaxDelay: Duration.seconds(5),
  busyWait: Duration.minutes(5),
}

const MiB = 1 << 20

/** Failures worth resuming after: the network, a conflicting offset, or the server or a proxy failing. */
const resumable = (e: ApiError) => e._tag === 'Offline' || e._tag === 'Conflict' || e._tag === 'ServerError'

/** Reading a chunk of the source failed: never retried, the source itself is the problem. */
export const sourceFailure = (cause: unknown) =>
  new SourceError({ message: cause instanceof Error ? cause.message : 'A picked file could not be read. Pick it again and retry.' })

/**
 * Sends `content` and returns the upload ID. `artifactId` declares a new
 * version of that artifact, which the server checks (an end-to-end
 * encrypted artifact refuses plaintext) before any byte is sent.
 */
export const send = Effect.fnUntraced(function* (content: Content, artifactId: string | undefined, report: Report, options: EngineOptions = defaultOptions) {
  const up = yield* endpoints.createUpload({ size: content.size, ...(artifactId && { artifact_id: artifactId }) })
  const chunkSize = up.chunk_size > 0 ? up.chunk_size : 32 * MiB
  let offset = up.received
  let failures = 0
  report('uploading', offset, content.size)
  while (offset < content.size) {
    const n = Math.min(chunkSize, content.size - offset)
    const chunk = yield* Effect.tryPromise({ try: () => content.chunk(offset, n), catch: sourceFailure })
    const sent = yield* Effect.result(endpoints.putChunk(up.id, offset, chunk))
    if (Result.isSuccess(sent) && sent.success.received > offset) {
      offset = sent.success.received
      failures = 0
      report('uploading', offset, content.size)
      continue
    }
    const error = Result.isFailure(sent) ? sent.failure : offline('The server accepted no bytes of the chunk')
    if (!resumable(error) || ++failures > options.maxFailures) return yield* Effect.fail(error)
    yield* Effect.sleep(options.retryDelay(failures))
    const status = yield* Effect.option(endpoints.uploadStatus(up.id))
    if (Option.isSome(status)) offset = status.value.received
  }
  yield* Effect.tryPromise({ try: content.verify, catch: sourceFailure })
  return up.id
})

/** Runs a finalizing call, retrying while the account's previous publication is still in progress. */
export const finalize = Effect.fnUntraced(function* <A, R>(publish: Effect.Effect<A, ApiError, R>, options: EngineOptions = defaultOptions) {
  let waited = Duration.zero
  let delay = Duration.fromInputUnsafe(options.busyDelay)
  for (;;) {
    const result = yield* Effect.result(publish)
    if (Result.isSuccess(result)) return result.success
    const error = result.failure
    const busy = error._tag === 'Conflict' && error.code === ProblemCode.publicationBusy
    if (!busy || Duration.isGreaterThan(Duration.sum(waited, delay), Duration.fromInputUnsafe(options.busyWait))) return yield* Effect.fail(error)
    yield* Effect.sleep(delay)
    waited = Duration.sum(waited, delay)
    delay = Duration.min(Duration.times(delay, 2), Duration.fromInputUnsafe(options.busyMaxDelay))
  }
})

/**
 * The whole publication: read the plan (hash, and for folders pack), send
 * it, then finalize with `finish`, which posts the new artifact or version.
 * `entry` is a bundle's chosen start page ("" for the default).
 */
export const publish = <R>(
  plan: Plan,
  entry: string,
  artifactId: string | undefined,
  report: Report,
  finish: (content: PublishedContent) => Effect.Effect<Artifact, ApiError, R>,
  options: EngineOptions = defaultOptions,
) =>
  Effect.acquireUseRelease(
    Effect.tryPromise({ try: (signal) => prepareContent(plan, signal, (n) => report('reading', n, plan.size)), catch: sourceFailure }),
    (content) =>
      Effect.gen(function* () {
        const uploadId = yield* send(content, artifactId, report, options)
        report('publishing', 0, 1)
        const published: PublishedContent = { uploadId, sha256: content.sha256, kind: content.kind, filename: content.filename, entry: plan.kind === 'bundle' ? entry : '' }
        return yield* finalize(finish(published), options)
      }),
    (content) => Effect.promise(content.close),
  )
