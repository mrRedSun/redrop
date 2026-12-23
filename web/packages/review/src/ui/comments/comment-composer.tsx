import { useId, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Button } from '@redrop/ui/ui/button'
import { Textarea } from '@redrop/ui/ui/textarea'
import { REVIEW_LIMITS } from '@redrop/design/review-limits'
import { useCommand } from '../../hooks/use-command.ts'
import { useDraft, type Draft } from '../../hooks/use-drafts.ts'

export interface ComposerProps {
  readonly draftKey: string
  readonly command: (body: string) => NonNullable<Draft['command']>
  readonly label: string
  readonly placeholder?: string
  readonly initial?: string
  readonly submitLabel: string
  readonly onDone?: () => void
  readonly autoFocus?: boolean
  readonly compact?: boolean
}

export function CommentComposer(props: ComposerProps) {
  const { draft, write } = useDraft(props.draftKey)
  const run = useCommand()
  const initial = props.initial ?? ''
  const text = draft?.text ?? initial
  const [error, setError] = useState<string | null>(null)
  const errorId = useId()
  const done = () => {
    write(null)
    setError(null)
    props.onDone?.()
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!text.trim()) return
    const problem = run(props.command(text))
    if (problem) setError(problem)
    else done()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submit(event)
    else if (event.key === 'Escape' && props.onDone) {
      event.preventDefault()
      props.onDone() // Hide without discarding a draft.
    }
  }
  return (
    <form onSubmit={submit} className={props.compact ? 'compact-form' : 'grid gap-2'}>
      <Textarea
        aria-label={props.label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        placeholder={props.placeholder}
        value={text}
        maxLength={REVIEW_LIMITS.responseChars}
        autoFocus={props.autoFocus}
        onChange={(event) => {
          const value = event.target.value
          write(value === initial ? null : { text: value, label: props.label, command: props.command(value) })
        }}
        onKeyDown={onKeyDown}
        className={props.compact ? 'bg-background min-w-0 min-h-11 py-[0.55rem]' : 'bg-background'}
      />
      {error && (
        <p id={errorId} role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {(props.onDone || draft) && (
          <Button type="button" variant="ghost" onClick={done}>
            {draft ? 'Discard' : 'Cancel'}
          </Button>
        )}
        <Button type="submit" disabled={!text.trim() || text === initial}>
          {props.submitLabel}
        </Button>
      </div>
    </form>
  )
}
