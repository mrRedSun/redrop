import type { ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

export type StatusTone = 'success' | 'neutral' | 'destructive'

const dots: Record<StatusTone, string> = {
  success: 'bg-success',
  neutral: 'bg-muted-foreground',
  destructive: 'bg-destructive',
}

/** An outline badge with a coloured dot. The label carries the meaning; the dot only repeats it. */
export function StatusBadge({ tone, children, className }: { tone: StatusTone; children: ReactNode; className?: string }) {
  return (
    <Badge variant="outline" className={cn('text-muted-foreground', className)}>
      <span aria-hidden className={cn('size-1.5 rounded-full', dots[tone])} />
      {children}
    </Badge>
  )
}
