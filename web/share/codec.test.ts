import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeCount, fitsUtf8, isETag, isJobId, isLocalURL, isRecord, utf8Bytes } from './codec.ts'

await test('utf8Bytes counts encoded bytes, not UTF-16 units; fitsUtf8 bounds them', () => {
  assert.equal(utf8Bytes(''), 0)
  assert.equal(utf8Bytes('aé😀'), 7)
  assert.equal(fitsUtf8('aé😀', 7), true)
  assert.equal(fitsUtf8('aé😀', 6), false)
  assert.equal(fitsUtf8('a'.repeat(8), 7), false)
})

await test('records, job ids, counts and ETags decode only their exact form', () => {
  assert.equal(isRecord({}), true)
  for (const value of [null, [], 'x', 1]) assert.equal(isRecord(value), false)
  assert.equal(isJobId(0), true)
  for (const value of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1']) assert.equal(isJobId(value), false)
  assert.equal(decodeCount('0'), 0)
  assert.equal(decodeCount('120'), 120)
  for (const raw of [null, '', '01', '-1', '1e3', '99999999999999999']) assert.equal(decodeCount(raw), null)
  assert.equal(isETag(`"${'a'.repeat(64)}"`), true)
  for (const value of ['a'.repeat(64), `W/"${'a'.repeat(64)}"`, `"${'A'.repeat(64)}"`, null]) assert.equal(isETag(value), false)
})

await test('local URLs are origin-relative, under their prefix and free of reinterpreted characters', () => {
  assert.equal(isLocalURL('/a/b?c=1'), true)
  assert.equal(isLocalURL('/__redrop/browse/a', '/__redrop/browse/'), true)
  for (const value of ['//evil.example/', 'https://evil.example/', '/a b', '/a\\b', '/a\tb', 'a', '/' + 'a'.repeat(8192), 1]) {
    assert.equal(isLocalURL(value), false, String(value))
  }
  assert.equal(isLocalURL('/other', '/__redrop/browse/'), false)
})
