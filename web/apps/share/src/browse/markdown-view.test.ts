// The Markdown view's lifecycle and messages, with the real render client
// and a scripted worker. The source block stays on every failure.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answeringWorker, manualTimers } from '@redrop/render-workers/code/test-support'
import { parseMarkdown } from '@redrop/render-workers/markdown/parser'
import { sourceMessage } from '@redrop/render-workers/code/source-stream'
import { testPage } from '@redrop/render-workers/test-dom'
import { MARKDOWN_MESSAGES, mountMarkdownView, type MarkdownViewOptions } from './markdown-view.ts'

const ETAG = `"${'a'.repeat(64)}"`
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)) }

const parsing = () => answeringWorker(request => {
  const parsed = parseMarkdown(String(request.source))
  return [{ type: 'ready', id: request.id }, parsed.ok ? { type: 'result', id: request.id, html: parsed.html } : { type: 'error', id: request.id, reason: parsed.reason }]
})

function setup(overrides: Partial<MarkdownViewOptions> & { complete?: boolean; size?: number } = {}) {
  const page = testPage('<section><div data-markdown hidden></div><pre data-text># Title</pre></section>')
  const slot = page.doc.querySelector<HTMLElement>('[data-markdown]')!
  const pre = page.doc.querySelector<HTMLElement>('pre')!
  const said: string[] = []
  const options: MarkdownViewOptions = {
    text: { section: page.doc.querySelector('section')!, name: 'README.md', source: '/__redrop/source/README.md?redrop-version=1', etag: ETAG, size: overrides.size ?? 7, complete: overrides.complete ?? true },
    slot: { slot, images: new Set() },
    inline: () => pre.textContent,
    replaces: [pre],
    version: 1,
    namespace: 'readme',
    worker: parsing().create,
    win: page.win,
    timers: manualTimers(),
    fetch: () => Promise.reject(new TypeError('offline')),
    say: message => { said.push(message) },
    ...overrides,
  }
  return { page, slot, pre, said, options }
}

await test('a complete source renders and replaces the source block', async () => {
  const t = setup()
  try {
    mountMarkdownView(t.options)
    await flush()
    assert.equal(t.slot.hidden, false)
    assert.equal(t.slot.querySelector('h1')?.textContent, 'Title')
    assert.equal(t.pre.hidden, true)
    assert.deepEqual(t.said, [])
    assert.equal(mountMarkdownView(t.options)(), undefined, 'a rendered slot is not rendered again')
  } finally { t.page.restore() }
})

await test('encrypted local links are mapped before the rendering enters the document', async () => {
  let mapped = false
  const t = setup({
    inline: () => '[source](src/main.go)',
    beforeShow: fragment => {
      assert.equal(t.slot.hidden, true)
      assert.equal(t.slot.childNodes.length, 0)
      assert.equal(t.pre.hidden, false)
      const link = fragment.querySelector('a')!
      assert.equal(link.getAttribute('href'), '/__redrop/browse/src/main.go?redrop-version=1')
      link.setAttribute('href', '/__redrop/browse/?redrop-e2e=1#/src/main.go')
      mapped = true
    },
  })
  try {
    mountMarkdownView(t.options)
    await flush()
    assert.equal(mapped, true)
    assert.equal(t.slot.querySelector('a')?.getAttribute('href'), '/__redrop/browse/?redrop-e2e=1#/src/main.go')
    assert.equal(t.slot.hidden, false)
    assert.equal(t.pre.hidden, true)
  } finally { t.page.restore() }
})

await test('each failure keeps the source with its own message', async () => {
  const tooLarge = setup({ complete: false, size: 512 * 1024 + 1 })
  const offline = setup({ complete: false })
  const crashed = setup({ worker: () => { throw new Error('refused') } })
  try {
    for (const t of [tooLarge, offline, crashed]) mountMarkdownView(t.options)
    await flush()
    assert.deepEqual(tooLarge.said, [MARKDOWN_MESSAGES.tooLarge])
    assert.deepEqual(offline.said, [sourceMessage({ kind: 'offline' })], 'an unreachable source is not "too large"')
    assert.deepEqual(crashed.said, [MARKDOWN_MESSAGES.unavailable])
    for (const t of [tooLarge, offline, crashed]) assert.equal(t.pre.hidden, false)
  } finally {
    for (const t of [tooLarge, offline, crashed]) t.page.restore()
  }
})

await test('disposing cancels a rendering in progress without a message', async () => {
  let release: (response: Response) => void = () => {}
  const t = setup({ complete: false, fetch: () => new Promise(resolve => { release = resolve }) })
  try {
    const dispose = mountMarkdownView(t.options)
    dispose()
    release(new Response('# Title', { status: 200, headers: { ETag: ETAG, 'Content-Type': 'text/plain; charset=utf-8' } }))
    await flush()
    assert.deepEqual(t.said, [])
    assert.equal(t.slot.hidden, true)
    assert.equal(t.pre.hidden, false)
  } finally { t.page.restore() }
})
