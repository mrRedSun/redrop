// Live reload (live/, DESIGN.md "Live reload"), ported from the legacy
// viewer.js VM test: the same scenarios against the typed modules, with the
// panel in jsdom and a fake EventSource. The framed artifact's window is a
// proxy that refuses writes, so the tests show that live reload only reads
// it, reloads it and scrolls it.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { relativeFormat } from '../panel/times.ts'
import { showVersion } from '../panel/version.ts'
import { PATHS } from '@redrop/render-workers/routes'
import { mountLive } from './index.ts'
import { RECONNECT_MS, type LiveSourceFactory } from './stream.ts'
import { RELOAD_TIMEOUT_MS, type ReloadedFrame } from './reload.ts'

const ORIGIN = 'https://amber-otter-quilt-river.usercontent.example'

type Listener = (e?: unknown) => void

class FakeEventSource {
  listeners: Record<string, Listener[]> = {}
  readyState = 0
  closed = false
  url: string
  constructor(url: string) { this.url = url }
  addEventListener(type: string, fn: Listener) { (this.listeners[type] ??= []).push(fn) }
  close() { this.closed = true; this.readyState = 2 }
  emit(type: string, data?: unknown) {
    for (const fn of this.listeners[type] ?? []) fn(data === undefined ? {} : { data: typeof data === 'string' ? data : JSON.stringify(data) })
  }
}

type Frame = { url: string; scrollX: number; scrollY: number }

// The panel as panel.html renders it, with the live row only while live.
function panelHTML(live: boolean, version: number, feedback: boolean): string {
  return `<ul>
${live ? `<li id="rd-live" class="rd-live" data-version="${version}" hidden>Live</li>` : ''}
<li id="rd-shown">Version ${version}, published <span data-rel="2026-01-01T00:00:00Z">1 Jan 2026, 00:00 UTC</span></li>
<li id="rd-size">1 KB in 1 file</li></ul>
<ol class="rd-revs"><li data-rev="${version}" aria-current="page">Version ${version} <span class="rd-tag">current</span></li></ol>
${feedback ? `<form id="rd-fb" data-version="${version}" data-current="${version}" hidden></form>` : ''}`
}

const rendered = (e: Element | null) => (e?.textContent ?? '').replace(/\s+/g, ' ').trim()

// Every fixture's window is closed once the tests are done.
const windows: Array<{ close(): void }> = []
after(() => { for (const win of windows) win.close() })

