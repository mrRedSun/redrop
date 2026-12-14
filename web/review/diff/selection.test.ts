import assert from 'node:assert/strict'
import { test } from 'node:test'
import { endsAt, isSelected, selectLine } from './selection.ts'

const pick = (line: number, side: 'old' | 'new' = 'new', path = 'a.go') => ({ path, side, line })

await test('a click picks one line and a shift-click extends from the first pick', () => {
  const one = selectLine(null, pick(10), false)
  assert.deepEqual(one, { path: 'a.go', side: 'new', anchor: 10, start: 10, end: 10 })
  const down = selectLine(one, pick(14), true)
  assert.deepEqual([down.start, down.end], [10, 14])
  const up = selectLine(down, pick(7), true)
  assert.deepEqual([up.anchor, up.start, up.end], [10, 7, 10])
  assert.ok(isSelected(up, 'a.go', 'new', 8))
  assert.ok(!isSelected(up, 'a.go', 'old', 8))
  assert.ok(endsAt(up, 'a.go', 'new', 10))
})

await test('a shift-click on another file or side, or too far away, starts over', () => {
  const one = selectLine(null, pick(10), false)
  assert.deepEqual(selectLine(one, pick(12, 'old'), true), { path: 'a.go', side: 'old', anchor: 12, start: 12, end: 12 })
  assert.equal(selectLine(one, pick(12, 'new', 'b.go'), true).path, 'b.go')
  assert.deepEqual([selectLine(one, pick(500), true).start, selectLine(one, pick(500), true).end], [500, 500])
  assert.equal(selectLine(one, pick(12), false).start, 12)
  assert.ok(!isSelected(null, 'a.go', 'new', 10))
})
