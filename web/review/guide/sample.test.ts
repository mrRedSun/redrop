// The demo's sample guide is held to the same rules as any guide, and to a
// stricter one: every excerpt, note and file lands in the change.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { loadReview } from './decode.ts'

const read = (name: string) => readFileSync(new URL(`../demo/public/${name}`, import.meta.url), 'utf8')

await test('the sample guide decodes against its diff with every anchor resolved', () => {
  const result = loadReview(read('guide.json'), read('change.diff'))
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems, null, 2))
  const { review } = result
  const unresolved = review.stops.flatMap(stop => [
    ...stop.excerpts.filter(excerpt => excerpt.status !== 'ok').map(excerpt => `${stop.stop.id}: excerpt ${excerpt.excerpt.path}:${excerpt.excerpt.start}-${excerpt.excerpt.end} ${excerpt.status}`),
    ...stop.notes.filter(note => note.status !== 'ok').map(note => `${stop.stop.id}: note ${note.note.path}:${note.note.line} ${note.status}`),
    ...stop.files.filter(file => !file.file).map(file => `${stop.stop.id}: file ${file.entry.path}`),
  ])
  assert.deepEqual(unresolved, [])
  assert.equal(review.diff.files.length, 43)
  assert.deepEqual([review.diff.additions, review.diff.deletions], [1418, 144])
  assert.ok(review.stops.length >= 5 && review.stops.length <= 9)
  assert.deepEqual(new Set(review.attention.map(entry => entry.kind)), new Set(['tradeoff', 'contract', 'product', 'risk', 'accessibility']))
})
