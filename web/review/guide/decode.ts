// Decoding a guide's two files into a review model, with every problem
// reported in terms the guide's author can fix: the file, where in it, and
// what was expected. The rules are internal/review's (Go): a guide the
// server published loads here, and a guide that would not publish fails here
// with the same kind of problem, so the page fails read-only on any
// disagreement instead of showing a different review.
import { Result, Schema } from 'effect'
import { makeFormatterStandardSchemaV1 } from 'effect/SchemaIssue'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { DIFF_FILE, GUIDE_FILE, Guide } from '../contract/guide.ts'
import { REVIEW_LIMITS } from '../contract/limits.ts'
import { parseStrictJson, StrictJsonError } from '../contract/strict-json.ts'
import { parseUnifiedDiff } from '../diff/parse.ts'
import { excerptRows } from './anchors.ts'
import { buildReview, type ReviewModel } from './model.ts'

export interface GuideProblem {
  readonly file: typeof GUIDE_FILE | typeof DIFF_FILE
  /** Where in the file: a JSON path such as `stops[2].excerpts[0].end`, or `line 41`. Empty for the whole file. */
  readonly at: string
  readonly message: string
}

export type ReviewLoad =
  | { readonly ok: true; readonly review: ReviewModel }
  | { readonly ok: false; readonly problems: readonly GuideProblem[]; readonly total: number }

/** At most this many problems are listed; the rest are counted. */
export const MAX_PROBLEMS = 50

const decodeGuideValue = Schema.decodeUnknownResult(Guide, { errors: 'all', onExcessProperty: 'error' })
const formatIssue = makeFormatterStandardSchemaV1()
const fatalUtf8 = new TextDecoder('utf-8', { fatal: true })

type PathSegment = PropertyKey | { readonly key: PropertyKey }

export function formatPath(path: readonly PathSegment[] | undefined): string {
  let out = ''
  for (const segment of path ?? []) {
    const key = typeof segment === 'object' ? segment.key : segment
    if (typeof key === 'number') out += `[${key}]`
    else out += out === '' ? String(key) : `.${String(key)}`
  }
  return out
}

/** Decode guide.json's text: bounded, strict JSON (no duplicate names or lone surrogates), then the Schema. */
export function decodeGuide(text: string): Result.Result<Guide, readonly GuideProblem[]> {
  if (text.length > REVIEW_LIMITS.guideBytes || new TextEncoder().encode(text).byteLength > REVIEW_LIMITS.guideBytes) {
    return Result.fail([{ file: GUIDE_FILE, at: '', message: `The guide is larger than ${REVIEW_LIMITS.guideBytes} bytes` }])
  }
  let value: unknown
  try {
    value = parseStrictJson(text, REVIEW_LIMITS.jsonDepth)
  } catch (error) {
    const detail = error instanceof StrictJsonError ? error.message : 'invalid JSON'
    return Result.fail([{ file: GUIDE_FILE, at: '', message: `Not valid JSON: ${detail}` }])
  }
  const decoded = decodeGuideValue(value)
  if (Result.isSuccess(decoded)) return Result.succeed(decoded.success)
  const { issues } = formatIssue(decoded.failure.issue)
  return Result.fail(issues.map(issue => ({ file: GUIDE_FILE, at: formatPath(issue.path), message: issue.message })))
}

function decodeText(bytes: Uint8Array, file: GuideProblem['file']): string | GuideProblem {
  try {
    return fatalUtf8.decode(bytes)
  } catch {
    return { file, at: '', message: 'Not valid UTF-8' }
  }
}

