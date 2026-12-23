import assert from 'node:assert/strict'
import { test } from 'node:test'
import { manualTimers, streamedResponse } from '@redrop/render-workers/code/test-support'
import { testPage } from '@redrop/render-workers/test-dom'
import { mountFileView } from './file-view'
import { decodeBrowsePage, decodeFile, decodeMarkdownSlot, decodeReadme } from './page-data'
import { decodeTreePage, mountTree, RequestBudget } from './tree'

const ETAG = `"${'b'.repeat(64)}"`
const WORKER = '/__redrop/assets/highlight-worker-ABCDEFGH.js'

// A file view as browse.html renders it: two lines of a longer file.
function filePage(options: { complete?: boolean; pin?: boolean; text?: string[] } = {}) {
  const text = options.text ?? ['one\n', 'two\n']
  const lines = text.map((line, i) => `<span class="rd-line" id="L${i + 1}"><a class="rd-ln" href="#L${i + 1}" tabindex="-1" aria-hidden="true" data-n="${i + 1}"></a><span class="rd-lc">${line}</span></span>`).join('')
  const page = testPage(`<main data-browse data-version="3" data-page="/src/a.go"${options.pin ? ' data-pin' : ''} data-highlight-worker="${WORKER}">
<section data-file data-name="src/a.go" data-source="/__redrop/source/src/a.go?redrop-version=3" data-etag='${ETAG}' data-size="20"${options.complete ? ' data-complete' : ''}>
<div data-file-actions></div><p id="rd-status"></p>
<div id="rd-code"><pre><code>${lines}</code></pre></div>
<p id="rd-truncated">Showing the first 2 lines.</p></section></main>`, 'https://abc.usercontent.example/__redrop/browse/src/a.go')
  page.win.HTMLElement.prototype.scrollIntoView = () => {} // jsdom has no layout
  return page
}

function mountFile(page: ReturnType<typeof testPage>, fetch: typeof globalThis.fetch, clipboard: string[] = []) {
  const data = decodeBrowsePage(page.doc)!
  const file = decodeFile(data.main)!
  const timers = manualTimers()
  const dispose = mountFileView({
    page: data, file, win: page.win, timers, fetch, highlighter: null, storage: () => null,
    clipboard: { writeText: async text => { clipboard.push(text) } },
  })
  const button = (label: string | RegExp) => [...page.doc.querySelectorAll('button')].find(b => (typeof label === 'string' ? b.textContent === label : label.test(b.textContent ?? '')))!
  return { data, file, dispose, button, status: () => page.doc.getElementById('rd-status')!.textContent }
}

await test('page data decoders accept only the exact redrop URLs Go renders', () => {
  const page = filePage()
  const data = decodeBrowsePage(page.doc)!
  assert.equal(data.version, 3)
  assert.equal(data.highlightWorker, WORKER)
  assert.equal(data.markdownWorker, null)
  assert.equal(decodeFile(data.main)!.etag, ETAG)
  for (const [name, value] of [
    ['data-source', 'https://evil.example/__redrop/source/a?redrop-version=3'],
    ['data-source', '/__redrop/browse/a?redrop-version=3'],
    ['data-etag', 'W/"weak"'],
    ['data-size', '-1'],
  ] as const) {
    const section = data.main.querySelector('section')!
    const before = section.getAttribute(name)!
    section.setAttribute(name, value)
    assert.equal(decodeFile(data.main), null, `${name}=${value}`)
    section.setAttribute(name, before)
  }
  data.main.setAttribute('data-highlight-worker', 'https://cdn.example/x-12345678.js')
  assert.equal(decodeBrowsePage(page.doc)!.highlightWorker, null)
  data.main.setAttribute('data-page', '//evil.example/')
  assert.equal(decodeBrowsePage(page.doc), null)
  page.restore()
})

