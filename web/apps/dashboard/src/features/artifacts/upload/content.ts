import type { ContentKind } from '../schemas'
import { workerHasher } from './hash-protocol'
import { localHasher, type Hasher, type OnRead } from './hashing'
import type { Plan } from './selection'
import { SourceChangedError } from './tar'

/**
 * Upload-ready bytes with their SHA-256, read without holding them in
 * memory. A single file is sent as is, chunk by chunk as slices of the
 * File (the browser reads each from disk). A bundle is a tar.gz built
 * twice: once to learn its size and hash, then again while it is sent, so
 * at most one chunk of it is in memory. The second build is hashed too,
 * and must match the first before the upload is finalized; the server
 * verifies the hash again. The reading, packing and hashing run in the
 * hash worker (hash-protocol.ts) where the browser has workers.
 */
export interface Content {
  readonly kind: ContentKind
  readonly filename: string
  readonly size: number
  readonly sha256: string
  /** Bytes [offset, offset + n). */
  readonly chunk: (offset: number, n: number) => Promise<Blob>
  /** Fails with SourceChangedError when the bytes sent were not the bytes hashed. */
  readonly verify: () => Promise<void>
  /** Stops any read still open (after a cancel or a failure). */
  readonly close: () => Promise<void>
}

/** A hasher in a new hash worker, or on this thread where there are no workers (Node, in the tests). */
export const startHasher = (): Hasher =>
  typeof Worker === 'undefined'
    ? localHasher()
    : workerHasher(new Worker(new URL('./hash.worker.ts', import.meta.url), { type: 'module', name: 'redrop-upload-reader' }))

/** Reads a plan once to learn its size and hash, reporting source bytes read. */
export async function prepareContent(plan: Plan, signal: AbortSignal, onRead: OnRead, hasher: Hasher = startHasher()): Promise<Content> {
  try {
    if (plan.kind !== 'bundle') {
      const { file } = plan
      const { sha256, size } = await hasher.hash({ kind: 'file', file }, onRead, signal)
      await hasher.close()
      return {
        kind: plan.kind,
        filename: plan.filename,
        size,
        sha256,
        chunk: (offset, n) => Promise.resolve(file.slice(offset, offset + n)),
        verify: () => Promise.resolve(),
        close: () => Promise.resolve(),
      }
    }
    const { sha256, size } = await hasher.hash({ kind: 'bundle', files: plan.files }, onRead, signal)
    return {
      kind: 'bundle',
      filename: plan.filename,
      size,
      sha256,
      chunk: hasher.chunk,
      verify: async () => {
        if ((await hasher.sent()) !== sha256) throw new SourceChangedError('A file in the folder', 'changed during the upload')
      },
      close: hasher.close,
    }
  } catch (e) {
    await hasher.close()
    throw e
  }
}
