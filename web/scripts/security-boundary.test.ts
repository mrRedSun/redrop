// The security-core review boundary (docs/design/share-frontend.md, "Typed
// modules"): no UI framework, Markdown, highlighting, media, analytics or
// dashboard code; a guard installed synchronously by the first module the
// encrypted entry imports, never lazily; and the stable worker registration
// and messages that workers and viewers of other releases rely on.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { assertSecurityModules } from './build-security.ts'
import { KEY_MESSAGE, NEED_KEY_MESSAGE, WORKER_SCOPE, WORKER_URL } from '../share/security-core/viewer.ts'

const web = path.resolve(import.meta.dirname, '..')
const dir = path.join(web, 'share/security-core')
const modules = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'test-seal.ts')
const IMPORT = /^\s*(?:import|export)\b[^'"]*?from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm
const specifiers = (source: string) => [...source.matchAll(IMPORT)].map((m) => m[1] ?? m[2]!)

await test('security-core modules import only each other, statically', () => {
  assert.ok(modules.length >= 12, modules.join(' '))
  for (const file of modules) {
    const source = readFileSync(path.join(dir, file), 'utf8')
    for (const spec of specifiers(source)) {
      assert.match(spec, /^\.\/[a-z-]+\.ts$/, `${file} imports ${spec}`)
    }
    assert.doesNotMatch(source, /\bimport\s*\(/, `${file} has a lazy import`)
  }
})

await test('the encrypted entries import the guard first; boot installs it synchronously', () => {
  const entry = readFileSync(path.join(web, 'share/entries/encrypted.ts'), 'utf8')
  assert.equal(specifiers(entry)[0], '../security-core/boot.ts', 'boot.ts must be the first import')
  assert.doesNotMatch(entry, /\bimport\s*\(/, 'the encrypted entry loads nothing lazily')
  const browse = readFileSync(path.join(web, 'share/entries/encrypted-browse.ts'), 'utf8')
  assert.equal(specifiers(browse)[0], '../security-core/boot.ts', 'boot.ts must be the encrypted code browser\'s first import')
  const boot = readFileSync(path.join(dir, 'boot.ts'), 'utf8')
  assert.match(boot, /^export const guard: Guard \| null = installGuard\(window as unknown as GuardWindow\)$/m)
  assert.doesNotMatch(boot, /\bawait\b|\.then\(|setTimeout|queueMicrotask/, 'nothing asynchronous before the guard')
})

await test('the classic security scripts admit only security-core modules', () => {
  const entry = 'share/entries/e2e-worker.ts'
  assertSecurityModules([path.join(web, entry), path.join(web, 'share/security-core/worker.ts')], entry)
  for (const forbidden of ['share/panel/index.ts', 'share/markdown/parser.ts', 'share/media/player.ts', 'src/main.tsx', 'node_modules/dompurify/dist/purify.es.mjs', 'share/entries/frame.ts']) {
    assert.throws(() => assertSecurityModules([path.join(web, forbidden)], entry), /Forbidden security-core dependency/, forbidden)
  }
  assert.throws(() => assertSecurityModules(['\0virtual'], entry), /virtual module/)
})

// Workers registered in visitors' browsers keep their URL and scope across
// releases; viewers and workers of different releases talk to each other
// during an upgrade or a rollback.
await test('the worker registration and messages are the ones earlier releases use', () => {
  assert.equal(WORKER_URL, '/__redrop/e2e-sw.js')
  assert.equal(WORKER_SCOPE, '/__redrop/v/')
  assert.equal(KEY_MESSAGE, 'redrop-e2e-key')
  assert.equal(NEED_KEY_MESSAGE, 'redrop-e2e-need-key')
  const worker = readFileSync(path.join(dir, 'worker.ts'), 'utf8')
  assert.match(worker, /const KEY_MESSAGE = 'redrop-e2e-key'/)
  assert.match(worker, /const NEED_KEY_MESSAGE = 'redrop-e2e-need-key'/)
})
