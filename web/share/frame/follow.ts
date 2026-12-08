// The address bar follows the same-origin artifact frame (DESIGN.md "Viewer
// frame"). The frame's location is read after every load and every
// same-document URL change inside it (a fragment, history.pushState or
// replaceState, Back/Forward). The artifact is only read: nothing in its
// document or window is written or patched. The listeners below are the
// ones the legacy viewer has always added to the frame's window; this module
// adds no others. The viewer page changes its own address with replaceState,
// never pushState: the frame owns the history entries.
import { Scope, type Dispose, type Listenable, type Timers } from '../lifecycle.ts'
import { addressFor, currentAddress, type FrameLocation } from './address.ts'

// Without the Navigation API, pushState and replaceState fire no event, so
// the frame's address is polled, only while the viewer page is visible.
export const POLL_MS = 250

// The frame's window, as far as this module reads it. Every access may throw
// once the frame shows another origin.
export interface FrameWindow extends Listenable {
  readonly location: FrameLocation & { readonly href: string }
  readonly navigation?: Listenable
}

export interface FollowedFrame extends Listenable {
  readonly contentWindow: FrameWindow | null
  src: string
  getAttribute(name: string): string | null
}

// The viewer page around the frame.
export interface FrameHost {
  doc: Listenable & { readonly visibilityState: DocumentVisibilityState }
  location: FrameLocation
  history: { readonly state: unknown; replaceState(state: unknown, unused: string, url: string): void }
  timers: Timers
}

export function followFrame(frame: FollowedFrame, host: FrameHost): Dispose {
  const scope = new Scope()
  let unfollow: Dispose | null = null
  const stop = () => {
    unfollow?.()
    unfollow = null
  }
  scope.add(stop)

  const sync = () => {
    try {
      const next = addressFor(frame.contentWindow!.location, host.location.origin)
      if (next !== null && next !== currentAddress(host.location)) {
        host.history.replaceState(host.history.state, '', next)
      }
    } catch {
      // The frame navigated to another origin: leave the address bar alone.
    }
  }

  // watch follows one frame document's same-document URL changes. Each
  // document has a new window, so it runs again after every load.
  const watch = (win: FrameWindow): Dispose => {
    const navigation = win.navigation
    if (navigation && typeof navigation.addEventListener === 'function') {
      navigation.addEventListener('currententrychange', sync)
      return () => {
        try {
          navigation.removeEventListener('currententrychange', sync)
        } catch {
          // The document is gone.
        }
      }
    }
    win.addEventListener('hashchange', sync)
    win.addEventListener('popstate', sync)
    let last = win.location.href
    const poll = host.timers.setInterval(() => {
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
      host.timers.clearInterval(poll)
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

  scope.listen(frame, 'load', follow)
  scope.listen(host.doc, 'visibilitychange', () => {
    if (host.doc.visibilityState === 'visible') follow()
    else stop()
  })
  // The server never sees the fragment: hand it to the frame. Read it first:
  // following a document that already loaded replaces the address bar with
  // the frame's address, which has no fragment yet.
  const fragment = host.location.hash
  // The module may run after the frame's first document has loaded, whose
  // load event it then missed: follow whatever document is there now. The
  // initial about:blank maps to no address, and its window is replaced, with
  // a load event, when the artifact arrives.
  follow()
  if (fragment) frame.src = frame.getAttribute('src') + fragment
  return scope.dispose
}
