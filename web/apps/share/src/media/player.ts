// Audio and video player for redrop's file page (#51). It replaces the
// native controls with a fitted control bar, shortcuts, metadata,
// fullscreen and picture in picture. These controls belong to redrop's file
// page, never an artifact frame. The native controls are removed only after
// the whole replacement is attached; disposing puts them back.
import { mount, Timeout, type BrowserWindow, type Dispose, type Scope, type Timers } from '@redrop/render-workers/lifecycle'
import type { MediaPageData } from '../page-data.ts'
import type { PanelToggle } from '../panel/popover.ts'
import { buildControls, buildHelp, buildStatus, element, labelIconButton, setPressed, type PlayerControls, type PlayerHelp } from './controls.ts'
import type { MediaLayout } from './layout.ts'
import { ACTIVATABLE_SELECTOR, resolveShortcut, SHORTCUT_KEYS, TEXT_FIELD_SELECTOR, type ShortcutAction } from './shortcuts.ts'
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

// The player's state and controls, shared by the functions that wire them.
interface Player {
  readonly data: MediaPageData
  readonly media: HTMLMediaElement
  readonly vid: FrameCallbackVideo
  readonly video: boolean
  readonly doc: Document
  readonly c: PlayerControls
  readonly help: PlayerHelp
  readonly status: HTMLElement
  readonly layout: MediaLayout
  readonly env: PlayerEnv
  frameRate: FrameRate
  scrubbing: boolean
}

function buildPlayer(scope: Scope, data: MediaPageData, media: HTMLMediaElement, layout: MediaLayout, env: PlayerEnv): void {
  const doc = data.preview.ownerDocument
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
  const p: Player = {
    data, media, vid, video, doc, help, layout, env,
    c: buildControls(doc, { video, volume: media.volume, pip, fullscreen }),
    status: buildStatus(doc),
    frameRate: noFrameRate,
    scrubbing: false,
  }
  const view = playerView(scope, p)
  const actions = playerActions(p, view)
  if (video && typeof vid.requestVideoFrameCallback === 'function') p.frameRate = trackFrameRate(scope, vid, view.metadata)
  bindControls(scope, p, view, actions)
  bindMedia(scope, p, view, actions)
  attach(scope, p)
  view.metadata()
  // The player is loaded lazily: the media may have failed, or started
  // playing, before its listeners existed.
  if (media.error) view.say(MESSAGES.media)
  if (!media.paused) {
    view.wake()
    p.frameRate.start()
  }
}

interface PlayerView {
  say(message: string): void
  duration(): number
  update(): void
  progress(): void
  metadata(): void
  // wake shows the controls; while a video plays they hide again after a
  // pause in pointer and keyboard use, unless focus or the dialog is in them.
  wake(): void
}

function playerView(scope: Scope, p: Player): PlayerView {
  const { c, media, data } = p
  const hide = new Timeout(p.env.timers, scope)
  const duration = () => knownDuration(media.duration)
  const update = () => renderPlayback(c, media, p.scrubbing)
  const progress = () => renderBuffered(c, media)
  return {
    say: message => { p.status.textContent = message },
    duration,
    update,
    progress,
    metadata: () => {
      const v = p.video ? (media as HTMLVideoElement) : null
      data.info.textContent = metadataText({
        video: p.video, width: v?.videoWidth ?? 0, height: v?.videoHeight ?? 0, duration: duration(), fps: p.frameRate.fps(),
      })
      update()
      progress()
      p.layout.fit()
    },
    wake: () => {
      hide.clear()
      data.preview.classList.remove('rd-controls-hidden')
      if (!p.video || media.paused) return
      hide.start(() => {
        if (!c.controls.contains(p.doc.activeElement) && !p.help.dialog.open) data.preview.classList.add('rd-controls-hidden')
      }, CONTROLS_HIDE_MS)
    },
  }
}

interface PlayerActions {
  seek(seconds: number): void
  togglePlay(): void
  step(direction: number): void
  setVolume(volume: number): void
  toggleMute(): void
  toggleFullscreen(): void
  togglePip(): void
  toggleHelp(): void
  apply(action: ShortcutAction): void
}

