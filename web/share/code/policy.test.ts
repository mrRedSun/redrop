import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PREVIEW_LIMITS, utf8Bytes } from './policy'

await test('preview thresholds are pinned and independent of upload limits', () => {
  assert.deepEqual(PREVIEW_LIMITS, {
    ssrBytes: 128 * 1024,
    ssrLines: 2_000,
    enhancedBytes: 8 * 1024 * 1024,
    enhancedLines: 20_000,
    appendLines: 2_000,
    selectedLines: 2_000,
    highlightBytes: 256 * 1024,
    highlightLineBytes: 16 * 1024,
    highlightSpans: 100_000,
    highlightDeadlineMs: 200,
    markdownBytes: 512 * 1024,
    markdownNodes: 50_000,
    markdownHtmlPerSource: 8,
    markdownHtmlSlack: 64 * 1024,
    markdownDeadlineMs: 500,
    markdownImages: 1_000,
    workerStartMs: 5_000,
    sourceFetchMs: 30_000,
    directoryEntries: 200,
    directoryRequests: 2,
  })
  assert(Object.isFrozen(PREVIEW_LIMITS))
})

await test('utf8Bytes counts encoded bytes, not UTF-16 units', () => {
  assert.equal(utf8Bytes(''), 0)
  assert.equal(utf8Bytes('aé😀'), 7)
})
