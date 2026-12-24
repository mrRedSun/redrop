// The landing page's live components in jsdom: the presentational dashboard
// components render rows and offer only the actions they are given, the
// embedded review tour keeps its view in memory (no address bar, scroll or
// global key changes), the in-page feedback endpoint announces comments,
// and the page's layout CSS reaches only its own markup.
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ArtifactTable, type ArtifactRow } from '@redrop/artifact-views/artifact-table'
import { FeedbackThread, type CommentRow } from '@redrop/artifact-views/feedback-thread'
import { VersionList, type VersionRow } from '@redrop/artifact-views/version-list'
import { testPage, type TestPage } from '@redrop/render-workers/test-dom'
import { createDemoTransport } from '@redrop/review/demo/demo-transport'
import { createReviewEnvironment } from '@redrop/review/environment'
import { loadReview } from '@redrop/review/guide/decode'
import { ReviewEmbed } from '@redrop/review/ui/review-embed'
import { commentStore, type SentComment } from './comments.ts'
import { DashboardIslandView, HistoryIsland } from './island-views.tsx'
import { localFeedback } from './local-feedback.ts'
import { fixtureWorkers } from './replies.ts'
import { PATHS } from '@redrop/design/contract'

// Runs fn, then lets React and the components' promises settle. Not React's
// act(): an earlier test's build can leave React's production bundle loaded,
// which has none.
async function act(fn: () => unknown): Promise<void> {
  await fn()
  for (let i = 0; i < 4; i++) await new Promise(resolve => setTimeout(resolve, 0))
}

const DOM_GLOBALS = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Element', 'Text', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'CustomEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'DocumentFragment', 'DOMParser', 'NodeFilter', 'HTMLTemplateElement', 'MutationObserver']

/** A jsdom page with the globals React DOM reads, restored afterwards. */
function reactPage(): TestPage & { render(node: ReactNode): Promise<HTMLElement>; cleanup(): Promise<void> } {
  const page = testPage('<!doctype html><html><body><div id="root"></div></body></html>', 'https://usercontent.example/')
  const saved = new Map<string, PropertyDescriptor | undefined>()
  for (const name of DOM_GLOBALS) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    const value = name === 'window' ? page.win : (page.win as unknown as Record<string, unknown>)[name]
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
  const container = page.doc.getElementById('root')!
  let root: ReturnType<typeof createRoot> | null = null
  return {
    ...page,
    async render(node) {
      root ??= createRoot(container)
      await act(() => flushSync(() => root!.render(node)))
      return container
    },
    async cleanup() {
      if (root) await act(() => root!.unmount())
      for (const [name, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor)
        else delete (globalThis as Record<string, unknown>)[name]
      }
      page.restore()
    },
  }
}

const at = (iso: string) => new Date(iso)
const NOW = at('2026-12-16T12:00:00Z').getTime()
const row = (more: Partial<ArtifactRow>): ArtifactRow => ({
  id: 'k7m2q6xd4tr3vb5n', title: 'Report', kind: 'html', status: 'active', revoked_by_admin: false, has_password: false,
  e2e: false, online: false, views: 0, max_views: 0, size: 48210, expires_at: null, ...more,
})

