// The feedback form (feedback/form.ts, DESIGN.md "Viewer feedback"), ported
// from the legacy viewer.js VM test: the same scenarios against the typed
// module and its transport. The framed artifact is a proxy that records every
// property the code reads and refuses writes, so the tests show that the
// artifact is only read: its selection and its location, never its DOM.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FeedbackPageData } from '../page-data.ts'
import type { PanelToggle } from '../panel/popover.ts'
import { PATHS } from '@redrop/render-workers/routes'
import { mountFeedback, type QuotedFrame } from './form.ts'
import { CONTEXT, MAX_EXACT } from './quote.ts'

const ORIGIN = 'https://amber-otter-quilt-river.usercontent.example'

type Listener = (e?: unknown) => void

class El {
  listeners: Record<string, Listener[]> = {}
  hidden = false
  value = ''
  textContent = ''
  disabled = false
  attrs: Record<string, string> = {}
  children: unknown[] = []
  constructor(init: Partial<El> = {}) { Object.assign(this, init) }
  addEventListener(type: string, fn: Listener) { (this.listeners[type] ??= []).push(fn) }
  removeEventListener(type: string, fn: Listener) { this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn) }
  count() { return Object.values(this.listeners).flat().length }
  getAttribute(k: string) { return this.attrs[k] ?? null }
  contains(n: unknown) { return n === this || this.children.includes(n) }
  dispatch(type: string, e: unknown = {}) { for (const fn of this.listeners[type] ?? []) fn(e) }
}

// A document whose body holds one text node, with Range positions in it.
// wrap(doc) is what its nodes report as their ownerDocument.
function textDocument(text: string, wrap: (d: object) => object = (d) => d) {
  const raw: Record<string, unknown> = {}
  const doc = wrap(raw)
  const node = Object.freeze({ nodeType: 3, ownerDocument: doc, data: text })
  const body = Object.freeze({ nodeType: 1, ownerDocument: doc, childNodes: Object.freeze([node]) })
  const pos = (n: unknown, off: number) => (n === node ? off : n === body ? (off === 0 ? 0 : text.length) : NaN)
  class FakeRange {
    s = 0
    e = 0
    startContainer: unknown = node
    startOffset = 0
    endContainer: unknown = node
    endOffset = 0
    commonAncestorContainer: unknown = node
    setStart(n: unknown, off: number) { this.s = pos(n, off) }
    setEnd(n: unknown, off: number) { this.e = pos(n, off) }
    toString() { return this.e > this.s ? text.slice(this.s, this.e) : '' }
  }
  raw.body = body
  raw.documentElement = body
  raw.createRange = () => new FakeRange()
  // Selects text[from:to] in UTF-16 units, as a browser's offsets are.
  const select = (from: number, to: number) => {
    const r = new FakeRange()
    Object.assign(r, { s: from, e: to, startOffset: from, endOffset: to })
    return Object.freeze({ isCollapsed: from === to, rangeCount: 1, getRangeAt: (_i: number) => r })
  }
  return { doc, node, select }
}

// watch wraps target so that every read is recorded and every write fails.
function watch<T extends object>(target: T, reads: string[], writes: string[]): T {
  return new Proxy(target, {
    get(t, k, r) { reads.push(String(k)); return Reflect.get(t, k, r) },
    set(_t, k) { writes.push(String(k)); return false },
    defineProperty(_t, k) { writes.push(String(k)); return false },
    deleteProperty(_t, k) { writes.push(String(k)); return false },
  })
}

type Reply = { status: number; json?: unknown; text?: string } | 'offline' | 'hang'

