// The review guide format, version 1 (docs/DESIGN.md "Review guides"). A
// guide is guide.json plus change.diff, the change as `git diff` writes it.
// Both are the publisher's untrusted bytes: this Schema is the only way
// guide.json enters the page. internal/review (Go) applies the same rules,
// and both run the shared fixtures in internal/review/testdata.
import { Schema } from 'effect'
import { REVIEW_LIMITS } from './limits.ts'
import { codePoints, isBlank, isGuideId, isMultiline, isRepositoryPath, isSingleLine, isTimestamp } from './text.ts'

export const GUIDE_FORMAT = 'redrop.review-guide'
export const GUIDE_VERSION = 1
/** The two members of a review artifact. */
export const GUIDE_FILE = 'guide.json'
export const DIFF_FILE = 'change.diff'

/** At most `max` code points, one line or multiline, and nonblank when required. */
const text = (max: number, options: { readonly single: boolean; readonly nonblank?: boolean }) =>
  Schema.String.check(Schema.makeFilter(value => {
    const length = codePoints(value)
    if (length > max) return `Expected at most ${max} characters, found ${length}`
    if (options.single && !isSingleLine(value)) return 'Expected one line without control, invisible or bidirectional characters'
    if (!options.single && !isMultiline(value)) return 'Expected no control characters other than line feeds and tabs, and no invisible or bidirectional characters'
    if (options.nonblank && isBlank(value)) return 'Expected text, not blank'
    return undefined
  }))

const line = (max: number) => text(max, { single: true, nonblank: true })
const title = line(REVIEW_LIMITS.titleChars)
const label = line(REVIEW_LIMITS.labelChars)
/** Multiline text (Markdown where the field says so), nonblank when required. */
const prose = (max: number, nonblank: boolean) => text(max, { single: false, nonblank })

/** Stable ids, so responses can name a stop or a question. */
export const GuideId = Schema.String.check(Schema.makeFilter(value => isGuideId(value)
  ? undefined
  : 'Expected an id of lowercase letters, digits and dashes (at most 64), starting with a letter or digit'))

export const Side = Schema.Literals(['new', 'old'])
export type Side = typeof Side.Type

export const Line = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: REVIEW_LIMITS.maxLine }))

/** A repository-relative path: the file's new path, or the old path of a deleted file. */
export const Path = Schema.String.check(Schema.makeFilter(value => isRepositoryPath(value, REVIEW_LIMITS.pathChars)
  ? undefined
  : 'Expected a repository-relative path without a/ or b/, ./, ../, backslashes or control characters'))

export const AttentionKind = Schema.Literals(['tradeoff', 'contract', 'product', 'risk', 'accessibility'])
export type AttentionKind = typeof AttentionKind.Type

const list = <S extends Schema.Top>(item: S, max: number) => Schema.Array(item).check(Schema.isMaxLength(max))

function duplicates(values: readonly string[]): string[] {
  const seen = new Set<string>()
  return values.filter(value => (seen.has(value) ? true : (seen.add(value), false)))
}

/** A call only a human maintainer can make. */
export const Attention = Schema.Struct({ kind: AttentionKind, note: prose(REVIEW_LIMITS.attentionChars, true) })
export type Attention = typeof Attention.Type

/** Lines of one side of one file, shown as a diff snippet. */
export const Excerpt = Schema.Struct({
  path: Path,
  side: Side,
  start: Line,
  end: Line,
  caption: Schema.optionalKey(prose(REVIEW_LIMITS.captionChars, false)),
}).check(Schema.makeFilter(excerpt => {
  if (excerpt.end < excerpt.start) return { path: ['end'], issue: 'Expected end to be at least start' }
  if (excerpt.end - excerpt.start >= REVIEW_LIMITS.excerptLines) {
    return { path: ['end'], issue: `Expected an excerpt of at most ${REVIEW_LIMITS.excerptLines} lines` }
  }
  return undefined
}))
export type Excerpt = typeof Excerpt.Type

export const StopFile = Schema.Struct({ path: Path, note: Schema.optionalKey(prose(REVIEW_LIMITS.fileNoteChars, false)) })
export type StopFile = typeof StopFile.Type

