import { useId, useRef } from 'react'
import { FileUp, FolderUp, Upload } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/spinner'
import { cn } from '@/lib/utils'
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
          'flex flex-col items-center gap-3 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors sm:py-8',
          active && !disabled ? 'border-primary bg-primary/5' : 'border-border',
          disabled && 'opacity-60',
        )}
      >
        {busy ? <Spinner /> : <Upload className="text-muted-foreground size-7" aria-hidden />}
        <div className="space-y-1">
          <p id={titleId} className="font-medium">{title}</p>
          <p id={hintId} className="text-muted-foreground text-sm">{disabled && disabledReason ? disabledReason : hint}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Button type="button" variant="outline" size="sm" disabled={disabled || busy} onClick={() => files.current?.click()}>
            <FileUp className="size-4" /> Choose files
          </Button>
          {canPickFolders() && (
            <Button type="button" variant="outline" size="sm" disabled={disabled || busy} onClick={() => folder.current?.click()}>
              <FolderUp className="size-4" /> Choose folder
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
