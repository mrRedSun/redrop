import assert from 'node:assert/strict'
import { test } from 'node:test'
import { safeNext } from './paths'

await test('safe login return targets', () => {
  for (const path of ['//evil.example', '/\\evil.example', '/\n/evil.example', 'https://evil.example', '/login']) assert.equal(safeNext(path), '/artifacts')
  assert.equal(safeNext('/artifacts?status=expired'), '/artifacts?status=expired')
})
