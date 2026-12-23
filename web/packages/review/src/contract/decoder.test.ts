import assert from 'node:assert/strict'
import { test } from 'node:test'
import { array, decode, int, literal, map, nullOr, optional, refine, string, struct, tagged } from './decoder.ts'

const Item = refine(struct({ kind: literal('a', 'b'), n: int(1, 3), note: optional(string), at: nullOr(string) }), item =>
  item.kind === 'b' && item.note === undefined ? [{ path: ['note'], message: 'Expected a note on b' }] : undefined)

await test('a decoded object holds only the members it declares, in a new object', () => {
  const input = { kind: 'a', n: 2, at: null }
  const result = decode(Item, input)
  assert.ok(result.ok)
  assert.deepEqual(result.value, { kind: 'a', n: 2, at: null })
  assert.notEqual(result.value, input)
  assert.ok(!('note' in result.value))
})

await test('every problem is reported with its path; object rules wait for valid members', () => {
  const result = decode(array(Item), [{ kind: 'c', n: 4, at: 1, extra: true }, { kind: 'b', n: 1, at: null }])
  assert.ok(!result.ok)
  assert.deepEqual(result.error.map(issue => issue.path), [[0, 'kind'], [0, 'n'], [0, 'at'], [0, 'extra'], [1, 'note']])
  const missing = decode(Item, { kind: 'a' })
  assert.ok(!missing.ok)
  assert.deepEqual(missing.error.map(issue => [issue.path.join('.'), issue.message]), [['n', 'Missing member'], ['at', 'Missing member']])
})

await test('wrong types, bounds and unknown tags are refused', () => {
  for (const [decoder, input] of [
    [string, 1], [int(0), 1.5], [int(0), Number.MAX_SAFE_INTEGER + 1], [array(string, { max: 1 }), ['a', 'b']],
    [array(string, { min: 1 }), []], [struct({}), []], [struct({}), null], [Item, { kind: 'b', n: 1, at: null }],
    [tagged('type', { x: struct({ type: literal('x') }) }), { type: 'y' }], [tagged('type', { x: struct({ type: literal('x') }) }), { type: 'toString' }],
  ] as const) assert.ok(!decode(decoder, input).ok, JSON.stringify(input))
})

await test('a mapped value is checked after it is transformed', () => {
  const Trimmed = refine(map(string, value => value.trim()), value => (value === '' ? 'Expected text' : undefined))
  assert.deepEqual(decode(Trimmed, '  hi '), { ok: true, value: 'hi' })
  assert.ok(!decode(Trimmed, '   ').ok)
})