await test('copy labels follow completeness, and copied text keeps original line endings', async () => {
  const partial = filePage({ text: ['a&#13;\n', 'b'] })
  const copied: string[] = []
  const view = mountFile(partial, fetch, copied)
  assert.ok(view.button('Copy loaded text'))
  view.button('Copy loaded text').click()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(copied, ['a\r\nb'])
  partial.win.location.hash = '#L1'
  partial.win.dispatchEvent(new partial.win.HashChangeEvent('hashchange'))
  view.button('Copy lines').click()
  view.button('Copy link').click()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(copied[1], 'a', 'a copied line excludes its number and its break')
  assert.equal(copied[2], 'https://abc.usercontent.example/__redrop/browse/src/a.go#L1')
  assert.equal(view.button('Copy link to this version'), undefined, 'no pinned link while older versions are closed')
  view.dispose()
  assert.equal(partial.doc.querySelector('.rd-code-tools'), null, 'disposing removes the tools')
  partial.restore()

  const complete = filePage({ complete: true, pin: true })
  const full = mountFile(complete, fetch, copied)
  assert.ok(full.button('Copy file'))
  assert.equal(complete.doc.querySelector('.rd-more'), null, 'a complete file offers no more lines')
  full.button('Copy link to this version').click()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(copied.at(-1), 'https://abc.usercontent.example/__redrop/browse/src/a.go?redrop-version=3')
  assert.match(full.status(), /only while the owner lets viewers open older versions/)
  complete.restore()
})

await test('showing more lines streams the snapshot once and appends 2,000 lines per action', async () => {
  const page = filePage()
  const body = ['one\n', 'two\n', ...Array.from({ length: 4500 }, (_, i) => `n${i}\n`)].join('')
  let requests = 0
  const fetcher = (async (_url: string, init: RequestInit) => {
    requests++
    assert.deepEqual(init.headers, { 'If-Match': ETAG })
    return streamedResponse([body])
  }) as unknown as typeof fetch
  const section = page.doc.querySelector('section')!
  section.setAttribute('data-size', String(new TextEncoder().encode(body).byteLength))
  const view = mountFile(page, fetcher)
  const more = () => page.doc.querySelector<HTMLButtonElement>('.rd-more')
  const count = () => page.doc.querySelectorAll('.rd-line').length
  more()!.click()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(count(), 2002)
  more()!.click()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(count(), 4002)
  more()!.click()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(count(), 4502)
  assert.equal(requests, 1)
  assert.equal(more(), null)
  assert.ok(view.button('Copy file'), 'the whole file is loaded')
  page.restore()
})

await test('a changed snapshot is reported, never appended', async () => {
  const page = filePage()
  const stale = (async () => new Response('', { status: 412 })) as unknown as typeof fetch
  const view = mountFile(page, stale)
  page.doc.querySelector<HTMLButtonElement>('.rd-more')!.click()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.match(view.status(), /changed after the page loaded/)
  assert.equal(page.doc.querySelectorAll('.rd-line').length, 2)
  page.restore()

  // Text from another version that does not start with the shown lines is refused too.
  const other = filePage()
  const swapped = (async () => streamedResponse(['zzz\n'])) as unknown as typeof fetch
  const second = mountFile(other, swapped)
  other.doc.querySelector<HTMLButtonElement>('.rd-more')!.click()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.match(second.status(), /changed after the page loaded/)
  other.restore()
})

await test('bidirectional controls are reported and marked, not removed', () => {
  const page = filePage({ text: ['ok\n', 'if (a \u202e) {\n'] })
  const view = mountFile(page, fetch)
  const warning = page.doc.querySelector('.rd-warning')!
  assert.equal((warning as HTMLElement).hidden, false)
  assert.match(warning.textContent!, /1 bidirectional control character/)
  assert.equal(page.doc.getElementById('L2')!.hasAttribute('data-bidi'), true)
  assert.equal(page.doc.getElementById('L1')!.hasAttribute('data-bidi'), false)
  assert.ok(page.doc.getElementById('L2')!.textContent!.includes('\u202e'))
  view.dispose()
  page.restore()
})

