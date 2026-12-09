// The encrypted viewer's bootstrap (DESIGN.md "Where the key goes in the
// browser", "Viewing"). The key never reaches this origin as text: the link
// is the app origin's intake page, which hands a non-extractable CryptoKey
// through a helper window to this origin's IndexedDB as the intake key. The
// viewer adopts it once it passes the key check, decrypts the manifest (which
// checks the content before anything is framed), registers the decrypting
// worker, gives it the key, arms the navigation guard, and only then points
// the frame at the version space.
//
// Security invariants:
// * Every refusal happens before any fetch, key use or frame: a key-like
//   path, query or fragment, key text on this origin, no guard, no secure
//   context. Each one takes the fragment off the address bar first.
// * The frame gets a src only after the guard is armed, as the very last
//   step; every failure leaves it empty (fail closed).
// * The UI gets an EncryptedSession: the title and, for a file artifact, a
//   decrypted download. It never gets the CryptoKey.
import { codeOf } from './errors.ts'
import { keyCheck } from './keys.ts'
import { fileBinding, manifestBinding, openBytes } from './decrypt.ts'
import { hasEncodedFragment, queryKeyAttempt, splitFragment } from './fragment.ts'
import { INTAKE_KEY, type KeyStore } from './key-store.ts'
import { parseManifest, type Manifest } from './manifest.ts'
import { marked } from './address.ts'
import { KEY_MESSAGE, NEED_KEY_MESSAGE, VERSIONS_PATH, WORKER_URL, versionURL } from './protocol.ts'
import type { FailureCode } from './messages.ts'
import type { Guard } from './guard.ts'
import type { EncryptedPage } from './page.ts'

export interface WorkerLike {
  readonly state?: string
  postMessage(message: unknown): void
  addEventListener?(type: 'statechange', fn: () => void): void
}

export interface RegistrationLike {
  readonly installing: WorkerLike | null
  readonly waiting: WorkerLike | null
  readonly active: WorkerLike | null
}

export interface WorkerContainer {
  addEventListener(type: 'message', fn: (event: { data: unknown; source: unknown }) => void): void
  startMessages(): void
  register(url: string, options: { scope: string; updateViaCache: 'none' }): Promise<RegistrationLike>
}

// The viewer page's window, as far as the bootstrap reads it.
export interface ViewerWindow {
  readonly location: { readonly pathname: string; readonly search: string; readonly hash: string; reload(): void }
  readonly history: { readonly state: unknown; replaceState(state: unknown, unused: string, url: string): void }
  readonly isSecureContext: boolean
  readonly crypto?: { readonly subtle?: unknown }
  readonly navigator: { readonly serviceWorker?: WorkerContainer }
  fetch(url: string, init: RequestInit): Promise<Response>
  addEventListener(type: 'hashchange', fn: () => void): void
}

// A file artifact's one file, for the panel's Download button.
export interface DecryptedFile {
  readonly name: string
  download(): Promise<Blob>
}

// EncryptedSession is all the UI learns from the bootstrap.
export interface EncryptedSession {
  readonly title: string
  readonly file: DecryptedFile | null
}

export interface Failure {
  code: FailureCode
}

export interface ViewerOptions {
  win: ViewerWindow
  page: EncryptedPage | null // null: the page's data did not decode
  frame: { src: string }
  guard: Guard | null
  replace: (url: string) => void // the address writer; see addressWriter
  keys: KeyStore
  now: () => number
  onSession(session: EncryptedSession): void
  onFailure(failure: Failure): void
}

// addressWriter is how the viewer changes its own address: through the guard
// when there is one, else (where the viewer then opens nothing) directly.
export function addressWriter(win: Pick<ViewerWindow, 'history'>, guard: Guard | null): (url: string) => void {
  if (guard) return url => guard.replace(url)
  return url => win.history.replaceState(win.history.state, '', url)
}

class ViewerFailure extends Error {
  readonly failure: Failure
  constructor(code: FailureCode) {
    super(code)
    this.failure = { code }
  }
}

