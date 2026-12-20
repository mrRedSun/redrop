import { useId, useRef } from 'react'
import { FileUp, FolderUp, Upload } from 'lucide-react'
import { Alert, AlertDescription } from '@redrop/ui/ui/alert'
import { Button } from '@redrop/ui/ui/button'
import { Spinner } from '@/components/spinner'
import { cn } from '@redrop/ui/lib/utils'
import { canPickFolders } from '../../upload/pick'

interface Props {
  readonly title: string
  readonly hint: string
  /** Files are being dragged over the page. */
  readonly active: boolean
  /** A dropped folder is being listed. */
  readonly busy?: boolean
  readonly error?: string
  readonly disabled?: boolean
  /** Why the zone is disabled, shown in its place. */
  readonly disabledReason?: React.ReactNode
  readonly onFiles: (files: FileList | null) => void
}

/**
 * Where files go: a drop target (the page itself accepts the drop), plus
 * buttons that open the file and folder pickers, for keyboard, touch and
 * screen-reader users. A group labelled by its title.
 */
export function DropZone({ title, hint, active, busy, error, disabled, disabledReason, onFiles }: Props) {
  const files = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)
  const titleId = useId()
  const hintId = useId()
  const errorId = useId()
  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    onFiles(e.target.files)
    e.target.value = '' // picking the same files again must fire change
  }
  return (
    <div className="space-y-3">
      <div
        role="group"
        aria-labelledby={titleId}
        aria-describedby={error ? `${hintId} ${errorId}` : hintId}
        aria-busy={busy || undefined}
        className={cn(
          'flex flex-col items-center gap-4 rounded-lg border border-dashed bg-card p-6 text-center transition-colors @2xl/main:flex-row @2xl/main:text-left',
          active && !disabled && 'border-primary bg-accent',
          disabled && 'opacity-60',
        )}
      >
        <div className="bg-muted flex size-10 shrink-0 items-center justify-center rounded-lg">
          {busy ? <Spinner /> : <Upload className="size-5" aria-hidden />}
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <p id={titleId} className="text-sm font-medium">{title}</p>
          <p id={hintId} className="text-muted-foreground text-sm">{disabled && disabledReason ? disabledReason : hint}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Button type="button" variant="outline" size="sm" disabled={disabled || busy} onClick={() => files.current?.click()}>
            <FileUp /> Choose files
          </Button>
          {canPickFolders() && (
            <Button type="button" variant="outline" size="sm" disabled={disabled || busy} onClick={() => folder.current?.click()}>
              <FolderUp /> Choose folder
            </Button>
          )}
        </div>
        <input ref={files} type="file" multiple hidden tabIndex={-1} onChange={pick} />
        <input ref={(el) => { folder.current = el; if (el) el.webkitdirectory = true }} type="file" hidden tabIndex={-1} onChange={pick} />
      </div>
      {error && (
        <Alert variant="destructive" id={errorId}>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  )
}