function page(opts: { text?: string; frameAt?: string | null; crossOrigin?: boolean; version?: number; current?: number; start?: string } = {}) {
  const { text = 'Intro. The totals are wrong here. Outro.', frameAt = '/report.html#sec', crossOrigin = false, version = 1, current = 1, start = '/report.html#sec' } = opts
  const reads: string[] = []
  const writes: string[] = []
  // The artifact's document: reads are recorded, writes refused; its nodes
  // and selection are frozen, so writing to them throws in strict mode.
  const td = textDocument(text, (d) => watch(d, reads, writes))
  let selection: unknown = Object.freeze({ isCollapsed: true, rangeCount: 0 })
  const frameDoc = td.doc
  const frameWin = watch({
    get location() { if (crossOrigin) throw new Error('SecurityError'); return new URL(frameAt ?? '/', ORIGIN) },
    getSelection: () => { if (crossOrigin) throw new Error('SecurityError'); return selection },
    document: frameDoc,
  }, reads, writes)
  const frame = frameAt === null ? null : new El({ attrs: { src: '/' } })
  Object.defineProperty(frame ?? {}, 'contentWindow', { get: () => frameWin })

  const panel = new El()
  const els: Record<string, El> = {
    'rd-info': panel,
    'rd-fb': new El({ hidden: true, attrs: { 'data-version': String(version), 'data-current': String(current) } }),
    'rd-fb-body': new El(), 'rd-fb-name': new El(), 'rd-fb-send': new El(), 'rd-fb-status': new El(),
    'rd-fb-quote': new El({ hidden: true }), 'rd-fb-quote-text': new El(), 'rd-fb-unquote': new El(),
  }
  panel.children = Object.values(els)

  const sent: Array<{ url: string; init: { method: string; headers: Record<string, string>; body: string; credentials: string; redirect: string; signal: AbortSignal } }> = []
  let reply: Reply = { status: 201, json: { ok: true } }
  const fetch = (url: string, init: never) => {
    sent.push({ url, init })
    const r = reply
    if (r === 'offline') return Promise.reject(new TypeError('Failed to fetch'))
    if (r === 'hang') {
      // Like a stalled server: only the abort signal ends the request.
      const signal = (init as { signal: AbortSignal }).signal
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    }
    const body = r.text ?? (r.json === undefined ? '<html>' : JSON.stringify(r.json))
    return Promise.resolve({ status: r.status, text: () => Promise.resolve(body) })
  }
  const top = new URL(start, ORIGIN)
  // The file page has no frame: the page's own selection is read.
  let ownSelection: unknown = Object.freeze({ isCollapsed: true, rangeCount: 0 })
  const toggles = new Set<(open: boolean) => void>()
  const toggle: PanelToggle = { isOpen: () => false, onToggle(fn) { toggles.add(fn); return () => toggles.delete(fn) } }
  // Timeouts run only when the test fires them.
  const timeouts = new Map<number, () => void>()
  let nextTimer = 1
  const data = {
    form: els['rd-fb'], body: els['rd-fb-body'], name: els['rd-fb-name'], send: els['rd-fb-send'], status: els['rd-fb-status'],
    quoteBox: els['rd-fb-quote'], quoteText: els['rd-fb-quote-text'], unquote: els['rd-fb-unquote'], version, current,
  } as unknown as FeedbackPageData
  const { dispose, setVersion } = mountFeedback({
    data,
    panel: toggle,
    panelElement: panel as unknown as Node,
    frame: frame as unknown as QuotedFrame | null,
    win: { getSelection: () => ownSelection as Selection },
    location: { origin: ORIGIN, pathname: top.pathname, search: top.search, hash: '' },
    fetch: fetch as unknown as typeof globalThis.fetch,
    timers: {
      setTimeout: (fn: () => void) => { timeouts.set(nextTimer, fn); return nextTimer++ },
      clearTimeout: (id: number) => { timeouts.delete(id) },
      setInterval: () => { throw new Error('feedback uses no intervals') },
      clearInterval: () => {},
    },
  })
  const flush = () => new Promise((r) => setImmediate(r))
  return {
    els, sent, reads, writes, td, panel, dispose, setVersion, toggles, timeouts,
    select(from: number, to: number) { selection = td.select(from, to) },
    selectOwn(sel: unknown) { ownSelection = sel },
    reply(r: Reply) { reply = r },
    open() { for (const fn of [...toggles]) fn(true) },
    async submit(body = 'Section 3 is wrong', name = '') {
      els['rd-fb-body']!.value = body
      els['rd-fb-name']!.value = name
      let prevented = false
      els['rd-fb']!.dispatch('submit', { preventDefault: () => { prevented = true } })
      assert(prevented, 'the form must never submit natively')
      await this.settle()
    },
    // settle runs the submission until it finishes (Send is enabled again),
    // or for a request that never ends, as far as it gets in a bounded wait.
    async settle() { for (let turn = 0; turn < 50 && els['rd-fb-send']!.disabled; turn++) await flush() },
    payload(i = 0) { return JSON.parse(sent[i]!.init.body) },
  }
}

const allowedReads = new Set(['location', 'getSelection', 'createRange', 'body', 'documentElement'])
function onlyRead(p: ReturnType<typeof page>) {
  assert.deepEqual(p.writes, [], 'the artifact must not be written to')
  for (const k of p.reads) assert(allowedReads.has(k), `the script read ${k} on the artifact`)
}

