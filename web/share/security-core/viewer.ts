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
import { keyCheck } from './keys.ts'
import { admitAddress, type AddressWindow } from './admit.ts'
import { fail, failureOf } from './failure.ts'
import { INTAKE_KEY, type KeyStore } from './key-store.ts'
import type { ManifestKind } from './manifest.ts'
import type { FailureCode } from './messages.ts'
import type { Guard } from './guard.ts'
import type { EncryptedPage } from './page.ts'
import { openSnapshot, type SnapshotListing } from './snapshot.ts'

export type { Failure } from './failure.ts'

// The worker's stable registration (DESIGN.md "Viewing"). Changing the URL or
// scope would strand workers already registered in visitors' browsers.
export const WORKER_URL = '/__redrop/e2e-sw.js'
export const WORKER_SCOPE = '/__redrop/v/'

// Messages between the viewer and the worker. Their shapes are a contract
// with workers and viewers of other releases (upgrades and rollbacks).
export const KEY_MESSAGE = 'redrop-e2e-key' // viewer → worker: {type, key, artifact}
export const NEED_KEY_MESSAGE = 'redrop-e2e-need-key' // worker → viewer: {type}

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
export interface ViewerWindow extends AddressWindow {
  readonly history: { readonly state: unknown; replaceState(state: unknown, unused: string, url: string): void }
  readonly isSecureContext: boolean
  readonly crypto?: { readonly subtle?: unknown }
  readonly navigator: { readonly serviceWorker?: WorkerContainer }
  fetch(url: string, init: RequestInit): Promise<Response>
}

// A file artifact's one file, for the panel's Download button.
export interface DecryptedFile {
  readonly name: string
  download(): Promise<Blob>
}

// EncryptedSession is all the UI learns from the bootstrap: the title, the
// file artifact's download, and whether the version has a start page, which
// decides whether its files may be browsed (see the encrypted code browser).
export interface EncryptedSession {
  readonly title: string
  readonly file: DecryptedFile | null
  readonly kind: ManifestKind
  readonly hasEntry: boolean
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
  onFailure(failure: { code: FailureCode }): void
}

// addressWriter is how the viewer changes its own address: through the guard
// when there is one, else (where the viewer then opens nothing) directly.
export function addressWriter(win: Pick<ViewerWindow, 'history'>, guard: Guard | null): (url: string) => void {
  if (guard) return url => guard.replace(url)
  return url => win.history.replaceState(win.history.state, '', url)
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

// bootEncryptedViewer runs the bootstrap. It settles once the frame is set
// or a failure was reported.
export async function bootEncryptedViewer(o: ViewerOptions): Promise<void> {
  const { win, replace } = o
  const report = (code: FailureCode) => o.onFailure({ code })
  const address = admitAddress(win, o.guard, replace)
  if (!address.ok) return report(address.code)
  const { guard, rest } = address
  const page = o.page
  if (!page) return report('page')
  const secure = win.isSecureContext && !!win.crypto && !!win.crypto.subtle && !!win.navigator.serviceWorker
  if (!secure) return report('insecure')
  const container = win.navigator.serviceWorker!

  // The frame's first page: a page in the fragment, else this path with the
  // artifact's own fragment.
  const target = rest.charAt(0) === '/'
    ? '/__redrop/v/' + page.version + rest
    : page.frameSrc + (rest ? '#' + rest : '')

  let key: CryptoKey | null = null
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
      reg = await container.register(WORKER_URL, { scope: WORKER_SCOPE, updateViaCache: 'none' })
    } catch {
      throw fail('worker')
    }
    return activeWorker(reg)
  }

  const session = (m: SnapshotListing, read: (path: string) => Promise<ReadableStream<Uint8Array>>): EncryptedSession => {
    const entry = m.kind === 'file' ? m.files.find(f => f.path === m.entry) : undefined
    const file: DecryptedFile | null = entry
      ? {
          name: entry.path.slice(entry.path.lastIndexOf('/') + 1),
          download: async () => new Blob([await new Response(await read(entry.path)).arrayBuffer()], { type: entry.type }),
        }
      : null
    return { title: m.title, file, kind: m.kind, hasEntry: m.entry !== '' }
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
    const snapshot = openSnapshot({ fetch: (url, init) => win.fetch(url, init), key: found, artifact: page.artifact, version: page.version })
    o.onSession(session(await snapshot.listing(), path => snapshot.read(path)))
    const worker = await startWorker()
    sendKey(worker)
    guard.arm(() => report('guard'))
    o.frame.src = target
  } catch (error) {
    report(failureOf(error).code)
  }
}
