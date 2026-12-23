// Unit tests for the encrypted code browser's UI side (web/share/e2e-browse;
// DESIGN.md "Encrypted code browser"): its fragment routes, folder model,
// browse rule, local adapter, Markdown link mapping and controller. The
// snapshot is a fake that records every read; security-core/browser.test.ts
// covers the real one. The controller's page has a window.fetch that fails
// the test, so nothing here may reach the network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { decodeTreePage } from '../browse/tree'
import { manualTimers } from '@redrop/render-workers/code/test-support'
import { PREVIEW_LIMITS } from '@redrop/design/preview-policy'
import { fail } from '@redrop/security-core/failure'
import type { FailureCode } from '@redrop/security-core/messages'
import type { EncryptedSnapshot, SnapshotFile, SnapshotListing } from '@redrop/security-core/snapshot'
import { testPage } from '@redrop/render-workers/test-dom'
import { mountEncryptedBrowser } from './app'
import { folderEntries, folderPage, readmeOf } from './listing'
import { localContent } from './local-fetch'
import { localizeLinks, routeOfBrowseUrl } from './markdown-links'
import { formatRoute, parseRoute, ROOT, type BrowseRoute } from './route'
import { encryptedBrowseOpen } from './rule'

const file = (path: string, text = 'x', type = 'text/plain; charset=utf-8'): SnapshotFile & { text: string } =>
  ({ path, type, size: new TextEncoder().encode(text).length, text })

const FILES = [
  file('index.html', '<!doctype html><title>Site</title>', 'text/html; charset=utf-8'),
  file('README.md', '# Notes\n\nSee [the code](src/main.go#L2) and [away](https://example.com/).\n'),
  file('src/main.go', 'package main\n\nfunc main() {}\n'),
  file('src/z.go', 'package main\n'),
  file('src/lib/util.go', 'package lib\n'),
  file('docs/café notes.md', 'café\n'),
  file('bin/blob.bin', '\0\x01\x02'),
  file('empty.txt', ''),
]

// fakeSnapshot serves FILES, records listing calls and reads, and can be
// told to refuse like the server.
function fakeSnapshot(files = FILES, listing: Partial<SnapshotListing> = {}) {
  const s = {
    listings: 0,
    reads: [] as string[],
    refuse: null as FailureCode | null,
    version: 3,
    async listing(): Promise<SnapshotListing> {
      s.listings++
      if (s.refuse) throw fail(s.refuse)
      return { kind: 'bundle', title: 'Site', entry: '', files: files.map(({ path, type, size }) => ({ path, type, size })), ...listing }
    },
    async read(path: string, _signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
      s.reads.push(path)
      if (s.refuse) throw fail(s.refuse)
      const found = files.find(f => f.path === path)
      if (!found) throw fail('gone')
      const bytes = new TextEncoder().encode(found.text)
      return new ReadableStream({ start(c) { c.enqueue(bytes); c.close() } })
    },
  }
  return s satisfies EncryptedSnapshot
}

const BASE = '/__redrop/browse/?redrop-e2e=1'
const href = (route: BrowseRoute) => BASE + formatRoute(route)
const at = (path: string, more: Partial<BrowseRoute> = {}): BrowseRoute => ({ ...ROOT, path, ...more })

await test('routes keep paths in the fragment, one encoded segment each', () => {
  const cases: Array<[BrowseRoute, string]> = [
    [ROOT, '#/'],
    [at('docs/'), '#/docs/'],
    [at('docs/', { cursor: 200 }), '#/docs/?redrop-cursor=200'],
    [at('docs/café notes.md', { view: 'source', anchor: '#L2-L3' }), '#/docs/caf%C3%A9%20notes.md?redrop-view=source#L2-L3'],
    [at('a#b?c/d.md'.replace('/', '%')), '#/a%23b%3Fc%25d.md'],
  ]
  for (const [route, fragment] of cases) {
    assert.equal(formatRoute(route), fragment)
    assert.deepEqual(parseRoute(fragment.slice(1)), route, fragment)
  }
  for (const bad of ['docs', '/../x', '/a/./b', '/a//b', '/a%2Fb', '/%E0%A4', '/a%0Ab', '/a?redrop-view=raw', '/a/?redrop-cursor=01', '/a\\b']) {
    assert.equal(parseRoute(bad), null, bad)
  }
})