await test('the form shows once the script runs, and the selection in the frame becomes the quote', async () => {
  const p = page()
  assert.equal(p.els['rd-fb']!.hidden, false)
  const text = 'Intro. The totals are wrong here. Outro.'
  p.select(text.indexOf('totals'), text.indexOf(' here'))
  p.open()
  assert.equal(p.els['rd-fb-quote']!.hidden, false)
  assert.equal(p.els['rd-fb-quote-text']!.textContent, 'totals are wrong')
  await p.submit('Fix this', 'Sam')
  assert.equal(p.sent.length, 1)
  const { url, init } = p.sent[0]!
  assert.equal(url, PATHS.feedback)
  assert.equal(url, '/__redrop/feedback')
  assert.equal(init.method, 'POST')
  assert.equal(init.credentials, 'same-origin')
  assert.equal(init.redirect, 'error')
  assert.equal(init.headers['Content-Type'], 'application/json')
  assert.deepEqual(p.payload(), {
    body: 'Fix this', name: 'Sam', version: 1, page: '/report.html#sec',
    quote: { exact: 'totals are wrong', prefix: 'Intro. The ', suffix: ' here. Outro.' },
  })
  assert.equal(p.els['rd-fb-status']!.textContent, 'Thanks, your feedback was sent.')
  assert.equal(p.els['rd-fb-body']!.value, '')
  assert.equal(p.els['rd-fb-quote']!.hidden, true)
  assert.equal(p.els['rd-fb-send']!.disabled, false)
  onlyRead(p)
})

await test('a long selection is shortened by code points and its suffix follows the shortened text', async () => {
  const sel = '😀'.repeat(10) + 'x'.repeat(600)
  const text = 'p'.repeat(100) + sel + 'after'
  const p = page({ text })
  p.select(100, 100 + sel.length)
  p.open()
  await p.submit()
  const q = p.payload().quote
  assert.equal(Array.from(q.exact).length, MAX_EXACT)
  assert.equal(q.exact, '😀'.repeat(10) + 'x'.repeat(490))
  assert.equal(q.prefix, 'p'.repeat(CONTEXT))
  assert.equal(q.suffix, 'x'.repeat(64))
  assert.equal(text.indexOf(q.prefix + q.exact + q.suffix) >= 0, true, 'the triple is a text quote of the document')
  onlyRead(p)
})

await test('a huge page and selection: the quote is right and no array grows with them', async () => {
  const sel = 'q'.repeat(1_000_000)
  const text = 'a'.repeat(2_000_000) + sel + 'b'.repeat(2_000_000)
  const p = page({ text })
  p.select(2_000_000, 2_000_000 + sel.length)
  // Array.from records the longest input it is given (m3: bounded work).
  const from = Array.from
  let fromMax = 0
  Array.from = ((x: ArrayLike<unknown>) => {
    fromMax = Math.max(fromMax, x.length)
    return from(x)
  }) as typeof Array.from
  try {
    p.open()
  } finally {
    Array.from = from
  }
  await p.submit()
  assert.deepEqual(p.payload().quote, { exact: 'q'.repeat(500), prefix: 'a'.repeat(64), suffix: 'q'.repeat(64) })
  assert(fromMax <= 2 * (MAX_EXACT + CONTEXT), `Array.from got ${fromMax} units`)
  onlyRead(p)
})

await test('no quote without a selection, for blank selections, and after "Don\'t quote"', async () => {
  const p = page()
  p.open()
  assert.equal(p.els['rd-fb-quote']!.hidden, true)
  p.select(6, 7) // a space
  p.open()
  assert.equal(p.els['rd-fb-quote']!.hidden, true)
  p.select(11, 17)
  p.open()
  assert.equal(p.els['rd-fb-quote']!.hidden, false)
  p.els['rd-fb-unquote']!.dispatch('click')
  assert.equal(p.els['rd-fb-quote']!.hidden, true)
  await p.submit()
  assert.equal('quote' in p.payload(), false)
  onlyRead(p)
})

await test('an older version: the page reads as the address bar shows it, with its version', async () => {
  const p = page({ frameAt: '/__redrop/v/2/a.html?x=1#s', version: 2, current: 3, start: '/a.html?x=1&redrop-version=2' })
  await p.submit()
  assert.deepEqual([p.payload().page, p.payload().version], ['/a.html?x=1&redrop-version=2#s', 2])
  // A root-absolute link inside it leads to the current version.
  const q = page({ frameAt: '/root.html', version: 2, current: 3, start: '/a.html?redrop-version=2' })
  await q.submit()
  assert.deepEqual([q.payload().page, q.payload().version], ['/root.html', 3])
})

