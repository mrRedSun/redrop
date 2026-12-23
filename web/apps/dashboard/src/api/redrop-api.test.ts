import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Effect, Exit, Option, Schema } from 'effect'
import * as account from '@/features/account/endpoints'
import * as auth from '@/features/auth/endpoints'
import { harness, response } from './test-support'
import { RedropApi, json } from './redrop-api'

await test('API encodes paths, requests and queries and attaches CSRF', async () => {
  const h = harness(() => response({ value: 42 }))
  const Body = Schema.Struct({ title: Schema.String })
  const result = await h.run(RedropApi.use((api) => api.call({ method: 'PATCH', path: ['artifacts', 'a/b c'], query: { q: 'word', ignored: undefined }, body: json(Body, { title: 'title' }), response: Schema.Struct({ value: Schema.Number }) })))
  assert.equal(result.value, 42)
  assert.deepEqual(h.requests, [{ method: 'PATCH', path: '/api/v1/artifacts/a%2Fb%20c?q=word', csrf: '1', body: '{"title":"title"}' }])
})

await test('401 rechecks the session once; session probe and TOTP login do not loop', async () => {
  const h = harness(() => response({ title: 'totp_required', detail: 'Enter code' }, 401))
  await h.run(Effect.gen(function* () {
    const api = yield* RedropApi
    const err = yield* Effect.flip(api.call({ method: 'GET', path: ['artifacts'] }))
    assert.equal(err._tag, 'Unauthorized')
    assert.equal(h.rechecks(), 1)
    assert(Option.isNone(yield* api.probe({ method: 'GET', path: ['me'], response: Schema.Unknown })))
    assert.equal((yield* auth.login({ username: 'fixture', password: 'example-test-only' }))._tag, 'TotpRequired')
    assert.equal(h.rechecks(), 1)
  }))
})

await test('wrong current password rechecks me rather than assuming sign-out', async () => {
  const h = harness(() => response({ title: 'Unauthorized', detail: 'current password is wrong' }, 401))
  await h.run(Effect.flip(account.changePassword({ current_password: 'fixture', new_password: 'example-test-only' })))
  assert.equal(h.rechecks(), 1)
})

await test('proxy and network errors are typed, malformed success is a defect', async () => {
  const h = harness((p) => p.endsWith('/proxy') ? new Response('<html>upstream error</html>', { status: 502 }) : p.endsWith('/offline') ? 'offline' : response({ wrong: true }))
  await h.run(Effect.gen(function* () {
    const api = yield* RedropApi
    assert.equal((yield* Effect.flip(api.call({ method: 'GET', path: ['proxy'] })))._tag, 'ServerError')
    assert.equal((yield* Effect.flip(api.call({ method: 'GET', path: ['offline'] })))._tag, 'Offline')
    const exit = yield* Effect.exit(api.call({ method: 'GET', path: ['invalid'], response: Schema.Struct({ required: Schema.String }) }))
    assert(Exit.isFailure(exit))
  }))
})

await test('successful command responses are schema validated too', async () => {
  const h = harness(() => response({ wrong: true }))
  const exit = await h.run(Effect.exit(RedropApi.use((api) => api.call({ method: 'POST', path: ['auth', 'logout'] }))))
  assert(Exit.isFailure(exit))
})
