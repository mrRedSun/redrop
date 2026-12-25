// The production page's wiring to the server: the shell it trusts, the
// members it fetches and the transport's answers, against a scripted fetch.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReviewEventRequest } from '../contract/events.ts'
import { REVIEW_LIMITS } from '@redrop/design/review-limits'
import { emptyRound } from '../responses/test-support.ts'
import { TransportError } from '../responses/transport.ts'
import { ATTEMPTS, MAX_RETRY_AFTER_MS, MESSAGES, backoffMs, createHttpTransport, failureOf } from './http-transport.ts'
import { fetchMembers, type Fetch } from './members.ts'
import { decodeShell } from './shell.ts'

const ETAG = `"${'a'.repeat(64)}"`
const WORKER = '/__redrop/assets/highlight-worker-AbCdEf12.js'
const shellData = {
  version: '2', current: '2', guideEtag: ETAG, diffEtag: `"${'b'.repeat(64)}"`,
  state: '/__redrop/review/state', events: '/__redrop/review/events',
  highlightWorker: WORKER, markdownWorker: '/__redrop/assets/markdown-worker-XyZ09_-a.js',
}
const element = (data: Record<string, string>) => ({ dataset: data }) as unknown as HTMLElement

await test('the shell decodes only exact endpoints, pinned members and share worker URLs', () => {
  const shell = decodeShell(element(shellData))
  assert.ok(shell)
  assert.deepEqual([shell.version, shell.current, shell.writable, shell.guideURL, shell.diffURL], [2, 2, true, '/guide.json?redrop-version=2', '/change.diff?redrop-version=2'])
  assert.equal(decodeShell(element({ ...shellData, version: '1' }))?.writable, false, 'an earlier round is read-only')
  assert.equal(decodeShell(element({ ...shellData, version: '3' }))?.writable, false, 'so is a later one after a rollback')
  for (const [key, value] of Object.entries({
    version: '0', current: 'x', guideEtag: '"abc"', diffEtag: ETAG.slice(1), state: '/__redrop/review/events', events: 'https://example.com/x',
    highlightWorker: '/__redrop/assets/../x-12345678.js', markdownWorker: 'data:text/javascript,1',
  })) {
    assert.equal(decodeShell(element({ ...shellData, [key]: value })), null, `${key} ${value}`)
  }
  const missing: Record<string, string> = { ...shellData }
  delete missing.version
  assert.equal(decodeShell(element(missing)), null)
  assert.equal(decodeShell(null), null)
})

