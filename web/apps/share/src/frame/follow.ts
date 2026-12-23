// The plaintext viewer's address bar follows its same-origin artifact frame
// (DESIGN.md "Viewer frame"). security-core/follow.ts is the implementation;
// this adds the plaintext mapping (addressFor), writes the address with
// replaceState, and hands the address bar's fragment, which the server never
// sees, to the frame.
import { followFrame as follow, type FollowedFrame as CoreFrame, type EventSink } from '@redrop/security-core/follow'
import type { Dispose, Timers } from '@redrop/render-workers/lifecycle'
import { addressFor, type PageLocation } from './address.ts'

export { POLL_MS } from '@redrop/security-core/follow'

export interface FollowedFrame extends CoreFrame {
  src: string
  getAttribute(name: string): string | null
}

// The viewer page around the frame.
export interface FrameHost {
  doc: EventSink & { readonly visibilityState: DocumentVisibilityState }
  location: PageLocation
  history: { readonly state: unknown; replaceState(state: unknown, unused: string, url: string): void }
  timers: Timers
}

export function followFrame(frame: FollowedFrame, host: FrameHost): Dispose {
  // Read the fragment first: following a document that already loaded
  // replaces the address bar with the frame's address, which has none yet.
  const fragment = host.location.hash
  // The module may run after the frame's first document has loaded, whose
  // load event it then missed, so it follows the document there now. The
  // initial about:blank maps to no address, and its window is replaced, with
  // a load event, when the artifact arrives.
  const dispose = follow(frame, {
    doc: host.doc,
    location: host.location,
    timers: host.timers,
    address: loc => addressFor(loc, host.location.origin),
    replace: url => host.history.replaceState(host.history.state, '', url),
    immediate: true,
  })
  if (fragment) frame.src = frame.getAttribute('src') + fragment
  return dispose
}
