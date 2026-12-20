import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Effect, Layer } from 'effect'
import { AsyncResult, Atom, AtomRegistry } from 'effect/reactivity'
import type {} from './atoms'

await test('atom families deduplicate filters, invalidate reads, and Reset drops mutation results', async () => {
  let count = 0
  const rt = Atom.runtime(Layer.empty)
  const family = Atom.family((f: { q: string }) => rt.atom(Effect.sync(() => `${f.q}:${++count}`)).pipe(Atom.withReactivity(['session'])))
  assert.equal(family({ q: 'test' }), family({ q: 'test' }))
  const a = family({ q: 'test' })
  const fn = rt.fn((value: string) => Effect.succeed(value), { reactivityKeys: ['session'] })
  const registry = AtomRegistry.make()
  const unmount = registry.mount(a)
  try {
    assert.equal(await Effect.runPromise(AtomRegistry.getResult(registry, a)), 'test:1')
    registry.set(fn, 'test-only-value')
    assert.equal(await Effect.runPromise(AtomRegistry.getResult(registry, fn, { suspendOnWaiting: true })), 'test-only-value')
    assert.equal(await Effect.runPromise(AtomRegistry.getResult(registry, a, { suspendOnWaiting: true })), 'test:2')
    registry.set(fn, Atom.Reset)
    assert(AsyncResult.isInitial(registry.get(fn)))
  } finally { unmount(); registry.dispose() }
})
