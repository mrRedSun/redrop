// The address bar follows the same-origin frame (frame/follow.ts), ported
// from the legacy viewer.js VM test: the same scenarios against the typed
// module, with a minimal fake page and fake timers, without a browser.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addressFor, frameVersion } from './address.ts'
import { followFrame, POLL_MS, type FollowedFrame, type FrameHost } from './follow.ts'

const ORIGIN = 'https://amber-otter-quilt-river.usercontent.example'

type Listener = (event?: unknown) => void

// Event targets that, like a real window, drop removed listeners.
class Target {
  listeners: Record<string, Listener[]> = {}
  addEventListener(type: string, fn: Listener) { (this.listeners[type] ??= []).push(fn) }
  removeEventListener(type: string, fn: Listener) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn)
  }
  count(type: string) { return this.listeners[type]?.length ?? 0 }
  dispatch(type: string) { for (const fn of [...(this.listeners[type] ?? [])]) fn() }
}

// One document in the frame: its window and, optionally, its Navigation API.
class FrameWindow extends Target {
  location: URL
  navigation: Target | undefined
  constructor(url: string, withNavigation: boolean) {
    super()
    this.location = new URL(url, ORIGIN)
    this.navigation = withNavigation ? new Target() : undefined
  }
}

// Intervals that run only when the test advances the clock.
function fakeClock() {
  let next = 1
  const live = new Map<number, { fn: () => void; ms: number; due: number }>()
  let now = 0
  return {
    live,
    setInterval(fn: () => void, ms: number) { live.set(next, { fn, ms, due: now + ms }); return next++ },
    clearInterval(id: number) { live.delete(id) },
    tick(ms: number) {
      const end = now + ms
      for (;;) {
        const due = [...live.values()].filter((t) => t.due <= end).sort((a, b) => a.due - b.due)[0]
        if (!due) break
        now = due.due
        due.due += due.ms
        due.fn()
      }
      now = end
    },
  }
}

function page(opts: { start?: string; src?: string; navigation?: boolean; loaded?: string } = {}) {
  const { start = '/', src = '/', navigation = false, loaded } = opts
  const top = new URL(start, ORIGIN)
  const location = { origin: ORIGIN, pathname: top.pathname, search: top.search, hash: top.hash }
  const frameListeners: Record<string, Listener[]> = {}
  // loaded: the frame's document finished loading before the script ran.
  let win: FrameWindow | null = loaded ? new FrameWindow(loaded, navigation) : null
  const crossOrigin = () => !win || win.location.origin !== ORIGIN
  const guard = () => { if (crossOrigin()) throw new Error('SecurityError: cross-origin frame') }
  const frame = {
    src,
    getAttribute(k: string) { return k === 'src' ? src : null },
    addEventListener(type: string, fn: Listener) { (frameListeners[type] ??= []).push(fn) },
    removeEventListener(type: string, fn: Listener) { frameListeners[type] = (frameListeners[type] ?? []).filter((f) => f !== fn) },
    // Like a browser's WindowProxy for another origin, every property read
    // and call throws; same-origin, it is the frame's window.
    get contentWindow() {
      return {
        get location() { guard(); return win!.location },
        get navigation() { guard(); return win!.navigation },
        addEventListener(type: string, fn: Listener) { guard(); win!.addEventListener(type, fn) },
        removeEventListener(type: string, fn: Listener) { guard(); win!.removeEventListener(type, fn) },
      }
    },
  }
  const viewerDoc = Object.assign(new Target(), { visibilityState: 'visible' as DocumentVisibilityState })
  const clock = fakeClock()
  const replaced: string[] = []
  const host = {
    doc: viewerDoc,
    location,
    history: {
      state: null,
      replaceState(_s: unknown, _t: string, url: string) {
        replaced.push(url)
        const u = new URL(url, ORIGIN)
        location.pathname = u.pathname
        location.search = u.search
        location.hash = u.hash
      },
      pushState() { throw new Error('the viewer must never push history entries') },
    },
    timers: {
      setInterval: clock.setInterval, clearInterval: clock.clearInterval,
      setTimeout: () => { throw new Error('follow uses no timeouts') }, clearTimeout: () => {},
    },
  } as unknown as FrameHost
  const dispose = followFrame(frame as unknown as FollowedFrame, host)
  return {
    frame,
    replaced,
    clock,
    dispose,
    frameListeners: () => Object.values(frameListeners).flat().length,
    pageListeners: () => Object.values(viewerDoc.listeners).flat().length,
    get win() { return win! },
    // The frame loads a new document at url (a new window, no listeners).
    load(url: string) {
      win = new FrameWindow(url, navigation)
      for (const fn of frameListeners.load ?? []) fn()
    },
    // Same document: a fragment or history change inside the frame that
    // fires an event (and, with the Navigation API, currententrychange).
    fire(type: 'hashchange' | 'popstate', url: string) {
      win!.location = new URL(url, ORIGIN)
      win!.dispatch(type)
      win!.navigation?.dispatch('currententrychange')
    },
    // history.pushState or replaceState inside the frame: the URL changes,
    // no window event fires; the Navigation API reports currententrychange.
    historyChange(url: string) {
      win!.location = new URL(url, ORIGIN)
      win!.navigation?.dispatch('currententrychange')
    },
    visibility(state: 'visible' | 'hidden') {
      viewerDoc.visibilityState = state
      viewerDoc.dispatch('visibilitychange')
    },
  }
}

