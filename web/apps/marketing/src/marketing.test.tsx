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
import { mountPanelFeatures } from '@redrop/share/panel'
import { commentStore, type SentComment } from './comments.ts'
import { mountCmdSwitcher, mountExampleFilter, mountVersionSync, scheduleIslands } from './hero-controls.ts'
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

test('DashboardIslandView supports live revoke, restore, rotate (plain and E2E) and reset', async () => {
  const page = reactPage()
  try {
    const data = {
      now: NOW,
      artifacts: [
        row({ title: 'Locked report', has_password: true, views: 3, max_views: 5, expires_at: at('2026-12-22T12:00:00Z') }),
        row({ id: 't3x6n2bq7vd4mk5s', title: 'Incident notes', kind: 'bundle', e2e: true }),
        row({ id: 'p4w7c2zj6hn5ra3e', title: 'Checkout', kind: 'tunnel', online: true }),
      ],
      versions: [version(3, true), version(2)],
      comments: [comment({ id: 'a' })],
    }
    const root = await page.render(<DashboardIslandView data={data} host="usercontent.example" />)
    assert.ok(root.textContent!.includes('3 active'))
    const rotatePlain = root.querySelector<HTMLButtonElement>('button[aria-label="Rotate link for Locked report"]')!
    await act(() => rotatePlain.click())
    assert.ok(root.querySelector('[role="status"]')!.textContent!.includes('cedar-harbor-flint-wren.usercontent.example'))
    const rotateE2E = root.querySelector<HTMLButtonElement>('button[aria-label="Rotate link for Incident notes"]')!
    await act(() => rotateE2E.click())
    const e2eNotice = root.querySelector('[role="status"]')!.textContent!
    assert.ok(e2eNotice.includes('/e/copper-meadow-quilt-lark#k=<same key>'))
    assert.ok(!e2eNotice.includes('copper-meadow-quilt-lark.usercontent.example'))
    assert.ok(e2eNotice.includes('encryption key did not change'))
    const revoke = root.querySelector<HTMLButtonElement>('button[aria-label="Revoke Locked report"]')!
    await act(() => revoke.click())
    assert.ok(root.textContent!.includes('2 active'))
    const restore = root.querySelector<HTMLButtonElement>('button[aria-label="Restore Locked report"]')!
    await act(() => restore.click())
    assert.ok(root.textContent!.includes('3 active'))
    const reset = [...root.querySelectorAll('button')].find(b => b.textContent === 'Reset demo')!
    await act(() => reset.click())
    assert.equal(root.querySelector('[role="status"]'), null)
  } finally {
    await page.cleanup()
  }
})