await test('the browse rule: single files and listings are open; a site needs its owner', () => {
  assert.equal(encryptedBrowseOpen({ kind: 'file', hasEntry: true, browseFiles: false }), true)
  assert.equal(encryptedBrowseOpen({ kind: 'html', hasEntry: true, browseFiles: false }), true)
  assert.equal(encryptedBrowseOpen({ kind: 'bundle', hasEntry: false, browseFiles: false }), true)
  assert.equal(encryptedBrowseOpen({ kind: 'bundle', hasEntry: true, browseFiles: false }), false)
  assert.equal(encryptedBrowseOpen({ kind: 'bundle', hasEntry: true, browseFiles: true }), true)
})

await test('folders: immediate children, folders first, bytewise names, pages and READMEs', () => {
  const root = folderEntries(FILES, '')!
  assert.deepEqual(root.map(e => e.name), ['bin', 'docs', 'src', 'README.md', 'empty.txt', 'index.html'])
  assert.deepEqual(folderEntries(FILES, 'src/')!.map(e => e.path), ['src/lib/', 'src/main.go', 'src/z.go'])
  assert.equal(folderEntries(FILES, 'nope/'), null)
  // Bytewise UTF-8 order, not UTF-16: U+FF5E sorts before U+1F600 in UTF-8.
  assert.deepEqual(folderEntries([file('\u{1F600}'), file('\uFF5E')], '')!.map(e => e.name), ['\uFF5E', '\u{1F600}'])
  const many = Array.from({ length: PREVIEW_LIMITS.directoryEntries + 5 }, (_, i) => file(`f${String(i).padStart(3, '0')}`))
  const entries = folderEntries(many, '')!
  assert.equal(folderPage(entries, 0)!.next, PREVIEW_LIMITS.directoryEntries)
  assert.equal(folderPage(entries, PREVIEW_LIMITS.directoryEntries)!.entries.length, 5)
  assert.equal(folderPage(entries, entries.length), null)
  assert.equal(readmeOf(FILES, '')!.path, 'README.md')
  assert.equal(readmeOf([file('b/readme.MD'), file('b/ReadMe.md'), file('b/README.txt')], 'b/')!.path, 'b/ReadMe.md')
  assert.equal(readmeOf([file('README.txt'), file('x/README.md')], '')!.path, 'README.txt')
  assert.equal(readmeOf(FILES, 'src/'), null)
})

type ListingName = string | { prefix: string; count: number; suffix: string; width: number }
function expandNames(items: ListingName[]): string[] {
  return items.flatMap(item => typeof item === 'string' ? [item] :
    Array.from({ length: item.count }, (_, i) => item.prefix + String(i).padStart(item.width, '0') + item.suffix))
}

await test('shared Go/TS listing, README and paging vectors', () => {
  const vectors = JSON.parse(readFileSync(new URL('../../../../../internal/sharing/testdata/browse-listings.json', import.meta.url), 'utf8')) as {
    cases: Array<{ name: string; dir: string; files: ListingName[]; entries: ListingName[]; readme: string | null; pages: Array<{ start: number; count: number; next: number | null }> }>
  }
  for (const v of vectors.cases) {
    const files = expandNames(v.files).map((path, i) => ({ path, size: i + 1, type: 'text/plain' }))
    const entries = folderEntries(files, v.dir)!
    const expected = expandNames(v.entries)
    assert.deepEqual(entries.map(e => e.path), expected, v.name)
    for (const p of v.pages) {
      const got = folderPage(entries, p.start)!
      assert.deepEqual(got.entries.map(e => e.path), expected.slice(p.start, p.start + p.count), v.name)
      assert.equal(got.next, p.next, v.name)
      for (const entry of got.entries) assert.equal(entry.size, entry.dir ? 0 : files.find(f => f.path === entry.path)!.size)
    }
    assert.equal(readmeOf(files, v.dir)?.path ?? null, v.readme, v.name)
  }
})

