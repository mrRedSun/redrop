// The plaintext viewer's address mapping. Version N's files are served at
// /__redrop/v/N/<path>; the address bar shows them as
// <path>?redrop-version=N. The version space itself is security-core's
// (security-core/protocol.ts and address.ts).
import { addressOf, versionPath, type PageLocation } from '@redrop/security-core/address'
import { decodeVersion, RESERVED_PREFIX, VERSION_PARAM } from '@redrop/security-core/protocol'

export { addressOf, type PageLocation }

// frameVersion is the version a framed path shows, or null for the current
// version's paths (and redrop's own pages).
export function frameVersion(pathname: string): number | null {
  const v = versionPath(pathname)
  return v ? decodeVersion(v.version) : null
}

// addressFor maps the frame's location to the address bar. It returns null
// for another origin, for redrop's own pages, and for a location without a
// path (the frame's initial about:blank).
export function addressFor(loc: PageLocation, origin: string): string | null {
  if (loc.origin !== origin || !loc.pathname.startsWith('/')) return null
  const v = versionPath(loc.pathname)
  if (v) {
    const query = new URLSearchParams(loc.search)
    query.set(VERSION_PARAM, v.version)
    return v.page + '?' + query.toString() + loc.hash
  }
  if (loc.pathname.startsWith(RESERVED_PREFIX)) return null
  return addressOf(loc)
}
