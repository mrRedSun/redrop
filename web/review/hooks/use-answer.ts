import { useState } from 'react'
import type { Question } from '../contract/guide.ts'
import { useReadOnly, useSessionSnapshot } from './review-context.ts'
import { useCommand } from './use-command.ts'
import { useDraft } from './use-drafts.ts'

export function useAnswer(stopId: string, question: Question) {
  const run = useCommand()
  const readOnly = useReadOnly()
  const answer = useSessionSnapshot().state.answers.get(question.id)
  const optionId = answer?.optionId ?? null
  const hasOptions = question.options.length > 0
  const draftKey = `answer:${question.id}`
  const { draft, write } = useDraft(draftKey)
  // Finish can send the draft while this editor is still mounted.
  const saved = answer?.body ?? ''
  const [editingBody, setEditingBody] = useState(draft ? saved : null)
  const editing = editingBody === saved
  const [error, setError] = useState<string | null>(null)
  const command = (body: string, choice = optionId) => ({
    type: 'set-answer' as const,
    stopId,
    questionId: question.id,
    optionId: choice,
    body,
  })
  function choose(choice: string) {
    const problem = run(command(saved, choice))
    setError(problem)
    // An unsent note stays private. Sending it later from Finish must not restore the previous choice.
    if (!problem && draft) write({ ...draft, command: command(draft.text, choice) })
  }
  function clearBody(choice: string | null) {
    setEditingBody(null)
    setError(run(command('', choice)))
  }
  return {
    answer,
    optionId,
    hasOptions,
    readOnly,
    error,
    choose,
    edit: () => setEditingBody(saved),
    editLabel: draft ? 'Resume draft' : !hasOptions ? 'Edit answer' : answer?.body ? 'Edit note' : 'Add a note',
    clear: answer && !draft ? () => clearBody(null) : null,
    removeNote: optionId && answer?.body && !draft ? () => clearBody(optionId) : null,
    composer:
      !readOnly && (editing || (!hasOptions && !answer))
        ? {
            draftKey,
            label: `${hasOptions ? 'Note' : 'Answer'}: ${question.text}`,
            placeholder: hasOptions ? 'Add a note…' : 'Your answer…',
            initial: answer?.body,
            submitLabel: hasOptions ? 'Save note' : 'Save answer',
            command: (body: string) => command(body),
            autoFocus: editing && !draft,
            onDone: hasOptions || answer ? () => setEditingBody(null) : undefined,
          }
        : null,
  }
}