function page(opts: { live?: boolean; version?: number; frameAt?: string; feedback?: boolean } = {}) {
  const { live = true, version = 1, frameAt = '/docs/a.html?x=1#s', feedback = true } = opts
  const dom = new JSDOM(`<!doctype html><body>${panelHTML(live, version, feedback)}</body>`)
  windows.push(dom.window)
  const doc = dom.window.document
  const row = doc.getElementById('rd-live')
  const versions: number[] = []

  // The frame: its document's window. Reads are allowed; writes throw.
  const writes: string[] = []
  const calls: string[] = []
  let current: Frame = { url: frameAt, scrollX: 0, scrollY: 0 }
  const frameListeners: Record<string, Listener[]> = {}
  const location = () => {
    const u = new URL(current.url, ORIGIN)
    return { origin: u.origin, pathname: u.pathname, search: u.search, hash: u.hash, href: u.href, reload() { calls.push('reload ' + u.pathname + u.search + u.hash) } }
  }
  const win = new Proxy({}, {
    get(_t, k) {
      if (new URL(current.url, ORIGIN).origin !== ORIGIN) throw new Error('SecurityError: cross-origin frame')
      switch (k) {
        case 'location': return location()
        case 'scrollX': return current.scrollX
        case 'scrollY': return current.scrollY
        case 'scrollTo': return (x: number, y: number) => { calls.push(`scrollTo ${x},${y}`); current.scrollX = x; current.scrollY = y }
      }
      return undefined
    },
    set(_t, k) { writes.push(String(k)); return false },
    defineProperty(_t, k) { writes.push(String(k)); return false },
  })
  const frame = {
    contentWindow: win,
    addEventListener(type: string, fn: Listener) { (frameListeners[type] ??= []).push(fn) },
    removeEventListener(type: string, fn: Listener) { frameListeners[type] = (frameListeners[type] ?? []).filter((f) => f !== fn) },
  }
  const streams: FakeEventSource[] = []
  class EventSource extends FakeEventSource {
    constructor(url: string) { super(url); streams.push(this) }
  }
  let now = 0, nextTimer = 1
  const timers = new Map<number, { fn: () => void; due: number }>()
  const clock = {
    setTimeout(fn: () => void, ms: number) { const id = nextTimer++; timers.set(id, { fn, due: now + ms }); return id },
    clearTimeout(id: number) { timers.delete(id) },
    setInterval(): number { throw new Error('live uses no intervals') },
    clearInterval() {},
    advance(ms: number) {
      const end = now + ms
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.due <= end).sort((a, b) => a[1].due - b[1].due)[0]
        if (!due) break
        now = due[1].due
        timers.delete(due[0])
        due[1].fn()
      }
      now = end
    },
    get pending() { return timers.size },
  }
  // The entry mounts live only with the row; so does this fixture.
  const dispose = row
    ? mountLive(frame as unknown as ReloadedFrame, { row, version }, {
      EventSource: EventSource as unknown as LiveSourceFactory, timers: clock, origin: ORIGIN,
      onVersion: v => {
        versions.push(v.version)
        showVersion(doc, v, Date.parse('2026-01-02T03:04:06Z'), relativeFormat())
      },
    })
    : () => {}
  return {
    es: streams[0] ?? null,
    streams, clock, dispose, doc,
    row,
    shown: doc.getElementById('rd-shown')!,
    size: doc.getElementById('rd-size')!,
    revs: doc.querySelector('.rd-revs')!,
    versions,
    calls, writes,
    frameListeners: () => Object.values(frameListeners).flat().length,
    // The frame finishes loading a document (a reload keeps the URL).
    load(next: Partial<Frame> = {}) {
      current = { url: current.url, scrollX: 0, scrollY: 0, ...next }
      for (const fn of frameListeners.load ?? []) fn()
    },
    scroll(x: number, y: number) { current.scrollX = x; current.scrollY = y },
    navigate(url: string) { current = { url, scrollX: 0, scrollY: 0 } },
    // Persisted page transitions (bfcache) reach no live listener at all.
    pagehide() { dom.window.dispatchEvent(new dom.window.PageTransitionEvent('pagehide', { persisted: true })) },
    pageshow() { dom.window.dispatchEvent(new dom.window.PageTransitionEvent('pageshow', { persisted: true })) },
  }
}

const v = (version: number) => ({ version, published: '2026-01-02T03:04:05Z', size: '3 KB', files: 1 })

await test('without the live row, nothing connects', () => {
  const p = page({ live: false })
  assert.equal(p.es, null)
})

await test('every error closes the stream, hides the row and never retries', () => {
  for (const state of [0, 1, 2]) {
    const p = page()
    assert.equal(p.es!.url, PATHS.live)
    assert.equal(p.es!.url, '/__redrop/live')
    assert.equal(p.row!.hidden, true)
    p.es!.emit('open')
    assert.equal(p.row!.hidden, false)
    p.es!.readyState = state
    p.es!.emit('error')
    assert.equal(p.es!.closed, true, `readyState ${state}`)
    assert.equal(p.row!.hidden, true)
    p.clock.advance(100_000)
    assert.equal(p.streams.length, 1)
    assert.equal(p.clock.pending, 0)
  }
})

