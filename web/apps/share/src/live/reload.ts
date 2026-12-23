// Coalesced frame reload for live mode. On a new current version the frame's
// own page is reloaded: the same path, query and fragment, and no history
// entry. Nothing is written to the artifact's document; its scroll position
// is read before the reload and, if the browser left the page at the top,
// restored after it. Versions that arrive during a reload coalesce into one
// trailing reload.
import { RESERVED_PREFIX } from '@redrop/render-workers/routes'
import { Scope, Timeout, type Dispose, type Listenable, type Timers } from '@redrop/render-workers/lifecycle'

// A cancelled beforeunload prompt produces no load event. The attempt is
// forgotten after this long so a later version can reload, without retrying.
export const RELOAD_TIMEOUT_MS = 30_000

export interface ReloadedWindow {
  readonly location: { readonly origin: string; readonly pathname: string; reload(): void }
  readonly scrollX: number
  readonly scrollY: number
  scrollTo(x: number, y: number): void
}

export interface ReloadedFrame extends Listenable {
  readonly contentWindow: ReloadedWindow | null
}

export interface FrameReloader {
  reload(): void
  dispose: Dispose
}

export function frameReloader(frame: ReloadedFrame, origin: string, timers: Timers): FrameReloader {
  const scope = new Scope()
  const deadline = new Timeout(timers, scope)
  let pending = false // a reload was started and has not loaded
  let again = false // a version arrived during it
  let saved: { x: number; y: number } | null = null

  const forget = () => {
    deadline.clear()
    pending = false
    again = false
    saved = null
  }

  const reload = () => {
    if (scope.disposed) return
    if (pending) {
      again = true
      return
    }
    try {
      const win = frame.contentWindow!
      const loc = win.location
      // Another origin's page, or redrop's own (an older version's
      // files), is left alone.
      if (loc.origin !== origin || loc.pathname.startsWith(RESERVED_PREFIX)) return
      saved = { x: win.scrollX, y: win.scrollY }
      pending = true
      deadline.start(forget, RELOAD_TIMEOUT_MS)
      loc.reload()
    } catch {
      forget()
    }
  }

  scope.listen(frame, 'load', () => {
    deadline.clear()
    if (!pending) return
    pending = false
    const at = saved
    saved = null
    try {
      const win = frame.contentWindow!
      if (at && (at.x || at.y) && !win.scrollX && !win.scrollY) win.scrollTo(at.x, at.y)
    } catch {
      // Another origin by now.
    }
    // A version that arrived during the reload may not be in it.
    if (again) {
      again = false
      reload()
    }
  })
  return { reload, dispose: scope.dispose }
}
