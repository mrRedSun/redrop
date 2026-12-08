import { hasUnsafeUrlCharacter } from '../url-safety'
import type { HeadingIds } from './headings'

/** The Markdown file being previewed. Every local destination stays pinned to its snapshot. */
export interface MarkdownLocation {
  /** Decoded artifact file path without a leading slash, for example `docs/README.md`. */
  readonly path: string
  /** The selected snapshot. A relative link never silently moves to another version. */
  readonly version: number
  /** Decoded paths of every file in this snapshot. Images are checked against it, never fetched. */
  readonly files: ReadonlySet<string>
}

export type MarkdownUrlReason =
  | 'invalid-context'
  | 'empty'
  | 'bad-encoding'
  | 'unsafe-characters'
  | 'network-path'
  | 'blocked-scheme'
  | 'invalid-external'
  | 'external-image'
  | 'root-escape'
  | 'reserved-path'
  | 'missing-image'
  | 'unknown-heading'

export type MarkdownUrlResult =
  | { readonly ok: true; readonly kind: 'external' | 'local' | 'fragment'; readonly url: string; readonly path?: string }
  | { readonly ok: false; readonly reason: MarkdownUrlReason }

export type MarkdownUrlKind = 'link' | 'image'

/** The path prefix of redrop's own endpoints. An authored URL can never name one. */
const RESERVED_SEGMENT = '__redrop'
const VERSION_PARAMETER = 'redrop-version'
const BROWSE_PREFIX = '/__redrop/browse/'
const EXTERNAL_SCHEMES = /^(?:https?|mailto)$/i
const SCHEME = /^([a-z][a-z0-9+.-]*):/i

function reject(reason: MarkdownUrlReason): MarkdownUrlResult {
  return { ok: false, reason }
}

