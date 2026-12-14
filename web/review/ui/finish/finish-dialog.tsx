import { useId, useState, type FormEvent } from 'react'
import { CircleDashedIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'
import { REVIEW_VERDICTS, isReviewVerdict, type ReviewVerdict } from '../../contract/events.ts'
import { REVIEW_LIMITS } from '../../contract/limits.ts'
import { REVIEW_VERDICT_HINTS, REVIEW_VERDICT_LABELS, plural } from '../../guide/labels.ts'
import { useCommand } from '../../hooks/use-command.ts'
import { useReviewModel, useSessionSnapshot } from '../../hooks/review-context.ts'
import { openItems } from '../../responses/selectors.ts'

function OpenItemsList() {
  const review = useReviewModel()
  const open = openItems(review, useSessionSnapshot().state)
  const rows = [
    open.unvisited.length > 0 && `${plural(open.unvisited.length, 'stop')} not visited: ${open.unvisited.map(stop => stop.index + 1).join(', ')}`,
    open.unanswered.length > 0 && `${plural(open.unanswered.length, 'question')} not answered`,
    open.withoutVerdict.length > 0 && `${plural(open.withoutVerdict.length, 'stop')} without a verdict`,
  ].filter((row): row is string => typeof row === 'string')
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">You visited every stop and answered every question.</p>
  return (
    <div className="rounded-md border border-dashed p-3">
      <p className="text-sm font-medium">Still open (you can finish anyway)</p>
      <ul className="mt-1 grid gap-1 text-sm text-muted-foreground">
        {rows.map(row => (
          <li key={row} className="flex items-start gap-2">
            <CircleDashedIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            {row}
          </li>
        ))}
      </ul>
    </div>
  )
}

export interface FinishDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}

/** The overall verdict and summary that end the review. */
export function FinishDialog({ open, onOpenChange }: FinishDialogProps) {
  const run = useCommand()
  const [verdict, setVerdict] = useState<ReviewVerdict>('comment')
  const [summary, setSummary] = useState('')
  const [error, setError] = useState<string | null>(null)
  const summaryId = useId()

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const problem = run({ type: 'finish', verdict, summary })
    setError(problem)
    if (!problem) onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Finish review</DialogTitle>
            <DialogDescription>The author gets your verdict and summary along with your comments and answers.</DialogDescription>
          </DialogHeader>
          <OpenItemsList />
          <fieldset className="grid gap-2">
            <legend className="mb-2 text-sm font-medium">Verdict</legend>
            <RadioGroup value={verdict} onValueChange={value => isReviewVerdict(value) && setVerdict(value)} className="gap-2">
              {REVIEW_VERDICTS.map(value => (
                <Label key={value} className="flex cursor-pointer items-start gap-3 rounded-md border p-3 font-normal has-[[data-state=checked]]:border-primary">
                  <RadioGroupItem value={value} className="mt-0.5" />
                  <span className="grid gap-0.5">
                    <span className="font-medium">{REVIEW_VERDICT_LABELS[value]}</span>
                    <span className="text-xs text-muted-foreground">{REVIEW_VERDICT_HINTS[value]}</span>
                  </span>
                </Label>
              ))}
            </RadioGroup>
          </fieldset>
          <div className="grid gap-2">
            <Label htmlFor={summaryId}>Summary</Label>
            <Textarea
              id={summaryId}
              value={summary}
              maxLength={REVIEW_LIMITS.responseChars}
              placeholder="What should the author take away?"
              onChange={event => setSummary(event.target.value)}
              className="min-h-24"
            />
          </div>
          {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Keep reviewing</Button>
            <Button type="submit">Submit review</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
