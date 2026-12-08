import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  decodeHighlightRequest,
  decodeHighlightResponse,
  encodeHighlightRequest,
  encodeHighlightResponse,
  highlightInputFailure,
  verifyTokenSpans,
  type HighlightRequest,
} from './highlight-protocol'
import { utf8Bytes } from './policy'

const request: HighlightRequest = { type: 'highlight', id: 7, language: 'go', source: 'package main\n' }
const wholeSource = [{ role: 'plain', text: request.source }] as const

function singleCharacterSpans(source: string): { role: string; text: string }[] {
  return source.split('').map(text => ({ role: 'plain', text }))
}

await test('requests are validated and re-encoded with only the known fields', () => {
  assert.deepEqual(decodeHighlightRequest(request), { ok: true, value: request })
  assert.deepEqual(encodeHighlightRequest({ ...request, extra: 'dropped' } as HighlightRequest), request)
  assert.deepEqual(decodeHighlightRequest({ ...request, language: 'html' }), { ok: false, reason: 'unsupported-language' })
  for (const id of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '7', null]) {
    assert.deepEqual(decodeHighlightRequest({ ...request, id }), { ok: false, reason: 'invalid-request' }, String(id))
  }
  for (const value of [null, undefined, 'highlight', [], { ...request, type: 'other' }, { ...request, source: 1 }]) {
    assert.deepEqual(decodeHighlightRequest(value), { ok: false, reason: 'invalid-request' })
  }
  assert.throws(() => encodeHighlightRequest({ ...request, language: 'html' } as unknown as HighlightRequest), TypeError)
})

await test('input bounds count UTF-8 bytes, and CRLF is one separator', () => {
  assert.equal(highlightInputFailure('a'.repeat(16384)), null)
  assert.equal(highlightInputFailure('a'.repeat(16385)), 'line-too-large')
  assert.equal(highlightInputFailure('é'.repeat(8192)), null)
  assert.equal(highlightInputFailure('é'.repeat(8193)), 'line-too-large')
  assert.equal(highlightInputFailure('😀'.repeat(4096)), null)
  assert.equal(highlightInputFailure('😀'.repeat(4097)), 'line-too-large')
  assert.equal(highlightInputFailure(`${'a'.repeat(16384)}\r\n${'a'.repeat(16385)}`), 'line-too-large')
  const full = `${'a'.repeat(16382)}\r\n`.repeat(16)
  assert.equal(utf8Bytes(full), 256 * 1024)
  assert.equal(highlightInputFailure(full), null)
  assert.equal(highlightInputFailure(`${full}x`), 'file-too-large')
  assert.equal(highlightInputFailure(`${'é'.repeat(8191)}\r\n`.repeat(16) + 'é'), 'file-too-large')
  assert.deepEqual(decodeHighlightRequest({ ...request, source: 'a'.repeat(256 * 1024 + 1) }), { ok: false, reason: 'file-too-large' })
})

await test('spans must concatenate to the exact source with enumerated roles', () => {
  assert.deepEqual(verifyTokenSpans(wholeSource, request.source), { ok: true, value: wholeSource })
  assert.deepEqual(verifyTokenSpans([], ''), { ok: true, value: [] })
  const split = [{ role: 'keyword', text: 'package' }, { role: 'plain', text: ' main\n' }]
  assert.equal(verifyTokenSpans(split, request.source).ok, true)
  const invalid: unknown[] = [
    null, {}, 'package main\n', [], [{ role: 'plain', text: 'changed\n' }], [{ role: 'plain', text: 'package' }],
    [{ role: 'plain', text: `${request.source}extra` }], [{ role: 'plain', text: '' }, ...wholeSource],
    [{ role: 'onclick', text: request.source }], [{ role: 'constructor', text: request.source }], [{ role: 1, text: request.source }],
    [{ text: request.source }], [{ role: 'plain', text: 1 }], [null], [[]],
  ]
  for (const spans of invalid) assert.deepEqual(verifyTokenSpans(spans, request.source), { ok: false, reason: 'invalid-output' }, JSON.stringify(spans))
})

await test('verified spans copy only role and text', () => {
  const checked = verifyTokenSpans([{ role: 'plain', text: request.source, className: 'evil', html: '<b>' }], request.source)
  assert.deepEqual(checked, { ok: true, value: wholeSource })
})

await test('the span count is capped at 100,000', () => {
  // Short lines keep this input within the line-size bound, so only the span cap is exercised.
  const atLimit = 'a\n'.repeat(50_000)
  assert.equal(verifyTokenSpans(singleCharacterSpans(atLimit), atLimit).ok, true)
  const overLimit = `${atLimit}a`
  assert.deepEqual(verifyTokenSpans(singleCharacterSpans(overLimit), overLimit), { ok: false, reason: 'too-many-spans' })
})

await test('a source that already breaks a bound never verifies', () => {
  const tooLarge = 'a'.repeat(16385)
  assert.deepEqual(verifyTokenSpans([{ role: 'plain', text: tooLarge }], tooLarge), { ok: false, reason: 'line-too-large' })
})

await test('responses must answer this request and carry valid spans or a known failure', () => {
  const result = { type: 'result', id: 7, spans: wholeSource } as const
  assert.deepEqual(decodeHighlightResponse(result, request), { ok: true, value: result })
  assert.deepEqual(encodeHighlightResponse(result, request), result)
  const failure = { type: 'error', id: 7, reason: 'lexer-failed' } as const
  assert.deepEqual(decodeHighlightResponse(failure, request), { ok: true, value: failure })
  assert.equal(decodeHighlightResponse({ ...result, id: 8 }, request).ok, false)
  assert.equal(decodeHighlightResponse({ type: 'error', id: 7, reason: '<script>' }, request).ok, false)
  assert.equal(decodeHighlightResponse({ type: 'other', id: 7 }, request).ok, false)
  assert.equal(decodeHighlightResponse({ ...result, spans: [{ role: 'plain', text: 'other' }] }, request).ok, false)
  assert.equal(decodeHighlightResponse(null, request).ok, false)
  assert.throws(() => encodeHighlightResponse({ ...result, id: 8 }, request), TypeError)
})