function decode(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

function isReserved(segments: readonly string[]): boolean {
  return segments[0]?.toLowerCase() === RESERVED_SEGMENT
}

/** Whether a location is something the resolver can safely build URLs from. */
export function isValidLocation(location: MarkdownLocation): boolean {
  const segments = location.path.split('/')
  const plain = segments.every(segment => segment !== '' && segment !== '.' && segment !== '..')
  return Number.isSafeInteger(location.version) && location.version >= 1 &&
    plain && !hasUnsafeUrlCharacter(location.path) && !isReserved(segments)
}

/** Reasons an authored value is rejected before it is interpreted at all. */
function authoredProblem(input: string): MarkdownUrlReason | null {
  if (input.trim() === '') return 'empty'
  if (input !== input.trim() || hasUnsafeUrlCharacter(input)) return 'unsafe-characters'
  const decoded = decode(input)
  if (decoded === null) return 'bad-encoding'
  if (hasUnsafeUrlCharacter(decoded)) return 'unsafe-characters'
  if (input.startsWith('//') || decoded.startsWith('//')) return 'network-path'
  // An encoded scheme (`%6aavascript:`) is never read as a local file name.
  if (SCHEME.test(decoded) && !SCHEME.test(input)) return 'blocked-scheme'
  return null
}

function resolveExternal(input: string, scheme: string, kind: MarkdownUrlKind): MarkdownUrlResult {
  if (!EXTERNAL_SCHEMES.test(scheme)) return reject('blocked-scheme')
  // External images are tracking-capable requests, so they are dropped, not proxied.
  if (kind === 'image') return reject('external-image')
  try {
    const external = new URL(input)
    const validMailto = external.protocol === 'mailto:' && external.pathname !== '' && !external.pathname.startsWith('//')
    const validWeb = /^https?:\/\//i.test(input) && external.hostname !== '' && !external.username && !external.password
    return validMailto || validWeb ? { ok: true, kind: 'external', url: external.href } : reject('invalid-external')
  } catch {
    return reject('invalid-external')
  }
}

interface Reference {
  readonly pathname: string
  readonly query: string
  readonly fragment: string
}

function splitReference(input: string): Reference {
  const hashAt = input.indexOf('#')
  const fragment = hashAt < 0 ? '' : input.slice(hashAt + 1)
  const beforeHash = hashAt < 0 ? input : input.slice(0, hashAt)
  const queryAt = beforeHash.indexOf('?')
  if (queryAt < 0) return { pathname: beforeHash, query: '', fragment }
  return { pathname: beforeHash.slice(0, queryAt), query: beforeHash.slice(queryAt + 1), fragment }
}

type PathResult =
  | { readonly ok: true; readonly segments: readonly string[]; readonly directory: boolean }
  | { readonly ok: false; readonly reason: MarkdownUrlReason }

type SegmentResult =
  | { readonly ok: true; readonly segment: string }
  | { readonly ok: false; readonly reason: MarkdownUrlReason }

/** Decode one path segment exactly once. Double encoding and separators are rejected, not guessed. */
function decodeSegment(part: string): SegmentResult {
  const segment = decode(part)
  if (segment === null || segment.includes('%')) return { ok: false, reason: 'bad-encoding' }
  if (/[/\\?#:]/.test(segment) || hasUnsafeUrlCharacter(segment)) return { ok: false, reason: 'unsafe-characters' }
  return { ok: true, segment }
}

/** Resolve a URL path against the Markdown file's directory with an explicit segment stack. */
function resolvePathname(pathname: string, location: MarkdownLocation): PathResult {
  if (pathname === '') return { ok: true, segments: location.path.split('/'), directory: false }
  const rooted = pathname.startsWith('/')
  const segments = rooted ? [] : location.path.split('/').slice(0, -1)
  const parts = (rooted ? pathname.slice(1) : pathname).split('/')
  let directory = false
  for (const [index, part] of parts.entries()) {
    const decoded = decodeSegment(part)
    if (!decoded.ok) return decoded
    const { segment } = decoded
    const isLast = index === parts.length - 1
    directory = isLast && (segment === '' || segment === '.' || segment === '..')
    if (segment === '..') {
      if (segments.length === 0) return { ok: false, reason: 'root-escape' }
      segments.pop()
    } else if (segment === '' && !isLast) {
      return { ok: false, reason: 'unsafe-characters' }
    } else if (segment !== '' && segment !== '.') {
      segments.push(segment)
    }
  }
  return isReserved(segments) ? { ok: false, reason: 'reserved-path' } : { ok: true, segments, directory }
}

function encodePath(segments: readonly string[]): string {
  return segments.map(encodeURIComponent).join('/')
}

function resolveImage(path: string, directory: boolean, segments: readonly string[], location: MarkdownLocation): MarkdownUrlResult {
  if (path === '' || directory || !location.files.has(path)) return reject('missing-image')
  // A plain versioned file URL: it works for the current version too, even when older versions
  // are disabled, and it never points at a redrop endpoint.
  return { ok: true, kind: 'local', path, url: `/${encodePath(segments)}?${VERSION_PARAMETER}=${location.version}` }
}

function resolveLink(
  reference: Reference,
  path: PathResult & { ok: true },
  location: MarkdownLocation,
  headings: HeadingIds | undefined,
): MarkdownUrlResult {
  const joined = path.segments.join('/')
  const target = decode(reference.fragment) ?? ''
  let fragment = reference.fragment ? `#${encodeURIComponent(target)}` : ''
  if (joined === location.path && !path.directory && reference.fragment && headings) {
    // Authored heading links are mapped to the namespaced heading IDs.
    const id = headings.resolve(target)
    if (!id) return reject('unknown-heading')
    fragment = `#${encodeURIComponent(id)}`
    if (!reference.query) return { ok: true, kind: 'fragment', url: fragment, path: joined }
  }
  const parameters = new URLSearchParams(reference.query)
  parameters.set(VERSION_PARAMETER, String(location.version))
  const directorySlash = path.directory && joined !== '' ? '/' : ''
  const url = `${BROWSE_PREFIX}${encodePath(path.segments)}${directorySlash}?${parameters}${fragment}`
  return { ok: true, kind: 'local', path: joined, url }
}

/**
 * Resolve one authored link or image destination from Markdown or worker output. Unsafe input is
 * rejected with a reason, never repaired. Local links become `/__redrop/browse/…?redrop-version=N`
 * and local images `/<path>?redrop-version=N`; the authored query cannot select another version.
 * Pass the heading table to map `#heading` links; nothing here fetches a URL.
 */
export function resolveMarkdownUrl(
  input: string,
  kind: MarkdownUrlKind,
  location: MarkdownLocation,
  headings?: HeadingIds,
): MarkdownUrlResult {
  if (!isValidLocation(location)) return reject('invalid-context')
  const problem = authoredProblem(input)
  if (problem) return reject(problem)
  const scheme = SCHEME.exec(input)
  if (scheme) return resolveExternal(input, scheme[1]!, kind)

  const reference = splitReference(input)
  const path = resolvePathname(reference.pathname, location)
  if (!path.ok) return path
  if (kind === 'image') {
    return resolveImage(path.segments.join('/'), path.directory, path.segments, location)
  }
  return resolveLink(reference, path, location, headings)
}
