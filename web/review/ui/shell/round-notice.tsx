// Under the header: why this page takes no responses, when that is not the
// reviewer's own finish. An earlier round's page is read-only from the
// start; a round or link that closes while the page is open says so and
// offers a reload, and the reviewer's drafts stay on the page.
import { HistoryIcon, LockIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useReviewEnvironment, useSessionSnapshot } from '../../hooks/review-context.ts'

export function RoundNotice() {
  const { earlier } = useReviewEnvironment()
  const { closed } = useSessionSnapshot()
  if (earlier) {
    return (
      <div role="status" className="round-notice">
        <HistoryIcon aria-hidden className="size-5 shrink-0" />
        <p>
          You are reading version {earlier.version}. Version {earlier.current} is the current round of this review, so
          this page is read-only and shows no responses. <a href="/">Open the current round</a>
        </p>
      </div>
    )
  }
  if (!closed) return null
  return (
    <div role="alert" className="round-notice appear">
      <LockIcon aria-hidden className="size-5 shrink-0" />
      <p>
        <strong>This review no longer takes responses.</strong> {closed}
      </p>
      <Button variant="outline" onClick={() => window.location.reload()}>
        Reload
      </Button>
    </div>
  )
}
