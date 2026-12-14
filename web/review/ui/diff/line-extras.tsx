import { endsAt } from '../../diff/selection.ts'
import { lineAnchor, type DiffFile, type DiffLine } from '../../diff/types.ts'
import { lineRangeLabel } from '../../guide/labels.ts'
import type { PlacedNote } from '../../guide/model.ts'
import { useLineSelection } from '../../hooks/use-line-selection.ts'
import type { ReviewComment } from '../../responses/state.ts'
import { CommentCard } from '../comments/comment-card.tsx'
import { CommentComposer } from '../comments/comment-composer.tsx'
import { GuideNote } from './guide-note.tsx'

export interface LineExtrasProps {
  readonly table: string
  readonly file: DiffFile
  readonly line: DiffLine
  readonly stopId: string
  readonly notes: readonly PlacedNote[]
  readonly comments: readonly ReviewComment[]
}

/** What sits under a line: the guide's notes, the reviewer's thread, and the new-comment box. */
export function LineExtras({ table, file, line, stopId, notes, comments }: LineExtrasProps) {
  const { active, setActive } = useLineSelection()
  const selection = active?.table === table && active.composer ? active.range : null
  const anchor = lineAnchor(line)
  const composing = endsAt(selection, file.path, anchor.side, anchor.line) && selection !== null
  if (notes.length === 0 && comments.length === 0 && !composing) return null

  return (
    <tr>
      <td colSpan={2} className="border-y bg-background p-0 font-sans text-sm">
        {/* Stays in view while the code scrolls sideways. */}
        <div className="sticky left-0 grid w-[100cqw] max-w-full gap-2 p-2">
          {notes.map((placed, index) => <GuideNote key={index} note={placed.note.note} />)}
          {comments.map(comment => <CommentCard key={comment.id} comment={comment} />)}
          {composing && (
            <div className="appear rounded-md border bg-card p-3">
              <p className="mb-2 text-xs text-muted-foreground">
                Comment on <span className="font-mono">{file.path}</span>, {lineRangeLabel(selection.start, selection.end, selection.side)}
              </p>
              <CommentComposer
                draftKey={JSON.stringify([stopId, file.path, selection.side, selection.start, selection.end])}
                label={`Comment on ${file.path}, ${lineRangeLabel(selection.start, selection.end, selection.side)}`}
                placeholder="Leave a comment for the author"
                submitLabel="Comment"
                autoFocus
                onDone={() => {
                  setActive(null)
                  active?.composer?.focus()
                }}
                command={body => ({
                  type: 'add-comment', stopId, body,
                  target: { kind: 'line', path: selection.path, side: selection.side, start: selection.start, end: selection.end },
                })}
              />
            </div>
          )}
        </div>
      </td>
    </tr>
  )
}
