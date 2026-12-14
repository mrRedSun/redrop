import { useId, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { REVIEW_LIMITS } from '../../contract/limits.ts'

export interface ComposerProps {
  /** Accessible name of the text box. */
  readonly label: string
  readonly placeholder?: string
  readonly initial?: string
  readonly submitLabel: string
  /** Returns an error message, or null when the text was accepted. */
  readonly onSubmit: (body: string) => string | null
  readonly onCancel?: () => void
  readonly autoFocus?: boolean
  /** Keep the text after submitting (answers), instead of clearing it (new comments). */
  readonly keepText?: boolean
}

/** A text box with submit and cancel. Ctrl/Cmd+Enter submits, Escape cancels. */
export function CommentComposer(props: ComposerProps) {
  const [text, setText] = useState(props.initial ?? '')
  const [error, setError] = useState<string | null>(null)
  const errorId = useId()

  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    const problem = props.onSubmit(text)
    setError(problem)
    if (!problem && !props.keepText) setText('')
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submit()
    else if (event.key === 'Escape' && props.onCancel) {
      event.preventDefault()
      props.onCancel()
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-2">
      <Textarea
        aria-label={props.label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        placeholder={props.placeholder}
        value={text}
        maxLength={REVIEW_LIMITS.responseChars}
        autoFocus={props.autoFocus}
        onChange={event => setText(event.target.value)}
        onKeyDown={onKeyDown}
        className="min-h-20 bg-background"
      />
      {error && <p id={errorId} role="alert" className="text-destructive text-xs">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {props.onCancel && <Button type="button" variant="ghost" size="sm" onClick={props.onCancel}>Cancel</Button>}
        <Button type="submit" size="sm" disabled={text.trim() === '' && !props.keepText}>{props.submitLabel}</Button>
      </div>
    </form>
  )
}