await test('end always closes and hides; only reconnect: true permits a retry', () => {
  for (const data of [undefined, {}, 'not json', 'null', { reconnect: false }, { reconnect: 'true' }]) {
    const p = page()
    p.es!.emit('open')
    p.es!.emit('end', data)
    assert.equal(p.es!.closed, true)
    assert.equal(p.row!.hidden, true)
    p.clock.advance(100_000)
    assert.equal(p.streams.length, 1)
    assert.equal(p.clock.pending, 0)
  }
})

await test('an explicit end retries once after 25 seconds and the initial version catches up', () => {
  const p = page()
  p.es!.emit('open')
  p.es!.emit('end', { reconnect: true })
  assert.equal(p.es!.closed, true)
  assert.equal(p.row!.hidden, true)
  // Duplicate or queued events from the closed source cannot reconnect or reload.
  p.es!.emit('end', { reconnect: true })
  p.es!.emit('error')
  p.es!.emit('open')
  p.es!.emit('version', v(2))
  assert.equal(p.row!.hidden, true)
  assert.deepEqual(p.calls, [])
  assert.equal(p.clock.pending, 1)
  p.clock.advance(RECONNECT_MS - 1)
  assert.equal(p.streams.length, 1)
  p.clock.advance(1)
  assert.equal(p.streams.length, 2)
  const retry = p.streams[1]!
  assert.equal(retry.url, '/__redrop/live')
  assert.equal(p.row!.hidden, true)
  retry.emit('open')
  // Late callbacks from the previous source must not affect the new one.
  p.es!.emit('end', { reconnect: true })
  p.es!.emit('error')
  p.es!.emit('open')
  p.es!.emit('version', v(99))
  assert.equal(p.row!.hidden, false)
  assert.equal(p.clock.pending, 0)
  assert.deepEqual(p.calls, [])
  retry.emit('version', v(3))
  assert.deepEqual(p.calls, ['reload /docs/a.html?x=1#s'])
  p.load()
  p.clock.advance(100_000)
  assert.equal(p.streams.length, 2)
  assert.equal(p.clock.pending, 0)
})

await test('a failed shutdown retry closes without another retry', () => {
  const p = page()
  p.es!.emit('end', { reconnect: true })
  p.clock.advance(25_000)
  const retry = p.streams[1]!
  assert.ok(retry)
  retry.emit('error')
  assert.equal(retry.closed, true)
  assert.equal(p.row!.hidden, true)
  p.clock.advance(100_000)
  assert.equal(p.streams.length, 2)
  assert.equal(p.clock.pending, 0)
})

await test('persisted page transitions do not terminate an active stream', () => {
  const p = page()
  p.es!.emit('open')
  p.pagehide()
  p.pageshow()
  assert.equal(p.es!.closed, false)
  assert.equal(p.row!.hidden, false)
  assert.equal(p.streams.length, 1)
  p.es!.emit('version', v(2))
  assert.deepEqual(p.calls, ['reload /docs/a.html?x=1#s'])
})

await test('persisted page transitions preserve the single scheduled reconnect', () => {
  const p = page()
  p.es!.emit('end', { reconnect: true })
  p.clock.advance(10_000)
  p.pagehide()
  p.pageshow()
  p.clock.advance(14_999)
  assert.equal(p.streams.length, 1)
  p.clock.advance(1)
  assert.equal(p.streams.length, 2)
  p.clock.advance(100_000)
  assert.equal(p.streams.length, 2)
  assert.equal(p.clock.pending, 0)
})

await test('persisted page transitions never revive terminal end or error', () => {
  for (const event of ['end', 'error']) {
    const p = page()
    p.es!.emit('open')
    p.es!.emit(event, {})
    p.pagehide()
    p.pageshow()
    p.es!.emit('end', { reconnect: true })
    p.es!.emit('open')
    p.es!.emit('version', v(2))
    assert.equal(p.es!.closed, true)
    assert.equal(p.row!.hidden, true)
    p.clock.advance(100_000)
    assert.equal(p.streams.length, 1)
    assert.equal(p.clock.pending, 0)
    assert.deepEqual(p.calls, [])
  }
})

