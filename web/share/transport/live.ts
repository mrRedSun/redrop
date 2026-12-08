// Live reload stream contract (DESIGN.md "Live reload"): the reserved
// endpoint and runtime codecs for its two event types. Event data is decoded
// with a size bound before parsing; anything malformed is ignored.
import { decodeTime } from '../page-data.ts'

export const LIVE_PATH = '/__redrop/live'

// A version event is a few short fields; anything larger is not one.
const MAX_EVENT_DATA = 1024
// Go renders sizes like "1.5 MB".
const MAX_SIZE_TEXT = 32

// LiveVersion is the current version's facts the info panel shows.
export interface LiveVersion {
  version: number
  published: string // RFC 3339 UTC
  size: string
  files: number
}

function parse(data: unknown): unknown {
  if (typeof data !== 'string' || data.length > MAX_EVENT_DATA) return undefined
  try {
    return JSON.parse(data)
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function decodeVersionEvent(data: unknown): LiveVersion | null {
  const v = parse(data)
  if (!isRecord(v)) return null
  const { version, published, size, files } = v
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) return null
  if (typeof published !== 'string' || decodeTime(published) === null) return null
  if (typeof size !== 'string' || size.length > MAX_SIZE_TEXT) return null
  if (typeof files !== 'number' || !Number.isSafeInteger(files) || files < 0) return null
  return { version, published, size, files }
}

// decodeEndEvent reports whether an end event permits one delayed
// reconnect: only an explicit {"reconnect": true} (server shutdown) does.
export function decodeEndEvent(data: unknown): { reconnect: boolean } {
  const end = parse(data)
  return { reconnect: isRecord(end) && end.reconnect === true }
}
