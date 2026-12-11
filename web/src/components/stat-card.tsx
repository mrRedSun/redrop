import type { ReactNode } from 'react'
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'

type Props = { label: string; value: ReactNode; hint?: ReactNode; /** 0-100 */ progress?: number }

/** One labelled number, as in shadcn's dashboard-01 section cards. */
export function StatCard({ label, value, hint, progress }: Props) {
  return (
    <Card>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      {(hint || progress !== undefined) && (
        <CardFooter className="flex-col items-start gap-2 text-sm">
          {progress !== undefined && <Progress aria-label={label} value={Math.min(100, Math.max(0, progress))} />}
          {hint && <p className="text-muted-foreground">{hint}</p>}
        </CardFooter>
      )}
    </Card>
  )
}

/** Stat cards in a row that wraps with the page's width, not the window's. */
export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 gap-4 @xl/main:grid-cols-2 @4xl/main:grid-cols-4">{children}</div>
}
