// Page data decoders. Go escapes every attribute it renders, but the values
// are still untrusted input to the scripts: a template change, a proxy or an
// artifact sharing the window could put anything there. Entries decode what
// they need here, and a feature whose data does not decode is not mounted, so
// the server-rendered page stays as it is.

// A version number as Go renders it: a positive decimal integer, no sign,
// exponent or leading zero, within the safe integer range.
const POSITIVE_INTEGER = /^[1-9][0-9]{0,15}$/

// An RFC 3339 UTC time as Go's iso helper renders it.
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/

export function decodeVersion(raw: string | null): number | null {
  if (raw === null || !POSITIVE_INTEGER.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) ? value : null
}

export function decodeTime(raw: string | null): Date | null {
  if (raw === null || !ISO_UTC.test(raw)) return null
  const at = new Date(raw)
  return Number.isFinite(at.getTime()) ? at : null
}

// One required element of a given type, by ID. Elements of another type are
// treated as missing: an ID clash must not hand a module the wrong node.
export function byId<T extends Element>(doc: Pick<Document, 'getElementById'>, id: string, type: { new (): T }): T | null {
  const element = doc.getElementById(id)
  return element instanceof type ? element : null
}

// Feedback form: its controls and the versions Go filed it against.
export interface FeedbackPageData {
  form: HTMLFormElement
  body: HTMLTextAreaElement
  name: HTMLInputElement
  send: HTMLButtonElement
  status: HTMLElement
  quoteBox: HTMLElement
  quoteText: HTMLElement
  unquote: HTMLButtonElement
  version: number // the version on this page
  current: number // the artifact's current version
}

export function decodeFeedback(doc: Pick<Document, 'getElementById'>): FeedbackPageData | null {
  const form = byId(doc, 'rd-fb', HTMLFormElement)
  const body = byId(doc, 'rd-fb-body', HTMLTextAreaElement)
  const name = byId(doc, 'rd-fb-name', HTMLInputElement)
  const send = byId(doc, 'rd-fb-send', HTMLButtonElement)
  const status = byId(doc, 'rd-fb-status', HTMLElement)
  const quoteBox = byId(doc, 'rd-fb-quote', HTMLElement)
  const quoteText = byId(doc, 'rd-fb-quote-text', HTMLElement)
  const unquote = byId(doc, 'rd-fb-unquote', HTMLButtonElement)
  if (!form || !body || !name || !send || !status || !quoteBox || !quoteText || !unquote) return null
  const version = decodeVersion(form.getAttribute('data-version'))
  const current = decodeVersion(form.getAttribute('data-current'))
  if (version === null || current === null) return null
  return { form, body, name, send, status, quoteBox, quoteText, unquote, version, current }
}

// Live row: present only while the owner's watch holds a lease.
export interface LivePageData {
  row: HTMLElement
  version: number // the version the page was rendered with
}

export function decodeLive(doc: Pick<Document, 'getElementById'>): LivePageData | null {
  const row = byId(doc, 'rd-live', HTMLElement)
  const version = row ? decodeVersion(row.getAttribute('data-version')) : null
  return row && version !== null ? { row, version } : null
}

// The info button and its panel.
// The info panel: its popover button, and the details toggle that stands in
// for the button without the Popover API (templates/panel.html).
export interface PanelPageData {
  button: HTMLButtonElement
  toggle: HTMLDetailsElement
  panel: HTMLElement
}

export function decodePanel(doc: Pick<Document, 'getElementById' | 'querySelector'>): PanelPageData | null {
  const panel = byId(doc, 'rd-info', HTMLElement)
  const button = doc.querySelector('button[popovertarget="rd-info"]')
  const toggle = doc.querySelector('details.rd-info-toggle')
  if (!panel || !(button instanceof HTMLButtonElement) || !(toggle instanceof HTMLDetailsElement)) return null
  return { button, toggle, panel }
}

// The plaintext viewer's artifact frame. Encrypted pages carry data-e2e and
// belong to the legacy viewer script; this entry never touches them.
export function decodePlainFrame(doc: Pick<Document, 'getElementById'>): HTMLIFrameElement | null {
  const frame = byId(doc, 'rd-frame', HTMLIFrameElement)
  if (!frame || frame.hasAttribute('data-e2e') || frame.getAttribute('src') === null) return null
  return frame
}

export type MediaKind = 'image' | 'video' | 'audio'

// The file page's single media preview.
export interface MediaPageData {
  card: HTMLElement
  preview: HTMLElement
  info: HTMLElement
  kind: MediaKind
}

export function decodeMedia(doc: Pick<Document, 'querySelector' | 'getElementById'>): MediaPageData | null {
  const preview = doc.querySelector('[data-file-viewer] [data-media]')
  const info = byId(doc, 'rd-media-info', HTMLElement)
  if (!(preview instanceof HTMLElement) || !info) return null
  const card = preview.closest('[data-file-viewer]')
  const kind = preview.getAttribute('data-media')
  if (!(card instanceof HTMLElement) || (kind !== 'image' && kind !== 'video' && kind !== 'audio')) return null
  // The element must match the declared kind exactly.
  const tag = { image: 'IMG', video: 'VIDEO', audio: 'AUDIO' }[kind]
  const media = preview.querySelector('img,video,audio')
  if (!media || media.tagName !== tag) return null
  return { card, preview, info, kind }
}
