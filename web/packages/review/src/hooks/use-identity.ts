// What the reviewer is told about where responses go, and their optional
// display name. The name is unverified: anyone with the link can type any
// name, and the session sends it with every event once it is set.
import { useState } from 'react'
import { REVIEW_LIMITS } from '@redrop/design/review-limits'
import { codePoints, isBlank, isSingleLine } from '../contract/text.ts'
import { useReviewEnvironment, useSessionSnapshot } from './review-context.ts'

const LIVE = 'Sent responses go to the publisher right away. The server operator can read this review.'
const DEMO = 'This is a demo: responses stay in this browser and are never sent.'

/** The plaintext disclosure for this page. */
export function useDisclosure(): string {
  return useReviewEnvironment().demo ? DEMO : LIVE
}

/** Why a typed name can't be used, or null. An empty name means none. */
export function nameProblem(value: string): string | null {
  if (value === '') return null
  if (isBlank(value) || !isSingleLine(value)) return 'Use one line of visible text.'
  return codePoints(value) > REVIEW_LIMITS.nameChars ? `Keep it under ${REVIEW_LIMITS.nameChars} characters.` : null
}

export function useDisplayName() {
  const { session } = useReviewEnvironment()
  const { name, acknowledged, pending } = useSessionSnapshot()
  const [draft, setDraft] = useState(name ?? '')
  const problem = nameProblem(draft.trim())
  return {
    name,
    draft,
    problem,
    /** Nothing has been sent from this tab yet: the name can still go with the first response. */
    beforeFirstResponse: acknowledged.length === 0 && pending.length === 0,
    change(value: string) {
      setDraft(value)
      const trimmed = value.trim()
      session.setName(nameProblem(trimmed) === null && trimmed !== '' ? trimmed : null)
    },
  }
}
