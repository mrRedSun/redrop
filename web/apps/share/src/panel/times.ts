// Panel times: the server renders UTC times; these add local absolute times,
// relative times, and a live expiry countdown while the panel is open.
import { Scope, type Dispose, type Timers } from '@redrop/render-workers/lifecycle'
import { decodeTime } from '../page-data.ts'
import type { PanelToggle } from './popover.ts'

type Unit = 'second' | 'minute' | 'hour' | 'day'

// Each unit covers distances below its limit, in seconds.
const UNITS: ReadonlyArray<{ below: number; unit: Unit; seconds: number }> = [
  { below: 60, unit: 'second', seconds: 1 },
  { below: 3600, unit: 'minute', seconds: 60 },
  { below: 86400, unit: 'hour', seconds: 3600 },
  { below: Infinity, unit: 'day', seconds: 86400 },
]

export const COUNTDOWN_MS = 1000

// relativeTime describes at relative to now ("in 3 hours", "yesterday").
// Without Intl.RelativeTimeFormat it falls back to a local date.
export function relativeTime(at: Date, now: number, format: Intl.RelativeTimeFormat | null): string {
  const seconds = (at.getTime() - now) / 1000
  const distance = Math.abs(seconds)
  const { unit, seconds: size } = UNITS.find(u => distance < u.below)!
  return format ? format.format(Math.round(seconds / size), unit) : at.toLocaleString()
}

export function expiryText(at: Date, now: number, format: Intl.RelativeTimeFormat | null): string {
  const prefix = at.getTime() > now ? 'Expires ' : 'Expired '
  return prefix + relativeTime(at, now, format)
}

export function absoluteTime(at: Date): string {
  return at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

export function relativeFormat(): Intl.RelativeTimeFormat | null {
  return typeof Intl.RelativeTimeFormat === 'function' ? new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }) : null
}

// Each helper rewrites only elements whose time decodes; anything else keeps
// the server's text.
function eachTime(root: ParentNode, attribute: string, write: (element: Element, at: Date) => void): void {
  for (const element of root.querySelectorAll(`[${attribute}]`)) {
    const at = decodeTime(element.getAttribute(attribute))
    if (at) write(element, at)
  }
}

function renderAbsoluteTimes(root: ParentNode): void {
  eachTime(root, 'data-abs', (element, at) => { element.textContent = absoluteTime(at) })
}

export function renderRelativeTimes(root: ParentNode, now: number, format: Intl.RelativeTimeFormat | null): void {
  eachTime(root, 'data-rel', (element, at) => { element.textContent = relativeTime(at, now, format) })
  eachTime(root, 'data-expires', (element, at) => { element.textContent = expiryText(at, now, format) })
}

export interface TimesOptions {
  root: ParentNode
  panel: PanelToggle | null
  timers: Timers
  now: () => number
  format: Intl.RelativeTimeFormat | null
}

// mountTimes renders times once, then ticks every second while the panel is
// open. A closed panel runs no timer.
export function mountTimes({ root, panel, timers, now, format }: TimesOptions): Dispose {
  const scope = new Scope()
  const tick = () => renderRelativeTimes(root, now(), format)
  renderAbsoluteTimes(root)
  tick()
  let interval = 0
  const stop = () => {
    if (interval) timers.clearInterval(interval)
    interval = 0
  }
  scope.add(stop)
  if (panel) {
    scope.add(panel.onToggle(open => {
      stop()
      if (!open) return
      tick()
      interval = timers.setInterval(tick, COUNTDOWN_MS)
    }))
  }
  return scope.dispose
}
