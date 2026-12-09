// The folder column's on-demand expansion. Server-rendered rows are links;
// this adds a disclosure button to each directory that fetches that one
// directory's page of children from the browse endpoint's JSON form. No
// tree is downloaded up front, and at most two requests are open per tab.
import { iconElement } from '../../shared/ui/icon-element.ts'
import type { IconName } from '../../shared/ui/icons.ts'
import { PREVIEW_LIMITS } from '../code/policy.ts'
import { Scope, type Dispose, type Timers } from '../lifecycle.ts'
import { hasUnsafeUrlCharacter } from '../url-safety.ts'

export interface TreeEntry {
  readonly name: string
  readonly dir: boolean
  readonly size: number
  /** The code browser view; "" when the name cannot be browsed. */
  readonly browse: string
  readonly raw: string
  readonly tree: string
}

export interface TreePage {
  readonly entries: readonly TreeEntry[]
  readonly next: string
}

const BROWSE_PREFIX = '/__redrop/browse/'
const MAX_NAME = 1024
const MAX_URL = 8192
const MAX_RESPONSE_CHARS = 4 << 20

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** An origin-relative URL with one leading slash and nothing a browser would reinterpret. */
function isLocalURL(value: unknown, prefix = '/'): value is string {
  return typeof value === 'string' && value.length <= MAX_URL && value.startsWith(prefix) &&
    !value.startsWith('//') && !/\s/.test(value) && !hasUnsafeUrlCharacter(value)
}

const isTreeURL = (value: unknown): value is string =>
  value === '' || (isLocalURL(value, BROWSE_PREFIX) && value.includes('redrop-format=tree'))

function decodeEntry(value: unknown): TreeEntry | null {
  if (!isRecord(value)) return null
  const { name, dir, size, browse } = value
  const raw = value.raw ?? ''
  const tree = value.tree ?? ''
  if (typeof name !== 'string' || name === '' || name.length > MAX_NAME || name.includes('/')) return null
  if (typeof dir !== 'boolean' || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return null
  if (!(browse === '' || isLocalURL(browse, BROWSE_PREFIX)) || !(raw === '' || isLocalURL(raw)) || !isTreeURL(tree)) return null
  if (dir ? raw !== '' : tree !== '') return null
  return { name, dir, size, browse: browse as string, raw: raw as string, tree: tree as string }
}

/** Decode the server's JSON listing, or null for anything else. */
export function decodeTreePage(text: string): TreePage | null {
  if (text.length > MAX_RESPONSE_CHARS) return null
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(value) || !Array.isArray(value.entries) || value.entries.length > PREVIEW_LIMITS.directoryEntries || !isTreeURL(value.next)) return null
  const entries: TreeEntry[] = []
  for (const item of value.entries) {
    const entry = decodeEntry(item)
    if (!entry) return null
    entries.push(entry)
  }
  return { entries, next: value.next }
}

/** Counts open tree requests for the whole tab. */
export class RequestBudget {
  #open = 0
  readonly max: number

  constructor(max: number = PREVIEW_LIMITS.directoryRequests) {
    this.max = max
  }