await test('the local adapter answers the browse contracts from the snapshot, and nothing else', async () => {
  const snapshot = fakeSnapshot()
  const ended: FailureCode[] = []
  const local = localContent({ snapshot, files: FILES, href, onEnded: code => ended.push(code) })
  // The folder JSON decodes with the plaintext browser's own decoder.
  const tree = local.treePage(FILES, 'src/', 0)!
  assert.ok(tree.entries.every(e => e.browse.startsWith(BASE + '#/') && e.raw === ''))
  const response = await local.fetch(tree.entries[0]!.tree)
  assert.equal(response.status, 200)
  const page = decodeTreePage(await response.text())!
  assert.deepEqual(page.entries.map(e => e.name), ['util.go'])
  assert.equal(snapshot.listings, 1, 'a folder request authenticates the manifest again')
  for (const entry of [...tree.entries, ...page.entries]) {
    assert.doesNotMatch(entry.tree, /^\/__redrop\/browse\/[^?]/, 'no name in a folder URL\'s path')
  }

  const source = local.source('src/main.go')!
  assert.match(source.url, /^\/__redrop\/source\/\d+\?redrop-version=3$/, 'an opaque handle, never the name')
  const text = await local.fetch(source.url, { headers: { 'If-Match': source.etag } })
  assert.equal(text.headers.get('Content-Type'), 'text/plain; charset=utf-8')
  assert.equal(await text.text(), FILES[2]!.text)
  assert.equal((await local.fetch(source.url, { headers: { 'If-Match': `"${'f'.repeat(64)}"` } })).status, 412)
  snapshot.refuse = 'ended'
  assert.equal((await local.fetch(source.url)).status, 403)
  assert.equal((await local.fetch(tree.entries[0]!.tree)).status, 403)
  snapshot.refuse = 'gone'
  assert.equal((await local.fetch(source.url)).status, 404)
  assert.equal((await local.fetch(tree.entries[0]!.tree)).status, 404)
  assert.deepEqual(ended, ['ended', 'ended', 'gone', 'gone'])
  snapshot.refuse = 'integrity'
  assert.equal((await local.fetch(source.url)).status, 502)
  assert.deepEqual(ended, ['ended', 'ended', 'gone', 'gone'], 'an integrity failure is file-local')
  snapshot.refuse = 'ended'
  const cancelled = AbortSignal.abort()
  assert.equal((await local.fetch(source.url, { signal: cancelled })).status, 403)
  assert.equal((await local.fetch(tree.entries[0]!.tree, { signal: cancelled })).status, 403)
  assert.equal(ended.length, 4, 'an abandoned view does not close its replacement')
  for (const url of ['/index.html', '/__redrop/v/3/manifest', 'https://example.com/__redrop/source/1', '/__redrop/browse/src/?redrop-format=tree']) {
    await assert.rejects(local.fetch(url), TypeError, url)
  }
})

await test('rendered Markdown\'s local links become fragment routes or lose their link', () => {
  assert.deepEqual(routeOfBrowseUrl('/__redrop/browse/src/main.go?redrop-version=3&x=1#L2'), at('src/main.go', { anchor: '#L2' }))
  assert.deepEqual(routeOfBrowseUrl('/__redrop/browse/docs/?redrop-version=3'), at('docs/'))
  assert.equal(routeOfBrowseUrl('/src/main.go'), null)
  const page = testPage('<div><a href="/__redrop/browse/docs/caf%C3%A9%20notes.md?redrop-version=3">a</a><a href="/__redrop/browse/a%2Fb?redrop-version=3">b</a><a href="https://example.com/">c</a><a href="#notes">d</a></div>')
  try {
    const root = page.doc.querySelector('div')!
    localizeLinks(root, href)
    assert.deepEqual([...root.querySelectorAll('a')].map(a => a.getAttribute('href')), [BASE + '#/docs/caf%C3%A9%20notes.md', 'https://example.com/', '#notes'])
    assert.equal(root.querySelector('span')!.textContent, 'b', 'an unmappable link keeps its text')
  } finally {
    page.restore()
  }
})

