// Run a reviewer command and get back a message to show when it was refused.
import { useCallback } from 'react'
import { COMMAND_ERROR_MESSAGES, type ReviewCommand } from '../responses/commands.ts'
import { useDispatch } from './review-context.ts'

const NOT_READY = 'The review is still loading.'

export function useCommand(): (command: ReviewCommand) => string | null {
  const dispatch = useDispatch()
  return useCallback((command: ReviewCommand) => {
    const result = dispatch(command)
    if (result.ok) return null
    return result.error === 'not-ready' ? NOT_READY : COMMAND_ERROR_MESSAGES[result.error]
  }, [dispatch])
}