/** Every excerpt, note and file must land in the change, in a file its stop lists. */
function anchorProblems(review: ReviewModel): GuideProblem[] {
  const problems: GuideProblem[] = []
  const add = (at: string, message: string) => problems.push({ file: GUIDE_FILE, at, message })
  for (const stop of review.stops) {
    const at = `stops[${stop.index}]`
    const listed = new Set(stop.stop.files.map(file => file.path))
    stop.files.forEach((file, index) => {
      if (!file.file) add(`${at}.files[${index}].path`, `The change has no file ${file.entry.path}; use the new path, or the old path of a deleted file`)
    })
    stop.excerpts.forEach((excerpt, index) => {
      const where = `${at}.excerpts[${index}]`
      if (!excerpt.file) add(`${where}.path`, `The change has no file ${excerpt.excerpt.path}`)
      else if (!listed.has(excerpt.excerpt.path)) add(`${where}.path`, `List ${excerpt.excerpt.path} in this stop's files too`)
      else if (excerpt.status === 'binary') add(`${where}.path`, `${excerpt.excerpt.path} is a binary file`)
      else if (excerpt.status !== 'ok') add(`${where}.end`, `The diff does not show every line of ${excerpt.excerpt.side} ${excerpt.excerpt.start}..${excerpt.excerpt.end}`)
    })
    if (excerptRows(stop.excerpts) > REVIEW_LIMITS.excerptRowsPerStop) add(`${at}.excerpts`, `The excerpts show more than ${REVIEW_LIMITS.excerptRowsPerStop} diff rows`)
    stop.notes.forEach((note, index) => {
      const where = `${at}.notes[${index}]`
      if (!note.file) add(`${where}.path`, `The change has no file ${note.note.path}`)
      else if (!listed.has(note.note.path)) add(`${where}.path`, `List ${note.note.path} in this stop's files too`)
      else if (note.status !== 'ok') add(`${where}.line`, `The diff does not show ${note.note.side} line ${note.note.line}`)
    })
  }
  return problems
}

function failed(problems: readonly GuideProblem[]): ReviewLoad {
  return { ok: false, problems: problems.slice(0, MAX_PROBLEMS), total: problems.length }
}

/**
 * Decode both files and bind them: guide.json's diffSha256 must be change.diff's exact bytes,
 * and every anchor must land. Both files decode as UTF-8 with errors fatal.
 */
export function loadReview(guideBytes: Uint8Array, diffBytes: Uint8Array): ReviewLoad {
  const problems: GuideProblem[] = []
  const guideText = decodeText(guideBytes, GUIDE_FILE)
  const diffText = diffBytes.byteLength > REVIEW_LIMITS.diffBytes
    ? { file: DIFF_FILE, at: '', message: `The diff is larger than ${REVIEW_LIMITS.diffBytes} bytes` } as const
    : decodeText(diffBytes, DIFF_FILE)
  const guide = typeof guideText === 'string' ? decodeGuide(guideText) : Result.fail([guideText])
  if (Result.isFailure(guide)) problems.push(...guide.failure)
  const diff = typeof diffText === 'string' ? parseUnifiedDiff(diffText) : null
  if (Result.isSuccess(guide) && diffBytes.byteLength <= REVIEW_LIMITS.diffBytes) {
    const digest = bytesToHex(sha256(diffBytes))
    if (digest !== guide.success.diffSha256) {
      problems.push({ file: GUIDE_FILE, at: 'diffSha256', message: `Does not match change.diff (sha256 ${digest}): the guide was written for other bytes` })
    }
  }
  if (typeof diffText !== 'string') problems.push(diffText)
  else if (diff && !diff.ok) {
    problems.push({ file: DIFF_FILE, at: diff.error.line > 0 ? `line ${diff.error.line}` : '', message: diff.error.message })
  }
  if (problems.length > 0 || Result.isFailure(guide) || !diff?.ok) return failed(problems)
  const review = buildReview(guide.success, diff.diff)
  const anchors = anchorProblems(review)
  return anchors.length > 0 ? failed(anchors) : { ok: true, review }
}

/** loadReview for text, as tests and fixtures hold it. */
export function loadReviewText(guide: string, diff: string): ReviewLoad {
  const encoder = new TextEncoder()
  return loadReview(encoder.encode(guide), encoder.encode(diff))
}