/** A remark anchored to one line, shown under it wherever the line is shown. */
export const Note = Schema.Struct({ path: Path, side: Side, line: Line, title: line(REVIEW_LIMITS.noteTitleChars), body: prose(REVIEW_LIMITS.noteBodyChars, false) })
export type Note = typeof Note.Type

/** One answer a question offers, and what choosing it means. */
export const QuestionOption = Schema.Struct({
  id: GuideId,
  label: line(REVIEW_LIMITS.optionLabelChars),
  consequence: line(REVIEW_LIMITS.optionConsequenceChars),
})
export type QuestionOption = typeof QuestionOption.Type

/**
 * A call for a reviewer who has never read this code: one self-contained sentence, the context a
 * newcomer needs (Markdown), and for a discrete choice up to four options with the recommended one.
 */
export const Question = Schema.Struct({
  id: GuideId,
  text: line(REVIEW_LIMITS.questionChars),
  context: prose(REVIEW_LIMITS.contextChars, true),
  options: list(QuestionOption, REVIEW_LIMITS.optionsPerQuestion),
  recommended: Schema.NullOr(GuideId),
}).check(Schema.makeFilter(question => {
  const issues: Schema.FilterIssue[] = []
  for (const id of duplicates(question.options.map(option => option.id))) issues.push({ path: ['options'], issue: `Option id "${id}" is used twice in this question` })
  if (question.recommended !== null && question.options.length === 0) issues.push({ path: ['recommended'], issue: 'Expected null when the question offers no options' })
  else if (question.recommended !== null && !question.options.some(option => option.id === question.recommended)) {
    issues.push({ path: ['recommended'], issue: "Expected the id of one of this question's options, or null" })
  }
  return issues
}))
export type Question = typeof Question.Type

export const Stop = Schema.Struct({
  id: GuideId,
  title,
  /** Plain text, one line: the one thing to notice in this stop. */
  headline: line(REVIEW_LIMITS.headlineChars),
  /** Markdown, about 50 words: preferably two to four short bullets. */
  summary: prose(REVIEW_LIMITS.summaryChars, true),
  attention: Schema.NullOr(Attention),
  excerpts: list(Excerpt, REVIEW_LIMITS.excerptsPerStop),
  files: list(StopFile, REVIEW_LIMITS.filesPerStop),
  notes: list(Note, REVIEW_LIMITS.notesPerStop),
  questions: list(Question, REVIEW_LIMITS.questionsPerStop),
}).check(Schema.makeFilter(stop => {
  const issues: Schema.FilterIssue[] = []
  if (stop.excerpts.length === 0 && stop.files.length === 0) issues.push({ path: [], issue: 'A stop needs at least one excerpt or changed file' })
  for (const path of duplicates(stop.files.map(file => file.path))) issues.push({ path: ['files'], issue: `The stop lists "${path}" twice` })
  return issues
}))
export type Stop = typeof Stop.Type

/** A branch, tag or commit the change is between. Without a sha, provenance is unverified. */
export const Ref = Schema.Struct({
  label,
  sha: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, { message: 'Expected a full lowercase commit id (40 or 64 hex digits)' }))),
})
export type Ref = typeof Ref.Type

/** RFC 3339 with Z or an offset, naming a real date and time. */
export const Timestamp = Schema.String.check(Schema.makeFilter(value => isTimestamp(value)
  ? undefined
  : 'Expected an RFC 3339 timestamp such as 2026-12-14T09:30:00Z'))

export const DiffSha256 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/, { message: "Expected the SHA-256 of change.diff's exact bytes, 64 lowercase hex digits" }))


export const Guide = Schema.Struct({
  format: Schema.Literal(GUIDE_FORMAT),
  version: Schema.Literal(GUIDE_VERSION),
  title,
  /** Plain text, one line: the whole change in a sentence, shown first. */
  tldr: line(REVIEW_LIMITS.tldrChars),
  /** Markdown: at most three sentences after the tldr. */
  overview: prose(REVIEW_LIMITS.overviewChars, true),
  repository: Schema.optionalKey(label),
  base: Ref,
  head: Ref,
  generatedAt: Timestamp,
  diffSha256: DiffSha256,
  author: Schema.optionalKey(label),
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
