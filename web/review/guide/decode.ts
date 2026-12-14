// Decoding a guide's two files into a review model, with every problem
// reported in terms the guide's author can fix: the file, where in it, and
// what was expected.
import { Result, Schema } from 'effect'
import { makeFormatterStandardSchemaV1 } from 'effect/SchemaIssue'
import { DIFF_FILE, GUIDE_FILE, Guide } from '../contract/guide.ts'
import { REVIEW_LIMITS } from '../contract/limits.ts'
import { parseUnifiedDiff } from '../diff/parse.ts'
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

function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

/** Decode guide.json's text. */
export function decodeGuide(text: string): Result.Result<Guide, readonly GuideProblem[]> {
  if (text.length > REVIEW_LIMITS.guideBytes || byteLength(text) > REVIEW_LIMITS.guideBytes) {
    return Result.fail([{ file: GUIDE_FILE, at: '', message: `The guide is larger than ${REVIEW_LIMITS.guideBytes} bytes` }])
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    const detail = error instanceof SyntaxError ? error.message : 'invalid JSON'
    return Result.fail([{ file: GUIDE_FILE, at: '', message: `Not valid JSON: ${detail}` }])
  }
  const decoded = decodeGuideValue(value)
  if (Result.isSuccess(decoded)) return Result.succeed(decoded.success)
  const { issues } = formatIssue(decoded.failure.issue)
  return Result.fail(issues.map(issue => ({ file: GUIDE_FILE, at: formatPath(issue.path), message: issue.message })))
}

/** Decode both files and resolve the guide against the change. Unresolved anchors are not errors: the page shows them. */
export function loadReview(guideText: string, diffText: string): ReviewLoad {
  const guide = decodeGuide(guideText)
  const diff = parseUnifiedDiff(diffText)
  const problems: GuideProblem[] = []
  if (Result.isFailure(guide)) problems.push(...guide.failure)
  if (!diff.ok) {
    problems.push({ file: DIFF_FILE, at: diff.error.line > 0 ? `line ${diff.error.line}` : '', message: diff.error.message })
  }
  if (Result.isFailure(guide) || !diff.ok) {
    return { ok: false, problems: problems.slice(0, MAX_PROBLEMS), total: problems.length }
  }
  return { ok: true, review: buildReview(guide.success, diff.diff) }
}
