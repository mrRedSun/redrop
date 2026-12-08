// Decoders for the code browser page (browse.html). Go escapes every value,
// but scripts still treat them as untrusted: each URL must be the exact kind
// of redrop path it claims to be, or the feature using it is not mounted.
import { decodeVersion } from '../page-data.ts'
import { hasUnsafeUrlCharacter } from '../url-safety.ts'

const WORKER_URL = /^\/__redrop\/assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8,64}\.js$/
const SOURCE_URL = /^\/__redrop\/source\/[^?#\s]+\?redrop-version=[1-9][0-9]{0,15}$/
const ETAG = /^"[0-9a-f]{64}"$/
const MAX_IMAGES = 1000
const MAX_PATH = 1024

export interface BrowsePageData {
  readonly main: HTMLElement
  readonly version: number
  /** The artifact page path the view shows, for feedback. */
  readonly page: string
  /** Version-pinned links may be offered: older versions are viewable. */
  readonly pin: boolean
  readonly highlightWorker: string | null
  readonly markdownWorker: string | null
}

/** A text file as the page rendered it: its source endpoint and snapshot. */
export interface TextData {
  readonly section: HTMLElement
  readonly name: string
  readonly source: string
  readonly etag: string
  readonly size: number
  readonly complete: boolean
}

export interface FileData extends TextData {
  /** The <code> element holding the numbered lines; null for empty and binary files. */
  readonly code: HTMLElement | null
  readonly region: HTMLElement | null
  readonly actions: HTMLElement
  readonly status: HTMLElement
  readonly truncated: HTMLElement | null
}

export interface MarkdownSlot {
  readonly slot: HTMLElement
  /** Snapshot image files rendered Markdown may show. */
  readonly images: ReadonlySet<string>
}

const local = (value: string | null): value is string =>
  value !== null && value.startsWith('/') && !value.startsWith('//') && !/\s/.test(value) && !hasUnsafeUrlCharacter(value)

function size(raw: string | null): number | null {
  if (raw === null || !/^(0|[1-9][0-9]{0,15})$/.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) ? value : null
}

export function decodeBrowsePage(doc: Pick<Document, 'querySelector'>): BrowsePageData | null {
  const main = doc.querySelector('main[data-browse]')
  if (!(main instanceof HTMLElement)) return null
  const version = decodeVersion(main.getAttribute('data-version'))
  const page = main.getAttribute('data-page')
  if (version === null || !local(page)) return null
  const worker = (name: string) => {
    const url = main.getAttribute(name)
    return url !== null && WORKER_URL.test(url) ? url : null
  }
  return {
    main, version, page, pin: main.hasAttribute('data-pin'),
    highlightWorker: worker('data-highlight-worker'), markdownWorker: worker('data-markdown-worker'),
  }
}

function decodeText(section: HTMLElement): TextData | null {
  const name = section.getAttribute('data-name')
  const source = section.getAttribute('data-source')
  const etag = section.getAttribute('data-etag')
  const bytes = size(section.getAttribute('data-size'))
  if (!name || name.length > MAX_PATH || hasUnsafeUrlCharacter(name) || source === null || !SOURCE_URL.test(source) ||
    etag === null || !ETAG.test(etag) || bytes === null) return null
  return { section, name, source, etag, size: bytes, complete: section.hasAttribute('data-complete') }
}

export function decodeFile(root: ParentNode): FileData | null {
  const section = root.querySelector('section[data-file]')
  if (!(section instanceof HTMLElement)) return null
  const text = decodeText(section)
  const actions = section.querySelector('[data-file-actions]')
  const status = section.querySelector('#rd-status')
  if (!text || !(actions instanceof HTMLElement) || !(status instanceof HTMLElement)) return null
  const code = section.querySelector('#rd-code pre > code')
  const region = section.querySelector('#rd-code')
  const truncated = section.querySelector('#rd-truncated')
  return {
    ...text, actions, status,
    code: code instanceof HTMLElement ? code : null,
    region: region instanceof HTMLElement ? region : null,
    truncated: truncated instanceof HTMLElement ? truncated : null,
  }
}

export function decodeReadme(root: ParentNode): (TextData & { readonly pre: HTMLElement }) | null {
  const section = root.querySelector('section[data-readme]')
  if (!(section instanceof HTMLElement)) return null
  const text = decodeText(section)
  const pre = section.querySelector('pre[data-text]')
  return text && pre instanceof HTMLElement ? { ...text, pre } : null
}

/** The rendered-Markdown slot of a section, present only when rendering was chosen. */
export function decodeMarkdownSlot(section: ParentNode): MarkdownSlot | null {
  const slot = section.querySelector('[data-markdown]')
  if (!(slot instanceof HTMLElement)) return null
  let images: unknown
  try {
    images = JSON.parse(slot.getAttribute('data-images') ?? '')
  } catch {
    return null
  }
  if (!Array.isArray(images) || images.length > MAX_IMAGES) return null
  const paths = images.filter((path): path is string => typeof path === 'string' && path.length <= MAX_PATH && !hasUnsafeUrlCharacter(path))
  return paths.length === images.length ? { slot, images: new Set(paths) } : null
}
