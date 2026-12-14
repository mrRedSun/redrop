import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Result } from 'effect'
import { decodeGuide, formatPath, loadReview } from './decode.ts'
import { tinyDiffText, tinyGuideText, tinyGuideValue } from '../testdata/fixtures.ts'

function problemsOf(value: unknown) {
  const result = decodeGuide(JSON.stringify(value))
  assert.ok(Result.isFailure(result), 'expected the guide to be refused')
  return result.failure
}

const textQuestion = { id: 'spaces', text: 'Keep spaces?', context: 'Names may be blank.', options: [], recommended: null }

await test('the tiny guide decodes with its stable ids', () => {
  const result = decodeGuide(tinyGuideText)
  assert.ok(Result.isSuccess(result))
  assert.deepEqual(result.success.stops.map(stop => stop.id), ['default-name', 'readme'])
  assert.equal(result.success.stops[0]!.questions[0]!.id, 'spaces')
})

await test('the two leads are required, single-line and measured in code points', () => {
  for (const value of [undefined, '', ' ', 'a\nb', 'a\rb', `a${String.fromCodePoint(8232)}b`]) {
    const guide = tinyGuideValue()
    guide.tldr = guide.stops[0]!.headline = value
    assert.deepEqual(problemsOf(guide).map(issue => issue.at), ['tldr', 'stops[0].headline'])
  }
  const guide = tinyGuideValue()
  guide.tldr = '💧'.repeat(200)
  guide.stops[0]!.headline = '💧'.repeat(160)
  assert.ok(Result.isSuccess(decodeGuide(JSON.stringify(guide))))
  guide.tldr += '!'
  guide.stops[0]!.headline += '!'
  assert.equal(problemsOf(guide).length, 2)
})

await test('the tour bounds prose, excerpts and decisions separately', () => {
  const guide = tinyGuideValue()
  const stop = guide.stops[0]!
  const over = (max: number) => 'x'.repeat(max + 1)
  guide.overview = over(3000)
  stop.summary = over(1500)
  stop.attention = { kind: 'risk', note: over(400) }
  stop.files = [{ path: 'a', note: over(300) }]
  stop.excerpts = [{ path: 'a', side: 'new', start: 1, end: 1, caption: over(200) }]
  stop.notes = [{ path: 'a', side: 'new', line: 1, title: over(120), body: over(1000) }]
  stop.questions = [{ ...textQuestion, text: over(300) }]
  assert.deepEqual(problemsOf(guide).map(issue => issue.at), ['overview', 'stops[0].summary',
    'stops[0].attention.note', 'stops[0].excerpts[0].caption', 'stops[0].files[0].note',
    'stops[0].notes[0].title', 'stops[0].notes[0].body', 'stops[0].questions[0].text'])
  const large = tinyGuideValue()
  const sample = large.stops[0]!
  sample.questions = Array.from({ length: 4 }, (_, i) => ({ ...textQuestion, id: `q${i}` }))
  sample.excerpts = Array(5).fill({ path: 'a', side: 'new', start: 1, end: 1 })
  assert.deepEqual(problemsOf(large).map(issue => issue.at), ['stops[0].excerpts', 'stops[0].questions'])
  large.stops = Array.from({ length: 13 }, (_, i) => ({ ...large.stops[1], id: `s${i}` }))
  assert.equal(problemsOf(large)[0]!.at, 'stops')
})

await test('recommendations and option ids are local to a question', () => {
  const guide = tinyGuideValue()
  const option = { id: 'trim', label: 'Trim', consequence: 'Blank names get the default.' }
  const choice = { ...textQuestion, id: 'other', options: [option], recommended: 'trim' }
  guide.stops[1]!.questions = [choice, { ...textQuestion, id: 'free' }]
  assert.ok(Result.isSuccess(decodeGuide(JSON.stringify(guide))))
  for (const [patch, path] of [
    [{ recommended: 'missing' }, 'recommended'], [{ options: [] }, 'recommended'],
    [{ options: [option, option] }, 'options'], [{ options: Array(5).fill(option) }, 'options'],
    [{ options: [{ ...option, id: '!' }] }, 'options[0].id'],
  ] as const) {
    guide.stops[1]!.questions = [{ ...choice, ...patch }]
    assert.equal(problemsOf(guide)[0]!.at, `stops[1].questions[0].${path}`)
  }
})

