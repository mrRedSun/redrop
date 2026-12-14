import { FlagIcon, TerminalIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { reviewTally } from '../../responses/selectors.ts'
import { useReviewEnvironment, useSessionSnapshot } from '../../hooks/review-context.ts'
import { SaveStatus } from './save-status.tsx'
import { ThemeToggle } from './theme-toggle.tsx'

export interface ReviewHeaderProps {
  readonly onFinish: () => void
  readonly agentOpen: boolean
  readonly onToggleAgent: () => void
}

/** The sticky bar: progress, save state, theme, the demo's agent view and "Finish review". */
export function ReviewHeader({ onFinish, agentOpen, onToggleAgent }: ReviewHeaderProps) {
  const { review, demo } = useReviewEnvironment()
  const { state } = useSessionSnapshot()
  const tally = reviewTally(review, state)
  return (
    <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
      <div className="mx-auto flex h-14 max-w-[100rem] items-center gap-2 px-4 sm:gap-3 sm:px-6">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{review.guide.title}</p>
          <p className="truncate text-xs text-muted-foreground">
            {tally.viewed} of {review.stops.length} stops seen &middot; {tally.comments} {tally.comments === 1 ? 'comment' : 'comments'}
          </p>
        </div>
        <SaveStatus />
        {demo && (
          <Button
            variant={agentOpen ? 'secondary' : 'ghost'}
            size="icon-sm"
            aria-label="Agent view (demo)"
            aria-pressed={agentOpen}
            aria-controls="agent-view"
            title="Agent view (demo)"
            onClick={onToggleAgent}
          >
            <TerminalIcon />
          </Button>
        )}
        <ThemeToggle />
        {!state.finished && (
          <Button size="sm" onClick={onFinish}>
            <FlagIcon aria-hidden />
            <span className="hidden sm:inline">Finish review</span>
            <span className="sm:hidden">Finish</span>
          </Button>
        )}
      </div>
    </header>
  )
}