await test('every frame load replaces the address bar with the frame path and query', () => {
  const p = page()
  p.load('/') // the first load: nothing changes
  p.load('/b.html?x=1')
  p.load('/docs/c.html')
  assert.deepEqual(p.replaced, ['/b.html?x=1', '/docs/c.html'])
})

await test('fragments and in-frame history are reflected', () => {
  const p = page()
  p.load('/a.html')
  p.fire('hashchange', '/a.html#part-2')
  p.fire('popstate', '/a.html')
  p.fire('popstate', '/a.html?tab=2')
  assert.deepEqual(p.replaced, ['/a.html', '/a.html#part-2', '/a.html', '/a.html?tab=2'])
})

await test('replaceState to a new fragment is mirrored after one poll', () => {
  const p = page()
  p.load('/app.html')
  p.historyChange('/app.html#tab=settings')
  p.clock.tick(POLL_MS - 1)
  assert.deepEqual(p.replaced, ['/app.html'])
  p.clock.tick(1)
  assert.deepEqual(p.replaced, ['/app.html', '/app.html#tab=settings'])
  p.clock.tick(POLL_MS * 4) // unchanged: nothing more
  assert.deepEqual(p.replaced, ['/app.html', '/app.html#tab=settings'])
})

await test('pushState to a new path is mirrored', () => {
  const p = page()
  p.load('/')
  p.historyChange('/users/42?sort=name')
  p.clock.tick(POLL_MS)
  p.historyChange('/users/42/edit')
  p.clock.tick(POLL_MS)
  assert.deepEqual(p.replaced, ['/users/42?sort=name', '/users/42/edit'])
})

await test('with the Navigation API, currententrychange is followed and nothing polls', () => {
  const p = page({ navigation: true })
  p.load('/')
  assert.equal(p.clock.live.size, 0)
  assert.equal(p.win.count('hashchange') + p.win.count('popstate'), 0)
  p.historyChange('/users/42')
  p.historyChange('/users/42#bio')
  assert.deepEqual(p.replaced, ['/users/42', '/users/42#bio'])
  // A reload moves the listener to the new document's navigation object.
  const first = p.win
  p.load('/next.html')
  assert.equal(first.navigation!.count('currententrychange'), 0)
  assert.equal(p.win.navigation!.count('currententrychange'), 1)
  assert.equal(p.clock.live.size, 0)
})

await test('nothing polls or listens while the page is hidden; showing it catches up', () => {
  for (const navigation of [false, true]) {
    const p = page({ navigation })
    p.load('/a.html')
    p.visibility('hidden')
    assert.equal(p.clock.live.size, 0)
    assert.equal(p.win.count('hashchange') + p.win.count('popstate'), 0)
    assert.equal(p.win.navigation?.count('currententrychange') ?? 0, 0)
    p.historyChange('/a.html#later')
    p.clock.tick(POLL_MS * 10)
    assert.deepEqual(p.replaced, ['/a.html'])
    // A load while hidden updates the bar once, but starts nothing.
    p.load('/b.html')
    assert.equal(p.clock.live.size, 0)
    assert.equal(p.win.navigation?.count('currententrychange') ?? 0, 0)
    p.historyChange('/b.html#x')
    p.visibility('visible')
    assert.deepEqual(p.replaced, ['/a.html', '/b.html', '/b.html#x'])
    assert.equal(navigation ? p.win.navigation!.count('currententrychange') : p.clock.live.size, 1)
  }
})

await test('a reload replaces the previous poller and listeners', () => {
  const p = page()
  p.load('/a.html')
  assert.equal(p.clock.live.size, 1)
  p.load('/b.html')
  p.load('/c.html')
  // One poller and one listener each, on the current document. (The old
  // documents' window listeners go away with them: by load time the frame's
  // WindowProxy already points at the new window.)
  assert.equal(p.clock.live.size, 1)
  assert.equal(p.win.count('hashchange'), 1)
  assert.equal(p.win.count('popstate'), 1)
  p.historyChange('/c.html#x')
  p.clock.tick(POLL_MS)
  assert.deepEqual(p.replaced, ['/a.html', '/b.html', '/c.html', '/c.html#x'])
})

