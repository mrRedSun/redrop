// The tour's current view: kept in the URL fragment, moved by J/K and the
// previous/next buttons, and marked as seen in this tab when a stop opens
// (never sent: navigation is private).
import { useCallback, useEffect, useState } from 'react'
import {
  hashForView, nextView, previousView, sameView, tourKey, viewFromHash, type TourView,
} from '../navigation/navigation.ts'
import { useReviewEnvironment, useReviewModel } from './review-context.ts'

export interface Tour {
  readonly view: TourView
  readonly goTo: (view: TourView) => void
  readonly next: TourView | null
  readonly previous: TourView | null
}

export function useTour(): Tour {
  const review = useReviewModel()
  const { session } = useReviewEnvironment()
  const [view, setView] = useState<TourView>(() => viewFromHash(window.location.hash, review))

  const goTo = useCallback((target: TourView) => {
    setView(current => (sameView(current, target) ? current : target))
    const hash = hashForView(target, review)
    if (window.location.hash !== hash) window.history.pushState(null, '', hash)
  }, [review])

  useEffect(() => {
    const onHashChange = () => setView(viewFromHash(window.location.hash, review))
    window.addEventListener('popstate', onHashChange)
    window.addEventListener('hashchange', onHashChange)
    return () => {
      window.removeEventListener('popstate', onHashChange)
      window.removeEventListener('hashchange', onHashChange)
    }
  }, [review])

  const next = nextView(view, review.stops.length)
  const previous = previousView(view)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const move = tourKey(event)
      const target = move === 'next' ? next : move === 'previous' ? previous : null
      if (!target) return
      event.preventDefault()
      goTo(target)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [next, previous, goTo])

  useEffect(() => {
    if (view.kind === 'stop') session.markViewed(review.stops[view.index]!.stop.id)
    window.scrollTo({ top: 0 })
  }, [view, review, session])

  return { view, goTo, next, previous }
}
