// Unit test for the encrypted code browser's bootstrap and snapshot reader
// (security-core/browser.ts, snapshot.ts and admit.ts; DESIGN.md "Encrypted
// code browser"). A fake server holds the Go vectors and records every
// request, so the tests can show that only opaque object names leave the
// page, that nothing unauthenticated is released, and that the server's
// later refusals stop every later read. The guard itself is tested in
// viewer.test.ts; here a fake one records arming and trips on demand.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { bootEncryptedBrowser, type BrowserOptions } from './browser.ts'
import { failureOf } from './failure.ts'
import type { Guard } from './guard.ts'
import { importKey } from './keys.ts'
import type { KeyStore } from './key-store.ts'
import type { FailureCode } from './messages.ts'
import type { EncryptedPage } from './page.ts'

const vectors = JSON.parse(readFileSync(new URL('../../../../../internal/e2e/testdata/vectors.json', import.meta.url), 'utf8')) as {
  key: string; artifact: string; key_check: string; objects: Array<{ type: number; version: number; path: string; plaintext?: string; plaintext_sha256: string; object: string }>
}
const b64 = (s: string) => Uint8Array.from(Buffer.from(s, 'base64'))
const manifestOf = (v: number) => vectors.objects.find((o) => o.type === 1 && o.version === v)!
const objectName = (v: number, path: string) =>
  (JSON.parse(Buffer.from(manifestOf(v).plaintext!, 'base64').toString()) as { files: Array<{ path: string; object: string }> }).files.find((f) => f.path === path)!.object
const vector = (v: number, path: string) => vectors.objects.find((o) => o.version === v && o.path === path)!
const sha256 = async (b: Uint8Array) => Buffer.from(await crypto.subtle.digest('SHA-256', b as Uint8Array<ArrayBuffer>)).toString('hex')

// The server: version 3's objects by name, and a status it answers instead.
function server() {
  const objects = new Map<string, Uint8Array>()
  const m = manifestOf(3)
  objects.set('manifest', b64(m.object))
  for (const o of vectors.objects.filter((x) => x.version === 3 && x.type === 2)) objects.set(objectName(3, o.path), b64(o.object))
  const s = {
    objects,
    status: 200,
    fetched: [] as string[],
    fetch: async (url: string) => {
      s.fetched.push(url)
      const name = /^\/__redrop\/v\/3\/(.+)$/.exec(url)?.[1]
      const bytes = name ? objects.get(name) : undefined
      if (s.status !== 200) return new Response('', { status: s.status })
      return bytes ? new Response(bytes as Uint8Array<ArrayBuffer>) : new Response('', { status: 404 })
    },
  }
  return s
}

const PAGE: EncryptedPage = { artifact: vectors.artifact, version: 3, current: 3, keyCheck: vectors.key_check, frameSrc: '/__redrop/v/3/' }

function harness(opts: { hash?: string; search?: string; guard?: boolean; page?: EncryptedPage | null; secure?: boolean; key?: CryptoKey | null } = {}) {
  const srv = server()
  const failures: FailureCode[] = []
  const replaced: string[] = []
  const events: string[] = []
  let trip: (() => void) | null = null
  const guard: Guard = {
    replace: (url) => void replaced.push(url),
    arm: (then) => { events.push('arm'); trip = then },
  }
  const stored = new Map<string, CryptoKey>()
  const keys: KeyStore = {
    put: async (name, key) => void stored.set(name, key),
    get: async (name) => { events.push('key'); return stored.get(name) ?? null },
    remove: async (name) => void stored.delete(name),
  }
  const o: BrowserOptions = {
    win: {
      location: { pathname: '/__redrop/browse/', search: opts.search ?? '?redrop-e2e=1', hash: opts.hash ?? '', reload() {} },
      addEventListener() {},
      isSecureContext: opts.secure ?? true,
      crypto: globalThis.crypto,
      fetch: srv.fetch,
    },
    page: opts.page === undefined ? PAGE : opts.page,
    guard: opts.guard === false ? null : guard,
    replace: guard.replace,
    keys,
    now: Date.now,
    onFailure: (f) => void failures.push(f.code),
  }
  return { srv, failures, replaced, events, stored, o, trip: () => trip!() }
}

const OPAQUE = /^\/__redrop\/v\/3\/(manifest|[a-z2-7]{26})$/

await test('a stored key opens the version: an authenticated listing, and only opaque requests', async () => {
  const h = harness({ hash: '#/docs/caf%C3%A9%20notes.md#L2' })
  h.stored.set(vectors.artifact, await importKey(vectors.key))
  const start = await bootEncryptedBrowser(h.o)
  assert.ok(start, h.failures.join())
  assert.deepEqual(h.failures, [])
  assert.equal(start.rest, '/docs/caf%C3%A9%20notes.md#L2')
  assert.equal(start.listing.kind, 'bundle')
  assert.equal(start.listing.entry, 'index.html')
  assert.deepEqual(start.listing.files.map((f) => f.path).sort(), ['data/full.bin', 'data/two.bin', 'docs/café notes.md', 'empty.txt', 'index.html'])
  assert.ok(start.listing.files.every((f) => Object.keys(f).sort().join() === 'path,size,type'), 'object names stay in security-core')
  assert.deepEqual(h.events, ['arm', 'key'], 'the guard is armed before the key is read')
  for (const path of ['docs/café notes.md', 'data/two.bin', 'empty.txt']) {
    const plain: Uint8Array = new Uint8Array(await new Response(await start.snapshot.read(path)).arrayBuffer())
    assert.equal(await sha256(plain), vector(3, path).plaintext_sha256, path)
  }
  assert.ok(h.srv.fetched.every((u) => OPAQUE.test(u)), h.srv.fetched.join())
  assert.ok(!h.srv.fetched.join().includes('docs'), 'no path reaches the network')
})