await test('an older version shows as ?redrop-version=N; leaving it drops the parameter', () => {
  const p = page({ start: '/a.html?x=1&redrop-version=3', src: '/__redrop/v/3/a.html?x=1' })
  p.load('/__redrop/v/3/a.html?x=1')
  p.load('/__redrop/v/3/sub/b.html')
  p.historyChange('/__redrop/v/3/sub/b.html#s2')
  p.clock.tick(POLL_MS)
  p.load('/root.html') // a root-absolute link leads to the current version
  assert.deepEqual(p.replaced, ['/sub/b.html?redrop-version=3', '/sub/b.html?redrop-version=3#s2', '/root.html'])
})

await test('another origin and redrop pages leave the address bar alone', () => {
  const p = page({ start: '/start.html' })
  p.load('https://elsewhere.example/page') // reading its location throws
  assert.equal(p.clock.live.size, 0)
  p.load('/__redrop/open')
  p.load('/__redrop/v/0/x.html')
  assert.deepEqual(p.replaced, [])
})

await test('a frame that leaves for another origin between loads is ignored without throwing', () => {
  for (const navigation of [false, true]) {
    const p = page({ navigation })
    p.load('/a.html')
    p.win.location = new URL('https://elsewhere.example/page')
    assert.doesNotThrow(() => p.clock.tick(POLL_MS * 3))
    assert.doesNotThrow(() => p.visibility('hidden'))
    assert.doesNotThrow(() => p.visibility('visible'))
    assert.deepEqual(p.replaced, ['/a.html'])
  }
})

await test('the visitor\'s fragment is handed to the frame', () => {
  const p = page({ start: '/guide.html#install', src: '/guide.html' })
  assert.equal(p.frame.src, '/guide.html#install')
  p.load('/guide.html#install')
  assert.deepEqual(p.replaced, [])
})

await test('the visitor\'s fragment reaches a frame that loaded before the script mounted', () => {
  const p = page({ start: '/guide.html#install', src: '/guide.html', loaded: '/guide.html' })
  assert.equal(p.frame.src, '/guide.html#install', 'following the loaded frame first must not drop the fragment')
  p.fire('hashchange', '/guide.html#install')
  assert.equal(p.replaced.at(-1), '/guide.html#install')
})

await test('dispose removes the page and frame listeners, the poller and the document listeners', () => {
  for (const navigation of [false, true]) {
    const p = page({ navigation })
    p.load('/a.html')
    p.dispose()
    assert.equal(p.clock.live.size, 0)
    assert.equal(p.frameListeners(), 0)
    assert.equal(p.pageListeners(), 0)
    assert.equal(p.win.count('hashchange') + p.win.count('popstate'), 0)
    assert.equal(p.win.navigation?.count('currententrychange') ?? 0, 0)
    p.historyChange('/a.html#after')
    p.clock.tick(POLL_MS * 4)
    assert.deepEqual(p.replaced, ['/a.html'])
  }
})

await test('version URL mapping: frame paths to address bar addresses', () => {
  const at = (path: string, origin = ORIGIN) => {
    const u = new URL(path, origin)
    return { origin: u.origin, pathname: u.pathname, search: u.search, hash: u.hash }
  }
  const cases: Array<[string, string | null]> = [
    ['/', '/'],
    ['/a.html?x=1#s', '/a.html?x=1#s'],
    ['/__redrop/v/3/a.html', '/a.html?redrop-version=3'],
    ['/__redrop/v/3/a.html?redrop-version=9&x=1#s', '/a.html?redrop-version=3&x=1#s'],
    ['/__redrop/v/0/a.html', null], // not a version
    ['/__redrop/v/03/a.html', null], // a leading zero is not a version
    ['/__redrop/open', null],
    ['/__redrop/assets/frame-12345678.js', null],
  ]
  for (const [path, want] of cases) assert.equal(addressFor(at(path), ORIGIN), want, path)
  assert.equal(addressFor(at('/a.html', 'https://elsewhere.example'), ORIGIN), null)
  assert.equal(addressFor({ origin: ORIGIN, pathname: 'blank', search: '', hash: '' }, ORIGIN), null)
  assert.equal(frameVersion('/__redrop/v/12/x'), 12)
  assert.equal(frameVersion('/x'), null)
  assert.equal(frameVersion('/__redrop/v/99999999999999999999/x'), null)
})

await test('a frame that loaded before the script mounted is followed at once', () => {
  for (const navigation of [false, true]) {
    const p = page({ navigation, start: '/', loaded: '/docs/a.html' })
    assert.deepEqual(p.replaced, ['/docs/a.html'])
    p.historyChange('/docs/a.html#later')
    p.clock.tick(POLL_MS)
    assert.deepEqual(p.replaced, ['/docs/a.html', '/docs/a.html#later'])
  }
})