await test('a new version reloads the frame in place: same path, query and fragment', () => {
  const p = page()
  p.es!.emit('version', v(1)) // the version shown: nothing to do
  assert.deepEqual(p.calls, [])
  p.es!.emit('version', v(2))
  assert.deepEqual(p.calls, ['reload /docs/a.html?x=1#s'])
  p.load()
  p.es!.emit('version', v(2)) // already shown
  assert.deepEqual(p.calls, ['reload /docs/a.html?x=1#s'])
  assert.deepEqual(p.writes, [])
})

await test('the frame\'s current page is reloaded, wherever it navigated', () => {
  const p = page()
  p.navigate('/other/b.html?tab=2')
  p.es!.emit('version', v(2))
  assert.deepEqual(p.calls, ['reload /other/b.html?tab=2'])
})

await test('the scroll position is restored when the browser left the page at the top', () => {
  const p = page()
  p.scroll(0, 800)
  p.es!.emit('version', v(2))
  p.load({ scrollY: 0 })
  assert.deepEqual(p.calls, ['reload /docs/a.html?x=1#s', 'scrollTo 0,800'])

  // The browser restored it itself: left alone.
  p.scroll(10, 300)
  p.es!.emit('version', v(3))
  p.load({ scrollX: 10, scrollY: 300 })
  assert.deepEqual(p.calls.slice(2), ['reload /docs/a.html?x=1#s'])

  // A page at the top stays at the top.
  p.scroll(0, 0)
  p.es!.emit('version', v(4))
  p.load()
  assert.deepEqual(p.calls.slice(3), ['reload /docs/a.html?x=1#s'])
  assert.deepEqual(p.writes, [])
})

await test('a version that arrives during a reload reloads once more after it', () => {
  const p = page()
  p.es!.emit('version', v(2))
  p.es!.emit('version', v(3))
  p.es!.emit('version', v(4))
  assert.equal(p.calls.length, 1)
  p.load()
  assert.equal(p.calls.length, 2)
  p.load()
  assert.equal(p.calls.length, 2)
})

await test('a cancelled reload recovers after 30 seconds without reloading on its own', () => {
  const p = page()
  p.scroll(0, 800)
  p.es!.emit('version', v(2))
  p.es!.emit('version', v(3))
  // No load event: the visitor cancelled the artifact's beforeunload prompt.
  p.clock.advance(RELOAD_TIMEOUT_MS)
  assert.deepEqual(p.calls, ['reload /docs/a.html?x=1#s'])
  p.scroll(10, 300)
  p.es!.emit('version', v(4))
  assert.equal(p.calls.length, 2)
  p.load()
  assert.deepEqual(p.calls, ['reload /docs/a.html?x=1#s', 'reload /docs/a.html?x=1#s', 'scrollTo 10,300'])
  assert.deepEqual(p.writes, [])
})

await test('reload timeout discards stale scroll and the queued trailing reload', () => {
  const p = page()
  p.scroll(0, 800)
  p.es!.emit('version', v(2))
  p.es!.emit('version', v(3))
  assert.equal(p.clock.pending, 1)
  p.clock.advance(29_999)
  assert.equal(p.clock.pending, 1)
  p.clock.advance(1)
  assert.equal(p.clock.pending, 0)
  p.load()
  assert.deepEqual(p.calls, ['reload /docs/a.html?x=1#s'])
})

await test('load clears the old timeout before a coalesced trailing reload starts', () => {
  const p = page()
  p.es!.emit('version', v(2))
  p.clock.advance(20_000)
  p.es!.emit('version', v(3))
  p.load()
  assert.equal(p.calls.length, 2)
  assert.equal(p.clock.pending, 1)
  // The first reload's deadline must not clear the second reload's pending state.
  p.clock.advance(10_000)
  p.es!.emit('version', v(4))
  assert.equal(p.calls.length, 2)
  p.load()
  assert.equal(p.calls.length, 3)
  p.load()
  assert.equal(p.clock.pending, 0)
  p.clock.advance(100_000)
  assert.equal(p.calls.length, 3)
})

