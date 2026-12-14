import { FileWarningIcon, LoaderCircleIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { GuideProblem } from '../guide/decode.ts'

export function LoadingPage({ label }: { readonly label: string }) {
  return (
    <main className="grid min-h-dvh place-items-center bg-background p-4">
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <LoaderCircleIcon aria-hidden className="size-4 animate-spin" /> {label}
      </p>
    </main>
  )
}

/** A guide that could not be read: what is wrong, where, so its author can fix it. */
export function GuideErrorPage({ problems, total }: { readonly problems: readonly GuideProblem[]; readonly total: number }) {
  return (
    <main className="mx-auto grid min-h-dvh max-w-2xl content-center gap-4 bg-background p-4 sm:p-6">
      <FileWarningIcon aria-hidden className="size-8 text-destructive" />
      <h1 className="text-2xl font-semibold tracking-tight">This review guide can&rsquo;t be shown</h1>
      <p className="text-sm text-muted-foreground">
        Its files do not match the review guide format. Whoever published it can fix these and publish it again.
      </p>
      <ul className="divide-y rounded-lg border bg-card text-sm">
        {problems.map((problem, index) => (
          <li key={index} className="grid gap-0.5 px-3 py-2">
            <span className="break-all font-mono text-xs text-muted-foreground">
              {problem.file}{problem.at ? ` · ${problem.at}` : ''}
            </span>
            <span className="break-words">{problem.message}</span>
          </li>
        ))}
      </ul>
      {total > problems.length && <p className="text-xs text-muted-foreground">And {total - problems.length} more.</p>}
    </main>
  )
}

export function LoadFailedPage({ message, onRetry }: { readonly message: string; readonly onRetry: () => void }) {
  return (
    <main className="mx-auto grid min-h-dvh max-w-md content-center justify-items-start gap-3 bg-background p-4">
      <h1 className="text-xl font-semibold">Couldn&rsquo;t load your responses</h1>
      <p role="alert" className="text-sm text-muted-foreground">{message}</p>
      <Button onClick={onRetry}>Try again</Button>
    </main>
  )
}
