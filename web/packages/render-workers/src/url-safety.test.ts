import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hasUnsafeUrlCharacter } from './url-safety'

await test('backslashes, controls and line separators are unsafe in URLs', () => {
  for (const point of [0x5c, 0x00, 0x09, 0x0a, 0x0d, 0x1f, 0x7f, 0x85, 0x9f, 0x2028, 0x2029]) {
    assert(hasUnsafeUrlCharacter(`a${String.fromCodePoint(point)}b`), point.toString(16))
  }
})

await test('ordinary URL text, spaces and non-ASCII letters are not flagged', () => {
  for (const value of ['', '/a/b.md?x=1#y', 'with space', '日本語/é.md', '%00', '😀']) assert(!hasUnsafeUrlCharacter(value), value)
})
