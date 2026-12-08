// redrop's key intake on the app origin (DESIGN.md "Where the key goes in
// the browser"). An end-to-end encrypted link is
// https://<app>/e/<slug>#k=<key>[&<rest>]: no artifact runs on this origin,
// and no window an artifact holds can read this page's address. When the
// visitor presses Open, this page opens a small helper window on the
// artifact's origin and hands it a non-extractable CryptoKey by postMessage.
// Once the helper has stored it, this tab goes to the artifact.
//
// Security invariants:
// * The fragment and query leave the address bar first, before anything
//   else runs, so no later failure can leave the key there.
// * Only a non-extractable CryptoKey crosses origins, never the key's text,
//   and only to the popup this page opened, on the artifact's origin.
// * Messages are believed only from that popup and that origin.
// * The key's text goes into no request and no message.
import { importKey } from './keys.ts'
import { queryKeyAttempt, splitFragment } from './fragment.ts'

export const HELPER_PATH = '__redrop/e2e-intake'
const HANDOFF_MS = 30000

// Messages between the intake page and its helper.
export const READY = 'redrop-e2e-ready'
export const KEY = 'redrop-e2e-key'
export const STORED = 'redrop-e2e-stored'
export const STORAGE = 'redrop-e2e-storage'
export const REFUSED = 'redrop-e2e-refused'

export const INTAKE_TEXT = {
  query: 'This link\'s # was changed to ?, so the key in it was sent to this server as part of the address. Nothing was opened. Ask for the link again and open it exactly as you get it.',
  damaged: 'This link\'s key is damaged. Open the complete link you were given, including the part after #.',
  missing: 'This link\'s key is missing. Open the complete link you were given, including the part after #.',
  insecure: 'This page is end-to-end encrypted. Browsers decrypt only on secure (HTTPS) pages, so it can\'t be opened here.',
  opening: 'Opening the page…',
  storage: 'This browser doesn\'t let the page keep the key (some private windows block site storage), so it can\'t be opened here.',
  refused: 'The page could not take the key. Press Open to try again.',
  blocked: 'Your browser blocked the small window. Allow pop-ups for this site, then press Open again.',
  keeping: 'Keeping the key for the page…',
  timeout: 'The page could not be opened. Press Open to try again.',
  unavailable: 'This page could not be opened. Reload to try again.',
}

export interface PopupLike {
  postMessage(message: unknown, targetOrigin: string): void
}

// The intake page's window, as far as the script reads it.
export interface IntakeWindow {
  readonly location: { readonly pathname: string; readonly search: string; readonly hash: string; replace(url: string): void }
  readonly history: { replaceState(state: unknown, unused: string, url: string): void }
  readonly isSecureContext: boolean
  readonly crypto?: { readonly subtle?: unknown }
  addEventListener(type: 'message', fn: (event: { data: unknown; origin: string; source: unknown }) => void): void
  open(url: string, target: string, features: string): PopupLike | null
  setTimeout(fn: () => void, ms: number): number
  clearTimeout(id: number): void
}

// The page's elements (templates/intake.html).
export interface IntakeElements {
  page: { getAttribute(name: string): string | null } | null
  message: { textContent: string | null } | null
  button: { hidden: HTMLElement['hidden']; disabled: boolean; addEventListener(type: 'click', fn: () => void): void } | null
  note: { hidden: HTMLElement['hidden'] } | null
  // The button's paragraph. The shared stylesheet displays every button,
  // hidden or not, so the button is hidden through its paragraph.
  actions: { hidden: HTMLElement['hidden'] } | null
}

// artifactOrigin returns the origin of an artifact address "<origin>/", or
// null for anything else: the key goes only to that exact origin.
function artifactOrigin(raw: string | null): string | null {
  if (raw === null) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  return url.href === url.origin + '/' ? url.origin : null
}

// startIntake runs the intake page. It reads the fragment and query, then
// takes them off the address bar before anything else.
export function startIntake(win: IntakeWindow, els: IntakeElements): void {
  const loc = win.location
  const hash = loc.hash.slice(1)
  const query = loc.search.slice(1)
  win.history.replaceState(null, '', loc.pathname)

  const say = (text: string) => {
    if (els.message) els.message.textContent = text
  }
  const { page, button, note, actions } = els
  // The artifact's address, as Go renders it: an HTTP(S) origin and "/".
  const contentOrigin = artifactOrigin(page?.getAttribute('data-content') ?? null)
  if (!button || !note || !actions || contentOrigin === null) {
    say(INTAKE_TEXT.unavailable)
    return
  }
  const content = contentOrigin + '/'

  if (queryKeyAttempt(query)) return say(INTAKE_TEXT.query)
  const parts = splitFragment(hash)
  if (parts.damaged) return say(INTAKE_TEXT.damaged)
  if (!parts.key) return say(INTAKE_TEXT.missing)
  if (!win.isSecureContext || !win.crypto || !win.crypto.subtle) return say(INTAKE_TEXT.insecure)

  const rest = parts.rest
  let key: CryptoKey | null = null
  let popup: PopupLike | null = null
  let timer = 0
  const retry = (text: string) => {
    win.clearTimeout(timer)
    popup = null
    button.disabled = false
    say(text)
  }

  win.addEventListener('message', e => {
    // Only the helper this page opened, on the artifact's origin.
    if (!popup || e.source !== popup || e.origin !== contentOrigin || !e.data) return
    const type = (e.data as { type?: unknown }).type
    if (type === READY) {
      popup.postMessage({ type: KEY, key }, contentOrigin)
    } else if (type === STORED) {
      win.clearTimeout(timer)
      say(INTAKE_TEXT.opening)
      loc.replace(content + (rest ? '#' + rest : ''))
    } else if (type === STORAGE) {
      retry(INTAKE_TEXT.storage)
    } else if (type === REFUSED) {
      retry(INTAKE_TEXT.refused)
    }
  })

  button.addEventListener('click', () => {
    if (!key || popup) return
    popup = win.open(content + HELPER_PATH, '_blank', 'popup,width=480,height=320')
    if (!popup) {
      retry(INTAKE_TEXT.blocked)
      return
    }
    button.disabled = true
    say(INTAKE_TEXT.keeping)
    timer = win.setTimeout(() => retry(INTAKE_TEXT.timeout), HANDOFF_MS)
  })

  importKey(parts.key).then(k => {
    key = k
    button.hidden = false
    actions.hidden = false
    note.hidden = false
  }, () => say(INTAKE_TEXT.damaged))
}
