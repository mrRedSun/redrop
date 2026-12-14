// What the server-rendered review page tells the entry, from the data
// attributes of #review (internal/content/templates/review.html). Every
// value is checked before use: the endpoints and members are fixed paths on
// this origin, the version is a positive integer, the ETags are the members'
// blob hashes and the workers are exact share asset URLs. Anything else
// leaves the page unmounted, on its no-JavaScript fallback.
import { PATHS, PARAMS } from '../../share/contract.gen.ts'
import { DIFF_FILE, GUIDE_FILE } from '../contract/guide.ts'

export interface ReviewShell {
  /** The version this page shows. */
  readonly version: number
  /** The artifact's current version: another on an earlier (or, after a rollback, later) round's page. */
  readonly current: number
  /** Whether this page may respond: only the current version's page can. */
  readonly writable: boolean
  readonly guideETag: string
  readonly diffETag: string
  /** Same-origin URL paths, version-pinned for the two members. */
  readonly guideURL: string
  readonly diffURL: string
  readonly statePath: string
  readonly eventsPath: string
  readonly highlightWorker: string
  readonly markdownWorker: string
}

const ETAG = /^"[0-9a-f]{64}"$/
const VERSION = /^[1-9][0-9]{0,8}$/
// A manifest file's URL (internal/content/ui/manifest.go filenamePattern).
const WORKER = new RegExp(`^${PATHS.assets.replaceAll('/', '\\/')}[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8,64}\\.js$`)

function version(value: string | undefined): number | null {
  return value !== undefined && VERSION.test(value) ? Number(value) : null
}

/** The member's URL path on this origin, pinned to one version. */
export function memberURL(name: typeof GUIDE_FILE | typeof DIFF_FILE, pinned: number): string {
  return `/${name}?${PARAMS.version}=${pinned}`
}

/** Decodes the shell, or null when any attribute is missing or unexpected. */
export function decodeShell(element: HTMLElement | null): ReviewShell | null {
  const data = element?.dataset
  if (!data) return null
  const shown = version(data.version)
  const current = version(data.current)
  const { guideEtag, diffEtag, state, events, highlightWorker, markdownWorker } = data
  if (shown === null || current === null) return null
  if (!guideEtag || !ETAG.test(guideEtag) || !diffEtag || !ETAG.test(diffEtag)) return null
  if (state !== PATHS.reviewState || events !== PATHS.reviewEvents) return null
  if (!highlightWorker || !WORKER.test(highlightWorker) || !markdownWorker || !WORKER.test(markdownWorker)) return null
  return {
    version: shown,
    current,
    writable: shown === current,
    guideETag: guideEtag,
    diffETag: diffEtag,
    guideURL: memberURL(GUIDE_FILE, shown),
    diffURL: memberURL(DIFF_FILE, shown),
    statePath: state,
    eventsPath: events,
    highlightWorker,
    markdownWorker,
  }
}
