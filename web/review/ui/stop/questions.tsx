import { useState } from 'react'
import { CheckIcon, MessageCircleQuestionIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { Question } from '../../contract/guide.ts'
import { useCommand } from '../../hooks/use-command.ts'
import { useReadOnly, useSessionSnapshot } from '../../hooks/review-context.ts'
import { CommentComposer } from '../comments/comment-composer.tsx'

function QuestionItem({ question, stopId, number }: { readonly question: Question; readonly stopId: string; readonly number: number }) {
  const run = useCommand()
  const readOnly = useReadOnly()
  const answer = useSessionSnapshot().state.answers.get(question.id)
  const [editing, setEditing] = useState(false)
  const labelId = `question-${question.id}`

  return (
    <li className="rounded-lg border bg-card p-4">
      <p id={labelId} className="flex gap-2 text-sm font-medium">
        <span aria-hidden className="text-muted-foreground tabular-nums">{number}.</span>
        <span>{question.text}</span>
      </p>
      <div className="mt-3 pl-5">
        {answer && !editing ? (
          <div className="grid gap-1">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <CheckIcon aria-hidden className="size-3.5 text-addition" /> Your answer
            </p>
            <p className="whitespace-pre-wrap break-words text-sm">{answer.body}</p>
            {!readOnly && (
              <Button variant="link" size="sm" className="h-auto justify-self-start px-0" onClick={() => setEditing(true)}>
                Change answer
              </Button>
            )}
          </div>
        ) : readOnly ? (
          <p className="text-sm text-muted-foreground">Not answered.</p>
        ) : (
          <CommentComposer
            label={`Answer: ${question.text}`}
            placeholder="Your answer"
            initial={answer?.body ?? ''}
            submitLabel="Save answer"
            keepText
            onCancel={answer ? () => setEditing(false) : undefined}
            onSubmit={body => {
              const problem = run({ type: 'set-answer', stopId, questionId: question.id, optionId: answer?.optionId ?? null, body })
              if (!problem) setEditing(false)
              return problem
            }}
          />
        )}
      </div>
    </li>
  )
}

/** "Questions to consider", each with the reviewer's answer. */
export function Questions({ questions, stopId }: { readonly questions: readonly Question[]; readonly stopId: string }) {
  if (questions.length === 0) return null
  return (
    <section aria-labelledby={`questions-${stopId}`} className="grid gap-2">
      <h3 id={`questions-${stopId}`} className="flex items-center gap-2 text-sm font-semibold">
        <MessageCircleQuestionIcon aria-hidden className="size-4 text-muted-foreground" />
        Questions to consider
      </h3>
      <ol className="grid gap-2">
        {questions.map((question, index) => <QuestionItem key={question.id} question={question} stopId={stopId} number={index + 1} />)}
      </ol>
    </section>
  )
}
