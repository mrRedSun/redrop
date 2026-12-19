// Entry for the plaintext viewer page (viewer.html without data-e2e): the
// info panel, address-bar following, feedback and live reload. Encrypted
// viewer pages load the encrypted entry instead and never this.
// The page lives as long as its features, so their disposers are not kept.
import '../styles/pages/viewer.css'
import { followFrame, type FollowedFrame } from '../frame/follow.ts'
import { browserTimers } from '@redrop/render-workers/lifecycle'
import { mountLive } from '../live/index.ts'
import type { ReloadedFrame } from '../live/reload.ts'
import { decodeLive, decodePlainFrame } from '../page-data.ts'
import { browserPanelEnv, mountPanelFeatures } from '../panel/index.ts'

const frame = decodePlainFrame(document)
const panel = mountPanelFeatures(document, frame, browserPanelEnv())
if (frame) {
  // Each module types the frame's window by what it may read; all of them
  // only read the same-origin artifact window (and reload it, for live).
  const artifactFrame = frame as unknown as FollowedFrame & ReloadedFrame
  followFrame(artifactFrame, { doc: document, location: window.location, history: window.history, timers: browserTimers })
  const live = decodeLive(document)
  if (live && typeof window.EventSource === 'function') {
    mountLive(artifactFrame, live, {
      EventSource: window.EventSource,
      timers: browserTimers,
      origin: window.location.origin,
      onVersion: panel.showVersion,
    })
  }
}
