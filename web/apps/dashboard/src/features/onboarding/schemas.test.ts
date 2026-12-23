import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Option, Schema } from 'effect'
import { NewAccountForm, NewPasswordForm } from './schemas'

await test('new account and password forms check the username and the confirmation', () => {
  assert(Option.isNone(Schema.decodeUnknownOption(NewPasswordForm)({ password: 'example-test-only', confirm: 'different' })))
  assert(Option.isNone(Schema.decodeUnknownOption(NewAccountForm)({ username: '../', password: 'example-test-only', confirm: 'example-test-only' })))
})