test('ArtifactTable renders rows, wraps titles and offers actions only when given', async () => {
  const page = reactPage()
  try {
    const rows = [
      row({ title: 'Locked report', has_password: true, views: 3, max_views: 5, expires_at: at('2026-12-22T12:00:00Z') }),
      row({ id: 'p4w7c2zj6hn5ra3e', title: 'Checkout', kind: 'tunnel', online: true }),
    ]
    const root = await page.render(<ArtifactTable rows={rows} now={NOW} empty={<p>none</p>} renderTitle={(a, content) => <span data-title={a.id}>{content}</span>} />)
    const cells = [...root.querySelectorAll('tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent))
    assert.equal(cells.length, 2)
    assert.deepEqual(cells[0]!.slice(1, 5), ['active', 'html', '3 / 5', 'in 6 days'])
    assert.equal(cells[1]![2], 'tunnel, online')
    assert.equal(cells[1]![5], '—')
    assert.ok(root.querySelector('[data-title="k7m2q6xd4tr3vb5n"] [aria-label="Password protected"]'))
    assert.equal(root.querySelectorAll('thead th').length, 6, 'no actions column without renderActions')
    assert.equal(root.querySelector('a'), null)
    await page.render(<ArtifactTable rows={rows} now={NOW} empty={<p>none</p>} renderTitle={(_, c) => c} renderActions={a => <button>act {a.id}</button>} />)
    assert.equal(root.querySelectorAll('thead th').length, 7)
    assert.equal(root.querySelectorAll('tbody button').length, 2)
    await page.render(<ArtifactTable rows={[]} empty={<p id="none">none</p>} renderTitle={(_, c) => c} />)
    assert.ok(root.querySelector('#none'))
  } finally {
    await page.cleanup()
  }
})

const comment = (more: Partial<CommentRow>): CommentRow => ({
  id: 'c4m7x2qd6vn3kt5r', version: 3, page: '/', body: 'Body', name: '', quote: null,
  created_at: at('2026-12-16T10:00:00Z'), resolved_at: null, ...more,
})

test('FeedbackThread groups by version as text and shows buttons only for the callbacks given', async () => {
  const page = reactPage()
  try {
    const comments = [
      comment({ id: 'a', body: '<img src=x onerror=alert(1)>', name: 'Priya', quote: { exact: 'exact', prefix: 'pre ', suffix: ' post' } }),
      comment({ id: 'b', version: 2, body: 'Older', resolved_at: at('2026-12-16T11:00:00Z') }),
    ]
    const root = await page.render(<FeedbackThread comments={comments} liveVersion={3} now={NOW} />)
    const headings = [...root.querySelectorAll('h3')].map(h => h.textContent)
    assert.match(headings[0]!, /^Version 3live/)
    assert.match(headings[1]!, /^Version 2/)
    assert.equal(root.querySelector('img'), null, 'comment text is never markup')
    assert.ok(root.textContent!.includes('<img src=x onerror=alert(1)>'))
    assert.equal(root.querySelector('mark')!.textContent, 'exact')
    assert.ok(root.textContent!.includes('2 hours ago'))
    assert.equal(root.querySelectorAll('button').length, 0)
    const calls: string[] = []
    await page.render(<FeedbackThread comments={comments} liveVersion={3} now={NOW} onResolve={(c, r) => calls.push(`resolve ${c.id} ${r}`)} />)
    const buttons = [...root.querySelectorAll('button')]
    assert.deepEqual(buttons.map(b => b.textContent), ['Resolve', 'Reopen'])
    await act(async () => buttons[1]!.click())
    assert.deepEqual(calls, ['resolve b false'])
  } finally {
    await page.cleanup()
  }
})

const version = (number: number, current = false): VersionRow => ({
  number, size: 1000, files: 1, note: number === 3 ? 'Adds March' : '', note_public: true, created_at: at('2026-12-16T09:00:00Z'), token_name: 'laptop', current,
})

test('VersionList lists versions and offers Make live and Delete only when given', async () => {
  const page = reactPage()
  try {
    const versions = [version(3, true), version(2)]
    const root = await page.render(<VersionList versions={versions} />)
    assert.equal(root.querySelectorAll('tbody tr').length, 2)
    assert.equal(root.querySelectorAll('thead th').length, 4)
    assert.equal(root.querySelectorAll('button').length, 0)
    assert.ok(root.textContent!.includes('Adds March'))
    assert.ok(root.textContent!.includes('via laptop'))
    const made: number[] = []
    await page.render(<VersionList versions={versions} onActivate={v => made.push(v.number)} />)
    const buttons = [...root.querySelectorAll('button')]
    assert.deepEqual(buttons.map(b => b.textContent), ['Make live'], 'the live version has no actions, and no Delete without onDelete')
    await act(async () => buttons[0]!.click())
    assert.deepEqual(made, [2])
  } finally {
    await page.cleanup()
  }
})

test('ReviewEmbed keeps its view in memory: no hash, scroll or global key changes', async () => {
  const page = reactPage()
  try {
    const dir = new URL('../../../../internal/content/marketing/fixtures/', import.meta.url)
    const [guide, diff, replies] = await Promise.all(['guide.json', 'change.diff', 'replies.gen.json'].map(name => readFile(new URL(name, dir))))
    const loaded = loadReview(new Uint8Array(guide!), new Uint8Array(diff!))
    assert.ok(loaded.ok)
    const win = page.win
    let scrolls = 0
    let pushes = 0
    const keyListeners: string[] = []
    win.scrollTo = (() => { scrolls++ }) as typeof win.scrollTo
    win.HTMLElement.prototype.scrollIntoView = function () { scrolls++ }
    // The Agent view scrolls its own log, which jsdom lacks; the page's scroll position is what counts.
    win.HTMLElement.prototype.scrollTo = function () {}
    const push = win.history.pushState.bind(win.history)
    win.history.pushState = (...args: Parameters<History['pushState']>) => { pushes++; push(...args) }
    const add = win.addEventListener.bind(win)
    win.addEventListener = ((type: string, ...rest: [EventListenerOrEventListenerObject, AddEventListenerOptions?]) => {
      keyListeners.push(type)
      add(type, ...rest)
    }) as typeof win.addEventListener
    const transport = createDemoTransport({
      review: loaded.review, guideKey: 'test', storage: null, now: () => '2026-12-16T12:00:00Z', random: () => 0.5,
      sleep: async () => {}, failureRate: 0, minLatencyMs: 0, maxLatencyMs: 0,
    })
    const demo = { persistent: false, note: 'Kept on this page.', history: transport.history, reset: () => {} }
    const environment = createReviewEnvironment(loaded.review, transport, fixtureWorkers(JSON.parse(replies!.toString('utf8'))), demo, null)
    const root = await page.render(<ReviewEmbed environment={environment} />)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    assert.ok(root.firstElementChild!.classList.contains('review-scope'))
    const heading = () => root.querySelector('#tour-heading')!.textContent
    const first = heading()
    assert.equal(first, loaded.review.stops[0]!.stop.headline, 'the embed starts at the first stop')
    assert.notEqual(page.doc.activeElement?.id, 'tour-heading', 'mounting leaves focus alone')
    const stops = [...root.querySelectorAll('nav[aria-label="Stops"] li button')] as HTMLButtonElement[]
    await act(async () => stops[1]!.click())
    assert.equal(heading(), loaded.review.stops[1]!.stop.headline)
    await act(async () => { win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'j', bubbles: true })) })
    assert.equal(heading(), loaded.review.stops[1]!.stop.headline, 'J is the page around it\'s')
    assert.equal(win.location.hash, '')
    assert.deepEqual({ scrolls, pushes }, { scrolls: 0, pushes: 0 })
    assert.deepEqual(keyListeners.filter(type => ['keydown', 'hashchange', 'popstate'].includes(type)), [])
    // Finishing the last stop opens the Agent view, with the host's note.
    await act(async () => stops[stops.length - 1]!.click())
    const finish = [...root.querySelectorAll('button')].find(b => b.textContent?.includes('Finish review'))!
    await act(async () => finish.click())
    assert.ok(root.querySelector('#agent-view'))
    assert.ok(root.textContent!.includes('Kept on this page.'))
  } finally {
    await page.cleanup()
  }
})