await test('another origin, or redrop\'s own pages in the frame, are not reloaded', () => {
  for (const at of ['https://elsewhere.example/x', '/__redrop/v/1/docs/a.html']) {
    const p = page({ frameAt: at })
    assert.doesNotThrow(() => p.es!.emit('version', v(2)))
    assert.deepEqual(p.calls, [], at)
  }
})

await test('malformed events are ignored without poisoning the next valid version', () => {
  const p = page()
  const malformed = [
    'not json', 'null', '{"version":"2"}', '{}', '{"version":2}',
    { ...v(2), published: 'invalid date' }, { ...v(2), published: null },
    { ...v(2), size: {} }, { ...v(2), files: -1 }, { ...v(2), files: '1' },
    { ...v(2), version: 0 }, { ...v(2), version: -1 }, { ...v(2), version: 2.5 },
    { ...v(2), version: Number.MAX_SAFE_INTEGER + 1 },
    '{"version":1e999,"published":"2026-01-02T03:04:05Z","size":"3 KB","files":1}',
  ]
  for (const data of malformed) assert.doesNotThrow(() => p.es!.emit('version', data))
  assert.deepEqual(p.calls, [])
  assert.deepEqual(p.versions, [])
  p.es!.emit('version', v(2))
  assert.deepEqual(p.calls, ['reload /docs/a.html?x=1#s'])
})

await test('the panel follows: version line, size, feedback version, current mark', () => {
  const p = page({ version: 1 })
  p.es!.emit('version', v(2))
  assert.match(rendered(p.shown), /^Version 2, published/)
  assert.equal(p.shown.querySelector('[data-rel]')!.getAttribute('data-rel'), '2026-01-02T03:04:05Z')
  assert.equal(rendered(p.size), '3 KB in 1 file')
  assert.deepEqual(p.versions, [2], 'the entry is told, and files feedback against it')
  const rows = p.revs.children
  assert.equal(rows.length, 2)
  assert.match(rendered(rows[0]!), /^Version 2 current ·/)
  assert.equal(rows[0]!.getAttribute('aria-current'), 'page')
  assert.equal(rendered(rows[1]!), 'Version 1')
  assert.equal(rows[1]!.getAttribute('aria-current'), null)

  // A rollback marks the existing row.
  p.load()
  p.es!.emit('version', { ...v(1), files: 2 })
  assert.equal(rendered(p.size), '3 KB in 2 files')
  assert.equal(p.revs.children.length, 2)
  assert.match(rendered(p.revs.children[0]!), /^Version 2 · \S/) // its time, relative
  assert.equal(rendered(p.revs.children[1]!), 'Version 1 current')
  assert.equal(p.revs.children[1]!.getAttribute('aria-current'), 'page')
})

await test('dispose closes the stream, cancels a scheduled reconnect and reload deadline, and removes the frame listener', () => {
  const p = page()
  p.es!.emit('open')
  p.es!.emit('version', v(2))
  assert.equal(p.clock.pending, 1, 'the reload deadline')
  p.dispose()
  assert.equal(p.es!.closed, true)
  assert.equal(p.row!.hidden, true)
  assert.equal(p.clock.pending, 0)
  assert.equal(p.frameListeners(), 0)
  p.es!.emit('version', v(3))
  assert.deepEqual(p.calls, ['reload /docs/a.html?x=1#s'])

  const q = page()
  q.es!.emit('end', { reconnect: true })
  assert.equal(q.clock.pending, 1)
  q.dispose()
  q.clock.advance(100_000)
  assert.equal(q.streams.length, 1)
})

await test('an oversized version event is ignored', () => {
  const p = page()
  p.es!.emit('version', { ...v(2), size: 'x'.repeat(2000) })
  p.es!.emit('version', { ...v(2), size: 'x'.repeat(33) })
  assert.deepEqual(p.calls, [])
})
