import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tinyReview } from '../responses/test-support.ts'
import { OVERVIEW, hashForView, isTypingTarget, nextView, previousView, sameView, tourKey, viewFromHash } from './navigation.ts'

const review = tinyReview()

await test('views round-trip through the URL fragment, and unknown fragments open the overview', () => {
  assert.deepEqual(viewFromHash('#stop-readme', review), { kind: 'stop', index: 1 })
  assert.equal(hashForView({ kind: 'stop', index: 1 }, review), '#stop-readme')
  assert.equal(hashForView(OVERVIEW, review), '#overview')
  for (const hash of ['', '#overview', '#stop-', '#stop-nope', '#L10']) assert.deepEqual(viewFromHash(hash, review), OVERVIEW)
})

await test('the tour runs from the overview through every stop and back', () => {
  assert.deepEqual(nextView(OVERVIEW, 2), { kind: 'stop', index: 0 })
  assert.deepEqual(nextView({ kind: 'stop', index: 0 }, 2), { kind: 'stop', index: 1 })
  assert.equal(nextView({ kind: 'stop', index: 1 }, 2), null)
  assert.deepEqual(previousView({ kind: 'stop', index: 1 }), { kind: 'stop', index: 0 })
  assert.deepEqual(previousView({ kind: 'stop', index: 0 }), OVERVIEW)
  assert.equal(previousView(OVERVIEW), null)
  assert.ok(sameView({ kind: 'stop', index: 1 }, { kind: 'stop', index: 1 }))
  assert.ok(!sameView(OVERVIEW, { kind: 'stop', index: 0 }))
})

await test('J and K move through the tour, except while typing or with modifiers', () => {
  const key = (value: string, extra: Partial<Parameters<typeof tourKey>[0]> = {}) =>
    tourKey({ key: value, altKey: false, ctrlKey: false, metaKey: false, defaultPrevented: false, target: null, ...extra })
  assert.equal(key('j'), 'next')
  assert.equal(key('K'), 'previous')
  assert.equal(key('x'), null)
  assert.equal(key('j', { ctrlKey: true }), null)
  assert.equal(key('j', { defaultPrevented: true }), null)
  assert.equal(key('j', { target: { tagName: 'TEXTAREA' } }), null)
  assert.equal(key('j', { target: { tagName: 'DIV', isContentEditable: true } }), null)
  assert.equal(key('j', { target: { tagName: 'BUTTON', closest: (selector: string) => selector.includes('dialog') } }), null)
  assert.ok(!isTypingTarget({ tagName: 'BUTTON', closest: () => null }))
})
