import assert from 'node:assert/strict'
import { test } from 'node:test'
import { detectSourceWarnings } from './bidi'

const BIDI = [0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]
const CONTROLS = [0x00, 0x08, 0x0b, 0x1f, 0x7f, 0x85, 0x9f, 0x180e, 0x200b, 0x200c, 0x200d, 0x2060, 0x2064, 0xfeff, 0xe0020]

await test('every bidirectional formatting character is counted as bidi only', () => {
  for (const point of BIDI) {
    assert.deepEqual(detectSourceWarnings(`a${String.fromCodePoint(point)}b`), { bidiCount: 1, controlCount: 0 }, point.toString(16))
  }
})

await test('invisible controls are counted, and ordinary whitespace is not', () => {
  for (const point of CONTROLS) {
    assert.deepEqual(detectSourceWarnings(`a${String.fromCodePoint(point)}b`), { bidiCount: 0, controlCount: 1 }, point.toString(16))
  }
  assert.deepEqual(detectSourceWarnings(`ordinary\ttext\r\nline 😀 é 終${String.fromCodePoint(0x00a0, 0x2028)}`), { bidiCount: 0, controlCount: 0 })
  assert.deepEqual(detectSourceWarnings(''), { bidiCount: 0, controlCount: 0 })
})

await test('counts add up across a mixed source, and the string itself is untouched', () => {
  const source = `if (a${String.fromCodePoint(0x202e)}${String.fromCodePoint(0x2066)}) {${String.fromCodePoint(0x00, 0x200b)}}\r\n`
  const before = source.slice()
  assert.deepEqual(detectSourceWarnings(source), { bidiCount: 2, controlCount: 2 })
  assert.equal(source, before)
})
