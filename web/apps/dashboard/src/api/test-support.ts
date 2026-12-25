// Test support for dashboard unit tests: RedropApi over a stubbed HTTP client.
import { Effect, Layer } from 'effect'
import { HttpClient, HttpClientError, HttpClientResponse } from 'effect/http'
import { Reactivity } from 'effect/reactivity'
import { RedropApi } from './redrop-api'

// RedropApi requests are relative to the page, as in the dashboard.
Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://app.example', pathname: '/artifacts/deep/link' } })

/** RedropApi answering each request with `respond(path)`; records requests and session rechecks. */
export function harness(respond: (path: string) => Response | 'offline') {
  const requests: Array<{ path: string; method: string; csrf: string | undefined; body: string | undefined }> = []
  let rechecks = 0
  const stub = Layer.succeed(HttpClient.HttpClient, HttpClient.make((req, url) => Effect.suspend(() => {
    requests.push({ path: url.pathname + url.search, method: req.method, csrf: req.headers['x-redrop-request'],
      body: req.body._tag === 'Uint8Array' ? new TextDecoder().decode(req.body.body) : undefined })
    const response = respond(url.pathname)
    return response === 'offline'
      ? Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request: req, description: 'offline' }) }))
      : Effect.succeed(HttpClientResponse.fromWeb(req, response))
  })))
  const watched = Layer.effectDiscard(Reactivity.Reactivity.use((r) => Effect.sync(() => {
    r.registerUnsafe(['session'], () => rechecks++)
  })))
  const layer = RedropApi.layer.pipe(Layer.provide(stub), Layer.provideMerge(watched.pipe(Layer.provideMerge(Reactivity.layer))))
  return { run: <A, E>(effect: Effect.Effect<A, E, RedropApi>) => Effect.runPromise(effect.pipe(Effect.provide(layer))), requests, rechecks: () => rechecks }
}

/** A JSON response. */
export const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
