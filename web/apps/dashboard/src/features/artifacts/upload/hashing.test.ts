import assert from 'node:assert/strict'
import { test } from 'node:test'
import { StreamChunks, bundleStream, hashSource } from './hashing'
import { SourceChangedError } from './tar'
import { bigText, bytesOf, file, noReport, noiseOf, sha } from './test-support'

await test('stream chunks: sha256() can be read mid-stream and again, and keeps covering what is read next', async () => {
  const bytes = new TextEncoder().encode(bigText)
  const chunks = new StreamChunks(() => new Blob([bytes]).stream())
  assert.equal(chunks.sha256(), '')
  await chunks.read(0, 400)
  const first = chunks.sha256()
  assert.equal(first, sha(bytes.subarray(0, 400)))
  assert.equal(chunks.sha256(), first)
  await chunks.read(400, 600)
  assert.equal(chunks.sha256(), sha(bytes))
  assert.equal(chunks.sha256(), sha(bytes))
  await chunks.close()
})

await test('hashing: a file and a bundle hash to the bytes the upload sends, counting source bytes read', async () => {
  const noise = noiseOf(200_000)
  const reads: number[] = []
  assert.deepEqual(await hashSource({ kind: 'file', file: file('n.bin', noise) }, (n) => reads.push(n)), { sha256: sha(noise), size: noise.length })
  assert.equal(reads.at(-1), noise.length)
  const files = [{ path: 'index.html', file: file('index.html', bigText) }, { path: 'n.bin', file: file('n.bin', noise) }]
  const gz = await bytesOf(bundleStream(files))
  const bundleReads: number[] = []
  assert.deepEqual(await hashSource({ kind: 'bundle', files }, (n) => bundleReads.push(n)), { sha256: sha(gz), size: gz.length })
  assert.equal(bundleReads.at(-1), bigText.length + noise.length)
  const shrunk = { size: 10, stream: () => new Blob(['short']).stream() } as unknown as Blob
  await assert.rejects(hashSource({ kind: 'file', file: shrunk }, noReport), (e) => e instanceof SourceChangedError && /changed while it was read/.test(e.message))
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(hashSource({ kind: 'file', file: file('a', 'abc') }, noReport, aborted.signal), { name: 'AbortError' })
})
