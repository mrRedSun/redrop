// The local adapter between the code browser's modules and a decrypted
// snapshot (DESIGN.md "Encrypted code browser"). The browse modules (folder
// expansion, "Show more lines", Markdown sources) speak the plaintext code
// browser's typed endpoints: the folder JSON (?redrop-format=tree) and the
// source stream (/__redrop/source/). Here the same contracts are answered in
// the page, from the authenticated manifest and objects.
//
// Security invariants:
// * This fetch never reaches the network. It answers its two endpoints and
//   rejects every other URL; the page passes it, never window.fetch, to the
//   browse modules. Only the snapshot itself fetches, by opaque object name.
// * Its URLs hold no name: a source is an opaque handle (its index in the
//   manifest), and a folder's route is in the URL's fragment.
// * Every answer comes through the snapshot, so it is authenticated, and the
//   server's gates apply: a folder request authenticates the manifest again
//   and a source request fetches the object again.
import { failureOf } from '@redrop/security-core/failure'
import type { EncryptedSnapshot, SnapshotFile } from '@redrop/security-core/snapshot'
import type { TreeEntry, TreePage } from '../browse/tree.ts'
import { FORMATS, PARAMS, PATHS } from '@redrop/render-workers/routes'
import { folderEntries, folderPage, iconFor } from './listing.ts'
import { formatRoute, isDirectory, parseRoute, type BrowseRoute } from './route.ts'

const TREE = `${PATHS.browse}?${PARAMS.format}=${FORMATS.tree}`
const SOURCE = PATHS.source
// A base for parsing only, of a scheme nothing fetches: a URL the browse
// modules give resolves against it, and any absolute URL keeps its own scheme.
const LOCAL = 'redrop-local:/'

export interface SourceRef {
  readonly url: string
  readonly etag: string
  readonly size: number
}

export interface LocalContent {
  /** The fetch the browse modules get: local answers only. */
  readonly fetch: typeof fetch
  /** The source endpoint of a file of the listing the page opened with. */
  source(path: string): SourceRef | null
  /** A folder page as the folder JSON lists it, built from files. */
  treePage(files: readonly SnapshotFile[], dir: string, cursor: number): TreePage | null
}

export interface LocalContentOptions {
  readonly snapshot: EncryptedSnapshot
  /** The files of the listing the page opened with. */
  readonly files: readonly SnapshotFile[]
  /** The page's link to a route. */
  readonly href: (route: BrowseRoute) => string
  /** An authenticated step lost access: drop the page's decrypted views. */
  readonly onEnded: (code: 'ended' | 'gone') => void
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

// statusOf answers a failed step as the server would: 403 when the visit
// ended, 404 for the uniform miss, and 502 for content that failed
// authentication. The browse modules show their own messages for each.
function statusOf(error: unknown): number {
  const { code } = failureOf(error)
  return code === 'ended' ? 403 : code === 'gone' ? 404 : 502
}

export function localContent(o: LocalContentOptions): LocalContent {
  const handles = new Map(o.files.map((file, index) => [String(index), file]))
  const paths = new Map(o.files.map((file, index) => [file.path, String(index)]))
  const etag = (handle: string) => '"' + Number(handle).toString(16).padStart(64, '0') + '"'
  // A folder request names its folder in the fragment, like the page.
  const tree = (dir: string, cursor: number) => TREE + formatRoute({ path: dir, view: null, cursor, anchor: '' })

  const treePage = (files: readonly SnapshotFile[], dir: string, cursor: number): TreePage | null => {
    const entries = folderEntries(files, dir)
    const page = entries && folderPage(entries, cursor)
    if (!page) return null
    const rows: TreeEntry[] = page.entries.map(entry => ({
      name: entry.name, dir: entry.dir, size: entry.size, icon: iconFor(entry), raw: '',
      browse: o.href({ path: entry.path, view: null, cursor: 0, anchor: '' }),
      tree: entry.dir ? tree(entry.path, 0) : '',
    }))
    return { entries: rows, next: page.next === null ? '' : tree(dir, page.next) }
  }

  const failedStatus = (error: unknown, signal: AbortSignal | null | undefined): number => {
    const status = statusOf(error)
    if (!signal?.aborted && (status === 403 || status === 404)) o.onEnded(status === 403 ? 'ended' : 'gone')
    return status
  }

  const answerTree = async (url: URL, signal: AbortSignal | undefined): Promise<Response> => {
    const route = parseRoute(url.hash.slice(1))
    if (!route || !isDirectory(route.path)) return json(404, {})
    try {
      const listing = await o.snapshot.listing(signal)
      const page = treePage(listing.files, route.path, route.cursor)
      return page ? json(200, page) : json(404, {})
    } catch (error) {
      return json(failedStatus(error, signal), {})
    }
  }

  const answerSource = async (url: URL, init: RequestInit | undefined): Promise<Response> => {
    const handle = url.pathname.slice(SOURCE.length)
    const file = handles.get(handle)
    const ifMatch = new Headers(init?.headers).get('If-Match')
    if (!file) return new Response('', { status: 404 })
    if (ifMatch !== null && ifMatch !== etag(handle)) return new Response('', { status: 412 })
    try {
      const body = await o.snapshot.read(file.path, init?.signal ?? undefined)
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
    } catch (error) {
      return new Response('', { status: failedStatus(error, init?.signal) })
    }
  }

  const fetchLocal = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = new URL(raw, LOCAL)
    const local = url.protocol === 'redrop-local:'
    if (local && url.pathname === PATHS.browse && url.searchParams.get(PARAMS.format) === FORMATS.tree) {
      return answerTree(url, init?.signal ?? undefined)
    }
    if (local && url.pathname.startsWith(SOURCE)) return answerSource(url, init)
    throw new TypeError('The encrypted code browser fetches nothing but its snapshot.')
  }

  return {
    fetch: fetchLocal as typeof fetch,
    source(path) {
      const handle = paths.get(path)
      if (handle === undefined) return null
      return { url: `${SOURCE}${handle}?${PARAMS.version}=${o.snapshot.version}`, etag: etag(handle), size: handles.get(handle)!.size }
    },
    treePage,
  }
}
