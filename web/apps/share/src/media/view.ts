// Rendering the player controls from the media element's state. These
// functions only write redrop's own controls; they never change playback.
import { labelIconButton, setPressed, type PlayerControls } from './controls.ts'
import { SHORTCUT_KEYS } from './shortcuts.ts'
import { bufferedSegments, clamp, formatTime, knownDuration, playedPercent } from './state.ts'

// renderPlayback updates the timeline, clock, buttons, volume and speed.
// While the visitor drags the seek bar its value is left alone.
export function renderPlayback(c: PlayerControls, media: HTMLMediaElement, scrubbing: boolean): void {
  const total = knownDuration(media.duration)
  const current = media.currentTime || 0
  c.seek.disabled = !total
  c.seek.max = String(total || 100)
  if (!scrubbing) c.seek.value = String(current)
  c.seek.setAttribute('aria-valuenow', String(current))
  c.seek.setAttribute('aria-valuetext', `${formatTime(current)} of ${formatTime(total)}`)
  c.clock.textContent = `${formatTime(current)} / ${formatTime(total)}`
  labelIconButton(c.play, media.paused ? 'Play' : 'Pause', media.paused ? 'play' : 'pause', SHORTCUT_KEYS.play)
  setPressed(c.mute, media.muted)
  labelIconButton(c.mute, media.muted ? 'Unmute' : 'Mute', media.muted || media.volume === 0 ? 'muted' : 'sound', SHORTCUT_KEYS.mute)
  // Runtime geometry uses --viewer-*, never the design-token namespace.
  c.timeline.style.setProperty('--viewer-played', `${playedPercent(current, total)}%`)
  c.volume.value = String(media.muted ? 0 : media.volume)
  c.volume.setAttribute('aria-valuenow', c.volume.value)
  c.volume.setAttribute('aria-valuetext', `${Math.round(Number(c.volume.value) * 100)}%`)
  c.speed.value = String(media.playbackRate)
}

// renderBuffered draws each buffered island of the media.
export function renderBuffered(c: PlayerControls, media: HTMLMediaElement): void {
  const ranges: Array<[number, number]> = []
  for (let i = 0; i < media.buffered.length; i++) ranges.push([media.buffered.start(i), media.buffered.end(i)])
  const spans = bufferedSegments(ranges, knownDuration(media.duration)).map(segment => {
    const span = c.buffered.ownerDocument.createElement('span')
    span.style.left = `${segment.left}%`
    span.style.width = `${segment.width}%`
    return span
  })
  c.buffered.replaceChildren(...spans)
}

// The seek tip's centre stays this far inside the timeline's ends.
const TIP_INSET_PX = 24

// renderSeekTip shows the time under the pointer above the seek bar, kept
// inside the timeline.
export function renderSeekTip(c: PlayerControls, clientX: number, total: number): void {
  const rect = c.seek.getBoundingClientRect()
  const ratio = rect.width ? clamp((clientX - rect.left) / rect.width, 0, 1) : 0
  c.tooltip.textContent = formatTime(ratio * total)
  c.tooltip.style.left = `${Math.max(TIP_INSET_PX, Math.min(rect.width - TIP_INSET_PX, ratio * rect.width))}px`
  c.tooltip.hidden = false
}
