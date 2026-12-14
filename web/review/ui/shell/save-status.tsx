import { CloudAlertIcon, CloudCheckIcon, LoaderCircleIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useReviewEnvironment, useSessionSnapshot } from '../../hooks/review-context.ts'

/** "Saving...", "Saved" or "Couldn't save" with a retry. Announced politely. */
export function SaveStatus() {
  const { session } = useReviewEnvironment()
  const { save, saveError } = useSessionSnapshot()
  return (
    <div role="status" aria-live="polite" className="flex min-h-8 items-center gap-1.5 text-xs text-muted-foreground">
      {save === 'saving' && (
        <>
          <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" /> Saving&hellip;
        </>
      )}
      {save === 'saved' && (
        <>
          <CloudCheckIcon aria-hidden className="size-3.5" /> Saved
        </>
      )}
      {save === 'failed' && (
        <>
          <CloudAlertIcon aria-hidden className="size-3.5 text-destructive" />
          <span className="text-destructive" title={saveError ?? undefined}>Couldn&rsquo;t save</span>
          <Button variant="outline" size="xs" onClick={() => session.retry()}>Retry</Button>
        </>
      )}
    </div>
  )
}
