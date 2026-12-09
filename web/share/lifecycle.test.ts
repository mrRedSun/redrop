import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mount, Scope, Timeout, type Listenable, type Timers } from './lifecycle.ts'

function target(): Listenable & { count(): number; fire(type: string): void } {
  const listeners = new Map<string, Set<(event: Event) => void>>()
  return {
    addEventListener: (type, fn) => { listeners.set(type, (listeners.get(type) ?? new Set()).add(fn)) },
    removeEventListener: (type, fn) => { listeners.get(type)?.delete(fn) },
    count: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
    fire: type => { for (const fn of listeners.get(type) ?? []) fn(new Event(type)) },
  }
}

await test('a scope runs every cleanup once, newest first, and later additions at once', () => {
  const scope = new Scope()
  const ran: string[] = []
  scope.add(() => ran.push('first'))
  scope.add(() => ran.push('second'))
  scope.dispose()
  scope.dispose()
  assert.deepEqual(ran, ['second', 'first'])
  assert.equal(scope.disposed, true)
  scope.add(() => ran.push('late'))
  assert.deepEqual(ran, ['second', 'first', 'late'])
})

await test('listen removes its listener on dispose', () => {
  const scope = new Scope()
  const t = target()
  let calls = 0
  scope.listen(t, 'click', () => { calls++ })
  t.fire('click')
  scope.dispose()
  t.fire('click')
  assert.equal(calls, 1)
  assert.equal(t.count(), 0)
})

await test('mount undoes what a failed build set up, then rethrows', () => {
  const t = target()
  assert.throws(() => mount(scope => {
    scope.listen(t, 'click', () => {})
    throw new Error('failed')
  }), /failed/)
  assert.equal(t.count(), 0)
  const dispose = mount(scope => scope.listen(t, 'click', () => {}))
  assert.equal(t.count(), 1)
  dispose()
  assert.equal(t.count(), 0)
})

await test('a timeout restarts, clears, and is cleared with its scope', () => {
  const pending = new Map<number, () => void>()
  let next = 1
  const timers: Timers = {
    setTimeout: fn => { pending.set(next, fn); return next++ },
    clearTimeout: id => { pending.delete(id) },
    setInterval: () => 0,
    clearInterval: () => {},
  }
  const scope = new Scope()
  const timeout = new Timeout(timers, scope)
  let fired = 0
  timeout.start(() => { fired++ }, 10)
  timeout.start(() => { fired++ }, 10)
  assert.equal(pending.size, 1, 'a restart replaces the pending timer')
  for (const [id, fn] of [...pending]) {
    pending.delete(id)
    fn()
  }
  assert.equal(fired, 1)
  assert.equal(timeout.pending, false)
  timeout.start(() => { fired++ }, 10)
  scope.dispose()
  assert.equal(pending.size, 0)
})
