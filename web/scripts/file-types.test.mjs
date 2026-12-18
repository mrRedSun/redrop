import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { generate, validate } from './gen-file-types.mjs'
import { fileTypeForPath } from '@redrop/design/file-types'
import { FALLBACK_TYPE, FOLDER_TYPE } from '@redrop/design/file-types.gen'

const source = JSON.parse(await readFile(new URL('../packages/design/specs/file-types.json', import.meta.url), 'utf8'))
const icons = JSON.parse(await readFile(new URL('../packages/design/specs/icons.json', import.meta.url), 'utf8'))

test('file type generated outputs match the source', async () => { await generate(true) })
test('every source extension classifies identically, including uppercase and dotfiles', () => {
  assert.deepEqual(FOLDER_TYPE, source.folder)
  assert.deepEqual(FALLBACK_TYPE, source.fallback)
  for (const { extensions, ...facts } of source.types) {
    for (const ext of extensions) {
      for (const path of ['file' + ext, 'dir/file' + ext.toUpperCase(), ext]) assert.deepEqual(fileTypeForPath(path), facts, path)
    }
  }
  for (const path of ['Makefile', 'a.unknown', 'a.md/Makefile', 'a.md/', 'a.', 'constructor']) assert.deepEqual(fileTypeForPath(path), source.fallback, path)
})
test('file type source rejects malformed and ambiguous data', () => {
  for (const edit of [
    s => { s.extra = true },
    s => { s.formatVersion = 2 },
    s => { s.types = [] },
    s => { s.types[0].extensions = ['.GO'] },
    s => { s.types[0].extensions = ['.go', '.go'] },
    s => { s.types[0].extensions = ['.txt'] },
    s => { s.types[0].label = 'x\n' },
    s => { s.types[0].icon = 'notAnIcon' },
    s => { s.types[0].prose = 'yes' },
    s => { s.types[0].markdown = true },
    s => { delete s.fallback.prose },
  ]) {
    const copy = structuredClone(source)
    edit(copy)
    assert.throws(() => validate(copy, icons), /file-types.json/)
  }
})
