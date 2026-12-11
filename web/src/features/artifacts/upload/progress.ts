/** Where a publication is, for the progress bar and its live announcement. */
export interface UploadProgress {
  /** reading: hashing (and for folders, packing) locally; uploading: sending chunks; publishing: the server unpacks and checks it. */
  readonly stage: 'reading' | 'uploading' | 'publishing'
  readonly done: number
  readonly total: number
  /** Average rate since the stage started; 0 until there is a measurement. */
  readonly bytesPerSecond: number
}

export type Report = (stage: UploadProgress['stage'], done: number, total: number) => void

/**
 * Turns frequent byte counts into progress values: speed averaged over the
 * stage so far, and at most one update per `interval` ms within a stage
 * (stage changes and completion always pass), so reading a large file does
 * not re-render on every 64 KiB piece.
 */
export function progressReporter(emit: (p: UploadProgress) => void, now: () => number = () => performance.now(), interval = 100): Report {
  let stage: UploadProgress['stage'] | undefined
  let started = 0
  let startDone = 0
  let last = -Infinity
  return (next, done, total) => {
    const t = now()
    const changed = next !== stage
    if (changed) {
      stage = next
      started = t
      startDone = done
    }
    if (!changed && done < total && t - last < interval) return
    last = t
    const seconds = (t - started) / 1000
    emit({ stage: next, done, total, bytesPerSecond: seconds > 0 ? Math.max(0, done - startDone) / seconds : 0 })
  }
}

/** The fraction done, 0 to 100. */
export const percent = (p: UploadProgress): number => (p.total > 0 ? Math.min(100, (p.done / p.total) * 100) : 0)
