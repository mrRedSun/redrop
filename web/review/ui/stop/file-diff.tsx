// One file's whole diff, hunk by hunk: the stop's "Full diffs" rows load it
// lazily (stop-files.tsx), so the tour starts without it.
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
