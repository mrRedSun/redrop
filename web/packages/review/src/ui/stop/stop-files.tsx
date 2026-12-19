import { lazy, useId, useState } from 'react'
import { ChevronRightIcon, TriangleAlertIcon } from 'lucide-react'
import { cn } from '@redrop/ui/lib/utils'
import { Badge } from '@redrop/ui/ui/badge'
import type { ResolvedStopFile } from '../../guide/anchors.ts'
import { FILE_STATUS_LABELS } from '../../guide/labels.ts'
import { LazyPart } from '../lazy-part.tsx'

// A file's whole diff loads with its own chunk the first time a row opens.
const FileDiff = lazy(() => import('./file-diff.tsx').then(module => ({ default: module.FileDiff })))

function FileRow({ entry, stopId }: { readonly entry: ResolvedStopFile; readonly stopId: string }) {
  const panelId = useId()
  const [open, setOpen] = useState(false)
  const { file } = entry
  if (!file) {
    return (
      <li className="flex items-start gap-2 px-3 py-2.5 text-sm">
        <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
        <span className="min-w-0">
          <span className="block break-all font-mono text-xs">{entry.entry.path}</span>
          <span className="text-xs text-warning">Not part of the change.</span>
        </span>
      </li>
    )
  }
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(value => !value)}
        className="rd-focus flex w-full items-start gap-2 px-3 py-2.5 text-left hover:bg-accent/50"
      >
        <ChevronRightIcon aria-hidden className={cn('mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="break-all font-mono text-xs">{file.path}</span>
            {file.status !== 'modified' && <Badge variant="outline">{FILE_STATUS_LABELS[file.status]}</Badge>}
          </span>
          {file.oldPath && file.oldPath !== file.path && (
            <span className="block break-all font-mono text-xs text-muted-foreground">from {file.oldPath}</span>
          )}
          {entry.entry.note && <span className="mt-0.5 block text-xs text-muted-foreground">{entry.entry.note}</span>}
        </span>
        <span className="shrink-0 font-mono text-xs tabular-nums">
          <span className="text-addition">+{file.additions}</span>{' '}
          <span className="text-deletion">-{file.deletions}</span>
          <span className="sr-only"> lines</span>
        </span>
      </button>
      {open && (
        <div id={panelId} className="appear border-t">
          <LazyPart>
            <FileDiff file={file} stopId={stopId} />
          </LazyPart>
        </div>
      )}
    </li>
  )
}

/** "Files in this stop": rows that open to the file's whole diff. */
export function StopFiles({ files, stopId }: { readonly files: readonly ResolvedStopFile[]; readonly stopId: string }) {
  if (files.length === 0) return null
  return (
    <details className="stop-files">
      <summary>Full diffs ({files.length})</summary>
      <ul className="divide-y overflow-hidden rounded-lg border bg-card">
        {files.map(entry => <FileRow key={entry.entry.path} entry={entry} stopId={stopId} />)}
      </ul>
    </details>
  )
}
