import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { copyLineRange, splitSourceLines } from './lines'
import { displayLineCount } from './source-view'

await test('lines split on LF, CRLF and CR, with CRLF as one break', () => {
  const cases: readonly (readonly [string, readonly string[]])[] = [
    ['', ['']],
    ['abc', ['abc']],
    ['a\r\nb\nc\rd', ['a', 'b', 'c', 'd']],
    ['a\r\n', ['a', '']],
    ['\n\n', ['', '', '']],
    ['\r\r\n\n', ['', '', '', '']],
    ['😀\r\né\n終', ['😀', 'é', '終']],
  ]
  for (const [source, expected] of cases) {
    const document = splitSourceLines(source)
    assert.deepEqual(document.lines.map(line => line.text), expected, JSON.stringify(source))
    assert.deepEqual(document.lines.map(line => line.number), expected.map((_, index) => index + 1))
    for (const line of document.lines) assert.equal(source.slice(line.start, line.end), line.text)
  }
})

await test('the original buffer is kept for copying and line copies never include numbers', () => {
  const source = 'one\r\ntwo\nthree\r\n'
  const document = splitSourceLines(source)
  assert.equal(document.source, source)
  assert.equal(copyLineRange(document, 2), 'two')
  // Internal separators keep their original form; the break after the last line is not included.
  assert.equal(copyLineRange(document, 1, 3), 'one\r\ntwo\nthree')
  assert.equal(copyLineRange(document, 1, document.lines.length), source)
  assert.equal(copyLineRange(document, 4), '')
})

await test('copying outside the loaded lines fails instead of returning another range', () => {
  const document = splitSourceLines('a\nb')
  for (const [first, last] of [[0, 1], [2, 1], [1, 3], [3, 3], [1.5, 2], [Number.NaN, 1], [1, Number.POSITIVE_INFINITY]] as const) {
    assert.throws(() => copyLineRange(document, first, last), RangeError, `${first}-${last}`)
  }
})

await test('display line counts match the shared vectors the Go preview uses', () => {
  const vectors = JSON.parse(readFileSync(new URL('./testdata/line-counts.json', import.meta.url), 'utf8')) as { cases: { name: string; source: string; lines: number }[] }
  assert.ok(vectors.cases.length >= 10)
  for (const { name, source, lines } of vectors.cases) assert.equal(displayLineCount(splitSourceLines(source)), lines, name)
})
