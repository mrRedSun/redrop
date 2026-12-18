import { Button } from '@redrop/ui/ui/button'
import { Progress } from '@redrop/ui/ui/progress'
import { formatBytes } from '@redrop/artifact-views/format'
import { percent, type UploadProgress } from '../../upload/progress'

const stageLabels = {
  reading: 'Reading files',
  uploading: 'Uploading',
  publishing: 'Publishing',
} as const

/**
 * Progress of a running publication. The visible line updates as bytes
 * move; the live region announces the stage and each further tenth, so a
 * screen reader is not flooded.
 */
export function UploadProgressView({ progress, onCancel }: { progress: UploadProgress | undefined; onCancel: () => void }) {
  const stage = progress?.stage
  const label = stage ? stageLabels[stage] : 'Starting'
  const publishing = stage === 'publishing'
  const pct = progress ? percent(progress) : 0
  const detail = progress && !publishing
    ? `${formatBytes(progress.done)} of ${formatBytes(progress.total)} · ${Math.floor(pct)}%${progress.bytesPerSecond > 0 ? ` · ${formatBytes(progress.bytesPerSecond)}/s` : ''}`
    : publishing ? 'The server is checking and unpacking it' : ''
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="font-medium">{label}</p>
        {/* Once finalizing, the server may already have published: cancelling would only hide the outcome. */}
        <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={publishing}>Cancel</Button>
      </div>
      <Progress aria-label={label} value={publishing ? null : pct} />
      <p className="text-muted-foreground min-h-5 text-sm tabular-nums">{detail}</p>
      <p className="sr-only" aria-live="polite">{publishing ? label : `${label}, ${Math.floor(pct / 10) * 10}%`}</p>
    </div>
  )
}