await test('the guard closes the page after it opened', async () => {
  const h = harness()
  h.stored.set(vectors.artifact, await importKey(vectors.key))
  assert.ok(await bootEncryptedBrowser(h.o))
  h.trip()
  assert.deepEqual(h.failures, ['guard'])
})

await test('damaged or key-bearing addresses are refused before any key is read or anything fetched', async () => {
  const cases: Array<[Parameters<typeof harness>[0], FailureCode]> = [
    [{ hash: '#k=' + vectors.key }, 'key'],
    [{ hash: '#/a.md&k%3D' + vectors.key.slice(0, 20) }, 'key'],
    [{ search: '?redrop-e2e=1&k=' + vectors.key }, 'query'],
    [{ guard: false }, 'browser'],
  ]
  for (const [opts, code] of cases) {
    const h = harness(opts)
    h.stored.set(vectors.artifact, await importKey(vectors.key))
    assert.equal(await bootEncryptedBrowser(h.o), null)
    assert.deepEqual(h.failures, [code], JSON.stringify(opts))
    assert.deepEqual(h.srv.fetched, [])
    assert.ok(!h.events.includes('key'), 'no key read')
    assert.ok(h.replaced.every((u) => !u.includes(vectors.key.slice(0, 12))), 'the key leaves the address bar')
  }
})

await test('missing, wrong and unusable keys, and pages that cannot decrypt, open nothing', async () => {
  const missing = harness()
  assert.equal(await bootEncryptedBrowser(missing.o), null)
  assert.deepEqual(missing.failures, ['missing'])
  assert.deepEqual(missing.srv.fetched, [])

  const wrong = harness()
  wrong.stored.set(vectors.artifact, await importKey('A'.repeat(43)))
  assert.equal(await bootEncryptedBrowser(wrong.o), null)
  assert.deepEqual(wrong.failures, ['wrongkey'])
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(wrong.stored.size, 0, 'a key that fails the check is forgotten')
  assert.deepEqual(wrong.srv.fetched, [])

  for (const [opts, code] of [[{ secure: false }, 'insecure'], [{ page: null }, 'page']] as const) {
    const h = harness(opts)
    h.stored.set(vectors.artifact, await importKey(vectors.key))
    assert.equal(await bootEncryptedBrowser(h.o), null)
    assert.deepEqual(h.failures, [code])
    assert.deepEqual(h.srv.fetched, [])
  }
})

await test('a tampered or refused manifest opens nothing', async () => {
  const tampered = harness()
  tampered.stored.set(vectors.artifact, await importKey(vectors.key))
  const m = tampered.srv.objects.get('manifest')!.slice()
  m[m.length - 1] ^= 1
  tampered.srv.objects.set('manifest', m)
  assert.equal(await bootEncryptedBrowser(tampered.o), null)
  assert.deepEqual(tampered.failures, ['integrity'])

  // A swapped manifest: another version's, served for this one.
  const swapped = harness()
  swapped.stored.set(vectors.artifact, await importKey(vectors.key))
  swapped.srv.objects.set('manifest', b64(manifestOf(4).object))
  assert.equal(await bootEncryptedBrowser(swapped.o), null)
  assert.deepEqual(swapped.failures, ['integrity'])

  for (const [status, code] of [[403, 'ended'], [404, 'gone']] as const) {
    const h = harness()
    h.stored.set(vectors.artifact, await importKey(vectors.key))
    h.srv.status = status
    assert.equal(await bootEncryptedBrowser(h.o), null)
    assert.deepEqual(h.failures, [code])
  }
})

await test('reads release only authenticated bytes and stop when the server refuses', async () => {
  const h = harness()
  h.stored.set(vectors.artifact, await importKey(vectors.key))
  const start = (await bootEncryptedBrowser(h.o))!
  const code = async (p: Promise<unknown>) => failureOf(await p.then(() => null, (e: unknown) => e)).code

  // Tampered and swapped objects fail closed, with nothing released.
  const name = objectName(3, 'index.html')
  const good = h.srv.objects.get(name)!
  const bad = good.slice()
  bad[30] ^= 1
  h.srv.objects.set(name, bad)
  assert.equal(await code(start.snapshot.read('index.html')), 'integrity')
  h.srv.objects.set(name, h.srv.objects.get(objectName(3, 'docs/café notes.md'))!)
  assert.equal(await code(start.snapshot.read('index.html')), 'integrity', 'another path\'s object')
  h.srv.objects.set(name, good)

  // A damaged last segment fails the whole object: objects up to
  // BUFFER_LIMIT are released only once every segment passed.
  const two = objectName(3, 'data/two.bin')
  const twoBytes = h.srv.objects.get(two)!.slice()
  twoBytes[twoBytes.length - 3] ^= 1
  h.srv.objects.set(two, twoBytes)
  assert.equal(await code(start.snapshot.read('data/two.bin').then((s) => new Response(s).arrayBuffer())), 'integrity')

  // Paths the listing doesn't hold are not fetched at all.
  const before = h.srv.fetched.length
  assert.equal(await code(start.snapshot.read('../manifest')), 'gone')
  assert.equal(h.srv.fetched.length, before)

  // Revoked, expired, or an older version closed: every later step stops.
  h.srv.status = 404
  assert.equal(await code(start.snapshot.read('index.html')), 'gone')
  assert.equal(await code(start.snapshot.listing()), 'gone')
  h.srv.status = 403
  assert.equal(await code(start.snapshot.listing()), 'ended')
  assert.ok(h.srv.fetched.every((u) => OPAQUE.test(u)), h.srv.fetched.join())
})
