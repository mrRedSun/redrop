// The encrypted viewer's address (DESIGN.md "Viewing", "Address bar, paths
// kept private"). The frame always shows a version path,
// /__redrop/v/<N>/<page>; the address bar shows that page in its fragment,
// /?redrop-e2e=1#/<page>, so a reload sends the server only "/" and the
// paths stay private. The redrop-e2e marker makes the live viewer's address
// differ from a full link by more than its fragment (review 33 re-check
// B-2a); the server drops it before it builds the frame's address.

import { E2E_PARAM, VERSION_PARAM, VERSION_PATH } from './protocol.ts'

// The parts of a Location these functions read.
export interface PageLocation {
  readonly origin: string
  readonly pathname: string
  readonly search: string
  readonly hash: string
}

// addressOf is a location's path, query and fragment: what the address bar
// shows of it.
export function addressOf(loc: Pick<PageLocation, 'pathname' | 'search' | 'hash'>): string {
  return loc.pathname + loc.search + loc.hash
}

// marked is search (with or without "?") with the live viewer's marker.
export function marked(search: string): string {
  const query = new URLSearchParams(search)
  query.set(E2E_PARAM, '1')
  return '?' + query.toString()
}

// versionPath splits a version path into its version and page, or null.
export function versionPath(pathname: string): { version: string; page: string } | null {
  const match = VERSION_PATH.exec(pathname)
  return match ? { version: match[1]!, page: match[2]! } : null
}

// viewerAddress is the address bar for the frame's location: null for
// another origin and for anything outside the version space (the frame's
// initial about:blank, redrop's own pages). current is the artifact's
// current version, which needs no redrop-version parameter.
export function viewerAddress(frame: PageLocation, origin: string, current: number): string | null {
  const v = frame.origin === origin ? versionPath(frame.pathname) : null
  if (!v) return null
  const version = v.version !== String(current) ? '&' + VERSION_PARAM + '=' + v.version : ''
  return '/?' + E2E_PARAM + '=1' + version + '#' + v.page + frame.search + frame.hash
}

// shownLocation is the frame's location as a plain viewer would show it:
// the current version's pages at their own path, older versions' left in
// the version space. Feedback reports the page this way ("/docs/a.html#part"),
// never as the private fragment form.
export function shownLocation(frame: PageLocation, current: number): PageLocation {
  const v = versionPath(frame.pathname)
  if (!v || v.version !== String(current)) return frame
  return { origin: frame.origin, pathname: v.page, search: frame.search, hash: frame.hash }
}
