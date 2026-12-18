import { useState } from 'react'
import { CircleCheckIcon, CircleHelpIcon, CircleXIcon, MessageSquarePlusIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { STOP_VERDICTS } from '../../contract/events.ts'
import { STOP_VERDICT_LABELS } from '../../guide/labels.ts'
import { useCommand } from '../../hooks/use-command.ts'
import { useDraft } from '../../hooks/use-drafts.ts'
import { useReadOnly, useSessionSnapshot } from '../../hooks/review-context.ts'
import { stopComments } from '../../responses/selectors.ts'
import { CommentCard } from '../comments/comment-card.tsx'
import { CommentComposer } from '../comments/comment-composer.tsx'

const VERDICT_ICONS = { 'looks-good': CircleCheckIcon, 'needs-changes': CircleXIcon, question: CircleHelpIcon }

export function StopResponse({ stopId }: { readonly stopId: string }) {
  const run = useCommand()
  const readOnly = useReadOnly()
  const { state } = useSessionSnapshot()
  const verdict = state.verdicts.get(stopId)
  const comments = stopComments(state, stopId)
  const key = `stop:${stopId}`
  const { draft } = useDraft(key)
  const [open, setOpen] = useState(Boolean(draft))
  return (
    <section className="verdict grid gap-2" aria-labelledby={`verdict-${stopId}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 tabIndex={-1} className="font-semibold" id={`verdict-${stopId}`}>
          Your verdict
        </h3>
        {!readOnly && !open && (
          <Button variant="ghost" className="text-muted-foreground" onClick={() => setOpen(true)}>
            <MessageSquarePlusIcon />
            {draft ? 'Resume draft' : 'Add comment'}
          </Button>
        )}
      </div>
      <div className="verdict-options" role="group" aria-label="Verdict on this stop">
        {STOP_VERDICTS.map((value) => {
          const Icon = VERDICT_ICONS[value]
          return (
            <button
              key={value}
              disabled={readOnly}
              data-choice={value}
              aria-pressed={value === verdict}
              onClick={() => run({ type: 'set-verdict', stopId, verdict: value === verdict ? null : value })}
            >
              <Icon aria-hidden className="size-5 shrink-0" />
              {STOP_VERDICT_LABELS[value]}
            </button>
          )
        })}
      </div>
      {comments.map((comment) => (
        <CommentCard key={comment.id} comment={comment} />
      ))}
      {!readOnly && open && (
        <div className="appear mt-2">
          <CommentComposer
            draftKey={key}
            label="Comment on this stop"
            placeholder="Comment on this stop…"
            submitLabel="Comment"
            autoFocus={!draft}
            onDone={() => setOpen(false)}
            command={(body) => ({ type: 'add-comment', stopId, target: { kind: 'stop' }, body })}
          />
        </div>
      )}
    </section>
  )
}
