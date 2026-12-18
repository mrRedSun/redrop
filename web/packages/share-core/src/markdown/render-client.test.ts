import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answeringWorker, manualTimers } from '../code/test-support'
import { parseMarkdown } from './parser'
import { decodeMarkdownRequest, decodeMarkdownResponse, markdownHtmlBudget, MAX_MARKDOWN_HTML } from './protocol'
import { renderMarkdown } from './render-client'
import { amplifyingSource, testWindow } from './test-support'

const context = { path: 'docs/README.md', version: 4, files: new Set(['docs/a.png']), namespace: 'doc' }

// A worker that runs the real parser, as markdown-worker.ts does.
const parsing = () => answeringWorker(request => {
  const parsed = parseMarkdown(String(request.source))
  return [{ type: 'ready', id: request.id }, parsed.ok ? { type: 'result', id: request.id, html: parsed.html } : { type: 'error', id: request.id, reason: parsed.reason }]
})

await test('the worker protocol is decoded strictly', () => {
  assert.deepEqual(decodeMarkdownRequest({ type: 'markdown', id: 1, source: '# a', extra: true }), { ok: true, value: { type: 'markdown', id: 1, source: '# a' } })
  assert.equal(decodeMarkdownRequest({ type: 'markdown', id: -1, source: '' }).ok, false)
  assert.deepEqual(decodeMarkdownRequest({ type: 'markdown', id: 1, source: 'x'.repeat(512 * 1024 + 1) }), { ok: false, reason: 'source-too-large' })
  const request = { type: 'markdown', id: 2, source: '' } as const
  assert.equal(decodeMarkdownResponse({ type: 'result', id: 3, html: '' }, request).ok, false, 'a stale job id')
  assert.equal(decodeMarkdownResponse({ type: 'error', id: 2, reason: 'other' }, request).ok, false)
  assert.equal(decodeMarkdownResponse({ type: 'result', id: 2, html: 1 }, request).ok, false)
})

await test('a reply is bounded by its own request: 8 HTML characters per source character plus 64 KiB', () => {
  const request = { type: 'markdown', id: 5, source: 'x'.repeat(1000) } as const
  assert.equal(markdownHtmlBudget(1000), 8 * 1000 + 64 * 1024)
  assert.equal(MAX_MARKDOWN_HTML, 8 * 512 * 1024 + 64 * 1024, 'the absolute bound is the budget of the largest source')
  assert(decodeMarkdownResponse({ type: 'result', id: 5, html: 'h'.repeat(markdownHtmlBudget(1000)) }, request).ok)
  assert.deepEqual(decodeMarkdownResponse({ type: 'result', id: 5, html: 'h'.repeat(markdownHtmlBudget(1000) + 1) }, request), { ok: false, reason: 'output-too-large' })
  assert.deepEqual(decodeMarkdownResponse({ type: 'error', id: 5, reason: 'output-too-large' }, request), { ok: true, value: { type: 'error', id: 5, reason: 'output-too-large' } })
})

await test('amplified output keeps the escaped source, from the worker or from a worker that ignores the bound', async () => {
  const source = amplifyingSource()
  const { create } = parsing()
  assert.deepEqual(await renderMarkdown(source, { create, timers: manualTimers(), window: testWindow, context }), { ok: false, reason: 'output-too-large' })
  // A worker that sends the oversized HTML anyway never reaches the sanitizer.
  const rogue = answeringWorker(request => [{ type: 'ready', id: request.id }, { type: 'result', id: request.id, html: '<a href="x">a</a>'.repeat(1_000_000) }])
  assert.deepEqual(await renderMarkdown(source, { create: rogue.create, timers: manualTimers(), window: testWindow, context }), { ok: false, reason: 'invalid-reply' })
})

await test('rendering parses in the worker and sanitizes at insertion', async () => {
  const { create, workers } = parsing()
  const source = '# Title\n\n[next](next.md) ![a](a.png) ![t](https://tracker.example/p.png)\n\n<script>alert(1)</script>\n'
  const outcome = await renderMarkdown(source, { create, timers: manualTimers(), window: testWindow, context })
  assert.ok(outcome.ok)
  const fragment = outcome.fragment
  assert.equal(fragment.querySelector('script'), null)
  assert.equal(fragment.querySelector('h1')!.id, 'rd-md-doc-title')
  assert.equal(fragment.querySelector('a')!.getAttribute('href'), '/__redrop/browse/docs/next.md?redrop-version=4')
  assert.deepEqual([...fragment.querySelectorAll('img')].map(img => img.getAttribute('src')), ['/docs/a.png?redrop-version=4'])
  assert.ok(fragment.textContent!.includes('<script>alert(1)</script>'), 'raw HTML stays visible text')
  assert.equal(workers[0]!.terminated, 1)
})

await test('timeouts, oversized sources and bad replies keep the source', async () => {
  assert.deepEqual(await renderMarkdown('x'.repeat(512 * 1024 + 1), { create: () => { throw new Error('unused') }, timers: manualTimers(), window: testWindow, context }), { ok: false, reason: 'source-too-large' })
  const timers = manualTimers()
  const stuck = answeringWorker(request => [{ type: 'ready', id: request.id }])
  const pending = renderMarkdown('# slow', { create: stuck.create, timers, window: testWindow, context })
  await new Promise(resolve => setTimeout(resolve, 0))
  timers.advance(500)
  assert.deepEqual(await pending, { ok: false, reason: 'deadline' })
  assert.equal(stuck.workers[0]!.terminated, 1)
  const wrong = answeringWorker(() => [{ type: 'result', id: 999, html: '<p>x</p>' }])
  assert.deepEqual(await renderMarkdown('# x', { create: wrong.create, timers: manualTimers(), window: testWindow, context }), { ok: false, reason: 'invalid-reply' })
})
