import { useState } from 'react'
import { CheckIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { Question } from '../../contract/guide.ts'
import { useCommand } from '../../hooks/use-command.ts'
import { useDraft } from '../../hooks/use-drafts.ts'
import { useReadOnly, useSessionSnapshot } from '../../hooks/review-context.ts'
import { CommentComposer } from '../comments/comment-composer.tsx'

function QuestionItem({ question, stopId }: { readonly question: Question; readonly stopId: string }) {
  const run = useCommand()
  const readOnly = useReadOnly()
  const answer = useSessionSnapshot().state.answers.get(question.id)
  const key = `answer:${question.id}`
  const { draft } = useDraft(key)
  const [editing, setEditing] = useState(Boolean(answer && draft))
  const command = (body: string) => ({ type: 'set-answer' as const, stopId, questionId: question.id, optionId: null, body })
  return (
    <li className="grid gap-2">
      <h3 id={`question-${question.id}`} tabIndex={-1} className="font-semibold text-pretty">
        {question.text}
      </h3>
      {answer && (!editing || readOnly) ? (
        <div className="appear grid gap-1">
          <p className="flex items-center gap-1.5 text-sm font-medium text-addition">
            <CheckIcon aria-hidden className="check size-4" /> Your answer
          </p>
          <p className="whitespace-pre-wrap">{answer.body}</p>
          {!readOnly && (
            <div className="flex flex-wrap gap-4">
              <Button variant="link" className="px-0" onClick={() => setEditing(true)}>
                {draft ? 'Resume edit' : 'Edit answer'}
              </Button>
              {!draft && (
                <Button variant="link" className="px-0" onClick={() => run(command(''))}>
                  Clear answer
                </Button>
              )}
            </div>
          )}
        </div>
      ) : readOnly ? (
        <p className="text-muted-foreground">Not answered</p>
      ) : (
        <CommentComposer
          compact
          draftKey={key}
          label={`Answer: ${question.text}`}
          placeholder="Your answer…"
          initial={answer?.body}
          submitLabel="Save answer"
          command={command}
          autoFocus={editing}
          onDone={answer ? () => setEditing(false) : undefined}
        />
      )}
    </li>
  )
}

export function Questions({ questions, stopId }: { readonly questions: readonly Question[]; readonly stopId: string }) {
  if (!questions.length) return null
  return (
    <ol aria-label="Decisions" className="grid gap-5">
      {questions.map((question) => (
        <QuestionItem key={question.id} question={question} stopId={stopId} />
      ))}
    </ol>
  )
}
