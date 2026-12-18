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
import { PARAMS, PATHS, RESERVED_SEGMENT } from '@redrop/design/contract'
import * as protocol from '../packages/share-core/src/security-core/protocol.ts'

const web = path.resolve(import.meta.dirname, '..')
const dir = path.join(web, 'packages/share-core/src/security-core')
const modules = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'test-seal.ts')
const IMPORT = /^\s*(?:import|export)\b[^'"]*?from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm
const specifiers = (source: string) => [...source.matchAll(IMPORT)].map((m) => m[1] ?? m[2]!)

await test('security-core modules import only each other, statically', () => {
  assert.ok(modules.length >= 12, modules.join(' '))
  for (const file of modules) {
    const source = readFileSync(path.join(dir, file), 'utf8')
    for (const spec of specifiers(source)) {
      assert.match(spec, /^\.\/[a-z-]+(\.gen)?\.ts$/, `${file} imports ${spec}`)
    }
    assert.doesNotMatch(source, /\bimport\s*\(/, `${file} has a lazy import`)
  }
})

await test('the encrypted entries import the guard first; boot installs it synchronously', () => {
  const entry = readFileSync(path.join(web, 'packages/share-core/src/entries/encrypted.ts'), 'utf8')
  assert.equal(specifiers(entry)[0], '../security-core/boot.ts', 'boot.ts must be the first import')
  assert.doesNotMatch(entry, /\bimport\s*\(/, 'the encrypted entry loads nothing lazily')
  const browse = readFileSync(path.join(web, 'packages/share-core/src/entries/encrypted-browse.ts'), 'utf8')
  assert.equal(specifiers(browse)[0], '../security-core/boot.ts', 'boot.ts must be the encrypted code browser\'s first import')
  const boot = readFileSync(path.join(dir, 'boot.ts'), 'utf8')
  assert.match(boot, /^export const guard: Guard \| null = installGuard\(window as unknown as GuardWindow\)$/m)
  assert.doesNotMatch(boot, /\bawait\b|\.then\(|setTimeout|queueMicrotask/, 'nothing asynchronous before the guard')
})

await test('the classic security scripts admit only security-core modules', () => {
  const entry = 'packages/share-core/src/entries/e2e-worker.ts'
  assertSecurityModules([path.join(web, entry), path.join(web, 'packages/share-core/src/security-core/worker.ts')], entry)
  for (const forbidden of [
    'packages/share-core/src/panel/index.ts',
    'packages/share-core/src/markdown/parser.ts',
    'packages/share-core/src/media/player.ts',
    'apps/dashboard/src/main.tsx',
    'node_modules/dompurify/dist/purify.es.mjs',
    'packages/share-core/src/entries/frame.ts',
  ]) {
    assert.throws(() => assertSecurityModules([path.join(web, forbidden)], entry), /Forbidden security-core dependency/, forbidden)
  }
  assert.throws(() => assertSecurityModules(['\0virtual'], entry), /virtual module/)
})

// Workers registered in visitors' browsers keep their URL and scope across
// releases; viewers and workers of different releases talk to each other
// during an upgrade or a rollback.
await test('the worker registration and messages are the ones earlier releases use', () => {
  assert.equal(protocol.WORKER_URL, '/__redrop/e2e-sw.js')
  assert.equal(protocol.VERSIONS_PATH, '/__redrop/v/')
  assert.equal(protocol.KEY_MESSAGE, 'redrop-e2e-key')
  assert.equal(protocol.NEED_KEY_MESSAGE, 'redrop-e2e-need-key')
  assert.deepEqual(protocol.INTAKE_MESSAGES, {
    ready: 'redrop-e2e-ready', key: 'redrop-e2e-key', stored: 'redrop-e2e-stored', storage: 'redrop-e2e-storage', refused: 'redrop-e2e-refused',
  })
})

// security-core keeps its own copies of the names the rest of redrop takes
// from design/share-contract.json; they must agree.
await test('security-core protocol names agree with the share contract', () => {
  assert.equal(protocol.RESERVED_SEGMENT, RESERVED_SEGMENT)
  assert.equal(protocol.RESERVED_PREFIX, `/${RESERVED_SEGMENT}/`)
  assert.equal(protocol.VERSIONS_PATH, PATHS.versions)
  assert.equal(protocol.WORKER_URL, PATHS.e2eWorker)
  assert.equal('/' + protocol.HELPER_PATH, PATHS.e2eHelper)
  assert.equal(protocol.E2E_PARAM, PARAMS.e2e)
  assert.equal(protocol.VERSION_PARAM, PARAMS.version)
  assert.equal(protocol.INFO_PARAM, PARAMS.info)
  const match = protocol.VERSION_PATH.exec(PATHS.versions + '12/docs/a.html')
  assert.deepEqual(match && [match[1], match[2]], ['12', '/docs/a.html'])
  assert.equal(protocol.versionURL(3, 'manifest'), PATHS.versions + '3/manifest')
})
