import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Redacted, Schema } from 'effect'
import { CreatedToken, TokenList } from './schemas'

await test('token lists strip secrets', () => {
  const timestamp = '2026-11-13T12:00:00Z'
  const token = { id: 'test', name: 'fixture', prefix: 'fixture', artifacts: 0, created_at: timestamp, expires_at: null, last_used_at: null, secret: 'test-only-value' }
  assert.equal(Schema.decodeUnknownSync(CreatedToken)(token).secret.toString(), '<redacted>')
  assert.equal(Redacted.value(Schema.decodeUnknownSync(CreatedToken)(token).secret), 'test-only-value')
  assert(!('secret' in Schema.decodeUnknownSync(TokenList)({ items: [token] }).items![0]))
  assert.equal(Schema.decodeUnknownSync(TokenList)({ items: null }).items, null)
})
