import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkCharacters, forbiddenCharacters } from './check-characters.mjs'

test('bidi controls, zero-width characters, the BOM and separators are found with their position', () => {
  assert.deepEqual(forbiddenCharacters('a\u202eb\nc\u200bd\u2028\ufeff\u2029'), ['1:2 U+202E', '2:2 U+200B', '2:4 U+2028', '2:5 U+FEFF', '2:6 U+2029'])
  assert.deepEqual(forbiddenCharacters('plain text, tabs\t, accents é and emoji 😀\n'), [])
})

test('the share frontend sources hold none', () => checkCharacters())
