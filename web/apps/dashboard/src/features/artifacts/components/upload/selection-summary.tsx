import { FileText, Folder, Globe, TriangleAlert } from 'lucide-react'
import { Alert, AlertDescription } from '@redrop/ui/ui/alert'
import { formatBytes } from '@redrop/artifact-views/format'
import type { Plan } from '../../upload/selection'

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** What a pick will publish: the CLI's reading of the same path. */
function describe(plan: Plan): string {
  switch (plan.kind) {
    case 'html': return 'Web page'
    case 'file': return /\.md$/i.test(plan.filename) ? 'File (Markdown is published as is; redrop share renders it into a page)' : 'File with a preview and a download button'
    case 'bundle': return `${plural(plan.files.length, 'file')}, ${plan.hasIndex ? 'a site starting at index.html' : 'no index.html at the top'}`
  }
}

export function SelectionSummary({ plan }: { plan: Plan }) {
  const Icon = plan.kind === 'bundle' ? Folder : plan.kind === 'html' ? Globe : FileText
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-3">
        <Icon className="text-muted-foreground mt-0.5 size-5 shrink-0" aria-hidden />
        <div className="min-w-0">
          <p className="truncate font-medium">{plan.filename}</p>
          <p className="text-muted-foreground text-sm">{describe(plan)} · {formatBytes(plan.size)}</p>
          {plan.kind === 'bundle' && plan.skipped > 0 && (
            <p className="text-muted-foreground text-sm">Skipped {plural(plan.skipped, 'file')} that never belong in a share (editor, VCS and OS files).</p>
          )}
        </div>
      </div>
      {plan.warnings.length > 0 && (
        <Alert>
          <TriangleAlert />
          <AlertDescription>
            <ul className="list-disc space-y-1 pl-4">{plan.warnings.map((w) => <li key={w} className="break-words">{w}</li>)}</ul>
          </AlertDescription>
        </Alert>
      )}
    </div>
  )
}
