import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fromEntries, fromFiles, type Entry } from './pick'
import { file, ok } from './test-support'

await test('picker files keep the chosen folder name from webkitRelativePath', () => {
  const inFolder = Object.defineProperty(file('a.txt', 'a'), 'webkitRelativePath', { value: 'site/a.txt' })
  assert.deepEqual(fromFiles([inFolder]).roots, ['site'])
  assert.deepEqual(fromFiles([file('a.txt'), file('b.txt')]).roots, ['a.txt', 'b.txt'])
})

await test('dropped folders are walked in batches and skipped folders are never entered', async () => {
  let opened = 0
  const f = (name: string): Entry & { file: (ok: (f: File) => void) => void } => ({ name, isFile: true, isDirectory: false, file: (done) => done(file(name, name)) })
  const dir = (name: string, children: Entry[], batch = 2): Entry & { createReader: () => unknown } => ({
    name, isFile: false, isDirectory: true,
    createReader: () => {
      opened++
      let at = 0
      return { readEntries: (done: (e: Entry[]) => void) => { done(children.slice(at, at + batch)); at += batch } }
    },
  })
  const listed = await fromEntries([dir('site', [f('index.html'), f('a.css'), f('b.css'), dir('node_modules', [f('x.js')]), dir('.aws', [f('credentials')]), dir('sub', [f('c.html')])])])
  assert.deepEqual(listed.files.map((x) => x.path), ['site/index.html', 'site/a.css', 'site/b.css', 'site/sub/c.html'])
  assert.deepEqual(listed.skippedDirs, ['site/node_modules', 'site/.aws'])
  assert.equal(opened, 2, 'site and sub only')
  const p = ok(listed)
  assert(p.kind === 'bundle')
  assert.equal(p.warnings.length, 1)
  assert.match(p.warnings[0], /^\.aws: /)
})