  tryAcquire(): Dispose | null {
    if (this.#open >= this.max) return null
    this.#open++
    let released = false
    return () => {
      if (!released) this.#open--
      released = true
    }
  }
}

export type TreeFetchResult = { readonly ok: true; readonly page: TreePage } | { readonly ok: false; readonly message: string }

export interface TreeOptions {
  readonly root: HTMLElement
  readonly fetch: typeof fetch
  readonly timers: Timers
  readonly budget: RequestBudget
  readonly say: (message: string) => void
}

async function fetchTreePage(url: string, options: TreeOptions, signal: AbortSignal): Promise<TreeFetchResult> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal.addEventListener('abort', abort)
  const timer = options.timers.setTimeout(abort, PREVIEW_LIMITS.sourceFetchMs)
  try {
    const response = await options.fetch(url, { credentials: 'same-origin', redirect: 'error', signal: controller.signal })
    const type = response.headers.get('Content-Type') ?? ''
    if (!response.ok || !type.startsWith('application/json')) {
      return { ok: false, message: response.status === 403 ? 'Your access to this page has ended. Reload it to continue.' : 'This folder could not be loaded.' }
    }
    const page = decodeTreePage(await response.text())
    return page ? { ok: true, page } : { ok: false, message: 'This folder could not be loaded.' }
  } catch {
    return { ok: false, message: signal.aborted ? '' : 'This folder could not be loaded. Check your connection and try again.' }
  } finally {
    options.timers.clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

export function iconFor(entry: Pick<TreeEntry, 'name' | 'dir'>): IconName {
  if (entry.dir) return 'folder'
  if (/\.(md|markdown|txt|log)$/i.test(entry.name)) return 'document'
  if (/\.(png|jpe?g|gif|webp|avif|svg|ico)$/i.test(entry.name)) return 'image'
  return 'file'
}

/** One row as Go renders it: icon, then a browse link, else a raw link. */
export function treeRow(doc: Document, entry: TreeEntry): HTMLLIElement {
  const item = doc.createElement('li')
  item.append(iconElement(doc, iconFor(entry), 16))
  const link = doc.createElement('a')
  link.textContent = entry.name + (entry.dir ? '/' : '')
  if (entry.browse) {
    link.href = entry.browse
    item.append(link)
  } else if (entry.raw) {
    link.href = entry.raw
    const note = doc.createElement('span')
    note.className = 'rd-meta'
    note.textContent = 'raw file'
    item.append(link, ' ', note)
  } else {
    item.append(entry.name + (entry.dir ? '/' : ''))
  }
  if (entry.dir && entry.tree) {
    item.dataset.treeDir = ''
    item.dataset.treeUrl = entry.tree
  }
  return item
}

/** Add disclosure buttons to the directory rows under `root`, now and as rows arrive. */
export function mountTree(options: TreeOptions): Dispose {
  const scope = new Scope()
  const aborter = new AbortController()
  scope.add(() => aborter.abort())
  const doc = options.root.ownerDocument

  const appendPage = (list: HTMLUListElement, page: TreePage) => {
    for (const entry of page.entries) {
      const row = treeRow(doc, entry)
      list.append(row)
      enhance(row)
    }
    if (page.next) list.append(moreRow(list, page.next))
  }

  const load = async (url: string, onPage: (page: TreePage) => void, busy: HTMLButtonElement): Promise<boolean> => {
    const release = options.budget.tryAcquire()
    if (!release) {
      options.say('Other folders are still loading. Try again in a moment.')
      return false
    }
    busy.disabled = true
    busy.setAttribute('aria-busy', 'true')
    try {
      const result = await fetchTreePage(url, options, aborter.signal)
      if (result.ok) onPage(result.page)
      else if (result.message) options.say(result.message)
      return result.ok
    } finally {
      release()
      busy.disabled = false
      busy.removeAttribute('aria-busy')
    }
  }

  const moreRow = (list: HTMLUListElement, url: string): HTMLLIElement => {
    const item = doc.createElement('li')
    const more = doc.createElement('button')
    more.type = 'button'
    more.className = 'rd-tree-more'
    more.textContent = 'More files'
    scope.listen(more, 'click', () => {
      void load(url, page => {
        item.remove()
        appendPage(list, page)
      }, more)
    })
    item.append(more)
    return item
  }

  const enhance = (row: HTMLElement) => {
    const url = row.dataset.treeUrl
    if (row.dataset.treeEnhanced !== undefined || !isTreeURL(url) || !url) return
    row.dataset.treeEnhanced = ''
    const name = row.querySelector('a')?.textContent ?? 'folder'
    const toggle = doc.createElement('button')
    toggle.type = 'button'
    toggle.className = 'rd-tree-toggle'
    toggle.setAttribute('aria-expanded', 'false')
    toggle.setAttribute('aria-label', `Show the files in ${name}`)
    let list: HTMLUListElement | null = null
    scope.listen(toggle, 'click', () => {
      if (list) {
        const open = toggle.getAttribute('aria-expanded') !== 'true'
        list.hidden = !open
        toggle.setAttribute('aria-expanded', String(open))
        return
      }
      const nested = doc.createElement('ul')
      nested.className = 'rd-tree-list'
      void load(url, page => {
        appendPage(nested, page)
        row.append(nested)
        list = nested
        toggle.setAttribute('aria-expanded', 'true')
      }, toggle)
    })
    row.prepend(toggle)
  }

  for (const row of options.root.querySelectorAll<HTMLElement>('li[data-tree-dir]')) enhance(row)
  return scope.dispose
}