const fail = (code: FailureCode) => new ViewerFailure(code)

// failureOf maps anything a step threw to what the page says.
function failureOf(error: unknown): Failure {
  if (error instanceof ViewerFailure) return error.failure
  const code = codeOf(error)
  if (code === 'auth' || code === 'format' || code === 'manifest') return { code: 'integrity' }
  if (code === 'key' || code === 'storage') return { code }
  return { code: 'other' }
}

function httpFailure(status: number): ViewerFailure {
  if (status === 403) return fail('ended')
  if (status === 404) return fail('gone')
  return fail('other')
}

// activeWorker waits for the registration's newest worker to activate. A
// worker that becomes redundant (replaced by another release's) falls back to
// whatever is active.
function activeWorker(reg: RegistrationLike): Promise<WorkerLike> {
  return new Promise((resolve, reject) => {
    const next = reg.installing ?? reg.waiting
    if (!next) {
      if (reg.active) resolve(reg.active)
      else reject(fail('worker'))
      return
    }
    next.addEventListener?.('statechange', () => {
      if (next.state === 'activated') resolve(next)
      else if (next.state === 'redundant') {
        if (reg.active) resolve(reg.active)
        else reject(fail('worker'))
      }
    })
  })
}

// bootEncryptedViewer runs the bootstrap: it refuses every key attempt the
// viewer must not act on, then opens the page. It settles once the frame is
// set or a failure was reported.
export async function bootEncryptedViewer(o: ViewerOptions): Promise<void> {
  const loc = o.win.location
  // The viewer never changes the fragment with an event (replaceState fires
  // none), so a hashchange is the visitor's: a pasted link or an edited page.
  // Start over with it. Until the frame exists that is safe, since nothing
  // but the viewer runs here; once it exists the guard refuses the change.
  o.win.addEventListener('hashchange', () => loc.reload())
  const admitted = refuseKeyAttempts(o)
  if (admitted) await open(o, admitted.guard, admitted.rest)
}

// refuseKeyAttempts reports a failure and returns null for an address the
// viewer must not open: any key attempt, or no guard. Each refusal takes the
// fragment off the address bar first. Otherwise it leaves the live viewer at
// its marked address and returns the guard and the fragment's page part.
function refuseKeyAttempts(o: ViewerOptions): { guard: Guard; rest: string } | null {
  const { guard, replace } = o
  const loc = o.win.location
  // Any fragment that could hold a key is a key attempt: a good key, or a
  // damaged one whose text must go nowhere (review 33 re-check B-2b').
  const parts = splitFragment(loc.hash.slice(1))
  const rest = parts.rest
  // The address without the key, at the live viewer's marked URL.
  const clean = loc.pathname + marked(loc.search) + (rest ? '#' + rest : '')
  const refuse = (code: FailureCode) => {
    o.onFailure({ code })
    return null
  }

  if (hasEncodedFragment(loc.pathname)) {
    // The link's # became %23: its key is in the path. The server answers
    // these itself; this is the viewer's own refusal.
    replace('/' + marked(''))
    return refuse('path')
  }
  if (queryKeyAttempt(loc.search.slice(1))) {
    // The link's # became ?: its key is in the query, which the frame's
    // address would carry (B-2b″). Refused before any key is used.
    replace(loc.pathname + marked(''))
    return refuse('query')
  }
  if (parts.damaged) {
    // No part of a damaged attempt goes anywhere, and a key stored on an
    // earlier visit doesn't open the page through it.
    replace(clean)
    return refuse('key')
  }
  if (!guard) {
    // Without the guard an open page could later see a full link opened in
    // this tab: open nothing (fail closed).
    replace(clean)
    return refuse('browser')
  }
  if (parts.key) {
    // Key text on this origin is never a link redrop gives out (links point
    // at the app origin's intake page). It goes nowhere, not even into the
    // key store.
    replace(clean)
    return refuse('key')
  }
  // The live viewer is always at its marked address before a frame exists.
  if (loc.search !== marked(loc.search)) replace(clean)
  return { guard, rest }
}

