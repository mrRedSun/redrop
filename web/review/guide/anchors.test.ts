import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadReview } from './decode.ts'
import { anchorKey, findFile, lineKey, resolveExcerpt, toRanges } from './anchors.ts'
import { filesOutsideStops, stopById } from './model.ts'
import { tinyDiffText, tinyGuideText } from '../testdata/fixtures.ts'

function tinyReview() {
  const result = loadReview(tinyGuideText, tinyDiffText)
  assert.ok(result.ok)
  return result.review
}

await test('excerpts resolve to their lines, report missing ones, and degrade for unknown files', () => {
  const [first] = tinyReview().stops
  const [exact, partial, missing] = first!.excerpts
  assert.equal(exact!.status, 'ok')
  assert.deepEqual(exact!.chunks[0]!.map(line => line.newLine), [4, 5, 6, 7])
  assert.equal(partial!.status, 'partial')
  assert.deepEqual(partial!.missing, [{ start: 10, end: 12 }])
  assert.deepEqual(partial!.chunks[0]!.map(line => line.newLine), [6, 7, 8, 9])
  assert.equal(missing!.status, 'missing-file')
  assert.equal(missing!.file, null)
})

await test('an excerpt keeps removed lines that sit between its lines', () => {
  const review = tinyReview()
  const resolved = resolveExcerpt(review.diff, { path: 'greet.go', side: 'new', start: 2, end: 4 })
  assert.equal(resolved.status, 'ok')
  assert.deepEqual(resolved.chunks[0]!.map(line => [line.kind, line.oldLine, line.newLine]), [
    ['context', 2, 2], ['del', 3, null], ['del', 4, null], ['add', null, 3], ['add', null, 4],
  ])
  const old = resolveExcerpt(review.diff, { path: 'greet.go', side: 'old', start: 6, end: 7 })
  assert.deepEqual(old.chunks[0]!.map(line => line.oldLine), [6, 7])
  assert.equal(resolveExcerpt(review.diff, { path: 'greet.go', side: 'new', start: 50, end: 60 }).status, 'missing-lines')
})

await test('notes resolve on either side and report lines the diff does not show', () => {
  const [first] = tinyReview().stops
  const [added, removed, nowhere] = first!.notes
  assert.deepEqual([added!.status, added!.line?.kind, added!.line?.newLine], ['ok', 'add', 5])
  assert.deepEqual([removed!.status, removed!.line?.kind, removed!.line?.oldLine], ['ok', 'del', 7])
  assert.equal(nowhere!.status, 'missing-line')
})

await test('the model indexes notes by line and counts unresolved anchors', () => {
  const review = tinyReview()
  const file = findFile(review.diff, 'greet.go')!
  const placed = review.notesByLine.get(anchorKey('greet.go', 'new', 5))
  assert.deepEqual(placed?.map(entry => entry.note.note.title), ['Empty check'])
  const removedLine = file.hunks[0]!.lines.find(line => line.oldLine === 7 && line.kind === 'del')!
  assert.equal(lineKey(file, removedLine), anchorKey('greet.go', 'old', 7))
  assert.equal(review.stops[0]!.unresolved, 4)
  assert.equal(review.unresolved, 4)
  assert.deepEqual(review.attention, [{ kind: 'product', count: 1 }])
  assert.equal(stopById(review, 'readme')?.index, 1)
  assert.equal(stopById(review, 'nope'), null)
  assert.deepEqual(filesOutsideStops(review), [])
})

await test('files are found by the path of the side asked for', () => {
  const review = tinyReview()
  assert.equal(findFile(review.diff, 'README.md', 'new')?.status, 'added')
  assert.equal(findFile(review.diff, 'nope.md'), null)
})

await test('numbers collapse into inclusive ranges', () => {
  assert.deepEqual(toRanges([1, 2, 3, 7, 9, 10]), [{ start: 1, end: 3 }, { start: 7, end: 7 }, { start: 9, end: 10 }])
  assert.deepEqual(toRanges([]), [])
})
