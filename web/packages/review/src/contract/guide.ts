// The review guide format, version 1 (docs/DESIGN.md "Review guides"). A
// guide is guide.json plus change.diff, the change as `git diff` writes it.
// Both are the publisher's untrusted bytes: this decoder is the only way
// guide.json enters the page. internal/review (Go) applies the same rules,
// and both run the shared fixtures in internal/review/testdata.
import { array, int, literal, nullOr, optional, refine, string, struct, type Infer, type Issue } from './decoder.ts'
import { REVIEW_LIMITS } from '@redrop/design/review-limits'
import { codePoints, isBlank, isGuideId, isMultiline, isRepositoryPath, isSingleLine, isTimestamp } from './text.ts'

export const GUIDE_FORMAT = 'redrop.review-guide'
export const GUIDE_VERSION = 1 as const
/** The two members of a review artifact. */
export const GUIDE_FILE = 'guide.json'
export const DIFF_FILE = 'change.diff'

/** At most `max` code points, one line or multiline, and nonblank when required. */
const text = (max: number, options: { readonly single: boolean; readonly nonblank?: boolean }) =>
  refine(string, value => {
    const length = codePoints(value)
    if (length > max) return `Expected at most ${max} characters, found ${length}`
    if (options.single && !isSingleLine(value)) return 'Expected one line without control, invisible or bidirectional characters'
    if (!options.single && !isMultiline(value)) return 'Expected no control characters other than line feeds and tabs, and no invisible or bidirectional characters'
    if (options.nonblank && isBlank(value)) return 'Expected text, not blank'
    return undefined
  })

const line = (max: number) => text(max, { single: true, nonblank: true })
const title = line(REVIEW_LIMITS.titleChars)
const label = line(REVIEW_LIMITS.labelChars)
/** Multiline text (Markdown where the field says so), nonblank when required. */
const prose = (max: number, nonblank: boolean) => text(max, { single: false, nonblank })

/** Stable ids, so responses can name a stop or a question. */
export const GuideId = refine(string, value => isGuideId(value)
  ? undefined
  : 'Expected an id of lowercase letters, digits and dashes (at most 64), starting with a letter or digit')

export const SIDES = ['new', 'old'] as const
export const Side = literal(...SIDES)
export type Side = Infer<typeof Side>

export const Line = int(1, REVIEW_LIMITS.maxLine)

/** A repository-relative path: the file's new path, or the old path of a deleted file. */
export const Path = refine(string, value => isRepositoryPath(value, REVIEW_LIMITS.pathChars)
  ? undefined
  : 'Expected a repository-relative path without a/ or b/, ./, ../, backslashes or control characters')

export const ATTENTION_KINDS = ['tradeoff', 'contract', 'product', 'risk', 'accessibility'] as const
export const AttentionKind = literal(...ATTENTION_KINDS)
export type AttentionKind = Infer<typeof AttentionKind>

function duplicates(values: readonly string[]): string[] {
  const seen = new Set<string>()
  return values.filter(value => (seen.has(value) ? true : (seen.add(value), false)))
}

/** A call only a human maintainer can make. */
export const Attention = struct({ kind: AttentionKind, note: prose(REVIEW_LIMITS.attentionChars, true) })
export type Attention = Infer<typeof Attention>

/** An anchored range: end at least start, and at most `lines` lines. */
const range = (lines: number, message: string) => (value: { readonly start: number; readonly end: number }): readonly Issue[] | undefined => {
  if (value.end < value.start) return [{ path: ['end'], message: 'Expected end to be at least start' }]
  if (value.end - value.start >= lines) return [{ path: ['end'], message }]
  return undefined
}

/** Lines of one side of one file, shown as a diff snippet. */
export const Excerpt = refine(struct({
  path: Path,
  side: Side,
  start: Line,
  end: Line,
  caption: optional(prose(REVIEW_LIMITS.captionChars, false)),
}), range(REVIEW_LIMITS.excerptLines, `Expected an excerpt of at most ${REVIEW_LIMITS.excerptLines} lines`))
export type Excerpt = Infer<typeof Excerpt>

export const StopFile = struct({ path: Path, note: optional(prose(REVIEW_LIMITS.fileNoteChars, false)) })
export type StopFile = Infer<typeof StopFile>

/** A remark anchored to one line, shown under it wherever the line is shown. */
export const Note = struct({ path: Path, side: Side, line: Line, title: line(REVIEW_LIMITS.noteTitleChars), body: prose(REVIEW_LIMITS.noteBodyChars, false) })
export type Note = Infer<typeof Note>