await test('tree listings decode strictly', () => {
  const entry = { name: 'a.go', dir: false, size: 3, icon: 'code', browse: '/__redrop/browse/a.go', raw: '/a.go' }
  assert.deepEqual(decodeTreePage(JSON.stringify({ entries: [entry], next: '' }))!.entries[0], { ...entry, tree: '' })
  const invalid = [
    { entries: [{ ...entry, browse: 'javascript:alert(1)' }], next: '' },
    { entries: [{ ...entry, raw: '//evil.example/x' }], next: '' },
    { entries: [{ ...entry, name: 'a/b' }], next: '' },
    { entries: [{ ...entry, dir: true }], next: '' },
    { entries: [{ ...entry, icon: 'play' }], next: '' },
    { entries: [{ ...entry, icon: undefined }], next: '' },
    { entries: [{ ...entry, raw: '/a\\b' }], next: '' },
    { entries: [], next: 'https://evil.example/' },
    { entries: Array.from({ length: 201 }, () => entry), next: '' },
  ]
  for (const value of invalid) assert.equal(decodeTreePage(JSON.stringify(value)), null, JSON.stringify(value).slice(0, 80))
  assert.equal(decodeTreePage('not json'), null)
  const budget = new RequestBudget(2)
  const first = budget.tryAcquire()!
  const second = budget.tryAcquire()!
  assert.equal(budget.tryAcquire(), null, 'a third request waits for a free slot')
  first()
  first()
  assert.ok(budget.tryAcquire(), 'releasing twice frees one slot only')
  assert.equal(budget.tryAcquire(), null)
  second()
})

await test('expanding a folder fetches one listing and builds rows as text', async () => {
  const page = testPage(`<ul data-tree-root><li data-tree-dir data-tree-url="/__redrop/browse/src/?redrop-format=tree"><a href="/__redrop/browse/src/">src/</a></li></ul><p id="s"></p>`)
  const root = page.doc.querySelector<HTMLElement>('[data-tree-root]')!
  const urls: string[] = []
  const listing = { entries: [{ name: '<img src=x onerror=alert(1)>.go', dir: false, size: 1, icon: 'code', browse: '/__redrop/browse/src/x.go', raw: '/src/x.go' }, { name: 'lib', dir: true, size: 0, icon: 'folder', browse: '/__redrop/browse/src/lib/', tree: '/__redrop/browse/src/lib/?redrop-format=tree' }], next: '' }
  const fetcher = (async (url: string) => {
    urls.push(url)
    return new Response(JSON.stringify(listing), { headers: { 'Content-Type': 'application/json; charset=utf-8' } })
  }) as unknown as typeof fetch
  const said: string[] = []
  const dispose = mountTree({ root, fetch: fetcher, timers: manualTimers(), budget: new RequestBudget(), say: m => said.push(m) })
  const toggle = root.querySelector<HTMLButtonElement>('.rd-tree-toggle')!
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  toggle.click()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(urls, ['/__redrop/browse/src/?redrop-format=tree'])
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  assert.equal(root.querySelector('img:not(svg *)'), null)
  assert.ok([...root.querySelectorAll('a')].some(a => a.textContent === '<img src=x onerror=alert(1)>.go'))
  assert.equal(root.querySelectorAll('.rd-tree-toggle').length, 2, 'nested folders expand on demand too')
  toggle.click()
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(urls.length, 1, 'collapsing and expanding again reuses the listing')
  dispose()
  page.restore()
})

await test('README data decodes; the Markdown slot carries the snapshot images', () => {
  const page = testPage(`<main><section data-readme data-name="README.md" data-source="/__redrop/source/README.md?redrop-version=1" data-etag='${ETAG}' data-size="4" data-complete>
<div data-markdown data-images='["img/a.png"]' hidden></div><pre data-text>text</pre></section></main>`)
  const readme = decodeReadme(page.doc.querySelector('main')!)!
  assert.equal(readme.pre.textContent, 'text')
  assert.deepEqual([...decodeMarkdownSlot(readme.section)!.images], ['img/a.png'])
  page.doc.querySelector('[data-markdown]')!.setAttribute('data-images', '[1]')
  assert.equal(decodeMarkdownSlot(readme.section), null)
  page.restore()
})
