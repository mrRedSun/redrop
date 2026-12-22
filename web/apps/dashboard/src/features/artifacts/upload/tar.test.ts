import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { bundleStream } from './hashing'
import { MAX_ENTRY_SIZE, SourceChangedError, fileHeader, paxRecord, splitUstarPath, tarStream } from './tar'
import { bytesOf, file } from './test-support'

const fixture = new URL('../../../../../../../internal/sharing/testdata/web-bundle.tar.gz', import.meta.url)
const fixtureManifest = new URL('../../../../../../../internal/sharing/testdata/web-bundle.json', import.meta.url)

/** Files of the shared fixture: ustar, a prefix split, PAX for non-ASCII and unsplittable paths, empty and block-sized bodies. */
const fixtureFiles: Array<{ path: string; content: string | Uint8Array }> = [
  { path: 'index.html', content: '<!doctype html><title>Web bundle</title><p>Built by the dashboard tar writer.</p>\n' },
  { path: 'css/site.css', content: 'body { margin: 0 }\n' },
  { path: 'empty.txt', content: '' },
  { path: 'block.bin', content: new Uint8Array(512).map((_, i) => i % 251) },
  { path: `deep/${'d'.repeat(60)}/${'e'.repeat(60)}/page.html`, content: '<p>long path</p>\n' },
  { path: 'naïve/résumé.txt', content: 'non-ASCII path\n' },
  { path: `${'x'.repeat(120)}.txt`, content: 'unsplittable path\n' },
]

await test('tar headers: ustar fields, checksum, prefix split, PAX only when needed', () => {
  const [h] = fileHeader('a.txt', 5)
  const text = (from: number, n: number) => new TextDecoder().decode(h.subarray(from, from + n))
  assert.equal(text(0, 5), 'a.txt')
  assert.equal(text(100, 8), '0000644\0')
  assert.equal(text(124, 12), '00000000005\0')
  assert.equal(text(156, 1), '0')
  assert.equal(text(257, 8), 'ustar\x0000')
  const sum = h.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 32 : b), 0)
  assert.equal(parseInt(text(148, 6), 8), sum)

  assert.deepEqual(splitUstarPath('x'.repeat(100)), { prefix: '', name: 'x'.repeat(100) })
  assert.deepEqual(splitUstarPath(`${'p'.repeat(150)}/${'n'.repeat(10)}`), { prefix: 'p'.repeat(150), name: 'n'.repeat(10) })
  assert.equal(splitUstarPath(`${'p'.repeat(156)}/n`), undefined, 'prefix over 155')
  assert.equal(splitUstarPath(`p/${'n'.repeat(101)}`), undefined, 'name over 100')
  assert.equal(splitUstarPath(`ü/${'n'.repeat(100)}`), undefined, 'non-ASCII')
  assert.equal(fileHeader(`${'p'.repeat(150)}/n.txt`, 1).length, 1)
  const pax = fileHeader('naïve.txt', 1)
  assert.equal(pax.length, 4)
  assert.equal(new TextDecoder().decode(pax[0].subarray(156, 157)), 'x')
  assert.throws(() => fileHeader('huge', MAX_ENTRY_SIZE + 1), /too large/)
})

await test('PAX record lengths count their own digits, across digit boundaries', () => {
  for (let n = 0; n < 1100; n++) {
    const record = new TextDecoder().decode(paxRecord('path', 'v'.repeat(n)))
    assert.equal(Number(record.slice(0, record.indexOf(' '))), new TextEncoder().encode(record).length, `value of ${n}`)
  }
})

await test('tar stream fails a file that shrank or grew since it was listed', async () => {
  const shrunk = { path: 'a.txt', file: Object.defineProperty(file('a.txt', 'abc'), 'size', { value: 5 }) as Blob }
  await assert.rejects(bytesOf(tarStream([shrunk])), (e) => e instanceof SourceChangedError && /shrank/.test(e.message))
  const grown = { path: 'b.txt', file: Object.defineProperty(file('b.txt', 'abcdef'), 'size', { value: 2 }) as Blob }
  await assert.rejects(bytesOf(tarStream([grown])), (e) => e instanceof SourceChangedError && /grew/.test(e.message))
})

await test('bundle tar matches the fixture the Go extractor reads (internal/sharing/testdata/web-bundle.tar.gz)', async () => {
  const entries = fixtureFiles.map((f) => ({ path: f.path, file: file(f.path, f.content) }))
  const read: number[] = []
  const tar = await bytesOf(tarStream(entries, (n) => read.push(n)))
  assert.equal(read.reduce((a, b) => a + b, 0), entries.reduce((n, e) => n + e.file.size, 0))
  assert.equal(tar.length % 512, 0)
  const gz = await bytesOf(bundleStream(entries))
  assert.deepEqual(new Uint8Array(gunzipSync(gz)), tar, 'gzip round trip')
  if (process.env.UPDATE_WEB_BUNDLE_FIXTURE === '1') {
    await writeFile(fixture, gz)
    const manifest = fixtureFiles.map((f) => {
      const bytes = typeof f.content === 'string' ? new TextEncoder().encode(f.content) : f.content
      return { path: f.path, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
    })
    await writeFile(fixtureManifest, JSON.stringify(manifest, null, 2) + '\n')
  }
  assert.deepEqual(new Uint8Array(gunzipSync(await readFile(fixture))), tar, 'the committed fixture is what this writer builds (UPDATE_WEB_BUNDLE_FIXTURE=1 rewrites it)')
})
