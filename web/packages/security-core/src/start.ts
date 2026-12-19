// startEncryptedViewer wires the encrypted viewer page: its address writer,
// the address bar following the frame, and the bootstrap. The entry calls it
// right after the guard is installed (boot.ts); the unit tests call it with
// fake pages, so they run exactly this wiring.
import { viewerAddress } from './address.ts'
import { followFrame, type FollowedFrame, type FollowHost, type IntervalTimers } from './follow.ts'
import type { Guard } from './guard.ts'
import type { KeyStore } from './key-store.ts'
import { failureMessage } from './messages.ts'
import { decodeEncryptedPage, type FrameAttributes } from './page.ts'
import { addressWriter, bootEncryptedViewer, type EncryptedSession, type ViewerWindow } from './viewer.ts'

export interface EncryptedViewerOptions {
  win: ViewerWindow & { readonly location: ViewerWindow['location'] & { readonly origin: string } }
  doc: FollowHost['doc']
  frame: FollowedFrame & FrameAttributes & { src: string }
  note: { textContent: string | null; hidden: HTMLElement['hidden'] }
  guard: Guard | null
  keys: KeyStore
  now: () => number
  timers: IntervalTimers
  onSession(session: EncryptedSession): void
}

export function startEncryptedViewer(o: EncryptedViewerOptions): Promise<void> {
  const page = decodeEncryptedPage(o.frame)
  const replace = addressWriter(o.win, o.guard)
  if (page) {
    followFrame(o.frame, {
      doc: o.doc,
      location: o.win.location,
      timers: o.timers,
      address: frame => viewerAddress(frame, o.win.location.origin, page.current),
      replace,
      immediate: false,
    })
  }
  return bootEncryptedViewer({
    win: o.win,
    page,
    frame: o.frame,
    guard: o.guard,
    replace,
    keys: o.keys,
    now: o.now,
    onSession: o.onSession,
    onFailure: failure => {
      o.note.textContent = failureMessage(failure.code)
      o.note.hidden = false
    },
  })
}
