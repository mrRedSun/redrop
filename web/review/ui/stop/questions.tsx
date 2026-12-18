import { CheckIcon, MessageSquareIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { Question } from '../../contract/guide.ts'
import { useAnswer } from '../../hooks/use-answer.ts'
import { CommentComposer } from '../comments/comment-composer.tsx'
import { MarkdownBlock } from '../markdown-block.tsx'
import { TitleText } from '../page-title.tsx'

function QuestionItem({ question, stopId }: { readonly question: Question; readonly stopId: string }) {
  const { answer, optionId, choose, hasOptions, readOnly, composer, edit, editLabel, clear, removeNote, error } =
    useAnswer(stopId, question)
  const heading = `question-${question.id}`
  return (
    <li className="question grid min-w-0 gap-3">
      <h3 id={heading} tabIndex={-1} className="text-xl font-bold tracking-tight text-pretty">
        <TitleText text={question.text} />
      </h3>
      <div className="question-context min-w-0">
        <h4 className="text-sm font-semibold">Context</h4>
        <MarkdownBlock source={question.context} className="mt-1 text-[0.9375rem] leading-6 text-muted-foreground" />
      </div>
      {hasOptions && (
        <fieldset aria-labelledby={heading} className="options grid min-w-0 gap-3 sm:grid-cols-2">
          {question.options.map((option) => (
            <label key={option.id} className="option-card only:col-span-full">
              <input
                type="radio"
                name={heading}
                value={option.id}
                disabled={readOnly}
                checked={optionId === option.id}
                onChange={() => choose(option.id)}
              />
              <span className="grid min-w-0 gap-1.5">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <strong>{option.label}</strong>
                  {question.recommended === option.id && <span className="recommendation">Recommended</span>}
                </span>
                <span className="text-[0.9375rem] leading-snug text-muted-foreground">{option.consequence}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {composer ? (
        <CommentComposer compact {...composer} />
      ) : (
        <div className="grid gap-1">
          {answer?.body && (
            <div className="appear grid gap-1">
              <p className="flex items-center gap-1.5 text-sm font-medium text-addition">
                <CheckIcon aria-hidden className="check size-4" /> {hasOptions ? 'Your note' : 'Your answer'}
              </p>
              <p className="whitespace-pre-wrap">{answer.body}</p>
            </div>
          )}
          {readOnly && !answer && <p className="text-muted-foreground">Not answered</p>}
          {!readOnly && (
            <div className="flex flex-wrap items-center gap-x-4">
              <Button variant="link" className="px-0" onClick={edit}>
                <MessageSquareIcon aria-hidden /> {editLabel}
              </Button>
              {removeNote && (
                <Button variant="link" className="px-0" onClick={removeNote}>
                  Remove note
                </Button>
              )}
              {clear && (
                <Button variant="link" className="ml-auto px-0 text-muted-foreground" onClick={clear}>
                  Clear answer
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-deletion">
          {error}
        </p>
      )}
    </li>
  )
}

export function Questions({ questions, stopId }: { readonly questions: readonly Question[]; readonly stopId: string }) {
  if (!questions.length) return null
  return (
    <ol aria-label="Decisions" className="questions grid min-w-0 gap-6 divide-y [&>li:not(:last-child)]:pb-6">
      {questions.map((question) => (
        <QuestionItem key={question.id} question={question} stopId={stopId} />
      ))}
    </ol>
  )
}
