// DOM creation for the player's controls. Every control is a real button,
// range input or select with a text label; icons are decorative SVG built
// from the shared icon data. Nothing here listens or reads media state.
import { ICONS, ICON_ATTRIBUTES, type IconName } from '../../shared/ui/icons.ts'
import { SHORTCUT_HELP, VIDEO_SHORTCUT_HELP } from './shortcuts.ts'
import { SPEEDS } from './state.ts'

const SVG = 'http://www.w3.org/2000/svg'

export function element<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag)
  if (className) e.className = className
  if (text) e.textContent = text
  return e
}

export function textButton(doc: Document, label: string, text: string): HTMLButtonElement {
  const b = element(doc, 'button', '', text)
  b.type = 'button'
  b.setAttribute('aria-label', label)
  b.title = label
  return b
}

export function setPressed(target: Element, value: boolean): void {
  target.setAttribute('aria-pressed', String(value))
}

function icon(doc: Document, name: IconName): SVGSVGElement {
  const svg = doc.createElementNS(SVG, 'svg')
  for (const [key, value] of Object.entries(ICON_ATTRIBUTES)) svg.setAttribute(key, value)
  for (const path of ICONS[name]) {
    const p = doc.createElementNS(SVG, 'path')
    p.setAttribute('d', path.d)
    if (path.fill) {
      p.setAttribute('fill', 'currentColor')
      p.setAttribute('stroke', 'none')
    }
    svg.appendChild(p)
  }
  return svg
}

// labelIconButton sets a button's accessible name, tooltip and icon. The
// icon is rebuilt only when it changes.
export function labelIconButton(b: HTMLButtonElement, name: string, iconName: IconName, shortcut = ''): void {
  b.setAttribute('aria-label', name)
  b.title = shortcut ? `${name} (${shortcut})` : name
  if (b.getAttribute('data-icon') === iconName) return
  b.replaceChildren(icon(b.ownerDocument, iconName))
  b.setAttribute('data-icon', iconName)
}

export function iconButton(doc: Document, name: string, iconName: IconName, shortcut = ''): HTMLButtonElement {
  const b = textButton(doc, name, '')
  b.className = 'rd-icon-button'
  labelIconButton(b, name, iconName, shortcut)
  return b
}

function range(doc: Document, className: string, label: string, min: string, max: string, step: string, value: string): HTMLInputElement {
  const input = element(doc, 'input', className)
  input.type = 'range'
  input.min = min
  input.max = max
  input.step = step
  input.value = value
  input.setAttribute('aria-label', label)
  return input
}

// PlayerControls is the complete control bar, built before anything is
// attached, so the native controls stay until it all exists.
export interface PlayerControls {
  controls: HTMLDivElement
  timeline: HTMLDivElement
  buffered: HTMLDivElement
  seek: HTMLInputElement
  tooltip: HTMLOutputElement
  play: HTMLButtonElement
  clock: HTMLSpanElement
  mute: HTMLButtonElement
  volume: HTMLInputElement
  speed: HTMLSelectElement
  loop: HTMLButtonElement
  previous: HTMLButtonElement | null // video only
  next: HTMLButtonElement | null
  pip: HTMLButtonElement | null // video, where picture in picture is available
  fullscreen: HTMLButtonElement | null // video, where fullscreen is available
}

export interface ControlOptions {
  video: boolean
  volume: number
  pip: boolean
  fullscreen: boolean
}

export function buildControls(doc: Document, options: ControlOptions): PlayerControls {
  const controls = element(doc, 'div', 'rd-controls')
  controls.setAttribute('role', 'group')
  controls.setAttribute('aria-label', 'Playback controls')

  const timeline = element(doc, 'div', 'rd-timeline')
  const buffered = element(doc, 'div', 'rd-buffered')
  const seek = range(doc, 'rd-seek', 'Seek', '0', '100', '0.01', '0')
  const tooltip = element(doc, 'output', 'rd-seek-tip')
  tooltip.hidden = true
  timeline.append(buffered, seek, tooltip)

  const transport = element(doc, 'div', 'rd-transport')
  const play = iconButton(doc, 'Play', 'play', 'Space / K')
  const clock = element(doc, 'span', 'rd-clock', '0:00 / 0:00')
  const mute = iconButton(doc, 'Mute', 'sound', 'M')
  const volume = range(doc, 'rd-volume', 'Volume', '0', '1', '0.05', String(options.volume))
  transport.append(play, clock, mute, volume)

  const extra = element(doc, 'div', 'rd-extra')
  const speed = element(doc, 'select', 'rd-speed')
  speed.setAttribute('aria-label', 'Playback speed')
  speed.title = 'Playback speed'
  for (const rate of SPEEDS) {
    const option = element(doc, 'option', '', `${rate}×`)
    option.value = String(rate)
    option.selected = rate === 1
    speed.appendChild(option)
  }
  const loop = iconButton(doc, 'Loop', 'loop')
  extra.append(speed, loop)
  let previous = null, next = null, pip = null, fullscreen = null
  if (options.video) {
    previous = iconButton(doc, 'Previous frame', 'previous', ',')
    next = iconButton(doc, 'Next frame', 'next', '.')
    extra.append(previous, next)
    if (options.pip) {
      pip = iconButton(doc, 'Picture in picture', 'pip')
      setPressed(pip, false)
      extra.append(pip)
    }
    if (options.fullscreen) {
      fullscreen = iconButton(doc, 'Enter fullscreen', 'fullscreen', 'F')
      extra.append(fullscreen)
    }
  }
  controls.append(timeline, transport, extra)
  return { controls, timeline, buffered, seek, tooltip, play, clock, mute, volume, speed, loop, previous, next, pip, fullscreen }
}

// buildHelp is the keyboard shortcut dialog and the toolbar button that
// opens it.
export function buildHelp(doc: Document, video: boolean): { dialog: HTMLDialogElement; close: HTMLButtonElement; open: HTMLButtonElement } {
  const dialog = element(doc, 'dialog', 'rd-shortcuts')
  dialog.setAttribute('aria-labelledby', 'rd-shortcuts-title')
  const title = element(doc, 'h2', '', 'Keyboard shortcuts')
  title.id = 'rd-shortcuts-title'
  const lines = video ? [...SHORTCUT_HELP, ...VIDEO_SHORTCUT_HELP] : SHORTCUT_HELP
  const text = element(doc, 'p', '', lines.join('\n'))
  const close = textButton(doc, 'Close shortcuts', 'Close')
  dialog.append(title, text, close)
  const open = iconButton(doc, 'Keyboard shortcuts', 'help', '?')
  open.classList.add('rd-help-button')
  return { dialog, close, open }
}

export function buildStatus(doc: Document): HTMLDivElement {
  const status = element(doc, 'div', 'rd-media-status')
  status.setAttribute('role', 'status')
  return status
}