function playerActions(p: Player, view: PlayerView): PlayerActions {
  const { media, vid, doc, help, layout } = p
  const preview = p.data.preview
  const actions: PlayerActions = {
    seek: seconds => {
      if (view.duration()) media.currentTime = clamp(seconds, 0, view.duration())
      view.wake()
    },
    togglePlay: () => {
      if (!media.paused) {
        media.pause()
        return
      }
      media.play()?.catch(() => view.say(MESSAGES.play))
    },
    step: direction => {
      media.pause()
      actions.seek(media.currentTime + direction / (p.frameRate.fps() ?? FALLBACK_FPS))
    },
    setVolume: n => {
      media.volume = clamp(n, 0, 1)
      if (media.volume > 0) media.muted = false
    },
    toggleMute: () => { media.muted = !media.muted },
    toggleFullscreen: () => {
      let request: Promise<void> | undefined
      if (doc.fullscreenElement) request = doc.exitFullscreen()
      else if (typeof preview.requestFullscreen === 'function') request = preview.requestFullscreen()
      else if (typeof vid.webkitEnterFullscreen === 'function') vid.webkitEnterFullscreen()
      request?.catch(() => view.say(MESSAGES.fullscreen))
    },
    togglePip: () => {
      const request = doc.pictureInPictureElement ? doc.exitPictureInPicture() : vid.requestPictureInPicture().then(() => undefined)
      request.catch(() => view.say(MESSAGES.pip))
    },
    toggleHelp: () => {
      if (help.dialog.open) {
        help.dialog.close()
        return
      }
      help.dialog.showModal()
      help.close.focus()
    },
    apply: action => {
      switch (action.type) {
        case 'play': return actions.togglePlay()
        case 'seekBy': return actions.seek(media.currentTime + action.seconds)
        case 'seekFraction': return actions.seek(view.duration() * action.fraction)
        case 'volumeBy': return actions.setVolume(media.volume + action.amount)
        case 'mute': return actions.toggleMute()
        case 'step': return actions.step(action.direction)
        case 'fullscreen': return actions.toggleFullscreen()
        case 'theater': return layout.setMode(layout.mode() === 'theater' ? 'fit' : 'theater')
        case 'toggleHelp': return actions.toggleHelp()
        case 'closeHelp': return help.dialog.close()
      }
    },
  }
  return actions
}

// bindControls wires the control bar, the help dialog, the seek bar and the
// keyboard shortcuts.
function bindControls(scope: Scope, p: Player, view: PlayerView, actions: PlayerActions): void {
  const { c, media, doc, help, layout } = p
  scope.listen(c.play, 'click', actions.togglePlay)
  scope.listen(c.mute, 'click', actions.toggleMute)
  scope.listen(c.volume, 'input', () => actions.setVolume(Number(c.volume.value)))
  scope.listen(c.speed, 'change', () => { media.playbackRate = Number(c.speed.value) })
  scope.listen(c.loop, 'click', () => {
    media.loop = !media.loop
    setPressed(c.loop, media.loop)
  })
  setPressed(c.loop, media.loop)
  if (c.previous) scope.listen(c.previous, 'click', () => actions.step(-1))
  if (c.next) scope.listen(c.next, 'click', () => actions.step(1))
  if (c.pip) {
    const pipButton = c.pip
    scope.listen(pipButton, 'click', actions.togglePip)
    scope.listen(media, 'enterpictureinpicture', () => setPressed(pipButton, true))
    scope.listen(media, 'leavepictureinpicture', () => setPressed(pipButton, false))
  }
  if (c.fullscreen) {
    const fullButton = c.fullscreen
    scope.listen(fullButton, 'click', actions.toggleFullscreen)
    scope.listen(doc, 'fullscreenchange', () => {
      const on = !!doc.fullscreenElement
      labelIconButton(fullButton, on ? 'Exit fullscreen' : 'Enter fullscreen', on ? 'exitFullscreen' : 'fullscreen', SHORTCUT_KEYS.fullscreen)
      setPressed(fullButton, on)
      layout.fit()
    })
  }
  scope.listen(help.close, 'click', () => help.dialog.close())
  scope.listen(help.open, 'click', actions.toggleHelp)

  scope.listen(c.seek, 'pointerdown', () => { p.scrubbing = true })
  scope.listen(c.seek, 'pointercancel', () => { p.scrubbing = false })
  scope.listen(p.env.win, 'pointerup', () => { p.scrubbing = false })
  scope.listen(c.seek, 'input', () => {
    actions.seek(Number(c.seek.value))
    view.update()
  })
  scope.listen(c.timeline, 'pointermove', (event: PointerEvent) => {
    if (view.duration()) renderSeekTip(c, event.clientX, view.duration())
  })
  scope.listen(c.timeline, 'pointerleave', () => { c.tooltip.hidden = true })

  scope.listen(doc, 'keydown', (event: KeyboardEvent) => {
    const target = event.target instanceof Element ? event.target : null
    const result = resolveShortcut(event, {
      video: p.video,
      helpOpen: help.dialog.open,
      panelOpen: p.env.panel?.isOpen() ?? false,
      inTextField: !!target?.closest(TEXT_FIELD_SELECTOR),
      onActivatable: !!target?.closest(ACTIVATABLE_SELECTOR),
    })
    if (result.kind === 'ignore') return
    event.preventDefault()
    if (result.kind === 'swallow') return
    actions.apply(result.action)
    if (result.action.type !== 'closeHelp') view.wake()
  })
}

