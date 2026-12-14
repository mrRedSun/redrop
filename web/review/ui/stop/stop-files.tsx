import { useState } from 'react'
import { ChevronRightIcon, TriangleAlertIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import type { ResolvedStopFile } from '../../guide/anchors.ts'
import { FILE_STATUS_LABELS } from '../../guide/labels.ts'
import type { DiffFile } from '../../diff/types.ts'
import { DiffTable } from '../diff/diff-table.tsx'

function hunkHeader(hunk: DiffFile['hunks'][number]): string {
  return `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@${hunk.section ? ` ${hunk.section}` : ''}`
}

/** The whole diff of one file, hunk by hunk. */
export function FileDiff({ file, stopId }: { readonly file: DiffFile; readonly stopId: string }) {
  if (file.binary) return <p className="px-3 py-3 text-sm text-muted-foreground">Binary file, not shown.</p>
  if (file.hunks.length === 0) {
    const what = file.status === 'renamed' || file.status === 'copied' ? 'Only the name changed.' : 'Only the file mode changed.'
    return <p className="px-3 py-3 text-sm text-muted-foreground">{what}</p>
  }
  return (
    <DiffTable
      file={file}
      stopId={stopId}
      label={`Changes to ${file.path}`}
      segments={file.hunks.map(hunk => ({ header: hunkHeader(hunk), lines: hunk.lines }))}
    />
  )
}

function FileRow({ entry, stopId }: { readonly entry: ResolvedStopFile; readonly stopId: string }) {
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
  const panelId = `file-${stopId}-${file.path}`.replace(/[^A-Za-z0-9_-]/g, '-')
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
        <div id={panelId} className="border-t">
          <FileDiff file={file} stopId={stopId} />
        </div>
      )}
    </li>
  )
}

/** "Files in this stop": rows that open to the file's whole diff. */
export function StopFiles({ files, stopId }: { readonly files: readonly ResolvedStopFile[]; readonly stopId: string }) {
  if (files.length === 0) return null
  return (
    <section aria-labelledby={`files-${stopId}`} className="grid gap-2">
      <h3 id={`files-${stopId}`} className="text-sm font-semibold">Files in this stop</h3>
      <ul className="divide-y overflow-hidden rounded-lg border bg-card">
        {files.map(entry => <FileRow key={entry.entry.path} entry={entry} stopId={stopId} />)}
      </ul>
    </section>
  )
}
