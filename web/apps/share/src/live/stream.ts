// Live reload stream lifecycle (DESIGN.md "Live reload"). The page carries
// the live row only while the owner's watch holds a lease. The stream is
// opened once; every error closes it for good, so EventSource never retries
// on its own and spends the network's miss budget. Only an explicit end
// with reconnect (server shutdown) permits one delayed reconnect.
import { Scope, Timeout, type Dispose, type Timers } from '@redrop/render-workers/lifecycle'
import { LIMITS } from '@redrop/design/contract'
import { PATHS } from '@redrop/render-workers/routes'
import { decodeEndEvent, decodeVersionEvent, type LiveVersion } from '../transport/live.ts'

// The delay before one reconnect after the server ends the stream: the same
// delay it announces as the stream's retry.
export const RECONNECT_MS = LIMITS.liveRetryMs

// The EventSource surface this module uses, so tests can pass a fake.
export interface LiveSource {
  addEventListener(type: string, fn: (event: MessageEvent) => void): void
  close(): void
}

export type LiveSourceFactory = new (url: string) => LiveSource

export interface LiveOptions {
  row: Pick<HTMLElement, 'hidden'> // "Live: this page reloads…", shown while connected
  version: number // the version the page shows
  EventSource: LiveSourceFactory
  timers: Timers
  onVersion(version: LiveVersion): void // a new current version
}

export function connectLive({ row, version, EventSource, timers, onVersion }: LiveOptions): Dispose {
  const scope = new Scope()
  const reconnect = new Timeout(timers, scope)
  let shown = version
  // current is the one stream whose events count. Events still queued on a
  // closed stream compare unequal and are dropped.
  let current: LiveSource | null = null

  const closed = (stream: LiveSource) => {
    stream.close()
    if (current !== stream) return
    current = null
    row.hidden = true
  }

  const connect = () => {
    const stream = new EventSource(PATHS.live)
    current = stream
    stream.addEventListener('open', () => {
      if (current === stream) row.hidden = false
    })
    stream.addEventListener('end', event => {
      if (current !== stream) return
      closed(stream)
      if (decodeEndEvent(event.data).reconnect) reconnect.start(connect, RECONNECT_MS)
    })
    stream.addEventListener('error', () => closed(stream))
    stream.addEventListener('version', event => {
      if (current !== stream) return
      const next = decodeVersionEvent(event.data)
      if (!next || next.version === shown) return
      shown = next.version
      onVersion(next)
    })
  }

  connect()
  scope.add(() => {
    if (current) closed(current)
  })
  return scope.dispose
}
