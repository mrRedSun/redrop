// A version's manifest and path resolution (DESIGN.md "Format", "Viewing").
// The manifest is authenticated before it is parsed, but it is still checked
// field by field: it decides which object answers which path.
import { E2EError } from './errors.ts'

export type ManifestKind = 'html' | 'file' | 'bundle'

export interface ManifestFile {
  path: string
  object: string // 26 characters of [a-z2-7], unique in the version
  type: string // the content type the CLI chose
  size: number // plaintext bytes
}

export interface Manifest {
  kind: ManifestKind
  title: string
  entry: string // the start page, or "" for a bundle without one
  files: ManifestFile[]
  byPath: Record<string, ManifestFile> // a null-prototype map
}

const OBJECT_NAME = /^[a-z2-7]{26}$/
const MAX_PATH = 1024
const RESERVED = '__redrop'

function isKind(value: unknown): value is ManifestKind {
  return value === 'html' || value === 'file' || value === 'bundle'
}

// cleanPath is Go's path.Clean of "/"+p without the leading slash: "" for
// the root. ".." never climbs above the root.
export function cleanPath(p: string): string {
  const out: string[] = []
  for (const segment of p.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') out.pop()
    else out.push(segment)
  }
  return out.join('/')
}

// validPath accepts a clean relative path outside redrop's reserved space.
function validPath(p: unknown): p is string {
  return typeof p === 'string' && p !== '' && p.length <= MAX_PATH && !p.includes('\0') &&
    !p.includes('\\') && cleanPath(p) === p && p !== RESERVED && !p.startsWith(RESERVED + '/')
}

function validFile(f: unknown): f is ManifestFile {
  if (typeof f !== 'object' || f === null) return false
  const file = f as Record<string, unknown>
  return validPath(file.path) && typeof file.object === 'string' && OBJECT_NAME.test(file.object) &&
    typeof file.type === 'string' && file.type !== '' && typeof file.size === 'number' && file.size >= 0
}

// parseManifest decodes and checks a manifest's plaintext.
export function parseManifest(bytes: Uint8Array): Manifest {
  let m: unknown
  try {
    m = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new E2EError('manifest', 'unreadable manifest')
  }
  if (typeof m !== 'object' || m === null) throw new E2EError('manifest', 'invalid manifest')
  const raw = m as Record<string, unknown>
  if (raw.format !== 1 || !isKind(raw.kind) || !Array.isArray(raw.files) || raw.files.length === 0 ||
    typeof raw.entry !== 'string' || typeof raw.title !== 'string') {
    throw new E2EError('manifest', 'invalid manifest')
  }
  const byPath: Record<string, ManifestFile> = Object.create(null)
  const objects = new Set<string>()
  for (const f of raw.files as unknown[]) {
    if (!validFile(f) || byPath[f.path] || objects.has(f.object)) throw new E2EError('manifest', 'invalid manifest entry')
    byPath[f.path] = f
    objects.add(f.object)
  }
  if (raw.entry !== '' && !byPath[raw.entry]) throw new E2EError('manifest', 'invalid manifest entry')
  if (raw.entry === '' && raw.kind !== 'bundle') throw new E2EError('manifest', 'invalid manifest entry')
  return { kind: raw.kind, title: raw.title, entry: raw.entry, files: raw.files as ManifestFile[], byPath }
}

// Resolved is where a path leads: a file, a redirect to the folder's slash
// form, or nothing (listing: a folder without a start page).
export interface Resolved {
  file?: ManifestFile
  redirect?: string
  notFound?: true
  listing?: true
}

function hasFilesUnder(m: Manifest, dir: string): boolean {
  return Object.keys(m.byPath).some(p => p.startsWith(dir))
}

// resolve maps a decoded request path inside a version ("" for its root)
// onto the manifest, as the server resolves a plain artifact: the exact
// file, "dir/" to dir/index.html, "dir" redirected to "dir/", and the entry
// for the root. A folder without a start page is not found: listings need
// the server to read names, so encrypted links have none.
export function resolve(m: Manifest, rel: string): Resolved {
  const trailing = rel === '' || rel.endsWith('/')
  const p = cleanPath(rel)
  if (m.kind !== 'bundle') {
    return p === '' || p === m.entry ? { file: m.byPath[m.entry]! } : { notFound: true }
  }
  if (p === '') return m.entry ? { file: m.byPath[m.entry]! } : { notFound: true, listing: true }
  const exact = m.byPath[p]
  if (exact) return { file: exact }
  const index = m.byPath[p + '/index.html']
  if (index) return trailing ? { file: index } : { redirect: p + '/' }
  if (hasFilesUnder(m, p + '/')) return trailing ? { notFound: true, listing: true } : { redirect: p + '/' }
  return { notFound: true }
}
