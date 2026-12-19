// A viewer's address bar follows its artifact frame (DESIGN.md "Viewer
// frame", "Viewing"). This is the one implementation, for the encrypted
// viewer and, through frame/follow.ts, the plaintext one; each passes its
// own mapping from the frame's location to its address. The frame's location
// is read after every load and every same-document URL change inside it (a
// fragment, history.pushState or replaceState, Back/Forward). The artifact
// is only read: nothing in its document or window is written or patched, and
// these are the only listeners added to its window. Every address update
// goes through host.replace (on the encrypted viewer, the navigation guard's;
// never pushState: the frame owns the history entries).
import { addressOf, type PageLocation } from './address.ts'

// Without the Navigation API pushState and replaceState fire no event, so
// the frame's address is polled while the viewer page is visible. (The
// encrypted viewer opens nothing without the Navigation API; the fallback
// covers a frame document that lacks it.)
export const POLL_MS = 250

export interface EventSink {
  addEventListener(type: string, fn: () => void): void
  removeEventListener(type: string, fn: () => void): void
}

// The interval clock the poll runs on. The share UI's Timers satisfy it.
export interface IntervalTimers {
  setInterval(fn: () => void, ms: number): number
  clearInterval(id: number): void
}

// The frame's window as this module reads it. Every access may throw once
// the frame shows another origin.
export interface FollowedWindow extends EventSink {
  readonly location: PageLocation & { readonly href: string }
  readonly navigation?: Partial<EventSink>
}

export interface FollowedFrame extends EventSink {
  readonly contentWindow: FollowedWindow | null
}

export interface FollowHost {
  doc: EventSink & { readonly visibilityState: string }
  location: PageLocation
  timers: IntervalTimers
  // address maps the frame's location to this page's address, or null to
  // leave the address bar alone.
  address(frame: PageLocation): string | null
  replace(url: string): void
  // immediate also follows the document already in the frame, whose load
  // event may have passed before this ran; else following starts at the
  // next load.
  immediate: boolean
}

export function followFrame(frame: FollowedFrame, host: FollowHost): () => void {
  let unfollow: (() => void) | null = null
  const stop = () => {
    if (unfollow) unfollow()
    unfollow = null
  }

  const sync = () => {
    try {
      const next = host.address(frame.contentWindow!.location)
      if (next !== null && next !== addressOf(host.location)) host.replace(next)
    } catch {
      // The frame navigated to another origin: leave the address bar alone.
    }
  }

  // poll follows a document without the Navigation API.
  const poll = (win: FollowedWindow): (() => void) => {
    win.addEventListener('hashchange', sync)
    win.addEventListener('popstate', sync)
    let last = win.location.href
    const id = host.timers.setInterval(() => {
      try {
        const href = frame.contentWindow!.location.href
        if (href === last) return
        last = href
        sync()
      } catch {
        // Another origin, until the next load.
      }
    }, POLL_MS)
    return () => {
      host.timers.clearInterval(id)
      // After a load, win already points at the new document (the old
      // window and its listeners are gone); this matters when hidden.
      try {
        win.removeEventListener('hashchange', sync)
        win.removeEventListener('popstate', sync)
      } catch {
        // The document is gone.
      }
    }
  }

  // watch follows one frame document's same-document URL changes. Each
  // document has a new window, so it runs again after every load.
  const watch = (win: FollowedWindow): (() => void) => {
    const nav = win.navigation
    if (!nav || typeof nav.addEventListener !== 'function') return poll(win)
    nav.addEventListener('currententrychange', sync)
    return () => {
      try {
        nav.removeEventListener!('currententrychange', sync)
      } catch {
        // The document is gone.
      }
    }
  }

  const follow = () => {
    stop()
    sync()
    if (host.doc.visibilityState !== 'visible') return
    try {
      unfollow = watch(frame.contentWindow!)
    } catch {
      // Another origin: nothing to follow until the next load.
    }
  }
  const visibility = () => {
    if (host.doc.visibilityState === 'visible') follow()
    else stop()
  }

  frame.addEventListener('load', follow)
  host.doc.addEventListener('visibilitychange', visibility)
  if (host.immediate) follow()
  return () => {
    stop()
    frame.removeEventListener('load', follow)
    host.doc.removeEventListener('visibilitychange', visibility)
  }
}
