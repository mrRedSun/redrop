import { useReviewModel, useSessionSnapshot } from '../../hooks/review-context.ts'
import { reviewTally } from '../../responses/selectors.ts'

/** One segment per action, so an answer and a verdict each move the meter. */
export function Progress() {
  const review = useReviewModel()
  const { state } = useSessionSnapshot()
  const { questions, answered } = reviewTally(review, state)
  const stops = review.stops.length
  const done = state.verdicts.size
  return (
    <div className="progress">
      <div
        className="flex flex-wrap justify-between gap-x-3 text-sm text-muted-foreground tabular-nums"
        aria-live="polite"
      >
        <span>
          <strong key={done}>
            {done} / {stops}
          </strong>{' '}
          stops
        </span>
        {questions > 0 && (
          <span>
            <strong key={answered}>
              {answered} / {questions}
            </strong>{' '}
            decisions
          </span>
        )}
      </div>
      <div
        className="meter"
        role="progressbar"
        aria-label="Verdicts and answers"
        aria-valuenow={done + answered}
        aria-valuemin={0}
        aria-valuemax={stops + questions}
      >
        {Array.from({ length: stops + questions }, (_, index) => (
          <span key={index} data-filled={index < done + answered} />
        ))}
      </div>
    </div>
  )
}