test('the in-page feedback endpoint accepts what the server would and announces it', async () => {
  const target = new EventTarget()
  const store = commentStore(target)
  const seen: SentComment[] = []
  store.subscribe(() => seen.push(store.list().at(-1)!))
  const post = localFeedback(target, () => NOW)
  const send = (body: unknown) => post(PATHS.feedback, { method: 'POST', body: JSON.stringify(body) })
  const ok = await send({ body: 'Hi', name: 'Ada', version: 3, page: '/', quote: { exact: 'x', prefix: '', suffix: '' } })
  assert.equal(ok.status, 201)
  assert.equal(seen.length, 1)
  assert.deepEqual({ body: seen[0]!.body, name: seen[0]!.name, version: seen[0]!.version, quote: seen[0]!.quote?.exact, at: seen[0]!.created_at.getTime() }, { body: 'Hi', name: 'Ada', version: 3, quote: 'x', at: NOW })
  assert.equal((await send({ body: '  ', name: '', version: 3, page: '/' })).status, 400)
  assert.equal((await send({ body: 'x'.repeat(4001), name: '', version: 3, page: '/' })).status, 400)
  assert.equal(seen.length, 1)
  await assert.rejects(post('/api/v1/artifacts', { method: 'POST', body: '{}' }), /offline/)
  await assert.rejects(post(PATHS.feedback, { method: 'GET' }), /offline/)
})

test('DashboardIslandView supports live revoke, restore, rotate and reset', async () => {
  const page = reactPage()
  try {
    const data = {
      now: NOW,
      artifacts: [
        row({ title: 'Locked report', has_password: true, views: 3, max_views: 5, expires_at: at('2026-12-22T12:00:00Z') }),
        row({ id: 'p4w7c2zj6hn5ra3e', title: 'Checkout', kind: 'tunnel', online: true }),
      ],
      versions: [version(3, true), version(2)],
      comments: [comment({ id: 'a' })],
    }
    const root = await page.render(<DashboardIslandView data={data} host="usercontent.example" />)
    assert.ok(root.textContent!.includes('2 active'))
    const rotate = root.querySelector<HTMLButtonElement>('button[aria-label="Rotate link for Locked report"]')!
    await act(() => rotate.click())
    assert.ok(root.querySelector('[role="status"]')!.textContent!.includes('cedar-harbor-flint-wren.usercontent.example'))
    const revoke = root.querySelector<HTMLButtonElement>('button[aria-label="Revoke Locked report"]')!
    await act(() => revoke.click())
    assert.ok(root.textContent!.includes('1 active'))
    const restore = root.querySelector<HTMLButtonElement>('button[aria-label="Restore Locked report"]')!
    await act(() => restore.click())
    assert.ok(root.textContent!.includes('2 active'))
    const reset = [...root.querySelectorAll('button')].find(b => b.textContent === 'Reset demo')!
    await act(() => reset.click())
    assert.equal(root.querySelector('[role="status"]'), null)
  } finally {
    await page.cleanup()
  }
})