// The controller on a page like e2e-browse.html.
function browserPage(opts: { rest?: string; listing?: Partial<SnapshotListing>; browseFiles?: boolean; refuse?: FailureCode; files?: typeof FILES; stacked?: boolean } = {}) {
  const page = testPage(`<main id="rd-e2e-browse"><footer class="rd-card-foot">Shared with redrop</footer></main>`, 'https://abc.usercontent.example' + BASE + (opts.rest ? '#' + opts.rest : ''))
  page.win.HTMLElement.prototype.scrollIntoView = () => {}
  const networked: string[] = []
  page.win.fetch = (async (url: string) => { networked.push(String(url)); throw new Error('network') }) as typeof fetch
  const files = opts.files ?? FILES
  if (opts.stacked !== undefined) {
    page.win.getComputedStyle = () => {
      const style = page.doc.createElement('div').style
      style.setProperty('--browse-stacked', opts.stacked ? '1' : '0')
      return style
    }
  }
  const snapshot = fakeSnapshot(files, opts.listing)
  snapshot.refuse = opts.refuse ?? null
  const replaced: string[] = []
  const failures: FailureCode[] = []
  const copied: string[] = []
  const timers = manualTimers()
  const main = page.doc.querySelector('main')!
  const browser = mountEncryptedBrowser({
    page: { main, title: 'Site', browseFiles: opts.browseFiles ?? false, pin: true, viewer: '/?redrop-e2e=1', highlighter: null, markdown: null },
    start: { snapshot, listing: { kind: 'bundle', title: 'Site', entry: '', files, ...opts.listing }, rest: opts.rest ?? '' },
    win: page.win, timers, storage: () => null,
    clipboard: { writeText: async text => { copied.push(text) } },
    replace: url => {
      replaced.push(url)
      page.dom.reconfigure({ url: new URL(url, page.win.location.href).href })
    },
    onFailure: code => failures.push(code),
  })
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 0)) }
  const click = (el: Element) => el.dispatchEvent(new page.win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
  const link = (text: string) => [...main.querySelectorAll('a')].find(a => a.textContent === text)!
  return { page, main, snapshot, replaced, failures, copied, networked, browser, settle, click, link }
}