type Call = { url: string; init: RequestInit }
function scripted(answers: ((call: Call) => Response | Promise<Response>)[]) {
  const calls: Call[] = []
  const fetch: Fetch = async (url, init) => {
    const call = { url, init }
    calls.push(call)
    const answer = answers.shift()
    if (!answer) throw new Error(`unexpected request ${url}`)
    return answer(call)
  }
  return { fetch, calls }
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
const networkError = () => { throw new TypeError('Failed to fetch') }

await test('members are fetched pinned, with If-Match, no redirects and a byte cap', async () => {
  const shell = decodeShell(element(shellData))!
  const ok = scripted([() => new Response('{}'), () => new Response('diff')])
  const files = await fetchMembers(shell, ok.fetch, new AbortController().signal)
  assert.ok(files.ok)
  assert.deepEqual(ok.calls.map(call => [call.url, (call.init.headers as Record<string, string>)['If-Match'], call.init.redirect, call.init.credentials]), [
    ['/guide.json?redrop-version=2', ETAG, 'error', 'same-origin'],
    ['/change.diff?redrop-version=2', shellData.diffEtag, 'error', 'same-origin'],
  ])
  const big = new Uint8Array(REVIEW_LIMITS.guideBytes + 1)
  const failed = scripted([() => new Response(big), () => new Response(null, { status: 412 })])
  const refused = await fetchMembers(shell, failed.fetch, new AbortController().signal)
  assert.equal(refused.ok, false)
  assert.deepEqual(!refused.ok && refused.problems.map(problem => [problem.file, problem.message]), [
    ['guide.json', `It is larger than ${REVIEW_LIMITS.guideBytes} bytes.`],
    ['change.diff', 'It changed after this page was opened. Reload the page.'],
  ])
  const offline = await fetchMembers(shell, scripted([networkError, networkError]).fetch, new AbortController().signal)
  assert.equal(offline.ok, false)
})

await test('answers map to what the session does', () => {
  assert.equal(failureOf(409, 'stale_state'), 'stale')
  for (const [status, code] of [[409, 'finished'], [409, 'stale_version'], [403, 'access_required'], [403, 'cross_origin'], [405, null]] as const) {
    assert.equal(failureOf(status, code), 'closed', `${status} ${code}`)
  }
  for (const [status, code] of [[400, 'invalid'], [409, 'id_conflict'], [409, 'review_full'], [413, null], [415, null]] as const) {
    assert.equal(failureOf(status, code), 'refused', `${status} ${code}`)
  }
  for (const status of [429, 500, 502, 503]) assert.equal(failureOf(status, null), 'retry')
})

const event: ReviewEventRequest = { v: 1, id: 'abcdefghijklmnopqrstuv', type: 'verdict.set', stopId: 'docs', verdict: 'looks-good' }
const committed = { seq: 1, event: { ...event, at: '2026-12-14T10:00:00.000Z' } }

function transport(answers: Parameters<typeof scripted>[0]) {
  const waits: number[] = []
  const script = scripted(answers)
  const http = createHttpTransport({
    version: 2, statePath: '/__redrop/review/state', eventsPath: '/__redrop/review/events', fetch: script.fetch, random: () => 0.5,
    sleep: async ms => { waits.push(ms) },
  })
  return { http, waits, calls: script.calls }
}

await test('state and append are JSON posts to the exact endpoints', async () => {
  const { http, calls } = transport([json(200, { ...emptyRound, version: 2 }), json(201, committed)])
  const signal = new AbortController().signal
  assert.equal((await http.load(signal)).version, 2)
  assert.deepEqual(await http.append({ expectedSeq: 0, event }, signal), committed)
  assert.deepEqual(calls.map(call => [call.url, call.init.method, call.init.redirect, JSON.parse(call.init.body as string)]), [
    ['/__redrop/review/state', 'POST', 'error', { version: 2 }],
    ['/__redrop/review/events', 'POST', 'error', { version: 2, expectedSeq: 0, event }],
  ])
  assert.equal((calls[0]!.init.headers as Record<string, string>)['Content-Type'], 'application/json')
})

await test('a busy server and network errors are retried with backoff, honouring Retry-After', async () => {
  const { http, waits } = transport([networkError, json(503, { error: 'internal' }), json(429, { error: 'rate_limited' }, { 'Retry-After': '7' }), json(200, committed)])
  assert.deepEqual(await http.append({ expectedSeq: 0, event }, new AbortController().signal), committed)
  assert.deepEqual(waits, [backoffMs(1, null, () => 0.5), backoffMs(2, null, () => 0.5), 7000])
  assert.ok(waits[0]! >= 500 && waits[0]! <= 1000)
})

await test('retries stop after a few attempts, or at once for a Retry-After too long to wait', async () => {
  const many = transport(Array.from({ length: ATTEMPTS }, () => json(502, {})))
  await assert.rejects(many.http.append({ expectedSeq: 0, event }, new AbortController().signal), (error: unknown) =>
    error instanceof TransportError && error.failure === 'retry' && error.message === MESSAGES.retry)
  assert.equal(many.waits.length, ATTEMPTS - 1)
  const long = transport([json(429, {}, { 'Retry-After': String(MAX_RETRY_AFTER_MS / 1000 + 1) })])
  await assert.rejects(long.http.append({ expectedSeq: 0, event }, new AbortController().signal), { failure: 'retry' })
  assert.deepEqual(long.waits, [])
})

await test('stale, closed and refused answers are reported without retrying', async () => {
  const cases = [
    [json(409, { error: 'stale_state', message: 'x' }), 'stale', MESSAGES.stale],
    [json(409, { error: 'finished', message: 'x' }), 'closed', MESSAGES.finished],
    [json(403, { error: 'access_required', message: 'x' }), 'closed', MESSAGES.access],
    [json(409, { error: 'review_full', message: 'This review has 500 comments.' }), 'refused', `${MESSAGES.refused} This review has 500 comments.`],
    [json(400, { error: 'invalid', message: 'bad\u202Etext' }), 'refused', MESSAGES.refused],
  ] as const
  for (const [answer, failure, message] of cases) {
    const { http, waits } = transport([answer])
    await assert.rejects(http.append({ expectedSeq: 0, event }, new AbortController().signal), (error: unknown) =>
      error instanceof TransportError && error.failure === failure && error.message === message)
    assert.deepEqual(waits, [])
  }
})

await test('answers that do not decode, or acknowledge another event, are refused', async () => {
  for (const answer of [
    () => new Response('{"seq":1,"event":{}}'),
    () => new Response(JSON.stringify({ ...committed, event: { ...committed.event, id: 'zzzzzzzzzzzzzzzzzzzzzz' } })),
    () => new Response(new Uint8Array([0x7b, 0xff, 0x7d])),
  ]) {
    const { http } = transport([answer])
    await assert.rejects(http.append({ expectedSeq: 0, event }, new AbortController().signal), { failure: 'refused', message: MESSAGES.invalid })
  }
  const wrongVersion = transport([json(200, emptyRound)])
  await assert.rejects(wrongVersion.http.load(new AbortController().signal), { failure: 'refused' })
})

await test('an aborted request is not retried', async () => {
  const controller = new AbortController()
  const { http, waits } = transport([() => {
    controller.abort()
    throw new DOMException('aborted', 'AbortError')
  }])
  await assert.rejects(http.load(controller.signal), { name: 'AbortError' })
  assert.deepEqual(waits, [])
})
