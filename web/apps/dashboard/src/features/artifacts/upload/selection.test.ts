import assert from 'node:assert/strict'
import { test } from 'node:test'
import { plan } from './selection'
import { file, ok, picked } from './test-support'

await test('one picked file: html for .html/.htm, file otherwise; secret names warn but publish', () => {
  for (const [name, kind] of [['page.HTML', 'html'], ['p.htm', 'html'], ['data.csv', 'file'], ['notes.md', 'file'], ['site.tar.gz', 'file']] as const) {
    const p = ok(picked({ [name]: 'x' }))
    assert.equal(p.kind, kind, name)
    assert.equal(p.filename, name)
    assert.deepEqual(p.warnings, [])
  }
  const secret = ok(picked({ '.env': 'TOKEN=x' }))
  assert.equal(secret.kind, 'file')
  assert.equal(secret.warnings.length, 1)
})

await test('a folder is a bundle relative to the folder, skipped files dropped, index.html detected', () => {
  const p = ok(picked({
    'site/index.html': '<p>hi</p>', 'site/css/a.css': 'a', 'site/.DS_Store': 'x', 'site/.env': 'secret', 'site/.env.example': 'ok',
    'site/node_modules/m/index.js': 'x', 'site/.git/HEAD': 'x',
  }))
  assert(p.kind === 'bundle')
  assert.equal(p.filename, 'site')
  assert.deepEqual(p.files.map((f) => f.path), ['.env.example', 'css/a.css', 'index.html'])
  assert.equal(p.skipped, 2, '.DS_Store and .env; not files inside skipped folders')
  assert.equal(p.warnings.length, 1)
  assert.match(p.warnings[0], /^\.env: /)
  assert.equal(p.hasIndex, true)
  assert.deepEqual(p.pages, [])
  assert.equal(p.size, 9 + 1 + 2)
})

await test('entry detection: no root index.html offers the HTML files; none is a listing', () => {
  const pages = ok(picked({ 'docs/guide.html': 'g', 'docs/api/index.html': 'i', 'docs/readme.txt': 'r' }))
  assert(pages.kind === 'bundle')
  assert.equal(pages.hasIndex, false)
  assert.deepEqual(pages.pages, ['api/index.html', 'guide.html'])
  const listing = ok(picked({ 'data/a.csv': '1', 'data/b.csv': '2' }))
  assert(listing.kind === 'bundle')
  assert.deepEqual(listing.pages, [])
})

await test('several picked items keep their names; duplicates, empty folders and secret folders are refused', () => {
  const p = ok(picked({ 'a.html': 'a', 'b.css': 'b' }))
  assert(p.kind === 'bundle')
  assert.equal(p.filename, 'files')
  assert.deepEqual(p.files.map((f) => f.path), ['a.html', 'b.css'])
  const two = ok(picked({ 'one/x.txt': '1', 'two/x.txt': '2' }))
  assert(two.kind === 'bundle')
  assert.deepEqual(two.files.map((f) => f.path), ['one/x.txt', 'two/x.txt'])
  assert.deepEqual(plan({ roots: ['x.txt', 'x.txt'], files: [{ path: 'x.txt', file: file('x.txt') }, { path: 'x.txt', file: file('x.txt') }], skippedDirs: [] }), { ok: false, error: 'x.txt was picked twice. Pick one folder, or files with different names.' })
  assert.equal(plan(picked({ 'site/.DS_Store': 'x' })).ok, false)
  assert.equal(plan({ roots: ['site'], files: [], skippedDirs: [] }).ok, false)
  const ssh = plan(picked({ '.ssh/id_ed25519.pub': 'k' }))
  assert(!ssh.ok && /secret folder/.test(ssh.error))
})
