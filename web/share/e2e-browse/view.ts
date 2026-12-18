// The encrypted code browser's DOM (DESIGN.md "Encrypted code browser"):
// the plaintext browse page's markup (browse.html), built in the page from
// decrypted names, so the browse stylesheet and modules apply unchanged.
// Every name and line becomes a text node; no string is ever parsed as
// markup, and every link is a fragment route of this page (see route.ts).
import { fileTypeForPath, FOLDER_TYPE } from '../../shared/file-types.ts'
import { iconElement } from '../../shared/ui/icon-element.ts'
import { treeRow, type TreePage } from '../browse/tree.ts'
import { iconFor, type FolderEntry } from './listing.ts'
import { baseName, parentOf, type BrowseRoute, type MarkdownChoice } from './route.ts'

export type RouteHref = (route: BrowseRoute) => string

const routeTo = (path: string): BrowseRoute => ({ path, view: null, cursor: 0, anchor: '' })

function element<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function link(doc: Document, href: string, text: string, className = ''): HTMLAnchorElement {
  const a = element(doc, 'a', className, text)
  a.href = href
  return a
}

function state(doc: Document, text: string): HTMLParagraphElement {
  return element(doc, 'p', 'rd-state', text)
}

const sizeText = (bytes: number) => `${bytes.toLocaleString('en')} byte${bytes === 1 ? '' : 's'}`

/** Encrypted and plaintext listings use the same generated presentation labels. */
const typeText = (entry: { dir: boolean; name: string }) => (entry.dir ? FOLDER_TYPE : fileTypeForPath(entry.name)).label

