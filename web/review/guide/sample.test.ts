// The demo's sample guide is a real guide for PR #68, written for the exact
// diff of 31ab7be..213b02c: it loads with every anchor, as Go's
// TestSampleGuide checks too.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { loadReview } from './decode.ts'

const read = (name: string) => new Uint8Array(readFileSync(new URL(`../demo/public/${name}`, import.meta.url)))

await test('the sample guide loads against its exact diff with every anchor resolved', () => {
  const result = loadReview(read('guide.json'), read('change.diff'))
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems, null, 2))
  const { review } = result
  assert.equal(review.unresolved, 0)
  assert.equal(review.diff.files.length, 43)
  assert.deepEqual([review.diff.additions, review.diff.deletions], [1418, 144])
  assert.equal(review.stops.length, 9)
  assert.equal(review.guide.base.sha, '31ab7be4467c617b17a99ec22f609df82c00c651')
  assert.equal(review.guide.head.sha, '213b02c90dcfc2a96b1b8b5b78b898e03dd6d166')
  assert.deepEqual(new Set(review.attention.map(entry => entry.kind)), new Set(['tradeoff', 'contract', 'product', 'risk', 'accessibility']))
})
