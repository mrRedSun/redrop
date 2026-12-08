// Live reload on the plaintext viewer page: the stream, the coalesced frame
// reload, and the panel following the new version.
import { Scope, type Dispose, type Timers } from '../lifecycle.ts'
import type { LivePageData } from '../page-data.ts'
import { relativeFormat, renderRelativeTimes } from '../panel/times.ts'
import { showVersion } from '../panel/version.ts'
import { frameReloader, type ReloadedFrame } from './reload.ts'
import { connectLive, type LiveSourceFactory } from './stream.ts'

export interface LiveEnv {
  EventSource: LiveSourceFactory
  timers: Timers
  origin: string // the viewer page's origin
  now: () => number
}

export function mountLive(doc: Document, frame: ReloadedFrame, live: LivePageData, env: LiveEnv): Dispose {
  const scope = new Scope()
  const reloader = frameReloader(frame, env.origin, env.timers)
  scope.add(reloader.dispose)
  scope.add(connectLive({
    row: live.row,
    version: live.version,
    EventSource: env.EventSource,
    timers: env.timers,
    onVersion(version) {
      showVersion(doc, version)
      renderRelativeTimes(doc, env.now(), relativeFormat())
      reloader.reload()
    },
  }))
  return scope.dispose
}