await test('the controller lists, opens files and selects lines without touching the network', async () => {
  const p = browserPage()
  try {
    await p.settle()
    assert.deepEqual([...p.main.querySelectorAll('.rd-files tbody tr td:first-child a')].map(a => a.textContent), ['bin/', 'docs/', 'src/', 'README.md', 'empty.txt', 'index.html'])
    assert.equal(p.main.querySelector('.rd-readme pre')!.textContent, FILES[1]!.text, 'the README\'s source')
    assert.equal(p.snapshot.listings, 0, 'the first view uses the opening listing')

    p.click(p.link('src/'))
    await p.settle()
    assert.deepEqual(p.replaced, [BASE + '#/src/'])
    assert.equal(p.snapshot.listings, 1, 'every later view asks the server again')
    p.click(p.link('main.go'))
    await p.settle()
    assert.equal(p.replaced.at(-1), BASE + '#/src/main.go')
    assert.deepEqual([...p.main.querySelectorAll('.rd-line .rd-lc')].map(l => l.textContent), ['package main\n', '\n', 'func main() {}\n'])

    // A line number selects the line through the guard's writer, in the route.
    p.click(p.main.querySelector('a.rd-ln[data-n="2"]')!)
    assert.equal(p.replaced.at(-1), BASE + '#/src/main.go#L2')
    const copyLink = [...p.main.querySelectorAll('button')].find(b => b.textContent === 'Copy link')!
    p.click(copyLink)
    const pinned = [...p.main.querySelectorAll('button')].find(b => b.textContent === 'Copy link to this version')!
    p.click(pinned)
    await p.settle()
    assert.deepEqual(p.copied, [
      'https://abc.usercontent.example' + BASE + '#/src/main.go#L2',
      'https://abc.usercontent.example' + BASE + '&redrop-version=3#/src/main.go#L2',
    ], 'line links are fragment routes of this page, with no key')

    // Every link the page drew is this page's route, the viewer, or a line.
    for (const a of p.main.querySelectorAll('a[href]')) {
      assert.match(a.getAttribute('href')!, /^(\/__redrop\/browse\/\?redrop-e2e=1#\/|\/\?redrop-e2e=1#\/|#L\d)/, a.outerHTML)
    }
    for (const el of p.main.querySelectorAll('[data-tree-url]')) assert.match(el.getAttribute('data-tree-url')!, /^\/__redrop\/browse\/\?redrop-format=tree#\//)
    assert.deepEqual(p.networked, [], 'no network request')
  } finally {
    p.browser.close()
    p.page.restore()
  }
})

await test('binary, empty and missing files; an address the version lacks lists its root', async () => {
  const p = browserPage({ rest: '/bin/blob.bin' })
  try {
    await p.settle()
    assert.match(p.main.querySelector('.rd-doc')!.textContent!, /binary or not valid UTF-8/)
    p.click(p.link('Site'))
    await p.settle()
    p.click(p.link('empty.txt'))
    await p.settle()
    assert.match(p.main.querySelector('.rd-doc')!.textContent!, /This file is empty/)
  } finally {
    p.browser.close()
    p.page.restore()
  }
  const missing = browserPage({ rest: '/no/such.go' })
  try {
    await missing.settle()
    assert.equal(missing.replaced.at(-1), BASE + '#/')
    assert.match(missing.main.querySelector('.rd-status')!.textContent!, /no file or folder at that address/)
  } finally {
    missing.browser.close()
    missing.page.restore()
  }
})

await test('a site without its owner\'s permission is closed; with it, it is open', async () => {
  const closed = browserPage({ listing: { entry: 'index.html' } })
  try {
    await closed.settle()
    assert.match(closed.main.textContent!, /Browsing files is off/)
    assert.equal(closed.main.querySelector('.rd-files'), null)
    assert.deepEqual(closed.snapshot.reads, [], 'nothing of a closed site is read')
  } finally {
    closed.browser.close()
    closed.page.restore()
  }
  const open = browserPage({ listing: { entry: 'index.html' }, browseFiles: true })
  try {
    await open.settle()
    assert.ok(open.main.querySelector('.rd-files'))
  } finally {
    open.browser.close()
    open.page.restore()
  }
})

await test('revoked access and closing drop every view', async () => {
  const p = browserPage()
  try {
    await p.settle()
    p.snapshot.refuse = 'gone'
    p.click(p.link('src/'))
    await p.settle()
    assert.deepEqual(p.failures, ['gone'])
    assert.equal(p.main.querySelector('.rd-e2e-view'), null, 'nothing decrypted stays on the page')
  } finally {
    p.browser.close()
    p.page.restore()
  }
  const tampered = browserPage({ rest: '/src/main.go', refuse: 'integrity' })
  try {
    await tampered.settle()
    assert.match(tampered.main.querySelector('.rd-doc')!.textContent!, /failed its integrity check/)
    assert.equal(tampered.main.querySelector('.rd-line'), null, 'nothing of a tampered file is shown')
    assert.equal(tampered.main.ownerDocument.title, 'main.go')
    tampered.browser.close()
    assert.equal(tampered.main.querySelector('.rd-e2e-view'), null)
    assert.equal(tampered.main.ownerDocument.title, 'Site', 'the tab title names no file once closed')
    // A link the page drew does nothing once it is closed.
    assert.deepEqual(tampered.failures, [])
  } finally {
    tampered.page.restore()
  }
})

await test('both browsers read the stylesheet stacking flag, including after navigation', async () => {
  for (const stacked of [true, false]) {
    const p = browserPage({ stacked })
    try {
      await p.settle()
      assert.equal(p.main.querySelector('details')!.open, !stacked)
      p.click(p.link('src/'))
      await p.settle()
      assert.equal(p.main.querySelector('details')!.open, !stacked)
    } finally { p.browser.close(); p.page.restore() }
  }
})

await test('file and README first views share empty, binary, failed and ended states', async () => {
  for (const inline of [false, true]) {
    for (const scenario of [
      { text: '', message: /This file is empty/ },
      { text: '\0x', message: /binary or not valid UTF-8/ },
      { text: 'x', refuse: 'integrity' as const, message: /failed its integrity check/ },
      { text: 'x', refuse: 'ended' as const, closes: true },
      { text: 'x', refuse: 'gone' as const, closes: true },
    ]) {
      const p = browserPage({ files: [file('README.md', scenario.text)], rest: inline ? '' : '/README.md', refuse: scenario.refuse })
      try {
        await p.settle()
        if (scenario.closes) {
          assert.deepEqual(p.failures, [scenario.refuse])
          assert.equal(p.main.querySelector('.rd-e2e-view'), null)
        } else {
          const section = p.main.querySelector(inline ? '.rd-readme' : '.rd-doc')!
          assert.match(section.textContent!, scenario.message!)
          assert.equal(section.querySelector('pre'), null)
          assert.deepEqual(p.failures, [])
        }
      } finally { p.browser.close(); p.page.restore() }
    }
  }
})

await test('ended tree expansion and downloads close the page and clear its title and route', async () => {
  for (const step of ['tree', 'download'] as const) {
    for (const code of ['ended', 'gone'] as const) {
      const p = browserPage({ rest: '/src/main.go' })
      try {
        await p.settle()
        p.snapshot.refuse = code
        const action = step === 'tree' ? p.main.querySelector('.rd-tree-toggle')! : [...p.main.querySelectorAll('button')].find(b => b.textContent === 'Download')!
        p.click(action)
        await p.settle()
        assert.deepEqual(p.failures, [code], step)
        assert.equal(p.main.querySelector('.rd-e2e-view'), null, step)
        assert.equal(p.page.doc.title, 'Site', step)
        assert.equal(p.page.win.location.pathname + p.page.win.location.search + p.page.win.location.hash, BASE, step)
        assert.equal(p.replaced.at(-1), BASE, 'the guard writer clears the route')
      } finally { p.browser.close(); p.page.restore() }
    }
  }
})

await test('ended Show more lines closes the page and clears its route', async () => {
  const p = browserPage({ rest: '/big.txt', files: [file('big.txt', 'line\n'.repeat(PREVIEW_LIMITS.ssrLines + 1))] })
  try {
    await p.settle()
    p.snapshot.refuse = 'ended'
    p.click([...p.main.querySelectorAll('button')].find(b => b.textContent === 'Show more lines')!)
    await p.settle()
    assert.deepEqual(p.failures, ['ended'])
    assert.equal(p.main.querySelector('.rd-e2e-view'), null)
    assert.equal(p.page.doc.title, 'Site')
    assert.equal(p.page.win.location.hash, '')
    assert.equal(p.replaced.at(-1), BASE)
  } finally { p.browser.close(); p.page.restore() }
})

await test('downloads abort with their view and never save after closing or navigating', async () => {
  for (const leave of ['close', 'navigate'] as const) {
    const p = browserPage({ rest: '/src/main.go', files: FILES.filter(f => f.path !== 'README.md') })
    const originalURL = URL.createObjectURL
    let saved = 0
    URL.createObjectURL = () => { saved++; return 'blob:https://abc.usercontent.example/test' }
    p.page.win.HTMLAnchorElement.prototype.click = () => {}
    let release: (body: ReadableStream<Uint8Array>) => void = () => {}
    let signal: AbortSignal | undefined
    try {
      await p.settle()
      p.snapshot.read = async (_path, incoming) => {
        signal = incoming
        return new Promise(resolve => { release = resolve })
      }
      p.click([...p.main.querySelectorAll('button')].find(b => b.textContent === 'Download')!)
      assert.ok(signal, 'the download passes its scope signal')
      assert.equal(signal.aborted, false)
      if (leave === 'close') p.browser.close()
      else { p.click(p.link('Site')); await p.settle() }
      assert.equal(signal.aborted, true, 'leaving the view aborts the download')
      // A snapshot ignoring cancellation must still not save a late result.
      release(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1])); c.close() } }))
      await p.settle()
      assert.equal(saved, 0)
      assert.deepEqual(p.failures, [])
      if (leave === 'close') {
        assert.equal(p.page.win.location.hash, '')
        assert.equal(p.replaced.at(-1), BASE)
      }
    } finally {
      release(new ReadableStream({ start(c) { c.close() } }))
      URL.createObjectURL = originalURL
      p.browser.close()
      p.page.restore()
    }
  }
})

await test('a same-document link the page cannot route does nothing', async () => {
  const p = browserPage()
  try {
    await p.settle()
    const stray = p.page.doc.createElement('a')
    stray.href = BASE + '#/a/../b'
    p.main.querySelector('.rd-doc')!.append(stray)
    const event = new p.page.win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    stray.dispatchEvent(event)
    assert.equal(event.defaultPrevented, true, 'never a navigation the guard would refuse')
    assert.deepEqual(p.replaced, [])
  } finally {
    p.browser.close()
    p.page.restore()
  }
})
