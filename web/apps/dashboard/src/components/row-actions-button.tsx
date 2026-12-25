import { MoreHorizontal } from 'lucide-react'
import type { ComponentProps } from 'react'
import { Button } from '@redrop/ui/ui/button'
import { cn } from '@redrop/ui/lib/utils'

/** The "…" trigger of a table row's action menu, as in shadcn's data-table. */
export function RowActionsButton({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button variant="ghost" size="icon-sm" className={cn('text-muted-foreground data-[state=open]:bg-muted', className)} {...props}>
      <MoreHorizontal />
    </Button>
  )
}
