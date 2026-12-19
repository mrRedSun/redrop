// The encrypted code browser's controller (DESIGN.md "Encrypted code
// browser"): it routes the fragment, builds each view from the decrypted
// snapshot and mounts the plaintext browser's modules (folder expansion,
// the file view's tools and highlighting, rendered Markdown) over the local
// adapter (local-fetch.ts).
//
// Security invariants:
// * Every address change is the guard's replace (no history entry, so no
//   traversal to refuse); every same-document link this page draws is
//   handled here, so the armed guard is only ever tripped by navigations the
//   page did not make. A link it cannot route does nothing.
// * The browse modules get the local fetch, never window.fetch, and rendered
//   Markdown gets no image file: nothing they do can request a path.
// * Every view re-authenticates the manifest through the server's gates
//   first, so revoked, expired or closed access stops in-page navigation too,
//   and close() drops everything decrypted from the page.
import { fileTypeForPath } from '@redrop/design/file-types'
import { mountFileView } from '../browse/file-view.ts'
import { mountMarkdownView } from '../browse/markdown-view.ts'
import type { BrowsePageData, FileData, TextData } from '../browse/page-data.ts'
import { collapseStackedTree } from '../browse/layout.ts'
import { mountTree, RequestBudget } from '../browse/tree.ts'
import { formatLineAnchor } from '@redrop/render-workers/code/anchors'
import type { ClipboardLike } from '@redrop/render-workers/code/clipboard'
import { splitSourceLines } from '@redrop/render-workers/code/lines'
import { PREVIEW_LIMITS } from '@redrop/design/preview-policy'
import { loadSource } from '@redrop/render-workers/code/source-stream'
import { displayLineCount, showLines } from '@redrop/render-workers/code/source-view'
import type { CreateWorker } from '@redrop/render-workers/preview/worker-job'
import { Scope, type Timers } from '@redrop/render-workers/lifecycle'
import { withVersion } from '@redrop/render-workers/routes'
import { saveFile } from '../save-file.ts'
import type { BrowserStart } from '@redrop/security-core/browser'
import { failureOf } from '@redrop/security-core/failure'
import { failureMessage, type FailureCode } from '@redrop/security-core/messages'
import type { SnapshotFile, SnapshotListing } from '@redrop/security-core/snapshot'
import { folderEntries, folderPage, readmeOf } from './listing.ts'
import { localContent, type LocalContent } from './local-fetch.ts'
import { localizeLinks } from './markdown-links.ts'
import { baseName, formatRoute, isDirectory, parentOf, parseRoute, ROOT, type BrowseRoute } from './route.ts'
import { encryptedBrowseOpen } from './rule.ts'
import * as view from './view.ts'

export interface EncryptedBrowsePage {
  readonly main: HTMLElement
  readonly title: string
  /** The owner's "Allow browsing files". */
  readonly browseFiles: boolean
  /** Version-pinned links may be offered. */
  readonly pin: boolean
  /** The viewer page of the version shown, for "Open raw". */
  readonly viewer: string
  readonly highlighter: CreateWorker | null
  readonly markdown: CreateWorker | null
}

export interface EncryptedBrowserOptions {
  readonly page: EncryptedBrowsePage
  readonly start: BrowserStart
  readonly win: Window & typeof globalThis
  /** The guard's address writer. */
  readonly replace: (url: string) => void
  readonly timers: Timers
  readonly clipboard: ClipboardLike | undefined
  readonly storage: () => Pick<Storage, 'getItem' | 'setItem'> | null
  /** The page can show nothing more: say why. */
  readonly onFailure: (code: FailureCode) => void
}

export interface EncryptedBrowser {
  /** Drop every view and everything decrypted; the page shows nothing more. */
  close(): void
}

type FirstView =
  | { readonly kind: 'text'; readonly text: string; readonly complete: boolean }
  | { readonly kind: 'empty' | 'binary' }
  | { readonly kind: 'failed'; readonly code: FailureCode }

const LINE_ANCHOR = /^#L\d/
// Failures that end access for the whole page, not just one file.
const ENDS_PAGE: ReadonlySet<FailureCode> = new Set(['ended', 'gone'])

