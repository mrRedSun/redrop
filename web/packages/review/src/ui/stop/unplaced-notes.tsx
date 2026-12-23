import { TriangleAlertIcon } from 'lucide-react'
import type { ResolvedNote } from '../../guide/anchors.ts'
import { lineRangeLabel } from '../../guide/labels.ts'
import { MarkdownBlock } from '../markdown-block.tsx'

/** Notes whose line is not in the change: shown here, so nothing the guide says is lost. */
export function UnplacedNotes({ notes }: { readonly notes: readonly ResolvedNote[] }) {
  const unplaced = notes.filter(note => note.status !== 'ok')
  if (unplaced.length === 0) return null
  return (
    <section aria-label="Notes that could not be placed" className="grid gap-2 rounded-lg border border-dashed p-4">
      <p className="flex items-center gap-2 text-sm font-medium text-warning">
        <TriangleAlertIcon aria-hidden className="size-4" />
        These notes point at lines that are not in the change
      </p>
      {unplaced.map((resolved, index) => (
        <div key={index} className="text-sm">
          <p className="font-medium">{resolved.note.title}</p>
          <p className="break-all font-mono text-xs text-muted-foreground">
            {resolved.note.path}, {lineRangeLabel(resolved.note.line, resolved.note.line, resolved.note.side)}
          </p>
          <MarkdownBlock source={resolved.note.body} className="mt-1 text-muted-foreground" />
        </div>
      ))}
    </section>
  )
}