test('hero CLI switcher handles click and keyboard navigation with ARIA and hidden panels', () => {
  const page = testPage(`<!doctype html><html><body>
    <div role="tablist" aria-label="Artifact type">
      <button id="mk-cmd-tab-report" type="button" role="tab" aria-selected="true" aria-controls="mk-cmd-panel-report" data-mk-cmd-tab="report" data-mk-cmd="redrop share ./report.html">Report</button>
      <button id="mk-cmd-tab-site" type="button" role="tab" aria-selected="false" aria-controls="mk-cmd-panel-site" data-mk-cmd-tab="site" data-mk-cmd="redrop share ./dist --ttl 7d" hidden>Site</button>
      <button id="mk-cmd-tab-e2e" type="button" role="tab" aria-selected="false" aria-controls="mk-cmd-panel-e2e" data-mk-cmd-tab="e2e" data-mk-cmd="redrop share ./notes --e2e --once" hidden>Encrypted</button>
    </div>
    <code id="mk-cmd-share" aria-live="polite" aria-atomic="true">redrop share ./report.html</code>
    <div id="mk-cmd-panel-report" role="tabpanel" aria-labelledby="mk-cmd-tab-report" data-mk-cmd-panel="report">report out</div>
    <div id="mk-cmd-panel-site" role="tabpanel" aria-labelledby="mk-cmd-tab-site" data-mk-cmd-panel="site" hidden>site out</div>
    <div id="mk-cmd-panel-e2e" role="tabpanel" aria-labelledby="mk-cmd-tab-e2e" data-mk-cmd-panel="e2e" hidden>e2e out</div>
  </body></html>`)
  try {
    mountCmdSwitcher(page.doc)
    const tabs = [...page.doc.querySelectorAll<HTMLButtonElement>('[data-mk-cmd-tab]')]
    const panels = [...page.doc.querySelectorAll<HTMLElement>('[data-mk-cmd-panel]')]
    const code = page.doc.getElementById('mk-cmd-share')!

    assert.equal(code.getAttribute('aria-live'), 'polite')
    assert.deepEqual(tabs.map(t => t.hidden), [false, false, false])
    assert.deepEqual(tabs.map(t => t.tabIndex), [0, -1, -1])
    assert.deepEqual(tabs.map(t => t.getAttribute('aria-controls')), panels.map(p => p.id))
    assert.deepEqual(panels.map(p => p.getAttribute('aria-labelledby')), tabs.map(t => t.id))
    assert.deepEqual(panels.map(p => p.hidden), [false, true, true])

    // Click second tab.
    tabs[1]!.click()
    assert.equal(code.textContent, 'redrop share ./dist --ttl 7d')
    assert.deepEqual(tabs.map(t => t.getAttribute('aria-selected')), ['false', 'true', 'false'])
    assert.deepEqual(tabs.map(t => t.tabIndex), [-1, 0, -1])
    assert.deepEqual(panels.map(p => p.hidden), [true, false, true])

    // ArrowRight moves to third tab and focuses it; another ArrowRight wraps to first.
    tabs[1]!.dispatchEvent(new page.win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    assert.equal(code.textContent, 'redrop share ./notes --e2e --once')
    assert.equal(page.doc.activeElement, tabs[2])
    assert.deepEqual(panels.map(p => p.hidden), [true, true, false])

    tabs[2]!.dispatchEvent(new page.win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    assert.equal(page.doc.activeElement, tabs[0])
    assert.equal(tabs[0]!.getAttribute('aria-selected'), 'true')

    // ArrowLeft wraps from first to last; Home/End jump to bounds.
    tabs[0]!.dispatchEvent(new page.win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    assert.equal(page.doc.activeElement, tabs[2])
    assert.equal(tabs[2]!.getAttribute('aria-selected'), 'true')

    tabs[2]!.dispatchEvent(new page.win.KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    assert.equal(page.doc.activeElement, tabs[0])
    assert.deepEqual(panels.map(p => p.hidden), [false, true, true])

    tabs[0]!.dispatchEvent(new page.win.KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    assert.equal(page.doc.activeElement, tabs[2])
    assert.deepEqual(panels.map(p => p.hidden), [true, true, false])
  } finally {
    page.restore()
  }
})

test('mk:version rollback syncs hero report, viewer metadata, panel state, revision links, and feedback version', async () => {
  const page = testPage(`<!doctype html><html><body data-mk-now="2026-12-16T12:00:00Z">
    <div class="mk-viewer">
      <div class="mk-viewer-bar">
        <span class="mk-viewer-meta">Shared link · v3 · expires in 6 days</span>
      </div>
      <div id="mk-notice" hidden>Viewing version <span id="mk-notice-shown"></span> of 3 · <a href="#mk-v3" id="mk-notice-back">Back to latest</a></div>
      <span id="v3-only" data-mk-since="3">239 ms</span>
      <span id="v2-only" class="mk-off" data-mk-until="2">244 ms</span>
      <button type="button" class="rd-i" popovertarget="rd-info">i</button>
      <details class="rd-info-toggle"><summary>i</summary></details>
      <div id="rd-info" class="rd-panel" popover>
        <ul>
          <li id="rd-shown">Version 3, published <span data-rel="2026-12-16T09:40:00Z">16 Dec 2026, 09:40 UTC</span><small data-abs="2026-12-16T09:40:00Z"></small></li>
          <li id="rd-size">48.2 kB in 1 file</li>
        </ul>
        <ol class="rd-revs">
          <li data-rev="3" aria-current="page">Version 3 <span class="rd-tag">current</span> · <span data-rel="2026-12-16T09:40:00Z">16 Dec 2026</span><span class="rd-note">Adds Dec 12 to 15</span></li>
          <li data-rev="2"><a href="#mk-v2">Version 2</a> · <span data-rel="2026-12-15T16:05:00Z">15 Dec 2026</span><span class="rd-note">Adds table</span></li>
        </ol>
        <form id="rd-fb" data-version="3" data-current="3" hidden>
          <div id="rd-fb-quote" hidden><q id="rd-fb-quote-text"></q><button type="button" id="rd-fb-unquote">x</button></div>
          <textarea id="rd-fb-body" name="body"></textarea>
          <input id="rd-fb-name" name="name">
          <button type="submit" id="rd-fb-send">Send</button>
          <p id="rd-fb-status"></p>
        </form>
      </div>
    </div>
    <script type="application/json" id="mk-dashboard-data">${JSON.stringify({
      versions: [
        { number: 3, size: 48210, files: 1, created_at: '2026-12-16T09:40:00Z' },
        { number: 2, size: 46980, files: 1, created_at: '2026-12-15T16:05:00Z' },
      ],
    })}</script>
  </body></html>`, 'https://usercontent.example/')
  const commentTarget = new EventTarget()
  const store = commentStore(commentTarget)
  const timers = {
    setTimeout: page.win.setTimeout.bind(page.win),
    clearTimeout: page.win.clearTimeout.bind(page.win),
    setInterval: page.win.setInterval.bind(page.win),
    clearInterval: page.win.clearInterval.bind(page.win),
  }
  const panel = mountPanelFeatures(page.doc, null, {
    win: page.win,
    fetch: localFeedback(commentTarget, () => NOW),
    timers,
    now: () => NOW,
    page: () => '/',
  })
  const disposeSync = mountVersionSync(page.doc, panel)
  try {
    // Roll back to version 2 via mk:version (as HistoryIsland's "Make live" does).
    page.doc.dispatchEvent(new page.win.CustomEvent('mk:version', { detail: 2 }))
    assert.equal(page.doc.getElementById('mk-notice')!.hidden, false)
    assert.equal(page.doc.getElementById('mk-notice-shown')!.textContent, '2')
    assert.equal(page.doc.getElementById('v3-only')!.classList.contains('mk-off'), true)
    assert.equal(page.doc.getElementById('v2-only')!.classList.contains('mk-off'), false)
    assert.equal(page.doc.querySelector('.mk-viewer-meta')!.textContent, 'Shared link · v2 · expires in 6 days')
    assert.ok(page.doc.getElementById('rd-shown')!.textContent!.startsWith('Version 2, published '))
    assert.equal(page.doc.getElementById('rd-size')!.textContent, '47.0 kB in 1 file')
    const rev2 = page.doc.querySelector('.rd-revs li[data-rev="2"]')!
    const rev3 = page.doc.querySelector('.rd-revs li[data-rev="3"]')!
    assert.equal(rev2.getAttribute('aria-current'), 'page')
    assert.equal(rev2.querySelector('.rd-tag')!.textContent, 'current')
    assert.equal(rev3.getAttribute('aria-current'), null)
    const rev3Link = rev3.querySelector<HTMLAnchorElement>('a[href="#mk-v3"]')!
    assert.ok(rev3Link, 'Version 3 becomes clickable in .rd-revs after rolling back to v2')

    // Submitting feedback after rollback tags the comment with Version 2.
    const form = page.doc.getElementById('rd-fb') as HTMLFormElement
    const body = page.doc.getElementById('rd-fb-body') as HTMLTextAreaElement
    body.value = 'Feedback on rolled-back v2'
    form.dispatchEvent(new page.win.Event('submit', { bubbles: true, cancelable: true }))
    await act(() => {})
    assert.equal(store.list().length, 1)
    assert.equal(store.list()[0]!.version, 2)
    assert.equal(store.list()[0]!.body, 'Feedback on rolled-back v2')

    // Clicking Version 3 in .rd-revs switches back to v3 and updates feedback target to Version 3.
    rev3Link.click()
    assert.equal(page.doc.getElementById('mk-notice')!.hidden, true)
    assert.equal(page.doc.querySelector('.mk-viewer-meta')!.textContent, 'Shared link · v3 · expires in 6 days')
    assert.ok(page.doc.getElementById('rd-shown')!.textContent!.startsWith('Version 3, published '))
    assert.equal(rev3.getAttribute('aria-current'), 'page')
    assert.ok(rev2.querySelector('a[href="#mk-v2"]'))

    body.value = 'Feedback back on v3'
    form.dispatchEvent(new page.win.Event('submit', { bubbles: true, cancelable: true }))
    await act(() => {})
    assert.equal(store.list().length, 2)
    assert.equal(store.list()[1]!.version, 3)
  } finally {
    disposeSync()
    panel.dispose()
    page.restore()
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

test('mountExampleFilter unhides the toolbar, filters cards, updates aria-pressed, live count, and supports keyboard navigation', () => {
  const page = testPage(`<!doctype html><html><body>
    <div data-mk-filter-group hidden>
      <button type="button" data-mk-filter="all" aria-pressed="true">All</button>
      <button type="button" data-mk-filter="pages" aria-pressed="false">Pages</button>
      <button type="button" data-mk-filter="security" aria-pressed="false">Security</button>
    </div>
    <p data-mk-filter-count>Showing 3 of 3 examples</p>
    <ul>
      <li id="c1" data-mk-example-category="pages">HTML</li>
      <li id="c2" data-mk-example-category="pages">SPA</li>
      <li id="c3" data-mk-example-category="security">E2E</li>
    </ul>
  </body></html>`, 'https://usercontent.example/examples')
  try {
    const group = page.doc.querySelector<HTMLElement>('[data-mk-filter-group]')!
    assert.equal(group.hidden, true)
    mountExampleFilter(page.doc)
    assert.equal(group.hidden, false)
    const buttons = [...page.doc.querySelectorAll<HTMLButtonElement>('[data-mk-filter]')]
    const count = page.doc.querySelector('[data-mk-filter-count]')!
    const c1 = page.doc.getElementById('c1')!
    const c2 = page.doc.getElementById('c2')!
    const c3 = page.doc.getElementById('c3')!

    buttons[1]!.click()
    assert.equal(buttons[0]!.getAttribute('aria-pressed'), 'false')
    assert.equal(buttons[1]!.getAttribute('aria-pressed'), 'true')
    assert.equal(c1.hidden, false)
    assert.equal(c2.hidden, false)
    assert.equal(c3.hidden, true)
    assert.equal(count.textContent, 'Showing 2 of 3 examples')

    buttons[1]!.dispatchEvent(new page.win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    assert.equal(buttons[2]!.getAttribute('aria-pressed'), 'true')
    assert.equal(c1.hidden, true)
    assert.equal(c2.hidden, true)
    assert.equal(c3.hidden, false)
    assert.equal(count.textContent, 'Showing 1 of 3 examples')

    buttons[2]!.dispatchEvent(new page.win.KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    assert.equal(buttons[0]!.getAttribute('aria-pressed'), 'true')
    assert.equal(c1.hidden, false)
    assert.equal(c2.hidden, false)
    assert.equal(c3.hidden, false)
    assert.equal(count.textContent, 'Showing 3 of 3 examples')
  } finally {
    page.restore()
  }
})

test('scheduleIslands skips lazy island loading when no [data-mk-island] elements exist', () => {
  const emptyPage = testPage('<!doctype html><html><body><main>Examples</main></body></html>', 'https://usercontent.example/examples')
  try {
    let loaded = 0
    let scheduled = 0
    const started = scheduleIslands(emptyPage.doc, {
      setTimeout: ((fn: () => void) => { scheduled++; fn(); return 0 }) as unknown as Window['setTimeout'],
    }, () => { loaded++ })
    assert.equal(started, false)
    assert.equal(scheduled, 0)
    assert.equal(loaded, 0)
  } finally {
    emptyPage.restore()
  }

  const landingPage = testPage('<!doctype html><html><body><div data-mk-island="review"></div></body></html>', 'https://usercontent.example/')
  try {
    let loaded = 0
    const callbacks: (() => void)[] = []
    const started = scheduleIslands(landingPage.doc, {
      setTimeout: ((fn: () => void) => { callbacks.push(fn); return 0 }) as unknown as Window['setTimeout'],
    }, () => { loaded++ })
    assert.equal(started, true)
    assert.equal(callbacks.length, 1)
    callbacks[0]!()
    assert.equal(loaded, 1)
  } finally {
    landingPage.restore()
  }
})
