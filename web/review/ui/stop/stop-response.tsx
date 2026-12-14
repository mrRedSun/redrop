import { CircleCheckIcon, CircleHelpIcon, CircleXIcon, type LucideIcon } from 'lucide-react'
import { ToggleGroup } from 'radix-ui'
import { cn } from '@/lib/utils'
import { STOP_VERDICTS, isStopVerdict, type StopVerdict } from '../../contract/events.ts'
import { STOP_VERDICT_LABELS } from '../../guide/labels.ts'
import { useCommand } from '../../hooks/use-command.ts'
import { useReadOnly, useSessionSnapshot } from '../../hooks/review-context.ts'
import { stopComments } from '../../responses/selectors.ts'
import { CommentCard } from '../comments/comment-card.tsx'
import { CommentComposer } from '../comments/comment-composer.tsx'

const VERDICT_ICONS: Readonly<Record<StopVerdict, LucideIcon>> = {
  'looks-good': CircleCheckIcon,
  'needs-changes': CircleXIcon,
  'question': CircleHelpIcon,
}
const VERDICT_TONES: Readonly<Record<StopVerdict, string>> = {
  'looks-good': 'data-[state=on]:text-addition data-[state=on]:border-addition/50',
  'needs-changes': 'data-[state=on]:text-deletion data-[state=on]:border-deletion/50',
  'question': 'data-[state=on]:text-link data-[state=on]:border-link/50',
}

/** The reviewer's verdict on this stop. Choosing the current one again clears it. */
function VerdictControl({ stopId }: { readonly stopId: string }) {
  const run = useCommand()
  const readOnly = useReadOnly()
  const verdict = useSessionSnapshot().state.verdicts.get(stopId) ?? ''
  return (
    <ToggleGroup.Root
      type="single"
      value={verdict}
      disabled={readOnly}
      aria-label="Your verdict on this stop"
      onValueChange={value => run({ type: 'set-verdict', stopId, verdict: isStopVerdict(value) ? value : null })}
      className="flex flex-wrap gap-2"
    >
      {STOP_VERDICTS.map(value => {
        const Icon = VERDICT_ICONS[value]
        return (
          <ToggleGroup.Item
            key={value}
            value={value}
            className={cn(
              'rd-focus inline-flex h-9 items-center gap-2 rounded-md border bg-background px-3 text-sm font-medium shadow-xs outline-none',
              'hover:bg-accent disabled:pointer-events-none disabled:opacity-60 data-[state=on]:bg-accent',
              VERDICT_TONES[value],
            )}
          >
            <Icon aria-hidden className="size-4" />
            {STOP_VERDICT_LABELS[value]}
          </ToggleGroup.Item>
        )
      })}
    </ToggleGroup.Root>
  )
}

/** The reviewer's verdict and comments on the stop as a whole. */
export function StopResponse({ stopId }: { readonly stopId: string }) {
  const run = useCommand()
  const readOnly = useReadOnly()
  const comments = stopComments(useSessionSnapshot().state, stopId)
  return (
    <section aria-labelledby={`response-${stopId}`} className="grid gap-3 rounded-lg border bg-muted/30 p-4">
      <h3 id={`response-${stopId}`} className="text-sm font-semibold">Your take on this stop</h3>
      <VerdictControl stopId={stopId} />
      {comments.length > 0 && <div className="grid gap-2">{comments.map(comment => <CommentCard key={comment.id} comment={comment} />)}</div>}
      {!readOnly && (
        <CommentComposer
          label="Comment on this stop"
          placeholder="A comment on this stop as a whole"
          submitLabel="Comment"
          onSubmit={body => run({ type: 'add-comment', stopId, target: { kind: 'stop' }, body })}
        />
      )}
    </section>
  )
}