export function mountEncryptedBrowser(o: EncryptedBrowserOptions): EncryptedBrowser {
  const { page, start, win } = o
  const doc = page.main.ownerDocument
  const { snapshot } = start
  const footer = page.main.querySelector('footer')
  // The page's own address, already in its marked form (admitAddress).
  const base = win.location.pathname + win.location.search
  const pinnedBase = withVersion(base, snapshot.version)
  const href = (route: BrowseRoute) => base + formatRoute(route)
  const local: LocalContent = localContent({ snapshot, files: start.listing.files, href, onEnded: code => close(code) })
  const budget = new RequestBudget()
  let scope = new Scope()
  let root: HTMLElement | null = null
  let closed = false
  let current: BrowseRoute = ROOT
  let first: SnapshotListing | null = start.listing

  const close = (code?: FailureCode) => {
    if (closed) return
    closed = true
    scope.dispose()
    root?.remove()
    root = null
    // The tab's title names the view's file or folder: drop it too.
    doc.title = page.title
    // No decrypted path stays in the address or its current history entry.
    o.replace(base)
    if (code) o.onFailure(code)
  }

  // address writes the route to the address bar through the guard.
  const address = (route: BrowseRoute) => {
    current = route
    o.replace(href(route))
  }

  const firstView = async (file: SnapshotFile, signal: AbortSignal): Promise<FirstView> => {
    if (file.size === 0) return { kind: 'empty' }
    const ref = local.source(file.path)
    let body: ReadableStream<Uint8Array>
    try {
      if (!ref) throw new Error('not in the opening listing')
      body = await snapshot.read(file.path, signal)
    } catch (error) {
      return { kind: 'failed', code: failureOf(error).code }
    }
    // The decoder of the source stream, over the authenticated plaintext,
    // within the first view's budget (the server's preview limits).
    const result = await loadSource(
      { url: ref.url, etag: ref.etag, size: ref.size, maxBytes: PREVIEW_LIMITS.ssrBytes, maxLines: PREVIEW_LIMITS.ssrLines },
      { fetch: async () => new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }), timers: o.timers, signal },
    )
    switch (result.kind) {
      case 'complete': return { kind: 'text', text: result.text, complete: true }
      case 'capped': return { kind: 'text', text: result.text, complete: false }
      case 'binary': return { kind: 'binary' }
      default: return { kind: 'failed', code: 'other' }
    }
  }

  // File views and inline READMEs have the same initial states and access
  // failures. Only authenticated text is returned to their distinct renderers.
  const loadFirstText = async (body: HTMLElement, file: SnapshotFile, signal: AbortSignal): Promise<FirstView & { kind: 'text' } | null> => {
    const loaded = await firstView(file, signal)
    if (signal.aborted) return null
    switch (loaded.kind) {
      case 'text': return loaded
      case 'empty': body.append(view.emptyNote(doc)); break
      case 'binary': body.append(view.binaryNote(doc)); break
      case 'failed':
        if (ENDS_PAGE.has(loaded.code)) close(loaded.code)
        else body.append(view.noteElement(doc, failureMessage(loaded.code)))
        break
    }
    return null
  }

  const renderMarkdown = (text: TextData, slot: HTMLElement, inline: string | null, replaces: HTMLElement[], namespace: string, say: (m: string) => void) => {
    if (!page.markdown) return
    scope.add(mountMarkdownView({
      text, slot: { slot, images: new Set() }, inline: () => inline, replaces, version: snapshot.version, namespace,
      worker: page.markdown, win, timers: o.timers, fetch: local.fetch, say,
      // A plaintext browse URL would send its path to the server. Rewrite
      // every local link to a fragment route before the rendering is shown.
      beforeShow: fragment => localizeLinks(fragment, href),
    }))
  }

  const showText = (parts: view.FileParts, file: SnapshotFile, route: BrowseRoute, loaded: FirstView & { kind: 'text' }) => {
    const ref = local.source(file.path)!
    const block = view.codeBlock(doc, file.path)
    const lines = splitSourceLines(loaded.text)
    showLines(block.code, lines, displayLineCount(lines))
    const truncated = loaded.complete ? null : view.truncatedNote(doc, displayLineCount(lines))
    const slot = fileTypeForPath(file.path).markdown ? view.markdownSlot(doc) : null
    parts.body.append(...(slot ? [slot] : []), block.region, ...(truncated ? [truncated] : []))
    const data: FileData = {
      section: parts.section, name: file.path, source: ref.url, etag: ref.etag, size: ref.size, complete: loaded.complete,
      code: block.code, region: block.region, actions: parts.actions, status: parts.status, truncated,
      prose: fileTypeForPath(file.path).prose,
    }
    const browsePage: BrowsePageData = {
      main: page.main, version: snapshot.version, page: '', pin: page.pin,
      highlightWorker: null, markdownWorker: null,
    }
    scope.add(mountFileView({
      page: browsePage, file: data, timers: o.timers, fetch: local.fetch, clipboard: o.clipboard, storage: o.storage,
      highlighter: page.highlighter,
      // The line selection's address is the route's inner fragment.
      win: {
        location: { get hash() { return current.anchor }, origin: win.location.origin, pathname: win.location.pathname, search: win.location.search },
        history: { replaceState: (_state: unknown, _unused: string, url?: string | URL | null) => address({ ...current, anchor: String(url ?? '') }) },
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      link: (range, pinned) => win.location.origin + (pinned ? pinnedBase : base) + formatRoute({ ...current, anchor: range ? formatLineAnchor(range) : '' }),
    }))
    if (slot && route.view !== 'source' && !LINE_ANCHOR.test(route.anchor)) {
      renderMarkdown(data, slot, loaded.complete ? loaded.text : null, [block.region, ...(truncated ? [truncated] : [])], 'doc', m => { parts.status.textContent = m })
    }
  }

  const showFile = async (container: HTMLElement, file: SnapshotFile, route: BrowseRoute, signal: AbortSignal) => {
    const markdown = fileTypeForPath(file.path).markdown
      ? { chosen: route.view ?? 'rendered', rendered: href({ ...route, view: 'rendered', anchor: '' }), source: href({ ...route, view: 'source', anchor: '' }) }
      : null
    const raw = page.viewer + '#/' + file.path.split('/').map(encodeURIComponent).join('/')
    const parts = view.fileSection(doc, { path: file.path, size: file.size, type: file.type, raw, markdown })
    container.append(parts.section)
    scope.listen(parts.download, 'click', () => {
      parts.download.disabled = true
      snapshot.read(file.path, signal)
        .then(body => new Response(body).arrayBuffer())
        .then(bytes => {
          if (closed || signal.aborted) return
          saveFile(doc, new Blob([bytes], { type: file.type }), file.path.slice(file.path.lastIndexOf('/') + 1), o.timers.setTimeout)
        })
        .catch(error => {
          if (closed || signal.aborted) return
          const { code } = failureOf(error)
          if (ENDS_PAGE.has(code)) close(code)
          else parts.status.textContent = 'The download failed. Reload and try again.'
        })
        .finally(() => { parts.download.disabled = false })
    })
    const loaded = await loadFirstText(parts.body, file, signal)
    if (loaded) showText(parts, file, route, loaded)
  }

  const showReadme = async (container: HTMLElement, file: SnapshotFile, signal: AbortSignal) => {
    const readme = view.readmeSection(doc, file.path, href)
    container.append(readme.section)
    const loaded = await loadFirstText(readme.body, file, signal)
    if (!loaded) return
    const pre = doc.createElement('pre')
    pre.className = 'rd-readme-source'
    pre.textContent = loaded.text
    const notes = loaded.complete ? [] : [view.noteElement(doc, 'Showing the beginning of this file.')]
    const slot = fileTypeForPath(file.path).markdown ? view.markdownSlot(doc) : null
    readme.body.append(...(slot ? [slot] : []), pre, ...notes)
    const ref = local.source(file.path)!
    const text: TextData = { section: readme.section, name: file.path, source: ref.url, etag: ref.etag, size: ref.size, complete: loaded.complete }
    if (slot) renderMarkdown(text, slot, loaded.complete ? loaded.text : null, [pre, ...notes], 'readme', () => {})
  }

  const show = async (requested: BrowseRoute) => {
    scope.dispose()
    scope = new Scope()
    const aborter = new AbortController()
    scope.add(() => aborter.abort())
    const signal = aborter.signal
    let listing: SnapshotListing
    try {
      // Each view asks the server again, through its gates, and checks the
      // manifest again; the opening listing serves the first view only.
      listing = first ?? (await snapshot.listing(signal))
      first = null
    } catch (error) {
      if (!signal.aborted) close(failureOf(error).code)
      return
    }
    if (closed || signal.aborted) return
    root?.remove()
    root = null
    if (!encryptedBrowseOpen({ kind: listing.kind, hasEntry: listing.entry !== '', browseFiles: page.browseFiles })) {
      root = view.noteElement(doc, 'Browsing files is off for this link: it is a site, and its owner has not allowed browsing its files.')
      page.main.insertBefore(root, footer)
      return
    }
    const files = listing.files
    let route = requested
    if (!isDirectory(route.path) && !files.some(f => f.path === route.path) && folderEntries(files, route.path + '/')) {
      // A folder named without its slash: its folder route.
      route = { ...route, path: route.path + '/' }
    }
    const file = files.find(f => f.path === route.path)
    // The folder column shows the file's folder, or the folder's own page.
    const dir = file ? parentOf(file.path) : route.path
    const cursor = file ? 0 : route.cursor
    const entries = file || isDirectory(dir) ? folderEntries(files, dir) : null
    let folder = entries && folderPage(entries, cursor)
    const missing = !folder
    if (!folder) {
      // Nothing at this address in this version: its root instead.
      route = ROOT
      folder = folderPage(folderEntries(files, '')!, 0)!
    }
    if (route !== requested) address(route)
    else current = route
    const shownDir = missing ? '' : dir
    const parts = view.layout(doc, page.title, route, shownDir, local.treePage(files, shownDir, missing ? 0 : cursor)!, folder.next, href)
    const status = view.statusLine(doc, missing ? 'This version has no file or folder at that address, so its files are listed.' : '')
    parts.root.prepend(status)
    root = parts.root
    page.main.insertBefore(root, footer)
    doc.title = file ? baseName(file.path) : `/${route.path}`
    collapseStackedTree(parts.tree, win)
    scope.add(mountTree({ root: parts.treeList, fetch: local.fetch, timers: o.timers, budget, say: m => { status.textContent = m } }))
    if (file) {
      await showFile(parts.document, file, route, signal)
      return
    }
    parts.document.append(view.folderSection(doc, route.path, folder.entries, folder.next, href))
    const readme = route.cursor === 0 ? readmeOf(listing.files, route.path) : null
    if (readme) await showReadme(parts.document.firstElementChild as HTMLElement, readme, signal)
  }

  const navigate = (route: BrowseRoute) => {
    address(route)
    void show(route)
  }

  // Same-document links of this page: routes, and Markdown heading links.
  // Anything else on this document is left alone only when it leaves the
  // document; a same-document link the page can't route does nothing.
  const onClick = (event: MouseEvent) => {
    if (closed || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (!anchor || !page.main.contains(anchor) || anchor.hasAttribute('download')) return
    const target = anchor.getAttribute('target')
    if (target && target !== '_self') return
    const url = new URL(anchor.getAttribute('href') ?? '', win.location.href)
    if (url.origin !== win.location.origin || url.pathname + url.search !== base) return
    event.preventDefault()
    const fragment = url.hash.slice(1)
    if (fragment.startsWith('/')) {
      const route = parseRoute(fragment)
      if (route) navigate(route)
      return
    }
    let id = fragment
    try {
      id = decodeURIComponent(fragment)
    } catch {
      return
    }
    if (id) doc.getElementById(id)?.scrollIntoView()
  }
  page.main.addEventListener('click', onClick)

  const opening = start.rest === '' ? ROOT : parseRoute(start.rest)
  void show(opening ?? ROOT)
  return {
    close: () => {
      page.main.removeEventListener('click', onClick)
      close()
    },
  }
}
