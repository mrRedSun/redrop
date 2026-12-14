// The review guide format, version 1 (docs/DESIGN.md "Review guides").
// A guide is guide.json plus change.diff, the change as `git diff` writes
// it. Both are the publisher's untrusted bytes: this Schema is the only way
// guide.json enters the page.
import { Schema } from 'effect'
import { REVIEW_LIMITS } from './limits.ts'

export const GUIDE_FORMAT = 'redrop.review-guide'
export const GUIDE_VERSION = 1
/** File names inside a guide artifact. */
export const GUIDE_FILE = 'guide.json'
export const DIFF_FILE = 'change.diff'

const required = (max: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max))

/** Stable ids, so responses can name a stop or a question across guide revisions. */
export const GuideId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/, {
  message: 'Expected an id of lowercase letters, digits and dashes (at most 64), starting with a letter or digit',
}))

export const Side = Schema.Literals(['new', 'old'])
export type Side = typeof Side.Type

export const Line = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000_000 }))
export const Path = required(REVIEW_LIMITS.pathChars)

// Count code points, not UTF-16 units. Avoid allocating an array for an oversized field.
function prose(max: number, required = false, singleLine = false) {
  return Schema.String.check(Schema.makeFilter(value => {
    if (required && !value.trim()) return 'Expected non-empty text'
    if (singleLine && /[\r\n\u0085\p{Zl}\p{Zp}]/u.test(value)) return 'Expected one line'
    if (value.length > max * 2 || [...value].length > max) return `Expected at most ${max} characters`
    return undefined
  }))
}

export const AttentionKind = Schema.Literals(['tradeoff', 'contract', 'product', 'risk', 'accessibility'])
export type AttentionKind = typeof AttentionKind.Type

/** A call only a human maintainer can make. */
export const Attention = Schema.Struct({
  kind: AttentionKind,
  note: prose(REVIEW_LIMITS.attentionChars, true),
})
export type Attention = typeof Attention.Type

/** Lines of one side of one file, shown as a diff snippet. */
export const Excerpt = Schema.Struct({
  path: Path,
  side: Side,
  start: Line,
  end: Line,
  caption: Schema.optionalKey(prose(REVIEW_LIMITS.captionChars)),
}).check(Schema.makeFilter(excerpt => {
  if (excerpt.end < excerpt.start) return { path: ['end'], issue: 'Expected end to be at least start' }
  if (excerpt.end - excerpt.start >= REVIEW_LIMITS.excerptLines) {
    return { path: ['end'], issue: `Expected an excerpt of at most ${REVIEW_LIMITS.excerptLines} lines` }
  }
  return undefined
}))
export type Excerpt = typeof Excerpt.Type

export const StopFile = Schema.Struct({
  path: Path,
  note: Schema.optionalKey(prose(REVIEW_LIMITS.fileNoteChars)),
})
export type StopFile = typeof StopFile.Type

/** A remark anchored to one line, shown under it wherever the line is shown. */
export const Note = Schema.Struct({
  path: Path,
  side: Side,
  line: Line,
  title: prose(REVIEW_LIMITS.noteTitleChars, true),
  body: prose(REVIEW_LIMITS.noteBodyChars),
})
export type Note = typeof Note.Type

export const QuestionOption = Schema.Struct({
  id: GuideId,
  label: prose(REVIEW_LIMITS.optionLabelChars, true),
  consequence: prose(REVIEW_LIMITS.consequenceChars, true),
})

export const Question = Schema.Struct({
  id: GuideId,
  text: prose(REVIEW_LIMITS.questionChars, true, true),
  context: prose(REVIEW_LIMITS.contextChars, true),
  options: Schema.Array(QuestionOption).check(Schema.isMaxLength(REVIEW_LIMITS.optionsPerQuestion)),
  recommended: Schema.NullOr(GuideId),
}).check(Schema.makeFilter(question => {
  const ids = question.options.map(option => option.id)
  const issues: Schema.FilterIssue[] = []
  for (const id of duplicates(ids)) {
    issues.push({ path: ['options'], issue: `Option id "${id}" is used twice` })
  }
  if (question.recommended !== null && !ids.includes(question.recommended)) {
    issues.push({ path: ['recommended'], issue: 'Expected an option id from this question or null' })
  }
  return issues
}))
export type Question = typeof Question.Type

export const Stop = Schema.Struct({
  id: GuideId,
  title: required(REVIEW_LIMITS.titleChars),
  headline: prose(REVIEW_LIMITS.headlineChars, true, true),
  summary: prose(REVIEW_LIMITS.summaryChars),
  attention: Schema.NullOr(Attention),
  excerpts: Schema.Array(Excerpt).check(Schema.isMaxLength(REVIEW_LIMITS.excerptsPerStop)),
  files: Schema.Array(StopFile).check(Schema.isMaxLength(REVIEW_LIMITS.filesPerStop)),
  notes: Schema.Array(Note).check(Schema.isMaxLength(REVIEW_LIMITS.notesPerStop)),
  questions: Schema.Array(Question).check(Schema.isMaxLength(REVIEW_LIMITS.questionsPerStop)),
})
export type Stop = typeof Stop.Type

/** A branch, tag or commit the change is between. */
export const Ref = Schema.Struct({
  label: required(REVIEW_LIMITS.labelChars),
  sha: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,64}$/, { message: 'Expected a lowercase hex commit id' }))),
})
export type Ref = typeof Ref.Type

/** RFC 3339 in UTC or with an offset, as `date -u +%Y-%m-%dT%H:%M:%SZ` and `toISOString` write it. */
export const Timestamp = Schema.String.check(Schema.isPattern(
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/,
  { message: 'Expected an RFC 3339 timestamp such as 2026-12-14T09:30:00Z' },
))

function duplicates(values: readonly string[]): string[] {
  const seen = new Set<string>()
  return values.filter(value => (seen.has(value) ? true : (seen.add(value), false)))
}

export const Guide = Schema.Struct({
  format: Schema.Literal(GUIDE_FORMAT),
  version: Schema.Literal(GUIDE_VERSION),
  title: required(REVIEW_LIMITS.titleChars),
  tldr: prose(REVIEW_LIMITS.tldrChars, true, true),
  overview: prose(REVIEW_LIMITS.overviewChars),
  repository: Schema.optionalKey(required(REVIEW_LIMITS.labelChars)),
  base: Ref,
  head: Ref,
  generatedAt: Timestamp,
  author: Schema.optionalKey(required(REVIEW_LIMITS.labelChars)),
  stops: Schema.Array(Stop).check(Schema.isMinLength(1), Schema.isMaxLength(REVIEW_LIMITS.stops)),
}).check(Schema.makeFilter(guide => {
  const issues: Schema.FilterIssue[] = []
  for (const id of duplicates(guide.stops.map(stop => stop.id))) {
    issues.push({ path: ['stops'], issue: `Stop id "${id}" is used twice` })
  }
  for (const id of duplicates(guide.stops.flatMap(stop => stop.questions.map(question => question.id)))) {
    issues.push({ path: ['stops'], issue: `Question id "${id}" is used twice` })
  }
  return issues
}))
export type Guide = typeof Guide.Type
