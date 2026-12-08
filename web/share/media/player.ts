// Audio and video player for redrop's file page (#51). It replaces the
// native controls with a fitted control bar, shortcuts, metadata,
// fullscreen and picture in picture. These controls belong to redrop's file
// page, never an artifact frame. The native controls are removed only after
// the whole replacement is attached; disposing puts them back.
import { mount, Timeout, type BrowserWindow, type Dispose, type Scope, type Timers } from '../lifecycle.ts'
import type { MediaPageData } from '../page-data.ts'
import type { PanelToggle } from '../panel/popover.ts'
import { buildControls, buildHelp, buildStatus, element, labelIconButton, setPressed } from './controls.ts'
import type { MediaLayout } from './layout.ts'
import { ACTIVATABLE_SELECTOR, resolveShortcut, TEXT_FIELD_SELECTOR, type ShortcutAction } from './shortcuts.ts'
import {
  clamp, CONTROLS_HIDE_MS, FALLBACK_FPS, initialSampler, knownDuration, metadataText,
  resetRun, sampleFrame, samplerDone, type FrameInfo,
} from './state.ts'
import { renderBuffered, renderPlayback, renderSeekTip } from './view.ts'

// Failure messages, shown in the player's status line.
export const MESSAGES = {
  play: 'Playback could not start. Try Play again or open the raw file.',
  media: 'This media could not be played. Try Open raw or Download.',
  fullscreen: 'Fullscreen is not available here.',
  pip: 'Picture in picture is not available here.',
} as const

// Optional browser APIs the player feature-detects.
type FrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?(fn: (now: number, frame: FrameInfo) => void): number
  cancelVideoFrameCallback?(id: number): void
  webkitEnterFullscreen?(): void
}

export interface PlayerEnv {
  win: BrowserWindow
  timers: Timers
  panel: PanelToggle | null
}

export function mountPlayer(data: MediaPageData, media: HTMLMediaElement, layout: MediaLayout, env: PlayerEnv): Dispose {
  return mount(scope => buildPlayer(scope, data, media, layout, env))
}

