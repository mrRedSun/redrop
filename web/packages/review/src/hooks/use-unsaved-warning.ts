// Ask before leaving while responses are still waiting to be saved.
import { useEffect } from 'react'
import { useDrafts } from './use-drafts.ts'
import { unsavedCount } from '../responses/session.ts'
import { useSessionSnapshot } from './review-context.ts'

export function useUnsavedWarning(): void {
  const { entries } = useDrafts()
  const unsaved = unsavedCount(useSessionSnapshot()) > 0 || entries.size > 0
  useEffect(() => {
    if (!unsaved) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [unsaved])
}
