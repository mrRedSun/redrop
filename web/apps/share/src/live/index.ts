// Live reload on the plaintext viewer page: the stream and the coalesced
// frame reload. The entry passes onVersion, which makes the panel follow.
import { Scope, type Dispose, type Timers } from '@redrop/render-workers/lifecycle'
import type { LivePageData } from '../page-data.ts'
import type { LiveVersion } from '../transport/live.ts'
import { frameReloader, type ReloadedFrame } from './reload.ts'
import { connectLive, type LiveSourceFactory } from './stream.ts'

export interface LiveEnv {
  EventSource: LiveSourceFactory
  timers: Timers
  origin: string // the viewer page's origin
  // onVersion is told of each new current version, before the frame reloads.
  onVersion(version: LiveVersion): void
}

export function mountLive(frame: ReloadedFrame, live: LivePageData, env: LiveEnv): Dispose {
  const scope = new Scope()
  const reloader = frameReloader(frame, env.origin, env.timers)
  scope.add(reloader.dispose)
  scope.add(connectLive({
    row: live.row,
    version: live.version,
    EventSource: env.EventSource,
    timers: env.timers,
    onVersion(version) {
      env.onVersion(version)
      reloader.reload()
    },
  }))
  return scope.dispose
}