// bindMedia follows the media element's own state.
function bindMedia(scope: Scope, p: Player, view: PlayerView, actions: PlayerActions): void {
  const { media } = p
  for (const type of ['pointermove', 'pointerdown', 'focusin', 'focusout']) scope.listen(p.data.preview, type, view.wake)
  scope.listen(media, 'play', () => {
    view.say('')
    view.update()
    view.wake()
  })
  for (const type of ['pause', 'ended']) {
    scope.listen(media, type, () => {
      view.update()
      view.wake()
    })
  }
  scope.listen(media, 'error', () => {
    view.say(MESSAGES.media)
    view.wake()
  })
  for (const type of ['timeupdate', 'volumechange', 'ratechange', 'seeked']) scope.listen(media, type, view.update)
  for (const type of ['loadedmetadata', 'durationchange', 'resize']) scope.listen(media, type, view.metadata)
  scope.listen(media, 'progress', view.progress)
  if (p.video) scope.listen(media, 'click', actions.togglePlay)
}

// attach puts the player on the page, then drops the native controls. The
// undo is registered first, so a failure part way through attaching removes
// whatever was attached and keeps the native controls.
function attach(scope: Scope, p: Player): void {
  const { data: { preview }, media, c, help, status, layout, doc } = p
  const stage = p.video ? element(doc, 'div', 'rd-stage') : null
  scope.add(() => {
    if (help.dialog.open) help.dialog.close()
    for (const node of [help.dialog, c.controls, help.open, status]) node.remove()
    if (stage?.contains(media)) stage.replaceWith(media)
    stage?.remove()
    layout.setStage(preview)
    preview.classList.remove('rd-player', 'rd-controls-hidden')
    p.data.info.textContent = ''
    media.controls = true
  })
  if (stage) {
    preview.insertBefore(stage, media)
    stage.appendChild(media)
    layout.setStage(stage)
  }
  preview.classList.add('rd-player')
  preview.append(help.dialog, c.controls)
  layout.tools.appendChild(help.open)
  preview.after(status)
  media.controls = false
  layout.setMode(layout.mode())
}

// A measured frame rate, and a start for a video that was already playing
// when the player mounted.
interface FrameRate {
  fps(): number | null
  start(): void
}

const noFrameRate: FrameRate = { fps: () => null, start: () => {} }

// trackFrameRate measures a constant frame rate from a bounded run of
// presented frames while the video plays (see state.ts), and calls measured
// once it has one.
function trackFrameRate(scope: Scope, vid: FrameCallbackVideo, measured: () => void): FrameRate {
  let sampler = initialSampler()
  let frameCallback = 0
  const cancel = () => {
    if (frameCallback) vid.cancelVideoFrameCallback?.(frameCallback)
    frameCallback = 0
  }
  const request = () => {
    if (!frameCallback && !samplerDone(sampler)) frameCallback = vid.requestVideoFrameCallback!(onFrame)
  }
  const onFrame = (_now: number, frame: FrameInfo) => {
    frameCallback = 0
    if (vid.paused || samplerDone(sampler)) return
    sampler = sampleFrame(sampler, frame)
    if (sampler.fps !== null) {
      measured()
      return
    }
    request()
  }
  scope.listen(vid, 'play', request)
  scope.listen(vid, 'pause', () => {
    cancel()
    sampler = resetRun(sampler)
  })
  scope.listen(vid, 'seeking', () => { sampler = resetRun(sampler) })
  scope.add(cancel)
  return { fps: () => sampler.fps, start: request }
}