// open checks the page data and the browser, adopts or finds the key,
// decrypts the manifest, starts the worker, arms the guard and, last, points
// the frame at the version space.
async function open(o: ViewerOptions, guard: Guard, rest: string): Promise<void> {
  const { win } = o
  const report = (code: FailureCode) => o.onFailure({ code })
  const page = o.page
  if (!page) return report('page')
  const secure = win.isSecureContext && !!win.crypto && !!win.crypto.subtle && !!win.navigator.serviceWorker
  if (!secure) return report('insecure')
  const container = win.navigator.serviceWorker!

  // The frame's first page: a page in the fragment, else this path with the
  // artifact's own fragment.
  const target = rest.charAt(0) === '/'
    ? versionURL(page.version, rest.slice(1))
    : page.frameSrc + (rest ? '#' + rest : '')

  let key: CryptoKey | null = null
  const object = async (name: string): Promise<Uint8Array> => {
    const res = await win.fetch(versionURL(page.version, name), { credentials: 'same-origin', cache: 'no-store' })
    if (!res.ok) throw httpFailure(res.status)
    return new Uint8Array(await res.arrayBuffer())
  }
  const sendKey = (to: { postMessage(message: unknown): void }) => {
    to.postMessage({ type: KEY_MESSAGE, key, artifact: page.artifact })
  }

  // adopt takes the intake key the helper stored, if any, for this artifact
  // once it passes the key check; a wrong one is dropped, never kept. A fresh
  // hand-off comes before a key stored on an earlier visit.
  const adopt = async (): Promise<CryptoKey | null> => {
    const intake = await o.keys.get(INTAKE_KEY, o.now())
    if (!intake) return null
    await o.keys.remove(INTAKE_KEY)
    if ((await keyCheck(intake, page.artifact)) !== page.keyCheck) throw fail('wrongkey')
    await o.keys.put(page.artifact, intake, o.now())
    return intake
  }

  const startWorker = async (): Promise<WorkerLike> => {
    // A worker the browser stopped asks the open viewer pages for the key.
    container.addEventListener('message', event => {
      const data = event.data as { type?: unknown } | null
      const source = event.source as { postMessage?: unknown } | null
      if (data && data.type === NEED_KEY_MESSAGE && source && typeof source.postMessage === 'function' && key) {
        sendKey(source as { postMessage(message: unknown): void })
      }
    })
    container.startMessages()
    let reg: RegistrationLike
    try {
      reg = await container.register(WORKER_URL, { scope: VERSIONS_PATH, updateViaCache: 'none' })
    } catch {
      throw fail('worker')
    }
    return activeWorker(reg)
  }

  const session = (m: Manifest): EncryptedSession => {
    const entry = m.kind === 'file' ? m.byPath[m.entry] : undefined
    const file: DecryptedFile | null = entry
      ? {
          name: entry.path.slice(entry.path.lastIndexOf('/') + 1),
          download: async () => {
            const plain = await openBytes(await object(entry.object), key!, fileBinding(page.artifact, page.version, entry.path))
            return new Blob([plain], { type: entry.type })
          },
        }
      : null
    return { title: m.title, file }
  }

  try {
    const found = (await adopt()) ?? (await o.keys.get(page.artifact, o.now()))
    if (!found) throw fail('missing')
    key = found
    if ((await keyCheck(found, page.artifact)) !== page.keyCheck) {
      // A stored key that no longer matches is forgotten.
      o.keys.remove(page.artifact).catch(() => {})
      throw fail('wrongkey')
    }
    // Decrypting the manifest checks the content before anything is framed.
    const manifest = parseManifest(await openBytes(await object('manifest'), found, manifestBinding(page.artifact, page.version)))
    o.onSession(session(manifest))
    const worker = await startWorker()
    sendKey(worker)
    guard.arm(() => report('guard'))
    o.frame.src = target
  } catch (error) {
    report(failureOf(error).code)
  }
}
