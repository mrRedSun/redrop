// Rendered Markdown's local links on the encrypted code browser. The
// sanitizer (markdown/sanitize.ts) resolves a local link to the plaintext
// browser's URL, /__redrop/browse/<path>?redrop-version=N#part, whose path a
// click or "open in new tab" would send to the server. Before anyone can
// follow one, it becomes this page's fragment route; one that does not map
// loses its link and keeps its text. External links and heading links
// (#id) are left as the sanitizer made them.
import { PATHS } from '@redrop/render-workers/routes'
import { parseRoute, type BrowseRoute } from './route.ts'

const BROWSE_PREFIX = PATHS.browse
// The query parameters a route keeps; the sanitizer pins the version, which
// the page already shows, and an authored query means nothing here.
const KEPT = new Set(['redrop-view'])

/** The route a plaintext browse URL names, or null. */
export function routeOfBrowseUrl(url: string): BrowseRoute | null {
  if (!url.startsWith(BROWSE_PREFIX)) return null
  const hashAt = url.indexOf('#')
  const anchor = hashAt < 0 ? '' : url.slice(hashAt)
  const beforeAnchor = hashAt < 0 ? url : url.slice(0, hashAt)
  const queryAt = beforeAnchor.indexOf('?')
  const path = queryAt < 0 ? beforeAnchor : beforeAnchor.slice(0, queryAt)
  const query = new URLSearchParams(queryAt < 0 ? '' : beforeAnchor.slice(queryAt + 1))
  for (const name of [...query.keys()]) if (!KEPT.has(name)) query.delete(name)
  const search = query.size ? '?' + query.toString() : ''
  return parseRoute('/' + path.slice(BROWSE_PREFIX.length) + search + anchor)
}

/** Rewrite the local links under root to routes of this page. */
export function localizeLinks(root: ParentNode, href: (route: BrowseRoute) => string): void {
  for (const anchor of root.querySelectorAll('a[href]')) {
    const url = anchor.getAttribute('href') ?? ''
    if (!url.startsWith('/')) continue
    const route = routeOfBrowseUrl(url)
    if (route) {
      anchor.setAttribute('href', href(route))
    } else {
      const text = anchor.ownerDocument.createElement('span')
      text.append(...anchor.childNodes)
      anchor.replaceWith(text)
    }
  }
}
