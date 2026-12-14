import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Result } from 'effect'
import { decodeGuide, formatPath, loadReview, loadReviewText } from './decode.ts'
import { tinyDiffText, tinyGuideText, tinyGuideValue } from '../testdata/fixtures.ts'

function problemsOf(value: unknown) {
  const result = decodeGuide(JSON.stringify(value))
  assert.ok(Result.isFailure(result), 'expected the guide to be refused')
  return result.failure
}

await test('the tiny guide decodes with its stable ids', () => {
  const result = decodeGuide(tinyGuideText)
  assert.ok(Result.isSuccess(result))
  assert.deepEqual(result.success.stops.map(stop => stop.id), ['default-name', 'docs'])
  assert.equal(result.success.stops[0]!.questions[0]!.id, 'spaces')
})

await test('invalid JSON, duplicate names, lone surrogates and oversized guides are refused before decoding', () => {
  for (const [text, pattern] of [
    ['{"format":', /^Not valid JSON/],
    ['{"title":"a","title":"b"}', /appears twice/],
    ['{"title":"\\ud800"}', /lone surrogate/],
    ['{} {}', /after the JSON value/],
    [' '.repeat(1024 * 1024 + 1), /larger than/],
  ] as const) {
    const result = decodeGuide(text)
    assert.ok(Result.isFailure(result), text.slice(0, 40))
    assert.match(result.failure[0]!.message, pattern)
  }
})

await test('every problem is reported with its JSON path', () => {
  const guide = tinyGuideValue()
  guide.version = 2
  guide.stops[0]!.title = ''
  guide.stops[0]!.attention = { kind: 'vibe', note: 'x' }
  ;(guide.stops[0]!.excerpts as Record<string, unknown>[])[0]!.end = 1
  guide.stops[1]!.id = 'Not An Id'
  guide.surprise = true
  const problems = problemsOf(guide)
  const at = problems.map(problem => problem.at)
  for (const path of ['version', 'stops[0].title', 'stops[0].attention.kind', 'stops[0].excerpts[0].end', 'stops[1].id', 'surprise']) {
    assert.ok(at.includes(path), `missing a problem at ${path}: ${JSON.stringify(problems)}`)
  }
  assert.ok(problems.every(problem => problem.file === 'guide.json' && problem.message !== ''))
})

await test('ids must be unique, stops non-empty and excerpts bounded', () => {
  const guide = tinyGuideValue()
  guide.stops[1]!.id = 'default-name'
  guide.stops[1]!.questions = [{ id: 'spaces', text: 'Again?', context: 'Again.', options: [], recommended: null }]
  const messages = problemsOf(guide).map(problem => problem.message)
  assert.ok(messages.includes('Stop id "default-name" is used twice'))
  assert.ok(messages.includes('Question id "spaces" is used twice'))
  assert.equal(problemsOf({ ...tinyGuideValue(), stops: [] })[0]!.at, 'stops')
  const long = tinyGuideValue()
  ;(long.stops[0]!.excerpts as Record<string, unknown>[])[0]!.end = 1000
  assert.match(problemsOf(long).map(problem => problem.message).join('\n'), /at most 400 lines/)
})

await test('lengths count code points, as the server does', () => {
  const fits = tinyGuideValue()
  fits.title = '\u{1F600}'.repeat(200)
  assert.ok(Result.isSuccess(decodeGuide(JSON.stringify(fits))))
  const over = tinyGuideValue()
  over.title = '\u{1F600}'.repeat(201)
  assert.match(problemsOf(over)[0]!.message, /at most 200 characters/)
})

await test('timestamps and commit ids are checked, optional labels may be absent', () => {
  const guide = tinyGuideValue()
  guide.generatedAt = '2026-02-30T09:30:00Z'
  ;(guide.head as Record<string, unknown>).sha = '213b02c'
  assert.deepEqual(problemsOf(guide).map(problem => problem.at).sort(), ['generatedAt', 'head.sha'])
  const minimal = tinyGuideValue()
  delete minimal.repository
  delete minimal.author
  delete (minimal.base as Record<string, unknown>).sha
  assert.ok(Result.isSuccess(decodeGuide(JSON.stringify(minimal))))
})

await test('loading reports guide and diff problems together, by file', () => {
  const result = loadReviewText('[]', 'diff --git nonsense\n')
  assert.ok(!result.ok)
  assert.deepEqual(result.problems.map(problem => [problem.file, problem.at]), [['guide.json', ''], ['change.diff', 'line 1']])
  assert.equal(result.total, 2)
})

await test('loading decodes UTF-8 with errors fatal and binds the digest', () => {
  const encoder = new TextEncoder()
  const bad = loadReview(encoder.encode(tinyGuideText), new Uint8Array([0x2b, 0xff, 0x0a]))
  assert.ok(!bad.ok)
  assert.ok(bad.problems.some(problem => problem.file === 'change.diff' && /UTF-8/.test(problem.message)))
  const stale = loadReviewText(tinyGuideText, tinyDiffText.replace('Says hello.', 'Says hi.'))
  assert.ok(!stale.ok)
  assert.equal(stale.problems[0]!.at, 'diffSha256')
})

await test('paths format as JSON paths', () => {
  assert.equal(formatPath(['stops', 2, 'excerpts', 0, 'end']), 'stops[2].excerpts[0].end')
  assert.equal(formatPath([{ key: 'title' }]), 'title')
  assert.equal(formatPath(undefined), '')
})

await test('a valid guide loads into a review model', () => {
  const result = loadReviewText(tinyGuideText, tinyDiffText)
  assert.ok(result.ok)
  assert.equal(result.review.stops.length, 2)
  assert.equal(result.review.diff.files.length, 7)
  assert.equal(result.review.unresolved, 0)
})
