import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadReviewText } from './decode.ts'
import { anchorKey, findFile, lineKey, quoteLines, resolveExcerpt, resolveNote, toRanges } from './anchors.ts'
import { filesOutsideStops, stopById } from './model.ts'
import { tinyDiffText, tinyGuideText } from '../testdata/fixtures.ts'

function tinyReview() {
  const result = loadReviewText(tinyGuideText, tinyDiffText)
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems))
  return result.review
}

await test('excerpts resolve to their lines, report missing ones, and degrade for unknown files', () => {
  const { diff } = tinyReview()
  const exact = resolveExcerpt(diff, { path: 'greet.go', side: 'new', start: 4, end: 7 })
  assert.equal(exact.status, 'ok')
  assert.deepEqual(exact.chunks[0]!.map(line => line.newLine), [4, 5, 6, 7])
  const partial = resolveExcerpt(diff, { path: 'greet.go', side: 'new', start: 6, end: 12 })
  assert.equal(partial.status, 'partial')
  assert.deepEqual(partial.missing, [{ start: 10, end: 12 }])
  const missing = resolveExcerpt(diff, { path: 'missing.go', side: 'new', start: 1, end: 2 })
  assert.deepEqual([missing.status, missing.file], ['missing-file', null])
  assert.equal(resolveExcerpt(diff, { path: 'logo.png', side: 'new', start: 1, end: 1 }).status, 'binary')
})

await test('an excerpt keeps removed lines that sit between its lines', () => {
  const { diff } = tinyReview()
  const resolved = resolveExcerpt(diff, { path: 'greet.go', side: 'new', start: 2, end: 4 })
  assert.equal(resolved.status, 'ok')
  assert.deepEqual(resolved.chunks[0]!.map(line => [line.kind, line.oldLine, line.newLine]), [
    ['context', 2, 2], ['del', 3, null], ['del', 4, null], ['add', null, 3], ['add', null, 4],
  ])
  assert.equal(resolveExcerpt(diff, { path: 'greet.go', side: 'new', start: 50, end: 60 }).status, 'missing-lines')
})

await test('files are named by their canonical key on both sides, old lines of a rename included', () => {
  const { diff } = tinyReview()
  assert.equal(findFile(diff, 'new name.txt')?.oldPath, 'old name.txt')
  assert.equal(findFile(diff, 'old name.txt'), null, 'a rename is found by its new path only')
  assert.equal(findFile(diff, 'legacy.go')?.status, 'deleted')
  const old = resolveExcerpt(diff, { path: 'new name.txt', side: 'old', start: 1, end: 2 })
  assert.deepEqual(old.chunks[0]!.map(line => line.oldLine), [1, 2])
})

await test('notes resolve on either side and report lines the diff does not show', () => {
  const [first] = tinyReview().stops
  const [added, removed] = first!.notes
  assert.deepEqual([added!.status, added!.line?.kind, added!.line?.newLine], ['ok', 'add', 5])
  assert.deepEqual([removed!.status, removed!.line?.kind, removed!.line?.oldLine], ['ok', 'del', 2])
  const { diff } = tinyReview()
  assert.equal(resolveNote(diff, { path: 'greet.go', side: 'new', line: 40, title: 'x', body: '' }).status, 'missing-line')
})

await test('the model indexes notes by line', () => {
  const review = tinyReview()
  const file = findFile(review.diff, 'greet.go')!
  const placed = review.notesByLine.get(anchorKey('greet.go', 'new', 5))
  assert.deepEqual(placed?.map(entry => entry.note.note.title), ['Empty check'])
  const removedLine = file.hunks[0]!.lines.find(line => line.oldLine === 3 && line.kind === 'del')!
  assert.equal(lineKey(file, removedLine), anchorKey('greet.go', 'old', 3))
  assert.deepEqual(review.attention, [{ kind: 'product', count: 1 }])
  assert.equal(stopById(review, 'docs')?.index, 1)
  assert.equal(stopById(review, 'nope'), null)
  assert.deepEqual(filesOutsideStops(review), [])
})

await test('quotes are real lines of one side, bounded on a character boundary', () => {
  const { diff } = tinyReview()
  const greet = findFile(diff, 'greet.go')!
  assert.deepEqual(quoteLines(greet, 'new', 5, 7), { text: '\tif name == "" {\n\t\tname = "world"\n\t}', truncated: false })
  assert.equal(quoteLines(greet, 'new', 9, 10), null)
  const long = { ...greet, hunks: [{ ...greet.hunks[0]!, lines: [{ kind: 'add' as const, text: 'a' + 'é'.repeat(4096), oldLine: null, newLine: 1, noNewline: false }] }] }
  const quote = quoteLines(long, 'new', 1, 1)!
  assert.ok(quote.truncated && new TextEncoder().encode(quote.text).byteLength <= 4096 && !quote.text.includes('�'))
})

await test('numbers collapse into inclusive ranges', () => {
  assert.deepEqual(toRanges([1, 2, 3, 7, 9, 10]), [{ start: 1, end: 3 }, { start: 7, end: 7 }, { start: 9, end: 10 }])
  assert.deepEqual(toRanges([]), [])
})
