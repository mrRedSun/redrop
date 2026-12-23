// The optional display name follows the event contract's DisplayName rule.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { REVIEW_LIMITS } from '@redrop/design/review-limits'
import { nameProblem } from './use-identity.ts'

await test('a display name is one line of visible text, at most the contract limit', () => {
  for (const ok of ['', 'Sam', 'Zoë 🙂', 'x'.repeat(REVIEW_LIMITS.nameChars)]) assert.equal(nameProblem(ok), null, ok)
  for (const bad of ['a\nb', 'x'.repeat(REVIEW_LIMITS.nameChars + 1), 'tab\there']) assert.notEqual(nameProblem(bad), null, bad)
})
