// The encrypted viewer's address bar follows its frame (DESIGN.md "Viewer
// frame", "Viewing"). The frame's location is read after every load and every
// same-document URL change inside it; the artifact is only read, never
// written or patched, and the listeners are the ones the plaintext viewer
// adds to the frame's window. Every address update goes through replace,
// which on the encrypted viewer is the navigation guard's.
import { viewerAddress, type PageLocation } from './address.ts'

// Without the Navigation API pushState and replaceState fire no event, so
// the frame's address is polled while the viewer page is visible. (The
// encrypted viewer opens nothing without the Navigation API; the fallback
// covers a frame document that lacks it.)
export const POLL_MS = 250

export interface EventSink {
  addEventListener(type: string, fn: () => void): void
  removeEventListener(type: string, fn: () => void): void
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
  current: number // the artifact's current version
  replace(url: string): void
  setInterval(fn: () => void, ms: number): number
  clearInterval(id: number): void
}

export function followFrame(frame: FollowedFrame, host: FollowHost): () => void {
  let unfollow: (() => void) | null = null
  const stop = () => {
    if (unfollow) unfollow()
    unfollow = null
  }

  const sync = () => {
    try {
      const next = viewerAddress(frame.contentWindow!.location, host.location.origin, host.current)
      const here = host.location.pathname + host.location.search + host.location.hash
      if (next !== null && next !== here) host.replace(next)
    } catch {
      // The frame navigated to another origin: leave the address bar alone.
    }
  }

  // watch follows one frame document's same-document URL changes. Each
  // document has a new window, so it runs again after every load.
  const watch = (win: FollowedWindow): (() => void) => {
    const nav = win.navigation
    if (nav && typeof nav.addEventListener === 'function') {
      nav.addEventListener('currententrychange', sync)
      return () => {
        try {
          nav.removeEventListener!('currententrychange', sync)
        } catch {
          // The document is gone.
        }
      }
    }
    win.addEventListener('hashchange', sync)
    win.addEventListener('popstate', sync)
    let last = win.location.href
    const poll = host.setInterval(() => {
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
      host.clearInterval(poll)
      try {
        win.removeEventListener('hashchange', sync)
        win.removeEventListener('popstate', sync)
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
  return () => {
    stop()
    frame.removeEventListener('load', follow)
    host.doc.removeEventListener('visibilitychange', visibility)
  }
}