/** Breadcrumbs from the root (named title) to path; the last one is the current page. */
export function crumbs(doc: Document, title: string, path: string, href: RouteHref): HTMLElement {
  const nav = element(doc, 'nav', 'rd-crumbs')
  nav.setAttribute('aria-label', 'Folders')
  const list = element(doc, 'ol')
  const parts = path.split('/').filter(Boolean)
  const steps = [{ name: title, path: '' }, ...parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') + (i < parts.length - 1 || path.endsWith('/') ? '/' : '') }))]
  steps.forEach((step, i) => {
    const item = element(doc, 'li')
    if (i === steps.length - 1) {
      const here = element(doc, 'span', '', step.name)
      here.setAttribute('aria-current', 'page')
      item.append(here)
    } else {
      item.append(link(doc, href(routeTo(step.path)), step.name))
    }
    list.append(item)
  })
  nav.append(list)
  return nav
}

export interface LayoutParts {
  readonly root: HTMLElement
  readonly tree: HTMLDetailsElement
  /** The folder column's list, holding data-tree-root for folder expansion. */
  readonly treeList: HTMLUListElement
  /** Where the folder or file goes. */
  readonly document: HTMLElement
}

/**
 * The folder column for folder dir beside an empty document, as browse.html
 * lays them out. rows is the folder's first page; next its next page's cursor.
 */
export function layout(doc: Document, title: string, route: BrowseRoute, dir: string, rows: TreePage, next: number | null, href: RouteHref): LayoutParts {
  const root = element(doc, 'div', 'rd-e2e-view')
  const grid = element(doc, 'div', 'rd-browse-layout')
  const tree = element(doc, 'details', 'rd-tree')
  tree.id = 'rd-tree'
  tree.open = true
  const nav = element(doc, 'nav')
  nav.setAttribute('aria-label', `Files in /${dir}`)
  const treeList = element(doc, 'ul', 'rd-tree-list')
  treeList.dataset.treeRoot = ''
  if (dir !== '') {
    const parent = element(doc, 'li')
    parent.append(link(doc, href(routeTo(parentOf(dir))), 'Parent folder'))
    treeList.append(parent)
  }
  for (const entry of rows.entries) {
    const row = treeRow(doc, entry)
    if (dir + entry.name === route.path) row.querySelector('a')?.setAttribute('aria-current', 'page')
    treeList.append(row)
  }
  nav.append(element(doc, 'p', 'rd-tree-heading', `/${dir}`), treeList)
  if (next !== null) {
    const more = element(doc, 'p', 'rd-next')
    more.append(link(doc, href({ path: dir, view: null, cursor: next, anchor: '' }), 'More files'))
    nav.append(more)
  }
  tree.append(element(doc, 'summary', '', 'Files'), nav)
  const document = element(doc, 'div', 'rd-doc')
  grid.append(tree, document)
  root.append(crumbs(doc, title, route.path, href), grid)
  return { root, tree, treeList, document }
}

/** A folder's table of entries, its next-page link and room for its README. */
export function folderSection(doc: Document, dir: string, entries: readonly FolderEntry[], next: number | null, href: RouteHref): HTMLElement {
  const section = element(doc, 'section')
  section.setAttribute('aria-labelledby', 'rd-doc-title')
  const heading = element(doc, 'h1', 'rd-doc-title', `/${dir}`)
  heading.id = 'rd-doc-title'
  section.append(heading)
  if (entries.length === 0) {
    section.append(state(doc, 'This folder is empty.'))
  } else {
    const wrap = element(doc, 'div', 'rd-files-wrap')
    const table = element(doc, 'table', 'rd-files')
    const caption = element(doc, 'caption', 'rd-sr', `Files in /${dir}, folders first`)
    const head = element(doc, 'thead')
    const headRow = element(doc, 'tr')
    for (const [text, className] of [['Name', ''], ['Type', ''], ['Size', 'rd-num']] as const) {
      const th = element(doc, 'th', className, text)
      th.scope = 'col'
      headRow.append(th)
    }
    head.append(headRow)
    const body = element(doc, 'tbody')
    for (const entry of entries) {
      const row = element(doc, 'tr')
      const name = element(doc, 'td')
      name.append(iconElement(doc, iconFor(entry), { size: 16, className: 'rd-icon' }), link(doc, href(routeTo(entry.path)), entry.name + (entry.dir ? '/' : '')))
      row.append(name, element(doc, 'td', '', typeText(entry)), element(doc, 'td', 'rd-num', entry.dir ? '' : sizeText(entry.size)))
      body.append(row)
    }
    table.append(caption, head, body)
    wrap.append(table)
    section.append(wrap)
  }
  if (next !== null) {
    const more = element(doc, 'p', 'rd-next')
    more.append(link(doc, href({ path: dir, view: null, cursor: next, anchor: '' }), 'Next files'))
    section.append(more)
  }
  return section
}

/** A file view's parts, as browse/page-data.ts decodes them from browse.html. */
export interface FileParts {
  readonly section: HTMLElement
  readonly actions: HTMLElement
  readonly status: HTMLElement
  readonly download: HTMLButtonElement
  /** Where the text, its notes and the rendered Markdown go. */
  readonly body: HTMLElement
}

export interface FileFacts {
  readonly path: string
  readonly size: number
  readonly type: string
  /** The viewer page showing the file itself. */
  readonly raw: string
  /** The rendered/source switch of a Markdown file, or null. */
  readonly markdown: { readonly chosen: MarkdownChoice; readonly rendered: string; readonly source: string } | null
}

export function fileSection(doc: Document, file: FileFacts): FileParts {
  const section = element(doc, 'section')
  section.setAttribute('aria-labelledby', 'rd-doc-title')
  const head = element(doc, 'header', 'rd-file-head')
  const heading = element(doc, 'h1', 'rd-doc-title')
  heading.id = 'rd-doc-title'
  heading.append(iconElement(doc, iconFor({ name: file.path, dir: false }), { size: 16, className: 'rd-icon' }), baseName(file.path))
  const actions = element(doc, 'div', 'rd-card-actions rd-file-actions')
  actions.dataset.fileActions = ''
  if (file.markdown) {
    const choice = element(doc, 'nav', 'rd-switch')
    choice.setAttribute('aria-label', 'Markdown view')
    for (const [text, view] of [['Rendered', 'rendered'], ['Source', 'source']] as const) {
      const a = link(doc, view === 'rendered' ? file.markdown.rendered : file.markdown.source, text)
      if (file.markdown.chosen === view) a.setAttribute('aria-current', 'page')
      choice.append(a)
    }
    actions.append(choice)
  }
  const download = element(doc, 'button', 'rd-button', 'Download')
  download.type = 'button'
  actions.append(link(doc, file.raw, 'Open raw', 'rd-button rd-button-secondary'), download)
  head.append(heading, element(doc, 'p', 'rd-card-meta', `${typeText({ dir: false, name: file.path })} · ${sizeText(file.size)}`), actions)
  const status = element(doc, 'p', 'rd-status')
  status.id = 'rd-status'
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  const body = element(doc, 'div')
  section.append(head, status, body)
  return { section, actions, status, download, body }
}

/** The numbered source block, empty: showLines fills it. */
export function codeBlock(doc: Document, path: string): { region: HTMLElement; code: HTMLElement } {
  const region = element(doc, 'div', 'rd-code')
  region.id = 'rd-code'
  region.setAttribute('role', 'region')
  region.setAttribute('aria-label', `Source of ${baseName(path)}`)
  region.tabIndex = 0
  const pre = element(doc, 'pre', 'rd-source')
  const code = element(doc, 'code')
  pre.append(code)
  region.append(pre)
  return { region, code }
}

/** The note below a cut first view; "Show more lines" follows it. */
export function truncatedNote(doc: Document, lines: number): HTMLElement {
  const note = state(doc, `Showing the first ${lines.toLocaleString('en')} lines.`)
  note.id = 'rd-truncated'
  return note
}

/** A polite status line, empty until a module has something to say. */
export function statusLine(doc: Document, text: string): HTMLParagraphElement {
  const line = element(doc, 'p', 'rd-status', text)
  line.setAttribute('role', 'status')
  line.setAttribute('aria-live', 'polite')
  return line
}

export const binaryNote = (doc: Document) => state(doc, 'This file isn\'t shown as text: it is binary or not valid UTF-8. Open it raw or download it.')
export const emptyNote = (doc: Document) => state(doc, 'This file is empty.')
export { state as noteElement }

/** The README below a folder: its heading and a body for its text. */
export function readmeSection(doc: Document, path: string, href: RouteHref): { section: HTMLElement; body: HTMLElement } {
  const section = element(doc, 'section', 'rd-readme')
  section.setAttribute('aria-labelledby', 'rd-readme-title')
  const heading = element(doc, 'h2')
  heading.id = 'rd-readme-title'
  heading.append(iconElement(doc, 'document', { size: 16, className: 'rd-icon' }), link(doc, href(routeTo(path)), baseName(path)))
  const body = element(doc, 'div')
  section.append(heading, body)
  return { section, body }
}

/** The hidden slot rendered Markdown replaces the source in. */
export function markdownSlot(doc: Document): HTMLElement {
  const slot = element(doc, 'div', 'rd-markdown')
  slot.dataset.markdown = ''
  slot.hidden = true
  return slot
}