function buildPlayer(scope: Scope, data: MediaPageData, media: HTMLMediaElement, layout: MediaLayout, env: PlayerEnv): void {
  const { preview } = data
  const doc = preview.ownerDocument
  const video = data.kind === 'video'
  const vid = media as FrameCallbackVideo
  const help = buildHelp(doc, video)
  if (typeof help.dialog.showModal !== 'function') {
    // Without <dialog>, keep the native controls and offer sizes only.
    layout.setMode(layout.mode())
    return
  }
  const pip = video && doc.pictureInPictureEnabled && typeof vid.requestPictureInPicture === 'function'
  const fullscreen = video && (doc.fullscreenEnabled || typeof vid.webkitEnterFullscreen === 'function')
  const c = buildControls(doc, { video, volume: media.volume, pip, fullscreen })
  const status = buildStatus(doc)
  const hide = new Timeout(env.timers, scope)
  let scrubbing = false
  let sampler = initialSampler()
  let frameCallback = 0

  const say = (message: string) => { status.textContent = message }
  const duration = () => knownDuration(media.duration)
  const update = () => renderPlayback(c, media, scrubbing)
  const progress = () => renderBuffered(c, media)
  const metadata = () => {
    const v = video ? (media as HTMLVideoElement) : null
    data.info.textContent = metadataText({
      video, width: v?.videoWidth ?? 0, height: v?.videoHeight ?? 0, duration: duration(), fps: sampler.fps,
    })
    update()
    progress()
    layout.fit()
  }

  // wake shows the controls; while a video plays they hide again after a
  // pause in pointer and keyboard use, unless focus or the dialog is in them.
  const wake = () => {
    hide.clear()
    preview.classList.remove('rd-controls-hidden')
    if (!video || media.paused) return
    hide.start(() => {
      if (!c.controls.contains(doc.activeElement) && !help.dialog.open) preview.classList.add('rd-controls-hidden')
    }, CONTROLS_HIDE_MS)
  }

  const seek = (seconds: number) => {
    if (duration()) media.currentTime = clamp(seconds, 0, duration())
    wake()
  }
  const togglePlay = () => {
    if (!media.paused) {
      media.pause()
      return
    }
    media.play()?.catch(() => say(MESSAGES.play))
  }
  const step = (direction: number) => {
    media.pause()
    seek(media.currentTime + direction / (sampler.fps ?? FALLBACK_FPS))
  }
  const setVolume = (n: number) => {
    media.volume = clamp(n, 0, 1)
    if (media.volume > 0) media.muted = false
  }
  const toggleMute = () => { media.muted = !media.muted }
  const toggleFullscreen = () => {
    let request: Promise<void> | undefined
    if (doc.fullscreenElement) request = doc.exitFullscreen()
    else if (typeof preview.requestFullscreen === 'function') request = preview.requestFullscreen()
    else if (typeof vid.webkitEnterFullscreen === 'function') vid.webkitEnterFullscreen()
    request?.catch(() => say(MESSAGES.fullscreen))
  }
  const togglePip = () => {
    const request = doc.pictureInPictureElement ? doc.exitPictureInPicture() : vid.requestPictureInPicture().then(() => undefined)
    request.catch(() => say(MESSAGES.pip))
  }
  const toggleHelp = () => {
    if (help.dialog.open) {
      help.dialog.close()
      return
    }
    help.dialog.showModal()
    help.close.focus()
  }

  const apply = (action: ShortcutAction) => {
    switch (action.type) {
      case 'play': return togglePlay()
      case 'seekBy': return seek(media.currentTime + action.seconds)
      case 'seekFraction': return seek(duration() * action.fraction)
      case 'volumeBy': return setVolume(media.volume + action.amount)
      case 'mute': return toggleMute()
      case 'step': return step(action.direction)
      case 'fullscreen': return toggleFullscreen()
      case 'theater': return layout.setMode(layout.mode() === 'theater' ? 'fit' : 'theater')
      case 'toggleHelp': return toggleHelp()
      case 'closeHelp': return help.dialog.close()
    }
  }

  const onKey = (event: KeyboardEvent) => {
    const target = event.target instanceof Element ? event.target : null
    const result = resolveShortcut(event, {
      video,
      helpOpen: help.dialog.open,
      panelOpen: env.panel?.isOpen() ?? false,
      inTextField: !!target?.closest(TEXT_FIELD_SELECTOR),
      onActivatable: !!target?.closest(ACTIVATABLE_SELECTOR),
    })
    if (result.kind === 'ignore') return
    event.preventDefault()
    if (result.kind === 'swallow') return
    apply(result.action)
    if (result.action.type !== 'closeHelp') wake()
  }

  // ---- control listeners ----
  scope.listen(c.play, 'click', togglePlay)
  scope.listen(c.mute, 'click', toggleMute)
  scope.listen(c.volume, 'input', () => setVolume(Number(c.volume.value)))
  scope.listen(c.speed, 'change', () => { media.playbackRate = Number(c.speed.value) })
  scope.listen(c.loop, 'click', () => {
    media.loop = !media.loop
    setPressed(c.loop, media.loop)
  })
  setPressed(c.loop, media.loop)
  if (c.previous) scope.listen(c.previous, 'click', () => step(-1))
  if (c.next) scope.listen(c.next, 'click', () => step(1))
  if (c.pip) {
    const pipButton = c.pip
    scope.listen(pipButton, 'click', togglePip)
    scope.listen(media, 'enterpictureinpicture', () => setPressed(pipButton, true))
    scope.listen(media, 'leavepictureinpicture', () => setPressed(pipButton, false))
  }
  if (c.fullscreen) {
    const fullButton = c.fullscreen
    scope.listen(fullButton, 'click', toggleFullscreen)
    scope.listen(doc, 'fullscreenchange', () => {
      const on = !!doc.fullscreenElement
      labelIconButton(fullButton, on ? 'Exit fullscreen' : 'Enter fullscreen', on ? 'exitFullscreen' : 'fullscreen', 'F')
      setPressed(fullButton, on)
      layout.fit()
    })
  }
  scope.listen(help.close, 'click', () => help.dialog.close())
  scope.listen(help.open, 'click', toggleHelp)

  // ---- seek bar ----
  scope.listen(c.seek, 'pointerdown', () => { scrubbing = true })
  scope.listen(c.seek, 'pointercancel', () => { scrubbing = false })
  scope.listen(env.win, 'pointerup', () => { scrubbing = false })
  scope.listen(c.seek, 'input', () => {
    seek(Number(c.seek.value))
    update()
  })
  scope.listen(c.timeline, 'pointermove', (event: PointerEvent) => {
    if (duration()) renderSeekTip(c, event.clientX, duration())
  })
  scope.listen(c.timeline, 'pointerleave', () => { c.tooltip.hidden = true })

  // ---- media state ----
  for (const type of ['pointermove', 'pointerdown', 'focusin', 'focusout']) scope.listen(preview, type, wake)
  scope.listen(media, 'play', () => {
    say('')
    update()
    wake()
  })
  for (const type of ['pause', 'ended']) {
    scope.listen(media, type, () => {
      update()
      wake()
    })
  }
  scope.listen(media, 'error', () => {
    say(MESSAGES.media)
    wake()
  })
  for (const type of ['timeupdate', 'volumechange', 'ratechange', 'seeked']) scope.listen(media, type, update)
  for (const type of ['loadedmetadata', 'durationchange', 'resize']) scope.listen(media, type, metadata)
  scope.listen(media, 'progress', progress)
  if (video && typeof vid.requestVideoFrameCallback === 'function') sampleFrameRate()
  scope.listen(doc, 'keydown', onKey)

  // ---- attach, then drop the native controls ----
  // The undo is registered first, so a failure part way through attaching
  // removes whatever was attached and keeps the native controls.
  const stage = video ? element(doc, 'div', 'rd-stage') : null
  scope.add(() => {
    if (help.dialog.open) help.dialog.close()
    for (const node of [help.dialog, c.controls, help.open, status]) node.remove()
    if (stage?.contains(media)) stage.replaceWith(media)
    stage?.remove()
    layout.setStage(preview)
    preview.classList.remove('rd-player', 'rd-controls-hidden')
    data.info.textContent = ''
    media.controls = true
  })
  if (stage) {
    preview.insertBefore(stage, media)
    stage.appendChild(media)
    layout.setStage(stage)
    scope.listen(media, 'click', togglePlay)
  }
  preview.classList.add('rd-player')
  preview.append(help.dialog, c.controls)
  layout.tools.appendChild(help.open)
  preview.after(status)
  media.controls = false
  layout.setMode(layout.mode())
  metadata()
  // The player is loaded lazily: the media may have failed before its
  // error listener existed.
  if (media.error) say(MESSAGES.media)

  // sampleFrameRate measures a constant frame rate from a bounded run of
  // presented frames while the video plays (see state.ts).
  function sampleFrameRate(): void {
    const cancel = () => {
      if (frameCallback) vid.cancelVideoFrameCallback?.(frameCallback)
      frameCallback = 0
    }
    const request = () => {
      if (!frameCallback && !samplerDone(sampler)) frameCallback = vid.requestVideoFrameCallback!(onFrame)
    }
    const onFrame = (_now: number, frame: FrameInfo) => {
      frameCallback = 0
      if (media.paused || samplerDone(sampler)) return
      sampler = sampleFrame(sampler, frame)
      if (sampler.fps !== null) {
        metadata()
        return
      }
      request()
    }
    scope.listen(media, 'play', request)
    scope.listen(media, 'pause', () => {
      cancel()
      sampler = resetRun(sampler)
    })
    scope.listen(media, 'seeking', () => { sampler = resetRun(sampler) })
    scope.add(cancel)
  }
}
