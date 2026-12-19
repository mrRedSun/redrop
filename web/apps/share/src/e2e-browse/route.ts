// The encrypted code browser's addresses (DESIGN.md "Encrypted code
// browser"). The page is always /__redrop/browse/?redrop-e2e=1 (plus
// &redrop-version=N); what it shows lives in the fragment, as the encrypted
// viewer keeps its page:
//
//   #/docs/            a folder (the root is #/)
//   #/docs/?redrop-cursor=200      its next page of entries
//   #/docs/a.md?redrop-view=source#L10-L20   a file, its view and lines
//
// Each path segment is percent-encoded once, so the fragment never holds a
// separator, control or space of a file name. Fragments are never sent to
// a server, so no path reaches the network through an address.
import { hasUnsafeUrlCharacter } from '@redrop/render-workers/url-safety'

export type MarkdownChoice = 'rendered' | 'source'

export interface BrowseRoute {
  /** Decoded path without a leading slash: "" for the root; a folder ends in "/". */
  readonly path: string
  readonly view: MarkdownChoice | null
  /** The first entry of a folder page. */
  readonly cursor: number
  /** The inner fragment: "#L10", "#L10-L20", a heading's "#id", or "". */
  readonly anchor: string
}

export const ROOT: BrowseRoute = { path: '', view: null, cursor: 0, anchor: '' }

const VIEW = 'redrop-view'
const CURSOR = 'redrop-cursor'
const CURSOR_VALUE = /^(0|[1-9][0-9]{0,8})$/

export const isDirectory = (path: string) => path === '' || path.endsWith('/')

function decodeSegment(part: string): string | null {
  let segment: string
  try {
    segment = decodeURIComponent(part)
  } catch {
    return null
  }
  const invalid = segment === '' || segment === '.' || segment === '..' || segment.includes('/') || hasUnsafeUrlCharacter(segment)
  return invalid ? null : segment
}

/** The route a fragment names (without its "#"), or null when it names none. */
export function parseRoute(fragment: string): BrowseRoute | null {
  if (!fragment.startsWith('/')) return null
  const anchorAt = fragment.indexOf('#')
  const anchor = anchorAt < 0 ? '' : fragment.slice(anchorAt)
  const beforeAnchor = anchorAt < 0 ? fragment : fragment.slice(0, anchorAt)
  const queryAt = beforeAnchor.indexOf('?')
  const encoded = (queryAt < 0 ? beforeAnchor : beforeAnchor.slice(0, queryAt)).slice(1)
  const query = new URLSearchParams(queryAt < 0 ? '' : beforeAnchor.slice(queryAt + 1))
  const parts = encoded === '' ? [] : encoded.split('/')
  const folder = parts.length > 0 && parts[parts.length - 1] === ''
  if (folder) parts.pop()
  const segments: string[] = []
  for (const part of parts) {
    const segment = decodeSegment(part)
    if (segment === null) return null
    segments.push(segment)
  }
  const path = segments.join('/') + (folder && segments.length ? '/' : '')
  const view = query.get(VIEW)
  const cursor = query.get(CURSOR) ?? '0'
  if ((view !== null && view !== 'rendered' && view !== 'source') || !CURSOR_VALUE.test(cursor)) return null
  return { path, view, cursor: Number(cursor), anchor }
}

/** The fragment of a route, "#" included. */
export function formatRoute(route: BrowseRoute): string {
  const trailing = route.path.endsWith('/')
  const segments = (trailing ? route.path.slice(0, -1) : route.path).split('/').filter(Boolean)
  const query = new URLSearchParams()
  if (route.view) query.set(VIEW, route.view)
  if (route.cursor > 0) query.set(CURSOR, String(route.cursor))
  const search = query.size ? '?' + query.toString() : ''
  return '#/' + segments.map(encodeURIComponent).join('/') + (trailing && segments.length ? '/' : '') + search + route.anchor
}

/** The folder holding path ("" at the root), ending in "/". */
export function parentOf(path: string): string {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path
  const at = trimmed.lastIndexOf('/')
  return at < 0 ? '' : trimmed.slice(0, at + 1)
}

/** A path's last segment, without a folder's slash. */
export function baseName(path: string): string {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path
  return trimmed.slice(trimmed.lastIndexOf('/') + 1)
}
