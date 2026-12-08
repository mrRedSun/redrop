// Version URL mapping between the artifact frame and the address bar.
// Version N's files are served at /__redrop/v/N/<path>; the address bar shows
// them as <path>?redrop-version=N.

export const RESERVED_PREFIX = '/__redrop/'
const VERSION_PATH = /^\/__redrop\/v\/([1-9][0-9]*)(\/.*)$/

// The parts of a Location these functions read.
export interface FrameLocation {
  origin: string
  pathname: string
  search: string
  hash: string
}

// frameVersion is the version a framed path shows, or null for the current
// version's paths (and redrop's own pages).
export function frameVersion(pathname: string): number | null {
  const match = VERSION_PATH.exec(pathname)
  if (!match) return null
  const version = Number(match[1])
  return Number.isSafeInteger(version) ? version : null
}

// addressFor maps the frame's location to the address bar. It returns null
// for another origin, for redrop's own pages, and for a location without a
// path (the frame's initial about:blank).
export function addressFor(loc: FrameLocation, origin: string): string | null {
  if (loc.origin !== origin || !loc.pathname.startsWith('/')) return null
  const match = VERSION_PATH.exec(loc.pathname)
  if (match) {
    const query = new URLSearchParams(loc.search)
    query.set('redrop-version', match[1]!)
    return match[2]! + '?' + query.toString() + loc.hash
  }
  if (loc.pathname.startsWith(RESERVED_PREFIX)) return null
  return loc.pathname + loc.search + loc.hash
}

// currentAddress is the address bar's own path, query and fragment.
export function currentAddress(loc: Pick<FrameLocation, 'pathname' | 'search' | 'hash'>): string {
  return loc.pathname + loc.search + loc.hash
}
