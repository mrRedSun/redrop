import { TerminalIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useDrafts } from '../../hooks/use-drafts.ts'
import { useReadOnly, useReviewEnvironment } from '../../hooks/review-context.ts'
import { BrandMark } from './brand-mark.tsx'
import { RoundNotice } from './round-notice.tsx'
import { SaveStatus } from './save-status.tsx'
import { ThemeToggle } from './theme-toggle.tsx'

export interface ReviewHeaderProps {
  readonly onFinish: () => void
  readonly onOverview: () => void
  readonly agentOpen: boolean
  readonly onToggleAgent: () => void
}

function FinishButton({ onFinish }: Pick<ReviewHeaderProps, 'onFinish'>) {
  const { entries } = useDrafts()
  return (
    <Button variant="outline" onClick={onFinish} className="gap-1">
      Finish<span className="hidden sm:inline">review</span>
      {entries.size > 0 && (
        <span className="rounded bg-muted px-1 text-xs text-link" aria-label={`${entries.size} drafts`}>
          {entries.size}
        </span>
      )}
    </Button>
  )
}

export function ReviewHeader({ onFinish, onOverview, agentOpen, onToggleAgent }: ReviewHeaderProps) {
  const { demo } = useReviewEnvironment()
  const finished = useReadOnly()
  return (
    <header className="sticky top-0 z-30 border-b bg-background">
      <div className="frame top">
        <button
          onClick={onOverview}
          aria-label="redrop overview"
          className="brand flex shrink-0 items-center gap-2 text-xl font-bold tracking-tight"
        >
          <BrandMark className="size-8" />
          <span className="hidden min-[360px]:inline">redrop</span>
        </button>
        <div className="top-bar flex min-w-0 items-center gap-1 sm:gap-3">
          <span className="hidden text-sm font-medium text-muted-foreground md:inline">Review guide</span>
          <div className="ml-auto">
            <SaveStatus />
          </div>
          {demo && (
            <Button
              variant={agentOpen ? 'secondary' : 'ghost'}
              aria-label="Agent view (demo)"
              aria-pressed={agentOpen}
              aria-controls="agent-view"
              onClick={onToggleAgent}
              className="agent-toggle"
            >
              <TerminalIcon />
              <span className="hidden sm:inline">Agent view</span>
            </Button>
          )}
          <ThemeToggle />
          {!finished && <FinishButton onFinish={onFinish} />}
        </div>
      </div>
      <SaveStatus failureOnly />
      <RoundNotice />
    </header>
  )
}
