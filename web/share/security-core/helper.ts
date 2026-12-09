// redrop's key intake helper, on an artifact's origin (DESIGN.md "Where the
// key goes in the browser"). The page /__redrop/e2e-intake is opened only by
// the app origin's intake page. It takes one non-extractable HKDF CryptoKey,
// from the window that opened it and only if that window is on the app
// origin, stores it as this origin's intake key (the viewer adopts it once it
// passes the artifact's key check), answers, and closes. It never sees the
// key's text.
import { INTAKE_KEY, type KeyStore } from './key-store.ts'
import { HANDOFF_MS, INTAKE_MESSAGES } from './protocol.ts'

export const HELPER_TEXT = {
  alone: 'This window works only when an encrypted link opens it. Open the complete link you were given.',
  storage: 'This browser doesn\'t let the page keep the key, so it can\'t be opened here.',
}

export interface OpenerLike {
  postMessage(message: unknown, targetOrigin: string): void
}

// The helper page's window, as far as the script reads it.
export interface HelperWindow {
  readonly opener: OpenerLike | null
  addEventListener(type: 'message', fn: (event: { data: unknown; origin: string; source: unknown }) => void): void
  close(): void
  setTimeout(fn: () => void, ms: number): number
  clearTimeout(id: number): void
}

export interface HelperElements {
  page: { getAttribute(name: string): string | null } | null
  message: { textContent: string | null } | null
}

// acceptable reports a key the helper may store: a non-extractable secret
// HKDF CryptoKey. Key text, or a key the page could read out, never is.
function acceptable(key: unknown): key is CryptoKey {
  return key instanceof CryptoKey && !key.extractable && key.type === 'secret' && !!key.algorithm && key.algorithm.name === 'HKDF'
}

export function startHelper(win: HelperWindow, els: HelperElements, keys: KeyStore, now: () => number): void {
  const say = (text: string) => {
    if (els.message) els.message.textContent = text
  }
  const app = els.page?.getAttribute('data-app') ?? null
  const opener = win.opener
  if (!opener || !app) {
    say(HELPER_TEXT.alone)
    return
  }
  const reply = (type: string) => {
    try {
      opener.postMessage({ type }, app)
    } catch {
      // The opener went away.
    }
  }
  let done = false
  const timer = win.setTimeout(() => {
    done = true
    say(HELPER_TEXT.alone)
  }, HANDOFF_MS)

  win.addEventListener('message', e => {
    // Only the opener, on the app origin; one key at most.
    if (done || e.source !== opener || e.origin !== app || !e.data) return
    const data = e.data as { type?: unknown; key?: unknown }
    if (data.type !== INTAKE_MESSAGES.key) return
    if (!acceptable(data.key)) {
      reply(INTAKE_MESSAGES.refused)
      return
    }
    done = true
    win.clearTimeout(timer)
    keys.put(INTAKE_KEY, data.key, now()).then(() => {
      reply(INTAKE_MESSAGES.stored)
      win.close()
    }, () => {
      say(HELPER_TEXT.storage)
      reply(INTAKE_MESSAGES.storage)
    })
  })
  reply(INTAKE_MESSAGES.ready)
}
