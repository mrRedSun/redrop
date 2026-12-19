import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatLineAnchor, formatLinePermalink, parseLineAnchor } from './anchors'

await test('single lines and inclusive ranges parse, and reversed ranges are normalized', () => {
  assert.deepEqual(parseLineAnchor('#L10', 20), { ok: true, range: { start: 10, end: 10 } })
  assert.deepEqual(parseLineAnchor('#L10-L20', 20), { ok: true, range: { start: 10, end: 20 } })
  assert.deepEqual(parseLineAnchor('#L20-L10', 20), { ok: true, range: { start: 10, end: 20 } })
  assert.deepEqual(parseLineAnchor('#L1-L2000', 2000), { ok: true, range: { start: 1, end: 2000 } })
})

await test('malformed anchors are rejected with a reason', () => {
  for (const fragment of ['', '#', 'L1', '#l1', '#L', '#L0', '#L01', '#L-1', '#L+1', '#L1.5', '#L1e3', '#L1-L', '#L1-2', '#L1-L0', '#L1-L2-L3', '#L1 ', '#L1\n', '#L１', '#L1%30']) {
    assert.deepEqual(parseLineAnchor(fragment, 2000), { ok: false, reason: 'invalid-format' }, JSON.stringify(fragment))
  }
})

await test('anchors beyond safe integers, the file or the selection cap are rejected', () => {
  assert.deepEqual(parseLineAnchor('#L9007199254740992', Number.MAX_SAFE_INTEGER), { ok: false, reason: 'unsafe-integer' })
  assert.deepEqual(parseLineAnchor(`#L1-L${'9'.repeat(400)}`, 20), { ok: false, reason: 'unsafe-integer' })
  assert.deepEqual(parseLineAnchor('#L21', 20), { ok: false, reason: 'out-of-bounds' })
  assert.deepEqual(parseLineAnchor('#L5-L21', 20), { ok: false, reason: 'out-of-bounds' })
  assert.deepEqual(parseLineAnchor('#L1', 0), { ok: false, reason: 'out-of-bounds' })
  assert.deepEqual(parseLineAnchor('#L1-L2001', 5000), { ok: false, reason: 'range-too-large' })
  assert.deepEqual(parseLineAnchor('#L2001-L1', 5000), { ok: false, reason: 'range-too-large' })
  for (const lineCount of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(parseLineAnchor('#L1', lineCount), { ok: false, reason: 'invalid-line-count' })
  }
})

await test('anchors format canonically and refuse selections the parser would reject', () => {
  assert.equal(formatLineAnchor({ start: 7, end: 7 }), '#L7')
  assert.equal(formatLineAnchor({ start: 20, end: 10 }), '#L10-L20')
  assert.equal(formatLineAnchor({ start: 1, end: 2000 }), '#L1-L2000')
  for (const range of [{ start: 0, end: 10 }, { start: -1, end: 1 }, { start: 1.5, end: 3 }, { start: 1, end: 2001 }, { start: 1, end: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.throws(() => formatLineAnchor(range), RangeError)
  }
  for (const [start, end] of [[3, 3], [3, 9], [9, 3]] as const) {
    const formatted = formatLineAnchor({ start, end })
    assert.deepEqual(parseLineAnchor(formatted, 100), { ok: true, range: { start: Math.min(start, end), end: Math.max(start, end) } })
  }
})

await test('permalinks keep the view and its version and replace only the fragment', () => {
  const range = { start: 10, end: 12 }
  assert.equal(formatLinePermalink('/__redrop/browse/a.go?redrop-version=2#old', range), '/__redrop/browse/a.go?redrop-version=2#L10-L12')
  assert.equal(formatLinePermalink('/__redrop/browse/a%20b.go', range), '/__redrop/browse/a%20b.go#L10-L12')
})

await test('permalinks refuse anything that is not an origin-relative view', () => {
  const range = { start: 1, end: 1 }
  for (const view of ['', 'a.go', 'https://elsewhere.example/', '//elsewhere.example', '/\\elsewhere.example', '/x\n', '/x y', '/x\u0000', 'javascript:alert(1)']) {
    assert.throws(() => formatLinePermalink(view, range), TypeError, JSON.stringify(view))
  }
})
