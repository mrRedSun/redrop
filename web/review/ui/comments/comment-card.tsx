import { useState } from 'react'
import { PencilIcon, Trash2Icon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatTimestamp, lineRangeLabel } from '../../guide/labels.ts'
import { useDraft } from '../../hooks/use-drafts.ts'
import { useCommand } from '../../hooks/use-command.ts'
import { useReadOnly } from '../../hooks/review-context.ts'
import type { ReviewComment } from '../../responses/state.ts'
import { CommentComposer } from './comment-composer.tsx'

/** One of the reviewer's comments, editable and deletable until the review is finished. */
export function CommentCard({ comment, showTarget = false }: { readonly comment: ReviewComment; readonly showTarget?: boolean }) {
  const run = useCommand()
  const readOnly = useReadOnly()
  const draftKey = `edit:${comment.id}`
  const { draft, write } = useDraft(draftKey)
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const target = comment.target.kind === 'line'
    ? `${comment.target.path}, ${lineRangeLabel(comment.target.start, comment.target.end, comment.target.side)}`
    : null

  if (editing && !readOnly) {
    return (
      <div className="rounded-md border bg-card p-3">
        <CommentComposer
          draftKey={draftKey}
          label="Edit comment"
          initial={comment.body}
          submitLabel="Save"
          autoFocus
          onDone={() => setEditing(false)}
          command={body => ({ type: 'edit-comment', commentId: comment.id, body })}
        />
      </div>
    )
  }
  return (
    <article className="appear rounded-md border bg-card p-3 shadow-xs" aria-label="Your comment">
      <header className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">You</span>
        <time dateTime={comment.createdAt}>{formatTimestamp(comment.createdAt)}</time>
        {comment.editedAt && <span>(edited)</span>}
        {showTarget && target && <span className="font-mono">{target}</span>}
        {!readOnly && (
          <span className="ml-auto flex gap-1">
            {draft && <span className="self-center">Draft</span>}
            <Button variant="ghost" size="icon-xs" aria-label="Edit comment" onClick={() => setEditing(true)}><PencilIcon /></Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Delete comment"
              onClick={() => {
                const problem = run({ type: 'delete-comment', commentId: comment.id })
                setError(problem)
                if (!problem) write(null)
              }}
            >
              <Trash2Icon />
            </Button>
          </span>
        )}
      </header>
      <p className="whitespace-pre-wrap break-words">{comment.body}</p>
      {error && <p role="alert" className="mt-1 text-destructive text-xs">{error}</p>}
    </article>
  )
}
