import { ConfirmDialog } from '@/components/confirm-dialog'
import type { UploadProgress } from '../../upload/progress'

/**
 * Asks before a navigation to another dashboard page that would end a
 * running upload (usePublish's `leave`). Closing the tab gets the
 * browser's own prompt instead.
 */
export function LeaveUploadDialog({ leave, progress }: { leave: { stay: () => void; go: () => void } | undefined; progress: UploadProgress | undefined }) {
  const publishing = progress?.stage === 'publishing'
  return (
    <ConfirmDialog
      open={leave !== undefined}
      // Also called after "Leave": the navigation has started by then, and resetting the blocker does not stop it.
      onOpenChange={(open) => !open && leave?.stay()}
      title="Leave this page?"
      description={
        publishing
          ? 'The server is already publishing it and may finish, but this page will not show whether it did.'
          : 'The upload is not finished. Leaving this page cancels it.'
      }
      confirmLabel="Leave"
      destructive
      onConfirm={() => leave?.go()}
    />
  )
}