/** One answer a question offers, and what choosing it means. */
export const QuestionOption = struct({
  id: GuideId,
  label: line(REVIEW_LIMITS.optionLabelChars),
  consequence: line(REVIEW_LIMITS.optionConsequenceChars),
})
export type QuestionOption = Infer<typeof QuestionOption>

/**
 * A call for a reviewer who has never read this code: one self-contained sentence, the context a
 * newcomer needs (Markdown), and for a discrete choice up to four options with the recommended one.
 */
export const Question = refine(struct({
  id: GuideId,
  text: line(REVIEW_LIMITS.questionChars),
  context: prose(REVIEW_LIMITS.contextChars, true),
  options: array(QuestionOption, { max: REVIEW_LIMITS.optionsPerQuestion }),
  recommended: nullOr(GuideId),
}), question => {
  const issues: Issue[] = []
  for (const id of duplicates(question.options.map(option => option.id))) issues.push({ path: ['options'], message: `Option id "${id}" is used twice in this question` })
  if (question.recommended !== null && question.options.length === 0) issues.push({ path: ['recommended'], message: 'Expected null when the question offers no options' })
  else if (question.recommended !== null && !question.options.some(option => option.id === question.recommended)) {
    issues.push({ path: ['recommended'], message: "Expected the id of one of this question's options, or null" })
  }
  return issues
})
export type Question = Infer<typeof Question>

export const Stop = refine(struct({
  id: GuideId,
  title,
  /** Plain text, one line: the one thing to notice in this stop. */
  headline: line(REVIEW_LIMITS.headlineChars),
  /** Markdown, about 50 words: preferably two to four short bullets. */
  summary: prose(REVIEW_LIMITS.summaryChars, true),
  attention: nullOr(Attention),
  excerpts: array(Excerpt, { max: REVIEW_LIMITS.excerptsPerStop }),
  files: array(StopFile, { max: REVIEW_LIMITS.filesPerStop }),
  notes: array(Note, { max: REVIEW_LIMITS.notesPerStop }),
  questions: array(Question, { max: REVIEW_LIMITS.questionsPerStop }),
}), stop => {
  const issues: Issue[] = []
  if (stop.excerpts.length === 0 && stop.files.length === 0) issues.push({ path: [], message: 'A stop needs at least one excerpt or changed file' })
  for (const path of duplicates(stop.files.map(file => file.path))) issues.push({ path: ['files'], message: `The stop lists "${path}" twice` })
  return issues
})
export type Stop = Infer<typeof Stop>

const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const SHA256 = /^[0-9a-f]{64}$/

/** A branch, tag or commit the change is between. Without a sha, provenance is unverified. */
export const Ref = struct({
  label,
  sha: optional(refine(string, value => COMMIT_ID.test(value) ? undefined : 'Expected a full lowercase commit id (40 or 64 hex digits)')),
})
export type Ref = Infer<typeof Ref>

/** RFC 3339 with Z or an offset, naming a real date and time. */
export const Timestamp = refine(string, value => isTimestamp(value)
  ? undefined
  : 'Expected an RFC 3339 timestamp such as 2026-12-14T09:30:00Z')

export const DiffSha256 = refine(string, value => SHA256.test(value) ? undefined : "Expected the SHA-256 of change.diff's exact bytes, 64 lowercase hex digits")

export const Guide = refine(struct({
  format: literal(GUIDE_FORMAT),
  version: literal(GUIDE_VERSION),
  title,
  /** Plain text, one line: the whole change in a sentence, shown first. */
  tldr: line(REVIEW_LIMITS.tldrChars),
  /** Markdown: at most three sentences after the tldr. */
  overview: prose(REVIEW_LIMITS.overviewChars, true),
  repository: optional(label),
  base: Ref,
  head: Ref,
  generatedAt: Timestamp,
  diffSha256: DiffSha256,
  author: optional(label),
  stops: array(Stop, { min: 1, max: REVIEW_LIMITS.stops }),
}), guide => {
  const issues: Issue[] = []
  for (const id of duplicates(guide.stops.map(stop => stop.id))) {
    issues.push({ path: ['stops'], message: `Stop id "${id}" is used twice` })
  }
  for (const id of duplicates(guide.stops.flatMap(stop => stop.questions.map(question => question.id)))) {
    issues.push({ path: ['stops'], message: `Question id "${id}" is used twice` })
  }
  return issues
})
export type Guide = Infer<typeof Guide>