await test('question prose is required and counts Unicode code points', () => {
  const guide = tinyGuideValue()
  const prose = (length: number) => '💧'.repeat(length)
  const option = { id: 'trim', label: prose(80), consequence: prose(300) }
  const q = { ...textQuestion, text: prose(300), context: prose(800), options: [option] }
  guide.stops[0]!.questions = [q]
  assert.ok(Result.isSuccess(decodeGuide(JSON.stringify(guide))))
  for (const invalid of [(s: string) => s + '!', () => ' ']) {
    guide.stops[0]!.questions = [{ ...q, text: invalid(q.text), context: invalid(q.context),
      options: [{ ...option, label: invalid(option.label), consequence: invalid(option.consequence) }] }]
    assert.deepEqual(problemsOf(guide).map(issue => issue.at), ['text', 'context', 'options[0].label', 'options[0].consequence']
      .map(path => `stops[0].questions[0].${path}`))
  }
})

await test('invalid JSON and oversized guides are refused before decoding', () => {
  const invalid = decodeGuide('{"format":')
  assert.ok(Result.isFailure(invalid))
  assert.match(invalid.failure[0]!.message, /^Not valid JSON/)
  const huge = decodeGuide(' '.repeat(1024 * 1024 + 1))
  assert.ok(Result.isFailure(huge))
  assert.match(huge.failure[0]!.message, /larger than/)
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
  guide.stops[1]!.questions = [textQuestion]
  const messages = problemsOf(guide).map(problem => problem.message)
  assert.ok(messages.includes('Stop id "default-name" is used twice'))
  assert.ok(messages.includes('Question id "spaces" is used twice'))
  assert.equal(problemsOf({ ...tinyGuideValue(), stops: [] })[0]!.at, 'stops')
  const long = tinyGuideValue()
  ;(long.stops[0]!.excerpts as Record<string, unknown>[])[0]!.end = 1000
  assert.match(problemsOf(long).map(problem => problem.message).join('\n'), /at most 400 lines/)
})

await test('timestamps and commit ids are checked, optional labels may be absent', () => {
  const guide = tinyGuideValue()
  guide.generatedAt = 'yesterday'
  ;(guide.head as Record<string, unknown>).sha = 'NOT-HEX'
  assert.deepEqual(problemsOf(guide).map(problem => problem.at).sort(), ['generatedAt', 'head.sha'])
  const minimal = tinyGuideValue()
  delete minimal.repository
  delete minimal.author
  delete (minimal.base as Record<string, unknown>).sha
  assert.ok(Result.isSuccess(decodeGuide(JSON.stringify(minimal))))
})

await test('loading reports guide and diff problems together, by file', () => {
  const result = loadReview('[]', 'diff --git nonsense\n')
  assert.ok(!result.ok)
  assert.deepEqual(result.problems.map(problem => [problem.file, problem.at]), [['guide.json', ''], ['change.diff', 'line 1']])
  assert.equal(result.total, 2)
})

await test('paths format as JSON paths', () => {
  assert.equal(formatPath(['stops', 2, 'excerpts', 0, 'end']), 'stops[2].excerpts[0].end')
  assert.equal(formatPath([{ key: 'title' }]), 'title')
  assert.equal(formatPath(undefined), '')
})

await test('a valid guide loads into a review model', () => {
  const result = loadReview(tinyGuideText, tinyDiffText)
  assert.ok(result.ok)
  assert.equal(result.review.stops.length, 2)
  assert.equal(result.review.diff.files.length, 2)
})
