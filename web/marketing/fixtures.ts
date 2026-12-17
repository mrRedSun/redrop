// The landing page's data islands: JSON the server wrote into
// <script type="application/json"> elements from its fixtures
// (internal/content/marketing). Decoding is strict about shape, so a fixture
// that drifts from the components' row types fails here, not in a render.
// The reader is hand-written so the lazy chunk does not carry the dashboard's
// Effect Schemas; scripts/marketing-fixtures.test.ts holds its output to them,
// and internal/content/marketing/wire_test.go holds the JSON to pkg/api.
import type { ArtifactRow } from '@/features/artifacts/components/artifact-table'
import type { CommentRow } from '@/features/artifacts/components/feedback-thread'
import type { VersionRow } from '@/features/artifacts/components/version-list'
import { ARTIFACT_KINDS, ARTIFACT_STATUSES } from '@/features/artifacts/model'

export interface ReviewIsland {
  readonly guide: Uint8Array
  readonly diff: Uint8Array
  readonly replies: Replies
}

export interface Replies {
  readonly markdown: ReadonlyArray<{ readonly source: string; readonly html: string }>
  readonly highlight: ReadonlyArray<{ readonly language: string; readonly source: string; readonly spans: unknown }>
}

export interface DashboardIsland {
  /** Epoch ms every relative time counts from. */
  readonly now: number
  readonly artifacts: readonly ArtifactRow[]
  readonly versions: readonly VersionRow[]
  readonly comments: readonly CommentRow[]
}

type Json = Record<string, unknown>

function island(doc: Document, id: string): unknown {
  const text = doc.getElementById(id)?.textContent
  if (!text) throw new Error(`missing data island ${id}`)
  return JSON.parse(text) as unknown
}

const record = (value: unknown, what: string): Json => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${what} is not an object`)
  return value as Json
}
const list = (value: unknown, what: string): unknown[] => {
  if (!Array.isArray(value)) throw new Error(`${what} is not a list`)
  return value
}
const text = (o: Json, key: string): string => {
  if (typeof o[key] !== 'string') throw new Error(`${key} is not text`)
  return o[key]
}
const count = (o: Json, key: string): number => {
  if (typeof o[key] !== 'number' || !Number.isInteger(o[key])) throw new Error(`${key} is not a whole number`)
  return o[key]
}
const flag = (o: Json, key: string): boolean => {
  if (typeof o[key] !== 'boolean') throw new Error(`${key} is not true or false`)
  return o[key]
}
const date = (o: Json, key: string): Date => {
  const at = new Date(text(o, key))
  if (Number.isNaN(at.getTime())) throw new Error(`${key} is not a time`)
  return at
}
const maybeDate = (o: Json, key: string): Date | null => (o[key] === null ? null : date(o, key))
const oneOf = <T extends string>(values: readonly T[], o: Json, key: string): T => {
  const value = text(o, key)
  if (!values.includes(value as T)) throw new Error(`${key} ${value} is not one of ${values.join(', ')}`)
  return value as T
}

export function reviewIsland(doc: Document): ReviewIsland {
  const o = record(island(doc, 'mk-review-data'), 'review data')
  const replies = record(o.replies, 'replies')
  const encoder = new TextEncoder()
  return {
    guide: encoder.encode(text(o, 'guide')),
    diff: encoder.encode(text(o, 'diff')),
    replies: {
      markdown: list(replies.markdown, 'markdown replies').map(entry => {
        const r = record(entry, 'markdown reply')
        return { source: text(r, 'source'), html: text(r, 'html') }
      }),
      highlight: list(replies.highlight, 'highlight replies').map(entry => {
        const r = record(entry, 'highlight reply')
        return { language: text(r, 'language'), source: text(r, 'source'), spans: r.spans }
      }),
    },
  }
}

export function dashboardIsland(doc: Document): DashboardIsland {
  const o = record(island(doc, 'mk-dashboard-data'), 'dashboard data')
  return {
    now: date(o, 'now').getTime(),
    artifacts: list(o.artifacts, 'artifacts').map(entry => {
      const a = record(entry, 'artifact')
      return {
        id: text(a, 'id'), title: text(a, 'title'), kind: oneOf(ARTIFACT_KINDS, a, 'kind'), status: oneOf(ARTIFACT_STATUSES, a, 'status'),
        revoked_by_admin: flag(a, 'revoked_by_admin'), has_password: flag(a, 'has_password'), e2e: flag(a, 'e2e'), online: flag(a, 'online'),
        views: count(a, 'views'), max_views: count(a, 'max_views'), size: count(a, 'size'), expires_at: maybeDate(a, 'expires_at'),
      }
    }),
    versions: list(o.versions, 'versions').map(entry => {
      const v = record(entry, 'version')
      return {
        number: count(v, 'number'), size: count(v, 'size'), files: count(v, 'files'), note: text(v, 'note'), note_public: flag(v, 'note_public'),
        created_at: date(v, 'created_at'), token_name: text(v, 'token_name'), current: flag(v, 'current'),
      }
    }),
    comments: list(o.comments, 'comments').map(entry => {
      const c = record(entry, 'comment')
      const quote = c.quote === null ? null : record(c.quote, 'quote')
      return {
        id: text(c, 'id'), version: count(c, 'version'), page: text(c, 'page'), body: text(c, 'body'), name: text(c, 'name'),
        quote: quote && { exact: text(quote, 'exact'), prefix: text(quote, 'prefix'), suffix: text(quote, 'suffix') },
        created_at: date(c, 'created_at'), resolved_at: maybeDate(c, 'resolved_at'),
      }
    }),
  }
}
