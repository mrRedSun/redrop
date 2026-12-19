import { ReviewContext, useReviewEnvironment, useSessionSnapshot, type ReviewEnvironment } from '../hooks/review-context.ts'
import { ReviewPage } from './review-page.tsx'
import { LoadFailedPage, LoadingPage } from './status-pages.tsx'

function SessionGate() {
  const { session, review } = useReviewEnvironment()
  const { load } = useSessionSnapshot()
  if (load.status === 'loading') return <LoadingPage label="Loading your responses" />
  if (load.status === 'failed') return <LoadFailedPage message={load.message} onRetry={() => void session.start()} />
  return <ReviewPage key={review.guide.generatedAt} />
}

/** The review page for a loaded guide. The entry builds the environment and starts the session. */
export function ReviewApp({ environment }: { readonly environment: ReviewEnvironment }) {
  return (
    <ReviewContext.Provider value={environment}>
      <SessionGate />
    </ReviewContext.Provider>
  )
}
