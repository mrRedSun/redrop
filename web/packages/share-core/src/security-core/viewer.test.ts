// Unit test for the encrypted viewer's bootstrap and navigation guard
// (security-core/viewer.ts, guard.ts, follow.ts and start.ts; DESIGN.md
// "End-to-end encrypted links", "Keys and links" and "Viewing"). It runs the
// same wiring as entries/encrypted.ts against a fake viewer page, a fake
// service worker container, a fake key store and a fake server holding the
// Go vectors. A "browser" outlives page loads, so a test follows the viewer
// through its own reload. The frame records every URL it is given, so the
// tests can show it never sees the key, and the key never sits in
// sessionStorage or the address bar. These are the legacy viewer.js VM
// tests, ported scenario for scenario, plus the session boundary.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { E2EError } from './errors.ts'
import { installGuard, type GuardWindow } from './guard.ts'
import type { KeyStore } from './key-store.ts'
import { startEncryptedViewer, type EncryptedViewerOptions } from './start.ts'
import type { EncryptedSession } from './viewer.ts'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
const vectors = JSON.parse(read('../../../../../internal/e2e/testdata/vectors.json')) as {
  key: string; artifact: string; key_check: string; objects: Array<{ type: number; version: number; path: string; plaintext?: string; object: string }>
}
const ORIGIN = 'https://amber-otter-quilt-river.usercontent.example'
const OTHER_KEY = 'A'.repeat(43)

// The stored objects of every vector version, by "<version>/<name>".
const stored = (() => {
  const bytes = (b64: string) => Uint8Array.from(Buffer.from(b64, 'base64'))
  const out = new Map<string, Uint8Array>()
  for (const manifest of vectors.objects.filter((o) => o.type === 1)) {
    const v = manifest.version
    out.set(`${v}/manifest`, bytes(manifest.object))
    const m = JSON.parse(Buffer.from(manifest.plaintext!, 'base64').toString('utf8')) as { files: Array<{ path: string; object: string }> }
    for (const f of m.files) out.set(`${v}/${f.object}`, bytes(vectors.objects.find((o) => o.version === v && o.path === f.path)!.object))
  }
  return out
})()

type Listener = (e?: unknown) => void

class El {
  listeners: Record<string, Listener[]> = {}
  attrs: Record<string, string> = {}
  hidden = true
  textContent = ''
  title = ''
  srcs: string[] = []
  removed = false
  constructor(attrs: Record<string, string> = {}) { this.attrs = attrs }
  getAttribute(k: string) { return this.attrs[k] ?? null }
  addEventListener(type: string, fn: Listener) { (this.listeners[type] ??= []).push(fn) }
  removeEventListener() {}
  dispatch(type: string, e?: unknown) { for (const fn of this.listeners[type] ?? []) fn(e) }
  set src(v: string) { this.srcs.push(v) }
  get src() { return this.srcs[this.srcs.length - 1] ?? '' }
}

// What a browser keeps between the viewer's page loads on one origin.
type Browser = {
  keys: Map<string, CryptoKey>
  session: Map<string, string> // must stay empty: the key text is never kept
  storageFails?: boolean
  reads?: number // key store reads
}
const newBrowser = (): Browser => ({ keys: new Map(), session: new Map() })

