import { TriangleAlertIcon } from 'lucide-react'
import type { ResolvedExcerpt } from '../../guide/anchors.ts'
import { lineRangeLabel } from '../../guide/labels.ts'
import { DiffTable } from '../diff/diff-table.tsx'

const PROBLEMS = {
  'missing-file': 'This file is not part of the change.',
  'binary': 'This is a binary file, so its lines cannot be shown.',
  'missing-lines': 'None of these lines are in the change.',
} as const

/** One of the guide's excerpts: a caption over the lines it points at. */
export function ExcerptBlock({ resolved, stopId }: { readonly resolved: ResolvedExcerpt; readonly stopId: string }) {
  const { excerpt, file, status } = resolved
  const where = `${excerpt.path}, ${lineRangeLabel(excerpt.start, excerpt.end, excerpt.side)}`
  const problem = status === 'ok' || status === 'partial' ? null : PROBLEMS[status]
  return (
    <figure className="overflow-hidden rounded-lg border bg-card">
      <figcaption className="border-b px-3 py-2 text-sm">
        <span className="block break-all font-mono text-xs text-muted-foreground">{where}</span>
        {excerpt.caption && <span className="mt-0.5 block">{excerpt.caption}</span>}
      </figcaption>
      {problem || !file ? (
        <p className="flex items-center gap-2 px-3 py-3 text-sm text-warning">
          <TriangleAlertIcon aria-hidden className="size-4 shrink-0" />
          {problem ?? PROBLEMS['missing-file']}
        </p>
      ) : (
        <>
          <DiffTable
            file={file}
            stopId={stopId}
            label={`Excerpt: ${where}`}
            segments={resolved.chunks.map(lines => ({ header: null, lines }))}
          />
          {status === 'partial' && (
            <p className="flex items-center gap-2 border-t px-3 py-2 text-xs text-warning">
              <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
              Not in the change: {resolved.missing.map(range => lineRangeLabel(range.start, range.end, excerpt.side)).join(', ')}.
            </p>
          )}
        </>
      )}
    </figure>
  )
}
