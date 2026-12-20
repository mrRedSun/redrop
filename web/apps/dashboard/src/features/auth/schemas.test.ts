import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Option, Schema } from 'effect'
import { authConfigWire } from '@/features/admin/test-support'
import { AuthConfig } from './schemas'

await test('mail capability is a required boolean', () => {
  for (const mail of [true, false]) assert.equal(Schema.decodeUnknownSync(AuthConfig)({ ...authConfigWire, mail }).mail, mail)
  for (const mail of [undefined, 'true', null]) assert(Option.isNone(Schema.decodeUnknownOption(AuthConfig)({ ...authConfigWire, mail })))
})