// The Navigation API as the guard uses it, per page, so a test can tamper
// with one page's prototypes the way an artifact could.
function navigationAPI() {
  class PageEvent extends Event {
    stoppedNow = false
    get cancelable() { return super.cancelable }
    stopImmediatePropagation() { this.stoppedNow = true; super.stopImmediatePropagation() }
    preventDefault() { super.preventDefault() }
  }
  // The DOM standard's order at the target: every capturing listener, then
  // the others, each in the order added; stopImmediatePropagation ends it.
  // (Chromium runs them in the order added, whatever the phase.)
  type Entry = { fn: (e: Event) => void; capture: boolean }
  class EventTarget {
    #listeners: Entry[] = []
    addEventListener(_type: string, fn: (e: Event) => void, opts?: boolean | { capture?: boolean }) {
      this.#listeners.push({ fn, capture: opts === true || (typeof opts === 'object' && !!opts.capture) })
    }
    dispatchEvent(e: PageEvent) {
      for (const phase of [true, false]) {
        for (const l of this.#listeners.filter((x) => x.capture === phase)) {
          if (e.stoppedNow) return !e.defaultPrevented
          l.fn(e)
        }
      }
      return !e.defaultPrevented
    }
  }
  class NavigationDestination {
    readonly #url: string
    readonly #same: boolean
    constructor(url: string, same: boolean) { this.#url = url; this.#same = same }
    get url() { return this.#url }
    get sameDocument() { return this.#same }
  }
  class NavigateEvent extends PageEvent {
    readonly #dest: NavigationDestination
    constructor(dest: NavigationDestination, cancelable: boolean) { super('navigate', { cancelable }); this.#dest = dest }
    get destination() { return this.#dest }
  }
  return { PageEvent, NavigationDestination, NavigateEvent, EventTarget, navigation: new EventTarget() }
}

type PageOptions = { start: string; secure?: boolean; noNavigation?: boolean; manifest?: (b: Uint8Array) => Uint8Array; attrs?: Record<string, string>; version?: number }

function page(browser: Browser, opts: PageOptions) {
  const top = new URL(opts.start, ORIGIN)
  const location = {
    origin: ORIGIN, pathname: top.pathname, search: top.search, hash: top.hash,
    get href() { return ORIGIN + this.pathname + this.search + this.hash },
    reload: () => reloads.push(1),
  }
  const api = navigationAPI()
  // navigate fires the navigate event for a same-document change to url,
  // like the browser, and applies it unless a listener cancelled it.
  const navigate = (url: string) => {
    const u = new URL(url, ORIGIN)
    const go = api.navigation.dispatchEvent(new api.NavigateEvent(new api.NavigationDestination(u.href, true), true))
    if (go) Object.assign(location, { pathname: u.pathname, search: u.search, hash: u.hash })
    return go
  }
  // The server's frame address never holds the live viewer's marker.
  const own = new URLSearchParams(top.search)
  own.delete('redrop-e2e')
  const version = opts.version ?? 3
  const frame = new El({
    'data-e2e': '', 'data-src': `/__redrop/v/${version}${top.pathname}${own.size ? '?' + own : ''}`, 'data-artifact': vectors.artifact,
    'data-version': String(version), 'data-current': '3', 'data-key-check': vectors.key_check, ...opts.attrs,
  })
  let frameWin: { location: URL } | null = null
  Object.defineProperty(frame, 'contentWindow', {
    get: () => ({
      get location() { return frameWin!.location },
      get navigation() { return undefined },
      addEventListener() {}, removeEventListener() {},
    }),
  })
  const note = new El()
  const doc = Object.assign(new El(), {
    title: '',
    visibilityState: 'visible',
    querySelectorAll: (sel: string) => (sel.includes('iframe') && !frame.removed ? [frame] : []),
  })
  const replaced: string[] = []
  const reloads: number[] = []
  const posted: Array<{ type: string; key: unknown; artifact: string }> = []
  const registered: unknown[] = []
  const sessions: EncryptedSession[] = []
  const swListeners: Record<string, Listener[]> = {}
  const windowListeners: Record<string, Listener[]> = {}
  const activeWorker = { state: 'activated', postMessage: (m: { type: string; key: unknown; artifact: string }) => posted.push(m) }
  const fetched: string[] = []
  class History {
    get state() { return null }
    replaceState(_s: unknown, _t: string, url: string) {
      if (navigate(url)) replaced.push(url)
    }
    pushState() { throw new Error('the viewer must never push history entries') }
  }
  // Reflect is the window's own, so a test can replace its apply.
  const reflect = { apply: Reflect.apply }
  const win = {
    document: doc, location, URL,
    isSecureContext: opts.secure ?? true,
    crypto: globalThis.crypto,
    addEventListener(type: string, fn: Listener) { (windowListeners[type] ??= []).push(fn) },
    history: new History(), History, EventTarget: api.EventTarget, Reflect: reflect,
    Event: api.PageEvent, NavigateEvent: api.NavigateEvent, NavigationDestination: api.NavigationDestination,
    ...(opts.noNavigation ? {} : { navigation: api.navigation }),
    Document: { prototype: { querySelectorAll(this: { querySelectorAll(s: string): unknown }, sel: string) { return this.querySelectorAll(sel) } } },
    Element: { prototype: { remove(this: El) { this.removed = true } } },
    NodeList: { prototype: { get length() { return (this as unknown as unknown[]).length } } },
    sessionStorage: {
      getItem: (k: string) => browser.session.get(k) ?? null,
      setItem: (k: string, v: string) => void browser.session.set(k, v),
    },
    navigator: {
      serviceWorker: {
        addEventListener(type: string, fn: Listener) { (swListeners[type] ??= []).push(fn) },
        startMessages() {},
        register(url: string, o: unknown) {
          registered.push([url, o])
          return Promise.resolve({ installing: null, waiting: null, active: activeWorker })
        },
      },
    },
    fetch: async (url: string) => {
      fetched.push(url)
      const m = /^\/__redrop\/v\/([0-9]+)\/(.+)$/.exec(url)
      const bytes = m && stored.get(`${m[1]}/${m[2]}`)
      if (!bytes) return new Response('Not found', { status: 404 })
      const served = m[2] === 'manifest' && opts.manifest ? opts.manifest(bytes) : bytes
      return new Response(served as Uint8Array<ArrayBuffer>, { status: 200 })
    },
  }
  // The browser's IndexedDB, as the viewer sees it through the key store
  // (the real one is tested in crypto.test.ts).
  const keys: KeyStore = {
    put: async (artifact, key) => {
      if (browser.storageFails) throw new E2EError('storage', 'IndexedDB refused')
      browser.keys.set(artifact, key)
    },
    get: async (artifact) => {
      browser.reads = (browser.reads ?? 0) + 1
      return browser.keys.get(artifact) ?? null
    },
    remove: async (artifact) => void browser.keys.delete(artifact),
  }
  // As entries/encrypted.ts: the guard first, synchronously, then the wiring.
  const guard = installGuard(win as unknown as GuardWindow)
  void startEncryptedViewer({
    win: win as unknown as EncryptedViewerOptions['win'],
    doc: doc as unknown as EncryptedViewerOptions['doc'],
    frame: frame as unknown as EncryptedViewerOptions['frame'],
    note: note as unknown as EncryptedViewerOptions['note'],
    guard,
    keys,
    now: Date.now,
    timers: { setInterval: () => 0, clearInterval() {} },
    onSession: (s) => sessions.push(s),
  })
  return {
    frame, note, doc, replaced, reloads, posted, registered, fetched, win, api, sessions, reflect,
    get href() { return location.pathname + location.search + location.hash },
    // visit opens url in this tab, like the address bar: a new document
    // unless only the fragment changes, which is this page's navigation.
    visit(url: string) {
      const u = new URL(url, ORIGIN)
      if (u.pathname !== location.pathname || u.search !== location.search) return 'new document'
      if (!navigate(url)) return 'cancelled'
      for (const fn of windowListeners.hashchange ?? []) fn()
      return 'changed'
    },
    // watch adds a navigate listener the way the artifact would, after the
    // frame exists, and returns every URL it saw.
    watch(capture = false) {
      const seen: string[] = []
      api.navigation.addEventListener('navigate', (e) => seen.push((e as InstanceType<typeof api.NavigateEvent>).destination.url), capture)
      return seen
    },
    // settled waits for the boot to reload, frame the page, or show a
    // message. The bound only catches a hang.
    async settled() {
      for (let i = 0; i < 6000 && frame.srcs.length === 0 && note.hidden && reloads.length === 0; i++) await new Promise((r) => setTimeout(r, 5))
    },
    load(url: string) {
      frameWin = { location: new URL(url, ORIGIN) }
      frame.dispatch('load')
    },
    hashchange() { for (const fn of windowListeners.hashchange ?? []) fn() },
    workerAsks() {
      const answered: unknown[] = []
      for (const fn of swListeners.message ?? []) fn({ data: { type: 'redrop-e2e-need-key' }, source: { postMessage: (m: unknown) => answered.push(m) } })
      return answered
    },
  }
}

const anyKey = (s: string) => s.includes(vectors.key) || s.includes('#k=')

// intakeKey is the CryptoKey the app origin's intake hands over for text.
const intakeKey = (text: string) => {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '='
  return crypto.subtle.importKey('raw', Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), 'HKDF', false, ['deriveBits', 'deriveKey'])
}

// open follows a link the way a visitor's browser does now: the app
// origin's intake page takes the key from https://<app>/e/<slug>#k=<key>
// [&rest], its helper on this origin stores the CryptoKey as the intake key
// (helper.ts, tested in intake.test.ts), and the tab goes to this
// origin's "/" with the rest. The viewer never sees the key's text.
async function open(browser: Browser, link: string) {
  const frag = new URL(link, ORIGIN).hash.slice(1)
  const [k, ...rest] = frag.replace(/^k=/, '').split('&')
  browser.keys.set('intake', await intakeKey(k))
  const second = page(browser, { start: '/' + (rest.length ? '#' + rest.join('&') : '') })
  await second.settled()
  return { second }
}

await test('the viewer adopts the intake key for the artifact; its text never reaches this origin', async () => {
  const browser = newBrowser()
  const { second } = await open(browser, `/#k=${vectors.key}`)
  const stored = browser.keys.get(vectors.artifact)
  assert.ok(stored instanceof CryptoKey && !stored.extractable, 'kept as a non-extractable CryptoKey')
  assert.equal(browser.keys.has('intake'), false, 'the intake key is adopted, not left')
  assert.equal(browser.session.size, 0, 'the key text is never kept')
  assert.equal(second.note.hidden, true, second.note.textContent)
  assert.deepEqual(second.reloads, [], 'no reload: the address never held a key')
  assert.deepEqual(second.replaced, ['/?redrop-e2e=1'])
  assert.deepEqual(second.frame.srcs, ['/__redrop/v/3/'])
  assert.equal(second.posted.length, 1)
  assert.equal(second.posted[0].key, stored)
  assert.equal(second.posted[0].artifact, vectors.artifact)
  assert.deepEqual(JSON.parse(JSON.stringify(second.registered)), [['/__redrop/e2e-sw.js', { scope: '/__redrop/v/', updateViaCache: 'none' }]])
  assert.equal(second.sessions.length, 1)
  assert.equal(second.sessions[0]!.title, 'Vector', 'the UI gets the decrypted title')
  assert.ok(!second.frame.srcs.some(anyKey) && !anyKey(second.href), 'the frame and the address bar never hold the key')
  // A worker that was stopped asks again and gets the CryptoKey.
  const answered = second.workerAsks() as Array<{ type: string; key: unknown }>
  assert.equal(answered.length, 1)
  assert.equal(answered[0].key, stored)
  // Later visits find the adopted key.
  const later = page(browser, { start: '/' })
  await later.settled()
  assert.deepEqual(later.frame.srcs, ['/__redrop/v/3/'])
})

await test('a fresh intake key comes before an older stored one, and a wrong one is dropped', async () => {
  const browser = newBrowser()
  browser.keys.set(vectors.artifact, await intakeKey(OTHER_KEY))
  const { second } = await open(browser, `/#k=${vectors.key}`)
  assert.deepEqual(second.frame.srcs, ['/__redrop/v/3/'], second.note.textContent)
  const wrong = newBrowser()
  wrong.keys.set('intake', await intakeKey(OTHER_KEY))
  const p = page(wrong, { start: '/' })
  await p.settled()
  assert.match(p.note.textContent, /key doesn't open this page/)
  assert.equal(wrong.keys.size, 0, 'a wrong intake key is never kept')
  assert.deepEqual(p.frame.srcs, [])
})

await test('a page in the fragment opens in the frame; the artifact\'s own fragment is handed on', async () => {
  const deep = await open(newBrowser(), `/#k=${vectors.key}&/docs/a.html?x=1#part`)
  assert.deepEqual(deep.second.replaced, ['/?redrop-e2e=1#/docs/a.html?x=1#part'])
  assert.deepEqual(deep.second.frame.srcs, ['/__redrop/v/3/docs/a.html?x=1#part'])
  const own = await open(newBrowser(), `/#k=${vectors.key}&totals`)
  assert.deepEqual(own.second.frame.srcs, ['/__redrop/v/3/#totals'])
  const browser = newBrowser()
  await open(browser, `/#k=${vectors.key}`)
  const query = page(browser, { start: '/report.html?q=1' })
  await query.settled()
  assert.deepEqual(query.replaced, ['/report.html?q=1&redrop-e2e=1'])
  assert.deepEqual(query.frame.srcs, ['/__redrop/v/3/report.html?q=1'])
})

await test('the address bar keeps the frame\'s page in the fragment, so the server sees only "/"', async () => {
  const { second } = await open(newBrowser(), `/#k=${vectors.key}`)
  second.load('/__redrop/v/3/docs/a.html?x=1#part')
  second.load('/__redrop/v/2/old.html')
  assert.deepEqual(second.replaced, ['/?redrop-e2e=1', '/?redrop-e2e=1#/docs/a.html?x=1#part', '/?redrop-e2e=1&redrop-version=2#/old.html'])
})

// The re-check of review 33, B-2a: the live viewer's address always has the
// marker, a convenience on top of the navigation guard.
await test('the live viewer is always at its marked address', async () => {
  const browser = newBrowser()
  const { second } = await open(browser, `/#k=${vectors.key}`)
  assert.equal(second.href, '/?redrop-e2e=1')
  for (const start of ['/', '/#/docs/a.html', '/?redrop-version=2#/old.html']) {
    const p = page(browser, { start })
    await p.settled()
    assert.equal(p.note.hidden, true, p.note.textContent)
    assert.equal(p.replaced.length, 1)
    assert.match(p.href, /^\/\?(.*&)?redrop-e2e=1(&|#|$)/, start)
    assert.ok(!p.frame.srcs.some((s) => s.includes('redrop-e2e')), 'the marker is never the artifact\'s')
  }
  second.load('/__redrop/v/3/docs/a.html')
  assert.ok(second.href.startsWith('/?redrop-e2e=1#'))
})

await test('without a key, with another key, damaged content or no storage, nothing is framed', async () => {
  const missing = page(newBrowser(), { start: '/' })
  await missing.settled()
  assert.match(missing.note.textContent, /key is missing/)
  const textBrowser = newBrowser()
  const text = page(textBrowser, { start: `/#k=${vectors.key}` })
  await text.settled()
  assert.match(text.note.textContent, /damaged/, 'key text on this origin is never a link redrop gives out')
  assert.equal(textBrowser.keys.size, 0, 'and it is never stored')
  const insecureBrowser = newBrowser()
  insecureBrowser.keys.set('intake', await intakeKey(vectors.key))
  const insecure = page(insecureBrowser, { start: '/', secure: false })
  await insecure.settled()
  assert.match(insecure.note.textContent, /HTTPS/)
  const blocked = { ...newBrowser(), storageFails: true }
  blocked.keys.set('intake', await intakeKey(vectors.key))
  const noStorage = page(blocked, { start: '/' })
  await noStorage.settled()
  assert.match(noStorage.note.textContent, /keep the key/)
  const damagedBrowser = newBrowser()
  await open(damagedBrowser, `/#k=${vectors.key}`)
  const damaged = page(damagedBrowser, { start: '/', manifest: (b) => { const o = b.slice(); o[o.length - 1] ^= 1; return o } })
  await damaged.settled()
  assert.match(damaged.note.textContent, /integrity check/)
  for (const p of [missing, text, insecure, noStorage, damaged]) {
    assert.equal(p.note.hidden, false)
    assert.deepEqual(p.frame.srcs, [])
    assert.deepEqual(p.registered, [], 'no worker without a working key')
    assert.deepEqual(p.reloads, [])
    assert.ok(!anyKey(p.href), 'the key left the address bar anyway')
  }
  for (const p of [text, insecure, noStorage]) assert.deepEqual(p.fetched, [], 'caught before any fetch')
})

// The re-check of review 33, B-2b: a fragment that starts with k= is a key
// attempt. A damaged one, even with a good key stored from an earlier
// visit, frames nothing, hands no part of itself on, and leaves the
// address bar.
await test('a damaged key after a good visit opens nothing and leaves the address bar', async () => {
  const browser = newBrowser()
  await open(browser, `/#k=${vectors.key}`)
  assert.equal(browser.keys.size, 1)
  for (const frag of [`k=${vectors.key}.`, `k=${vectors.key})`, `k=${vectors.key}%20`, `k=${vectors.key.slice(0, 42)}`, `k=${vectors.key}x&/docs/a.html`]) {
    const p = page(browser, { start: `/#${frag}` })
    await p.settled()
    assert.match(p.note.textContent, /damaged/, frag)
    assert.equal(p.note.hidden, false)
    assert.deepEqual(p.frame.srcs, [], frag)
    assert.deepEqual(p.registered, [], frag)
    assert.deepEqual(p.fetched, [], frag)
    assert.deepEqual(p.reloads, [], frag)
    assert.deepEqual(p.replaced, ['/?redrop-e2e=1'], frag)
    assert.ok(!p.href.includes('k='), frag)
  }
})

// The second re-check of review 33, B-2b': anything that could hold a key
// is a key attempt, encoded or in another case, wherever it sits in the
// fragment. With the key stored, none of it reaches the frame.
await test('encoded, re-cased or displaced key fragments after a good visit open nothing', async () => {
  const browser = newBrowser()
  await open(browser, `/#k=${vectors.key}`)
  const K = vectors.key
  for (const frag of [`k%3D${K}`, `k%3d${K}`, `k%253D${K}`, `%6B=${K}`, `K=${K}`, `&k=${K}`, `%20k=${K}`, `x&k=${K}`, `/docs/a.html?k=${K}`, K]) {
    const p = page(browser, { start: `/#${frag}` })
    await p.settled()
    assert.match(p.note.textContent, /damaged/, frag)
    assert.deepEqual(p.frame.srcs, [], frag)
    assert.deepEqual(p.fetched, [], frag)
    assert.ok(!p.href.includes(K.slice(0, 20)), `${frag}: ${p.href}`)
  }
})

// M3: a link whose # became %23 in the path.
await test('a path holding an encoded # opens nothing and leaves the address bar', async () => {
  const browser = newBrowser()
  await open(browser, `/#k=${vectors.key}`)
  for (const path of [`/%23k=${vectors.key}`, `/%2523k=${vectors.key}`]) {
    const p = page(browser, { start: path })
    await p.settled()
    assert.match(p.note.textContent, /changed to %23/, path)
    assert.deepEqual(p.frame.srcs, [], path)
    assert.equal(p.href, '/?redrop-e2e=1')
  }
})

// B-2a': once the frame exists, no address change the viewer didn't make
// goes through: not the full link opened in this tab (whatever the address
// is then), not a fragment typed after the live address, and not the
// artifact rewriting the address to set that up. Each one ends the page.
await test('a link opened in the tab of an open page is refused, before anything sees it, and the page ends', async () => {
  for (const reopen of [`/?redrop-e2e=1#k=${vectors.key}`, '/?redrop-e2e=1#/docs/a.html']) {
    const browser = newBrowser()
    const { second } = await open(browser, `/#k=${vectors.key}`)
    const seen = second.watch()
    const before = second.href
    assert.equal(second.visit(reopen), 'cancelled', reopen)
    assert.deepEqual(seen, [], 'a later listener never sees the URL')
    assert.equal(second.href, before, 'the address never changed')
    assert.equal(second.frame.removed, true, 'the frame is gone')
    assert.match(second.note.textContent, /new tab/)
    assert.deepEqual(second.reloads, [])
  }
})

await test('the artifact rewriting the address ends it, and the full link then loads a new page', async () => {
  const { second } = await open(newBrowser(), `/#k=${vectors.key}`)
  second.win.history.replaceState(null, '', '/#/')
  assert.equal(second.href, '/?redrop-e2e=1', 'the marker stays')
  assert.equal(second.frame.removed, true)
  assert.match(second.note.textContent, /new tab/)
  assert.equal(second.visit(`/#k=${vectors.key}`), 'new document')
})

// M5 of the third re-check: under the DOM standard's order a capturing
// listener the artifact adds would run before a non-capturing guard. The
// guard captures, and was added first, so it still runs first.
await test('an artifact\'s capturing navigate listener never runs before the guard', async () => {
  const { second } = await open(newBrowser(), `/#k=${vectors.key}`)
  const seen = second.watch(true)
  assert.equal(second.visit(`/?redrop-e2e=1#k=${vectors.key}`), 'cancelled')
  assert.deepEqual(seen, [], 'the capturing listener saw the URL')
  assert.equal(second.frame.removed, true)
})

// m-6: the viewer's own address update is known by its URL and hidden, so
// the artifact can't ride a write along inside it.
await test('a write made inside the viewer\'s own address update is refused', async () => {
  const { second } = await open(newBrowser(), `/#k=${vectors.key}`)
  let ran = 0
  second.api.navigation.addEventListener('navigate', () => {
    if (ran++ === 0) second.win.history.replaceState(null, '', '/#/')
  })
  second.load('/__redrop/v/3/docs/a.html')
  assert.equal(ran, 0, 'a later listener ran during the viewer\'s own update')
  assert.equal(second.href, '/?redrop-e2e=1#/docs/a.html')
  second.win.history.replaceState(null, '', '/#/')
  assert.equal(second.href, '/?redrop-e2e=1#/docs/a.html', 'a write outside it is refused')
  assert.equal(second.frame.removed, true)
})

// B-2b″ of the third re-check: a link whose # became ? carries the key
// in the query, which the frame's address would hold. Refused with and
// without a stored key, and with a valid #k= as well.
await test('a key in the query opens nothing, stored key or not, valid fragment or not', async () => {
  const K = vectors.key
  const browser = newBrowser()
  await open(browser, `/#k=${K}`)
  for (const [b, start] of [[browser, `/?k=${K}`], [browser, `/?x=1&k=${K}`], [browser, `/?K=${K}`], [browser, `/?k%3D${K}`],
    [browser, `/?redrop-e2e=1&k=${K}`], [newBrowser(), `/?k=${K}`], [newBrowser(), `/?k=${K}#k=${K}`]] as const) {
    const p = page(b, { start })
    await p.settled()
    assert.match(p.note.textContent, /changed to \?/, start)
    assert.deepEqual(p.frame.srcs, [], start)
    assert.deepEqual(p.reloads, [], start)
    assert.ok(!p.href.includes(K.slice(0, 20)), `${start}: ${p.href}`)
  }
  assert.equal(browser.keys.size, 1)
  // An ordinary query still opens.
  const own = page(browser, { start: '/report.html?q=1&page=2' })
  await own.settled()
  assert.deepEqual(own.frame.srcs, ['/__redrop/v/3/report.html?q=1&page=2'])
})

await test('an artifact that replaces the functions the guard uses doesn\'t disable it', async () => {
  const { second } = await open(newBrowser(), `/#k=${vectors.key}`)
  const { api, win } = second
  const noop = () => {}
  Object.assign(api.PageEvent.prototype, { preventDefault: noop, stopImmediatePropagation: noop })
  Object.defineProperty(api.NavigateEvent.prototype, 'destination', { get() { throw new Error('no') } })
  Object.defineProperty(api.NavigationDestination.prototype, 'sameDocument', { get() { return false } })
  Object.assign(win.History.prototype, { replaceState: noop })
  Object.assign(win.Element.prototype, { remove: noop })
  Object.assign(win.Document.prototype, { querySelectorAll: () => [] })
  second.reflect.apply = noop as unknown as typeof Reflect.apply
  const seen = second.watch()
  assert.equal(second.visit(`/?redrop-e2e=1#k=${vectors.key}`), 'cancelled')
  assert.deepEqual(seen, [])
  assert.equal(second.frame.removed, true)
})

await test('without the Navigation API nothing is opened, and the intake key isn\'t adopted', async () => {
  const fresh = newBrowser()
  fresh.keys.set('intake', await intakeKey(vectors.key))
  const first = page(fresh, { start: '/', noNavigation: true })
  await first.settled()
  assert.match(first.note.textContent, /Navigation API/)
  assert.deepEqual(first.frame.srcs, [])
  assert.equal(fresh.keys.has(vectors.artifact), false)
  const browser = newBrowser()
  await open(browser, `/#k=${vectors.key}`)
  const later = page(browser, { start: '/?redrop-e2e=1', noNavigation: true })
  await later.settled()
  assert.match(later.note.textContent, /Navigation API/)
  assert.deepEqual(later.frame.srcs, [], 'not even with the key stored')
})

await test('a stored key that no longer matches is forgotten', async () => {
  const browser = newBrowser()
  const other = await crypto.subtle.importKey('raw', new Uint8Array(32), 'HKDF', false, ['deriveBits', 'deriveKey'])
  browser.keys.set(vectors.artifact, other)
  const p = page(browser, { start: '/' })
  await p.settled()
  assert.match(p.note.textContent, /key doesn't open this page/)
  assert.equal(browser.keys.size, 0)
})

await test('a fragment the visitor changes before anything is framed reloads the viewer', async () => {
  const p = page(newBrowser(), { start: '/' })
  await p.settled()
  assert.match(p.note.textContent, /key is missing/)
  p.hashchange()
  assert.equal(p.reloads.length, 1)
})

// Page data is untrusted: a page whose data does not decode reads no stored
// key, fetches nothing and frames nothing.
await test('page data that does not decode opens nothing and reads no key', async () => {
  const broken: Array<Record<string, string>> = [
    { 'data-artifact': 'NOT-AN-ID' }, { 'data-artifact': vectors.artifact + 'x' }, { 'data-key-check': 'short' },
    { 'data-version': '03' }, { 'data-version': '1e3' }, { 'data-current': '-1' },
    { 'data-src': 'https://elsewhere.example/__redrop/v/3/' }, { 'data-src': '/__redrop/v/2/' }, { 'data-src': '//evil.example/' },
  ]
  for (const attrs of broken) {
    const browser = newBrowser()
    browser.keys.set('intake', await intakeKey(vectors.key))
    const p = page(browser, { start: '/', attrs })
    await p.settled()
    const what = JSON.stringify(attrs)
    assert.match(p.note.textContent, /could not be opened/, what)
    assert.deepEqual(p.frame.srcs, [], what)
    assert.deepEqual(p.fetched, [], what)
    assert.equal(browser.reads ?? 0, 0, `${what}: a key was read`)
    assert.equal(browser.keys.has('intake'), true, `${what}: the intake key was touched`)
  }
})

// The UI gets a narrow session: the title, and for a file artifact a
// download that decrypts in security-core. No CryptoKey is reachable from it.
await test('the UI session holds no key; a file artifact\'s download decrypts its one file', async () => {
  const browser = newBrowser()
  browser.keys.set(vectors.artifact, await intakeKey(vectors.key))
  const p = page(browser, { start: '/', version: 4 })
  await p.settled()
  assert.equal(p.note.hidden, true, p.note.textContent)
  const session = p.sessions[0]!
  const seen = new Set<unknown>()
  const walk = (v: unknown): void => {
    if (typeof v !== 'object' || v === null || seen.has(v)) return
    seen.add(v)
    assert.ok(!(v instanceof CryptoKey), 'a CryptoKey is reachable from the session')
    for (const k of Reflect.ownKeys(v)) walk((v as Record<PropertyKey, unknown>)[k])
  }
  walk(session)
  assert.deepEqual(Object.keys(session).sort(), ['file', 'hasEntry', 'kind', 'title'])
  assert.equal(session.kind, 'file')
  assert.equal(session.hasEntry, true)
  assert.equal(session.file!.name, 'logo.svg')
  const blob = await session.file!.download()
  assert.equal(blob.type, 'image/svg+xml; charset=utf-8')
  const want = Buffer.from(vectors.objects.find((o) => o.version === 4 && o.path === 'logo.svg')!.plaintext!, 'base64')
  assert.ok(Buffer.from(await blob.arrayBuffer()).equals(want))
  // A bundle has no download.
  const bundle = await open(newBrowser(), `/#k=${vectors.key}`)
  assert.equal(bundle.second.sessions[0]!.file, null)
  assert.equal(bundle.second.sessions[0]!.kind, 'bundle')
})

// Without the guard (no Navigation API) nothing is fetched or framed, and the
// fragment still leaves the address bar.
await test('fail closed: without the guard the key store, server and frame are untouched', async () => {
  const browser = newBrowser()
  browser.keys.set(vectors.artifact, await intakeKey(vectors.key))
  const p = page(browser, { start: '/#/docs/a.html', noNavigation: true })
  await p.settled()
  assert.match(p.note.textContent, /Navigation API/)
  assert.deepEqual(p.fetched, [])
  assert.deepEqual(p.registered, [])
  assert.equal(browser.reads ?? 0, 0)
})
