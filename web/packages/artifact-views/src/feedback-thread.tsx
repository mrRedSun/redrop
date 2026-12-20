import { StatusBadge } from '@redrop/ui/components/status-badge'
import { Badge } from '@redrop/ui/ui/badge'
import { Button } from '@redrop/ui/ui/button'
import { formatDate, relativeTime } from './format'
import { groupByVersion } from './model'

/** The fields one viewer comment shows. Every text field is untrusted viewer input. */
export interface CommentRow {
  readonly id: string
  readonly version: number
  readonly page: string
  readonly body: string
  readonly name: string
  readonly quote: { readonly exact: string; readonly prefix: string; readonly suffix: string } | null
  readonly created_at: Date
  readonly resolved_at: Date | null
}

interface FeedbackThreadProps<C extends CommentRow> {
  comments: ReadonlyArray<C>
  /** The artifact's current version, marked live. */
  liveVersion: number
  /** Resolve or reopen; without it, comments have no Resolve button. */
  onResolve?: (comment: C, resolved: boolean) => void
  /** Without it, comments have no Delete button. */
  onDelete?: (comment: C) => void
  /** Relative times are counted from here (epoch ms); defaults to the current time. */
  now?: number
}

/**
 * Viewer comments grouped by version, newest version first. Every field is
 * rendered as plain React text only (never HTML or Markdown).
 */
export function FeedbackThread<C extends CommentRow>({ comments, liveVersion, onResolve, onDelete, now }: FeedbackThreadProps<C>) {
  return (
    <div className="space-y-6">
      {groupByVersion(comments).map((group) => (
        <section key={group.version} className="space-y-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            Version {group.version}
            {group.version === liveVersion && <StatusBadge tone="success">live</StatusBadge>}
            <span className="text-muted-foreground font-normal">· {group.comments.length} comment(s)</span>
          </h3>
          {group.comments.map((c) => (
            <CommentCard
              key={c.id}
              comment={c}
              now={now}
              onResolve={onResolve && ((resolved) => onResolve(c, resolved))}
              onDelete={onDelete && (() => onDelete(c))}
            />
          ))}
        </section>
      ))}
    </div>
  )
}

function CommentCard({ comment: c, onResolve, onDelete, now }: { comment: CommentRow; onResolve?: (resolved: boolean) => void; onDelete?: () => void; now?: number }) {
  const resolved = c.resolved_at !== null
  return (
    <article className={`rounded-lg border bg-card p-4 ${resolved ? 'opacity-70' : ''}`}>
      <header className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-medium">{c.name || 'Anonymous'}</span>
        <span className="text-muted-foreground" title={formatDate(c.created_at)}>{relativeTime(c.created_at, now)}</span>
        <code className="bg-muted max-w-full truncate rounded px-1.5 py-0.5 text-xs" title={c.page}>{c.page}</code>
        {resolved && <Badge variant="outline">resolved {relativeTime(c.resolved_at, now)}</Badge>}
      </header>
      {c.quote && (
        <blockquote className="border-primary/40 text-muted-foreground mb-2 border-l-2 pl-3 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
          <span className="opacity-60">{c.quote.prefix}</span>
          <mark className="text-foreground bg-transparent font-medium">{c.quote.exact}</mark>
          <span className="opacity-60">{c.quote.suffix}</span>
        </blockquote>
      )}
      <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{c.body}</p>
      {(onResolve || onDelete) && (
        <div className="mt-3 flex gap-2">
          {onResolve && <Button size="sm" variant="outline" onClick={() => onResolve(!resolved)}>{resolved ? 'Reopen' : 'Resolve'}</Button>}
          {onDelete && <Button size="sm" variant="ghost" onClick={onDelete}>Delete</Button>}
        </div>
      )}
    </article>
  )
}
