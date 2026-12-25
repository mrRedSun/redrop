// The server routes and query parameters the share frontend links and
// requests, from design/share-contract.json (npm run gen:contract), and the
// checks that a URL from the page or a server response is exactly the kind
// of redrop URL it claims to be.
import { isLocalURL } from './codec.ts'
import { FORMATS, PARAMS, PATHS, RESERVED_PREFIX, RESERVED_SEGMENT } from '@redrop/design/contract'

export { FORMATS, PARAMS, PATHS, RESERVED_PREFIX, RESERVED_SEGMENT }

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

// A hashed share asset script, as the manifest names it.
const ASSET_SCRIPT = new RegExp(`^${escape(PATHS.assets)}[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8,64}\\.js$`)

// A file's source endpoint, always pinned to one version.
const SOURCE_URL = new RegExp(`^${escape(PATHS.source)}[^?#\\\\\\s]+\\?${escape(PARAMS.version)}=[1-9][0-9]{0,15}$`)

/** A share asset script URL, such as a preview worker's. */
export function isAssetScriptURL(value: unknown): value is string {
  return typeof value === 'string' && ASSET_SCRIPT.test(value)
}

/** A code browser view of a file or directory. */
export function isBrowseURL(value: unknown): value is string {
  return isLocalURL(value, PATHS.browse)
}

/** The folder column's JSON listing of a directory, or "" for none. */
export function isTreeURL(value: unknown): value is string {
  return value === '' || (isBrowseURL(value) && value.includes(`${PARAMS.format}=${FORMATS.tree}`))
}

/** A file's version-pinned source endpoint. */
export function isSourceURL(value: unknown): value is string {
  return typeof value === 'string' && SOURCE_URL.test(value)
}

/** path (with any query) with redrop-version set to version. */
export function withVersion(path: string, version: number): string {
  const at = path.indexOf('?')
  const query = new URLSearchParams(at < 0 ? '' : path.slice(at + 1))
  query.set(PARAMS.version, String(version))
  return (at < 0 ? path : path.slice(0, at)) + '?' + query.toString()
}
