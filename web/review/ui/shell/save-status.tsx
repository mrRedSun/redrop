import { CloudAlertIcon, CloudCheckIcon, LoaderCircleIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useReviewEnvironment, useSessionSnapshot } from '../../hooks/review-context.ts'

export function SaveStatus({ failureOnly = false }: { readonly failureOnly?: boolean }) {
  const { session } = useReviewEnvironment()
  const { save, saveError } = useSessionSnapshot()
  if (failureOnly)
    return save === 'failed' ? (
      <div
        role="alert"
        className="appear flex items-center justify-center gap-3 border-t bg-card px-4 py-2 text-sm text-deletion"
      >
        <CloudAlertIcon aria-hidden className="size-5 shrink-0" />
        <p>
          <strong>Couldn’t save.</strong> {saveError}
        </p>
        <Button variant="outline" onClick={() => session.retry()}>
          Retry
        </Button>
      </div>
    ) : null
  const saving = save === 'saving'
  const Icon = saving ? LoaderCircleIcon : CloudCheckIcon
  return (
    <div role="status" aria-live="polite">
      {(saving || save === 'saved') && (
        <span key={save} className="appear flex items-center gap-1.5 text-sm text-muted-foreground">
          <Icon aria-hidden className={saving ? 'size-4 animate-spin' : 'size-4'} />
          <span className="max-sm:sr-only">{saving ? 'Saving…' : 'Saved'}</span>
        </span>
      )}
    </div>
  )
}
