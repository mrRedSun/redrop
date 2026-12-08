// Pure player state: modes, time and metadata text, progress geometry and
// frame-rate sampling. No DOM access, so every rule is unit-tested directly.

export type MediaMode = 'fit' | 'actual' | 'theater'

export const MODES: ReadonlyArray<{ mode: MediaMode; label: string }> = [
  { mode: 'fit', label: 'Fit' },
  { mode: 'actual', label: 'Actual size' },
  { mode: 'theater', label: 'Theater' },
]

export const MODE_STORAGE_KEY = 'redrop-media-mode'
export const MIN_MEDIA_HEIGHT = 160
export const CONTROLS_HIDE_MS = 2500
export const SEEK_SHORT = 5
export const SEEK_LONG = 10
export const VOLUME_STEP = 0.05
export const SPEEDS: readonly number[] = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
// Frame stepping is approximate: browsers expose no frame index. Without a
// measured rate, a step is 1/30 s.
export const FALLBACK_FPS = 30

export function isMode(value: unknown): value is MediaMode {
  return value === 'fit' || value === 'actual' || value === 'theater'
}

export function clamp(n: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, n))
}

// formatTime renders seconds as m:ss, or h:mm:ss from an hour.
export function formatTime(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0:00'
  const total = Math.floor(n)
  const seconds = String(total % 60).padStart(2, '0')
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return `${minutes}:${seconds}`
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${seconds}`
}

// knownDuration is a usable duration, or 0 for unknown, live or empty media.
export function knownDuration(duration: number): number {
  return Number.isFinite(duration) && duration > 0 ? duration : 0
}

export function playedPercent(current: number, total: number): number {
  return total ? clamp((current / total) * 100, 0, 100) : 0
}

export interface Segment {
  left: number // percent
  width: number // percent
}

// bufferedSegments renders each buffered island, not one misleading bar.
export function bufferedSegments(ranges: ReadonlyArray<readonly [number, number]>, total: number): Segment[] {
  if (!total) return []
  return ranges.map(([start, end]) => ({ left: (start / total) * 100, width: ((end - start) / total) * 100 }))
}

// fitHeight is the media height that fits the viewport below the preview's
// top, leaving room for what follows it.
export function fitHeight(viewport: number, top: number, scrollY: number, below: number): number {
  return Math.max(MIN_MEDIA_HEIGHT, viewport - top - scrollY - below - 2)
}

export interface Metadata {
  video: boolean
  width: number
  height: number
  duration: number
  fps: number | null // a measured, constant frame rate
}

// metadataText is appended to the file's size and type line.
export function metadataText(m: Metadata): string {
  let text = ''
  if (m.video && m.width) text += ` · ${m.width} × ${m.height}`
  if (m.duration) text += ` · ${formatTime(m.duration)}`
  if (m.fps !== null) text += ` · ${Math.round(m.fps * 10) / 10} fps`
  return text
}

// Frame-rate sampling: a bounded sample of consecutive decoded frames costs
// no polling or metadata fetch. Irregular or variable-rate media reports no
// rate.
export const MAX_FRAME_SAMPLES = 12
const STABLE_SAMPLES = 6
const STABLE_SPREAD = 0.1

export interface FrameInfo {
  mediaTime: number
  presentedFrames: number
}

export interface FrameSampler {
  sampled: number // callbacks seen, at most MAX_FRAME_SAMPLES
  last: FrameInfo | null
  rates: number[]
  fps: number | null // set once measured
}

export const initialSampler = (): FrameSampler => ({ sampled: 0, last: null, rates: [], fps: null })

export function samplerDone(s: FrameSampler): boolean {
  return s.fps !== null || s.sampled >= MAX_FRAME_SAMPLES
}

// resetRun forgets the current run of frames (pause, seek).
export function resetRun(s: FrameSampler): FrameSampler {
  return { ...s, last: null, rates: [] }
}

export function sampleFrame(s: FrameSampler, frame: FrameInfo): FrameSampler {
  if (samplerDone(s)) return s
  let rates = s.rates
  if (s.last && frame.presentedFrames > s.last.presentedFrames) {
    const delta = (frame.mediaTime - s.last.mediaTime) / (frame.presentedFrames - s.last.presentedFrames)
    rates = delta > 1 / 121 && delta < 1 / 4 ? [...rates, 1 / delta] : []
  }
  const stable = rates.length >= STABLE_SAMPLES && Math.max(...rates) - Math.min(...rates) < STABLE_SPREAD
  const fps = stable ? rates.reduce((sum, n) => sum + n, 0) / rates.length : null
  return { sampled: s.sampled + 1, last: frame, rates, fps }
}
