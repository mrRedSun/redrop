import assert from 'node:assert/strict'
import { test } from 'node:test'
import { titleParts, titleSize } from './title.ts'

const LONG =
  'MRs by authors in AICR_NO_REVIEWERS_FOR (QA automation) no longer get a reviewer on leave handed over to a teammate, even if the bot labelled them before the exclusion.'

await test('a title steps down the heading scale as it gets longer', () => {
  assert.equal(titleSize('Stop old logins from changing shared files.'), 'l')
  assert.equal(titleSize('x'.repeat(48)), 'l')
  assert.equal(titleSize('x'.repeat(49)), 'm')
  assert.equal(titleSize('x'.repeat(96)), 'm')
  assert.equal(titleSize(LONG), 's')
  // Characters, not UTF-16 units.
  assert.equal(titleSize('\u{1F600}'.repeat(48)), 'l')
})

await test('a title is never larger than its page allows', () => {
  assert.equal(titleSize('Short', 'm'), 'm')
  assert.equal(titleSize(LONG, 'm'), 's')
})

await test('identifiers in a title are marked as code', () => {
  assert.deepEqual(titleParts(LONG).filter(part => part.kind === 'code'), [{ kind: 'code', text: 'AICR_NO_REVIEWERS_FOR' }])
  assert.deepEqual(titleParts('Rename `fetchMembers` in QA'), [
    { kind: 'text', text: 'Rename ' },
    { kind: 'code', text: 'fetchMembers' },
    { kind: 'text', text: ' in QA' },
  ])
  // Plain capitals and a lone backtick stay prose.
  assert.deepEqual(titleParts('MRs in QA, a ` mark'), [{ kind: 'text', text: 'MRs in QA, a ` mark' }])
  assert.equal(titleParts(LONG).map(part => part.text).join(''), LONG)
})
