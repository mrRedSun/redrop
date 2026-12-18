import { useState } from 'react'
import { useAtomSet, useAtomValue } from '@effect/atom-react'
import { MessageSquare } from 'lucide-react'
import { AsyncResultView } from '@/components/async-result-view'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { EmptyState } from '@redrop/ui/components/empty-state'
import { Label } from '@redrop/ui/ui/label'
import { Switch } from '@redrop/ui/ui/switch'
import * as artifacts from '../atoms'
import type { Artifact } from '../schemas'
import { FeedbackThread } from '@redrop/artifact-views/feedback-thread'

/**
 * Viewer comments, grouped by version. Every field is untrusted viewer text
 * and is rendered as plain React text only (never HTML or Markdown).
 */
export function FeedbackPanel({ artifact }: { artifact: Artifact }) {
  const [showResolved, setShowResolved] = useState(false)
  const result = useAtomValue(artifacts.feedback(artifacts.feedbackKey(artifact.id, showResolved ? 'all' : 'open')))
  const resolve = useAtomSet(artifacts.resolveComment(artifact.id))
  const remove = useAtomSet(artifacts.deleteComment(artifact.id), { mode: 'promise' })
  const [deleting, setDeleting] = useState<string | null>(null)
  const open = artifact.feedback && artifact.info_button
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground max-w-2xl text-sm">
          {open
            ? 'Viewers can comment from the info panel. '
            : artifact.feedback
              ? 'Comments are closed while the info button is off. '
              : 'Comments are off; turn on viewer feedback in Settings. '}
          Comments are untrusted text from anyone who could open the link. Only you see them.
        </p>
        <div className="flex items-center gap-2">
          <Switch id="feedback-resolved" checked={showResolved} onCheckedChange={setShowResolved} />
          <Label htmlFor="feedback-resolved">Show resolved</Label>
        </div>
      </div>
      <AsyncResultView result={result}>
        {(comments) =>
          comments.length === 0 ? (
            <EmptyState
              icon={MessageSquare}
              title={showResolved ? 'No comments' : 'No open comments'}
              hint={open ? 'Comments viewers send from the info panel appear here.' : 'Turn on viewer feedback (with the info button) to let viewers comment.'}
            />
          ) : (
            <FeedbackThread
              comments={comments}
              liveVersion={artifact.version}
              onResolve={(c, resolved) => resolve({ comment: c.id, resolved })}
              onDelete={(c) => setDeleting(c.id)}
            />
          )
        }
      </AsyncResultView>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Delete this comment?"
        description="It is removed permanently."
        confirmLabel="Delete comment"
        destructive
        onConfirm={() => (deleting === null ? undefined : remove(deleting))}
      />
    </div>
  )
}