await test('a frame on another origin: no quote, and the address bar and page version are used', async () => {
  const p = page({ crossOrigin: true, version: 4, current: 4, start: '/last.html?q=1' })
  p.open()
  assert.equal(p.els['rd-fb-quote']!.hidden, true)
  await p.submit()
  assert.deepEqual(p.payload(), { body: 'Section 3 is wrong', name: '', version: 4, page: '/last.html?q=1' })
})

await test('a version that became current while the page was open is the one comments are filed against', async () => {
  const p = page({ crossOrigin: true, version: 4, current: 4, start: '/last.html?q=1' })
  p.setVersion(5)
  await p.submit()
  assert.equal(p.payload().version, 5)
})

await test('the file page quotes its own selection, but not text selected in the panel', async () => {
  const p = page({ frameAt: null, start: '/' })
  const td = textDocument('file preview text')
  p.selectOwn(td.select(5, 12))
  p.open()
  assert.equal(p.els['rd-fb-quote-text']!.textContent, 'preview')
  const inPanel = td.select(0, 4)
  ;(inPanel.getRangeAt(0) as { commonAncestorContainer: unknown }).commonAncestorContainer = p.els['rd-fb-status']
  p.selectOwn(inPanel)
  p.open()
  assert.equal(p.els['rd-fb-quote']!.hidden, true)
  await p.submit()
  assert.deepEqual([p.payload().page, p.payload().version], ['/', 1])
})

await test('failures show the server message or a fixed one, as text, and re-enable Send', async () => {
  const p = page()
  await p.submit('   ')
  assert.equal(p.sent.length, 0)
  assert.equal(p.els['rd-fb-status']!.textContent, 'Write a comment first.')
  for (const [reply, want] of [
    [{ status: 429, json: { error: 'rate_limited', message: '<b>Too much</b> feedback.' } }, '<b>Too much</b> feedback.'],
    [{ status: 403, json: { error: 'x', message: 42 } }, 'Feedback could not be sent.'],
    [{ status: 405 }, 'Feedback is not available on this page right now.'],
    [{ status: 500, text: '{"message":"' + 'x'.repeat(5000) + '"}' }, 'Feedback is not available on this page right now.'],
    [{ status: 400, json: { message: 'm'.repeat(1000) } }, 'm'.repeat(300)],
    ['offline', 'Could not reach the server. Check your connection and try again.'],
  ] as const) {
    p.reply(reply)
    await p.submit('kept')
    assert.equal(p.els['rd-fb-status']!.textContent, want)
    assert.equal(p.els['rd-fb-body']!.value, 'kept', 'a failed comment is kept for another try')
    assert.equal(p.els['rd-fb-send']!.disabled, false)
  }
})

await test('a stalled server times out, and Send is enabled again', async () => {
  const p = page()
  p.reply('hang')
  await p.submit('kept')
  assert.equal(p.els['rd-fb-status']!.textContent, 'Sending…')
  assert.equal(p.els['rd-fb-send']!.disabled, true)
  assert.equal(p.timeouts.size, 1)
  for (const fire of [...p.timeouts.values()]) fire()
  await p.settle()
  assert.equal(p.els['rd-fb-status']!.textContent, 'The server took too long to answer. Try again.')
  assert.equal(p.els['rd-fb-send']!.disabled, false)
  assert.equal(p.els['rd-fb-body']!.value, 'kept')
})

await test('dispose aborts a request in flight, removes every listener and hides the form', async () => {
  const p = page()
  p.reply('hang')
  await p.submit('in flight')
  p.dispose()
  await p.settle()
  assert.equal(p.sent[0]!.init.signal.aborted, true)
  assert.equal(p.timeouts.size, 0, 'the timeout is cleared')
  assert.equal(p.els['rd-fb-status']!.textContent, 'Sending…', 'a cancelled request reports nothing')
  assert.equal(p.els['rd-fb']!.hidden, true)
  assert.equal(p.toggles.size, 0)
  for (const id of ['rd-fb', 'rd-fb-unquote']) assert.equal(p.els[id]!.count(), 0, id)
  // A selection after dispose is never read.
  p.select(11, 17)
  p.open()
  assert.equal(p.reads.includes('getSelection'), false)
})
