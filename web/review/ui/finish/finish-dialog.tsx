import { ArrowUpRightIcon, CheckIcon, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { REVIEW_VERDICTS } from '../../contract/events.ts'
import { REVIEW_LIMITS } from '../../contract/limits.ts'
import { REVIEW_VERDICT_LABELS, STOP_VERDICT_LABELS, plural } from '../../guide/labels.ts'
import { useFinishReview, type FinishDialogProps } from '../../hooks/use-finish-review.ts'
import { useDisclosure } from '../../hooks/use-identity.ts'
import { SaveStatus } from '../shell/save-status.tsx'

export function FinishDialog(props: FinishDialogProps) {
  const { onOpenChange } = props
  const {
    ref,
    resetChoice,
    submit,
    drafts,
    sendDraft,
    discard,
    remaining,
    flags,
    choices,
    unanswered,
    withoutVerdict,
    jump,
    verdicts,
    verdict,
    setVerdict,
    summary,
    setSummary,
    error,
    blocked,
    waiting,
  } = useFinishReview(props)
  const disclosure = useDisclosure()
  return (
    <dialog ref={ref} aria-labelledby="finish-title" onCancel={() => onOpenChange(false)} onClose={resetChoice}>
      <form onSubmit={submit} className="grid gap-5">
        <div>
          <div className="flex items-center justify-between">
            <h2 id="finish-title" className="text-2xl font-bold tracking-tight">
              Finish review
            </h2>
            <Button type="button" variant="ghost" size="icon" aria-label="Close" onClick={() => onOpenChange(false)}>
              <XIcon />
            </Button>
          </div>
          <p className="text-muted-foreground">Submitting locks your answers and comments.</p>
        </div>
        {drafts.length > 0 && (
          <section className="grid gap-3">
            <h3 className="font-semibold">Send or discard your drafts first</h3>
            {drafts.map(([key, item]) => (
              <div key={key} className="rounded-lg border p-3">
                <p className="text-sm text-muted-foreground">{item.label}</p>
                <p className="my-2 max-h-32 overflow-auto whitespace-pre-wrap">{item.text}</p>
                <div className="flex gap-2">
                  <Button type="button" disabled={!item.text.trim()} onClick={() => sendDraft(key)}>
                    Send
                  </Button>
                  <Button type="button" variant="outline" onClick={() => discard(key)}>
                    Discard
                  </Button>
                </div>
              </div>
            ))}
          </section>
        )}
        {choices.length > 0 && (
          <section>
            <h3 className="mb-1 font-semibold">Your choices</h3>
            <div className="grid max-h-56 overflow-y-auto">
              {choices.map(({ id, index, title, label }) => (
                <button
                  key={id}
                  type="button"
                  className="flex items-center justify-between gap-2 border-t py-2.5 text-left text-sm hover:text-link focus-visible:-outline-offset-2"
                  onClick={() => jump(index, `question-${id}`)}
                >
                  <span className="grid gap-x-3 sm:grid-cols-[10rem_1fr]">
                    <span className="text-muted-foreground">
                      {index + 1}. {title}
                    </span>
                    <strong className="font-semibold">{label}</strong>
                  </span>
                  <ArrowUpRightIcon aria-hidden className="size-4 shrink-0" />
                </button>
              ))}
            </div>
          </section>
        )}
        {remaining + flags.length > 0 ? (
          <details className="recap">
            <summary>
              {plural(unanswered.length, 'unanswered question')} · {plural(withoutVerdict.length, 'missing verdict')}
              {flags.length > 0 && ` · ${plural(flags.length, 'flag')}`}
            </summary>
            <div className="grid max-h-48 overflow-y-auto">
              {unanswered.map(({ stop, questionId, text }) => (
                <button type="button" key={questionId} onClick={() => jump(stop.index, `question-${questionId}`)}>
                  {stop.index + 1}. {text}
                  <ArrowUpRightIcon aria-hidden />
                </button>
              ))}
              {[...withoutVerdict, ...flags].map(({ stop, index }) => (
                <button type="button" key={stop.id} onClick={() => jump(index, `verdict-${stop.id}`)}>
                  {index + 1}. {stop.title} ·{' '}
                  {verdicts.has(stop.id) ? STOP_VERDICT_LABELS[verdicts.get(stop.id)!] : 'No verdict'}
                  <ArrowUpRightIcon aria-hidden />
                </button>
              ))}
            </div>
          </details>
        ) : (
          <p className="flex items-center gap-2 text-addition">
            <CheckIcon aria-hidden />
            Every stop reviewed
          </p>
        )}
        <fieldset>
          <legend className="mb-2 font-semibold">Overall verdict</legend>
          <div className="verdict-options">
            {REVIEW_VERDICTS.map((value) => (
              <label key={value} data-choice={value}>
                <input
                  type="radio"
                  name="verdict"
                  value={value}
                  required
                  checked={verdict === value}
                  onChange={() => setVerdict(value)}
                />
                {REVIEW_VERDICT_LABELS[value]}
              </label>
            ))}
          </div>
        </fieldset>
        {verdict === 'approve' && remaining + flags.length > 0 && (
          <p role="alert" className="callout appear">
            You’re approving with {plural(flags.length, 'flagged stop')} and {plural(remaining, 'skipped item')}. Check
            the list above before submitting.
          </p>
        )}
        <label className="grid gap-2 font-semibold">
          Summary (optional)
          <Textarea
            value={summary}
            maxLength={REVIEW_LIMITS.responseChars}
            className="min-h-24 font-normal"
            onChange={(e) => setSummary(e.target.value)}
          />
        </label>
        {error && (
          <p role="alert" className="text-deletion">
            {error}
          </p>
        )}
        <SaveStatus failureOnly />
        <p className="text-sm text-muted-foreground">{disclosure}</p>
        <footer className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Keep reviewing
          </Button>
          <Button type="submit" disabled={blocked}>
            {waiting ? 'Waiting for saves…' : 'Submit review'}
          </Button>
        </footer>
      </form>
    </dialog>
  )
}