test('HistoryIsland rolls back versions, syncs mk:version and resolves comments', async () => {
  const page = reactPage()
  try {
    const store = commentStore(page.doc)
    const synced: number[] = []
    page.doc.addEventListener('mk:version', event => synced.push((event as CustomEvent<number>).detail))
    const data = {
      now: NOW,
      artifacts: [row({})],
      versions: [version(3, true), version(2)],
      comments: [comment({ id: 'a', body: 'Check tail latency' })],
    }
    const root = await page.render(<HistoryIsland data={data} comments={store} doc={page.doc} />)
    const makeLive = [...root.querySelectorAll('button')].find(b => b.textContent === 'Make live')!
    await act(() => makeLive.click())
    assert.deepEqual(synced, [2])
    assert.ok(root.textContent!.includes('Serving v2 on the same link'))
    const tabOf = (prefix: string) => [...root.querySelectorAll('[role="tab"]')].find(t => t.textContent?.startsWith(prefix))!
    assert.equal(tabOf('Feedback').getAttribute('aria-selected'), 'false')
    assert.ok(tabOf('Feedback').textContent!.includes('1 open'))
    // Dispatching an mk:comment switches the active tab to Feedback and updates the open count.
    await act(() => page.doc.dispatchEvent(new page.win.CustomEvent('mk:comment', {
      detail: { id: 'local-1', version: 2, page: '/', body: 'Looks good', name: 'Ada', quote: null, created_at: new Date(NOW), resolved_at: null },
    })))
    assert.equal(tabOf('Feedback').getAttribute('aria-selected'), 'true')
    assert.ok(tabOf('Feedback').textContent!.includes('2 open'))
    // Mounting with a comment already sent opens Feedback immediately and supports Resolve/Reopen.
    const root2 = await page.render(<HistoryIsland key="with-sent" data={data} comments={store} doc={page.doc} />)
    assert.ok(root2.textContent!.includes('Looks good'))
    const resolveButtons = [...root2.querySelectorAll('button')].filter(b => b.textContent === 'Resolve')
    assert.equal(resolveButtons.length, 2)
    await act(() => resolveButtons[0]!.click())
    assert.ok(root2.textContent!.includes('Reopen'))
  } finally {
    await page.cleanup()
  }
})

// Every selector of the page's layout starts at html, body.mk or a .mk-*
// class, so the layout can't restyle a component the page shows.
test('marketing layout CSS reaches only the page\'s own markup', async () => {
  // layout.css only imports its parts, in page order; the rules are theirs.
  const index = (await readFile(new URL('./layout.css', import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
  const parts = [...index.matchAll(/^@import "(\.\/layout\/[a-z-]+\.css)";$/gm)].map(match => match[1]!)
  assert.equal(index.replace(/^@import "[^"]+";$/gm, '').trim(), '', 'layout.css holds only imports')
  assert.deepEqual(parts.slice().sort(), (await readdir(new URL('./layout/', import.meta.url))).map(name => `./layout/${name}`).sort(), 'layout.css imports every part')
  const css = (await Promise.all(parts.map(part => readFile(new URL(part, import.meta.url), 'utf8')))).join('\n').replace(/\/\*[\s\S]*?\*\//g, '')
  const selectors: string[] = []
  let depth = 0
  let buffer = ''
  const stack: boolean[] = []
  for (const char of css) {
    if (char === '{') {
      const prelude = buffer.trim()
      const isAt = prelude.startsWith('@')
      if (!isAt && !stack.includes(false)) selectors.push(...prelude.split(',').map(s => s.trim()))
      stack.push(isAt)
      depth++
      buffer = ''
    } else if (char === '}') {
      stack.pop()
      depth--
      buffer = ''
    } else if (char === ';') {
      buffer = ''
    } else {
      buffer += char
    }
  }
  assert.equal(depth, 0)
  assert.ok(selectors.length > 50)
  const bad = selectors.filter(s => !/^(?:html(?:\[[^\]]+\]|:not\([^)]*\))*(?:\s+\.mk[\w-]*|$)|body\.mk\b|\.mk(?:-[\w-]+)?\b)/.test(s))
  assert.deepEqual(bad, [])
})
