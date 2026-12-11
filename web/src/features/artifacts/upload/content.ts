import { sha256 as sha256Hash } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { ContentKind } from '../schemas'
import type { Plan } from './selection'
import { SourceChangedError, tarStream } from './tar'

/**
 * Upload-ready bytes with their SHA-256, read without holding them in
 * memory. A single file is sent as is, chunk by chunk as slices of the
 * File (the browser reads each from disk). A bundle is a tar.gz built in
 * the browser twice: once to learn its size and hash, then again while it
 * is sent, so at most one chunk of it is in memory. The second build is
 * hashed too, and must match the first before the upload is finalized;
 * the server verifies the hash again.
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

/** Receives the number of source bytes read so far. */
export type OnRead = (bytesRead: number) => void

const abortError = () => new DOMException('The upload was cancelled', 'AbortError')

/** Hashes a stream to its end; returns the hex digest and the byte count. */
async function digest(stream: ReadableStream<Uint8Array>, signal: AbortSignal, onBytes?: (n: number) => void) {
  const hasher = sha256Hash.create()
  const reader = stream.getReader()
  const abort = () => void reader.cancel(abortError()).catch(() => undefined)
  signal.addEventListener('abort', abort, { once: true })
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (signal.aborted) throw abortError()
      if (done) return { sha256: bytesToHex(hasher.digest()), size }
      hasher.update(value)
      size += value.length
      onBytes?.(size)
    }
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

/** The gzip-compressed tar of a bundle plan. Deterministic for the same files. */
export const bundleStream = (files: Extract<Plan, { kind: 'bundle' }>['files'], onRead?: (n: number) => void) =>
  tarStream(files, onRead).pipeThrough(new CompressionStream('gzip') as ReadableWritablePair<Uint8Array, Uint8Array>)

/**
 * Sequential chunks of a stream that can be rebuilt from the start. Reading
 * at the current position continues the stream; any other offset (a resume
 * below what was sent) rebuilds it and skips ahead. Everything read is
 * hashed in order, so `sha256()` covers the bytes [0, position).
 */
export class StreamChunks {
  private reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  private hasher: ReturnType<typeof sha256Hash.create> | undefined
  private leftover: Uint8Array = new Uint8Array(0)
  private position = 0
  private readonly open: () => ReadableStream<Uint8Array>

  constructor(open: () => ReadableStream<Uint8Array>) {
    this.open = open
  }

  private async take(n: number, keep: boolean): Promise<Uint8Array[]> {
    const parts: Uint8Array[] = []
    let left = n
    while (left > 0) {
      if (this.leftover.length === 0) {
        const { value, done } = await this.reader!.read()
        if (done) throw new SourceChangedError('The bundle', 'ended early while it was rebuilt for the upload')
        this.leftover = value
      }
      const piece = this.leftover.subarray(0, left)
      this.leftover = this.leftover.subarray(piece.length)
      this.hasher!.update(piece)
      if (keep) parts.push(piece.slice())
      left -= piece.length
      this.position += piece.length
    }
    return parts
  }

  readonly read = async (offset: number, n: number): Promise<Blob> => {
    if (!this.reader || offset !== this.position) {
      await this.close()
      this.reader = this.open().getReader()
      this.hasher = sha256Hash.create()
      this.leftover = new Uint8Array(0)
      this.position = 0
      await this.take(offset, false)
    }
    return new Blob((await this.take(n, true)) as BlobPart[])
  }

  /**
   * Hex digest of everything read so far. Digests a clone, because
   * digesting finalizes a hasher: reading can continue and this can be
   * called again.
   */
  readonly sha256 = (): string => (this.hasher ? bytesToHex(this.hasher.clone().digest()) : '')

  readonly close = async (): Promise<void> => {
    const reader = this.reader
    this.reader = undefined
    await reader?.cancel().catch(() => undefined)
  }
}

/** Reads a plan once to learn its size and hash, reporting source bytes read. */
export async function prepareContent(plan: Plan, signal: AbortSignal, onRead: OnRead): Promise<Content> {
  if (plan.kind !== 'bundle') {
    const { file } = plan
    const { sha256, size } = await digest(file.stream(), signal, onRead)
    if (size !== file.size) throw new SourceChangedError(file.name, 'changed while it was read')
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
  let read = 0
  const { sha256, size } = await digest(bundleStream(plan.files, (n) => onRead((read += n))), signal)
  const chunks = new StreamChunks(() => bundleStream(plan.files))
  return {
    kind: 'bundle',
    filename: plan.filename,
    size,
    sha256,
    chunk: chunks.read,
    verify: async () => {
      if (chunks.sha256() !== sha256) throw new SourceChangedError('A file in the folder', 'changed during the upload')
    },
    close: chunks.close,
  }
}
