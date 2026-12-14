// Words the page uses for the guide's and the reviewer's values, in one
// place so the stop list, the stop view and the finish dialog agree.
import type { AttentionKind } from '../contract/guide.ts'
import type { ReviewVerdict, StopVerdict } from '../contract/events.ts'
import type { FileStatus } from '../diff/types.ts'

export const ATTENTION_LABELS: Readonly<Record<AttentionKind, string>> = {
  tradeoff: 'A tradeoff to weigh',
  contract: 'A contract to check',
  product: 'A product call',
  risk: 'A risk to judge',
  accessibility: 'An accessibility call',
}

/** Short forms for chips and the stop list. */
export const ATTENTION_SHORT: Readonly<Record<AttentionKind, string>> = {
  tradeoff: 'Tradeoff',
  contract: 'Contract',
  product: 'Product',
  risk: 'Risk',
  accessibility: 'Accessibility',
}

export const STOP_VERDICT_LABELS: Readonly<Record<StopVerdict, string>> = {
  'looks-good': 'Looks good',
  'needs-changes': 'Needs changes',
  'question': 'Has a question',
}

export const REVIEW_VERDICT_LABELS: Readonly<Record<ReviewVerdict, string>> = {
  'approve': 'Approve',
  'request-changes': 'Request changes',
  'comment': 'Comment',
}

export const REVIEW_VERDICT_HINTS: Readonly<Record<ReviewVerdict, string>> = {
  'approve': 'The change can go in as it is.',
  'request-changes': 'The change needs work before it goes in.',
  'comment': 'Feedback without a decision.',
}

export const FILE_STATUS_LABELS: Readonly<Record<FileStatus, string>> = {
  added: 'Added',
  deleted: 'Deleted',
  modified: 'Modified',
  renamed: 'Renamed',
  copied: 'Copied',
}

/** "3 lines" / "1 line". */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`
}

/** "line 12" or "lines 12-18", with the side when it is the old one. */
export function lineRangeLabel(start: number, end: number, side: 'old' | 'new'): string {
  const lines = start === end ? `line ${start}` : `lines ${start}–${end}`
  return side === 'old' ? `${lines} (before)` : lines
}

export function formatTimestamp(iso: string, locale?: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}
