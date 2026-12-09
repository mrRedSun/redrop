// Lifecycle helpers shared by every share enhancement. Each module mounts on
// one redrop-owned DOM subtree and returns a Dispose that undoes everything it
// started: listeners, timers, observers and in-flight requests.

import type { IntervalTimers } from './security-core/follow.ts'

export type Dispose = () => void

// Timers is the clock a module schedules with. Entries pass browserTimers;
// tests pass a fake that advances only when told to. Its interval half is
// the one security-core's frame following runs on.
export interface Timers extends IntervalTimers {
  setTimeout(fn: () => void, ms: number): number
  clearTimeout(id: number): void
}

export const browserTimers: Timers = {
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: id => window.clearTimeout(id),
  setInterval: (fn, ms) => window.setInterval(fn, ms),
  clearInterval: id => window.clearInterval(id),
}

// BrowserWindow is a window with its constructors (ResizeObserver and the
// like), which modules feature-detect.
export type BrowserWindow = Window & typeof globalThis

// Listenable is the part of EventTarget the modules use, so tests can pass
// small fakes for windows, documents and event sources.
export interface Listenable {
  addEventListener(type: string, fn: (event: Event) => void, options?: boolean | AddEventListenerOptions): void
  removeEventListener(type: string, fn: (event: Event) => void, options?: boolean | EventListenerOptions): void
}

// Scope collects the cleanup of one mounted module. dispose runs every
// cleanup once, newest first, and later additions run immediately.
export class Scope {
  #cleanups: Dispose[] = []
  #disposed = false

  get disposed(): boolean {
    return this.#disposed
  }

  add(cleanup: Dispose): void {
    if (this.#disposed) {
      cleanup()
      return
    }
    this.#cleanups.push(cleanup)
  }

  // listen adds fn and removes it on dispose. E names the event type the
  // caller expects for this type of event; the DOM does not check it.
  listen<E extends Event = Event>(target: Listenable, type: string, fn: (event: E) => void, options?: boolean | AddEventListenerOptions): void {
    const handler = fn as (event: Event) => void
    target.addEventListener(type, handler, options)
    this.add(() => target.removeEventListener(type, handler, options))
  }

  dispose: Dispose = () => {
    if (this.#disposed) return
    this.#disposed = true
    for (const cleanup of this.#cleanups.reverse()) cleanup()
    this.#cleanups = []
  }
}

// mount runs build with a new scope and returns the scope's Dispose. If build
// throws, everything it already set up is undone before the error escapes,
// so a failed enhancement leaves the server-rendered page as it was.
export function mount(build: (scope: Scope) => void): Dispose {
  const scope = new Scope()
  try {
    build(scope)
  } catch (error) {
    scope.dispose()
    throw error
  }
  return scope.dispose
}

// Timeout is one restartable timer owned by a scope.
export class Timeout {
  #id = 0
  readonly #timers: Timers

  constructor(timers: Timers, scope: Scope) {
    this.#timers = timers
    scope.add(() => this.clear())
  }

  get pending(): boolean {
    return this.#id !== 0
  }

  start(fn: () => void, ms: number): void {
    this.clear()
    this.#id = this.#timers.setTimeout(() => {
      this.#id = 0
      fn()
    }, ms)
  }

  clear(): void {
    if (this.#id !== 0) this.#timers.clearTimeout(this.#id)
    this.#id = 0
  }
}
