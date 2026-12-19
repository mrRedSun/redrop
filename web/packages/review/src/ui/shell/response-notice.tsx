// Above a stop's questions until this tab sends its first response: where
// responses go, and the optional display name that goes with them. The
// overview and the finish dialog keep the disclosure after that.
import { useId } from 'react'
import { ShieldAlertIcon } from 'lucide-react'
import { Input } from '@redrop/ui/ui/input'
import { REVIEW_LIMITS } from '@redrop/design/review-limits'
import { useReadOnly } from '../../hooks/review-context.ts'
import { useDisclosure, useDisplayName } from '../../hooks/use-identity.ts'

export function ResponseNotice() {
  const disclosure = useDisclosure()
  const readOnly = useReadOnly()
  const { draft, problem, beforeFirstResponse, change } = useDisplayName()
  const inputId = useId()
  const hintId = useId()
  if (readOnly || !beforeFirstResponse) return null
  return (
    <section aria-label="Before you respond" className="response-notice">
      <p className="flex items-start gap-2">
        <ShieldAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
        {disclosure}
      </p>
      <div className="grid gap-1">
        <label htmlFor={inputId} className="text-sm font-semibold">
          Your name <span className="font-normal text-muted-foreground">(optional, unverified)</span>
        </label>
        <Input
          id={inputId}
          value={draft}
          maxLength={REVIEW_LIMITS.nameChars * 2}
          autoComplete="name"
          aria-describedby={hintId}
          aria-invalid={problem !== null}
          onChange={(event) => change(event.target.value)}
          className="max-w-xs bg-background"
        />
        <p id={hintId} className={problem ? 'text-xs text-deletion' : 'text-xs text-muted-foreground'}>
          {problem ?? 'Sent with your responses. Anyone with the link can type any name.'}
        </p>
      </div>
    </section>
  )
}
