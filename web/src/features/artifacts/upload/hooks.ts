import { useCallback, useEffect, useRef, useState } from 'react'
import { useAtomSet, useAtomValue } from '@effect/atom-react'
import { useBlocker, type BlockerFunction } from 'react-router'
import { Exit, Option } from 'effect'
import { AsyncResult, Atom } from 'effect/reactivity'
import * as auth from '@/features/auth/atoms'
import { quotaProblem, type Artifact } from '../schemas'
import type { PublishInput } from './atoms'
import { entriesOf, fromEntries, fromFiles, type Entry } from './pick'
import type { UploadProgress } from './progress'
import { plan as planOf, type Picked, type Plan } from './selection'

export type Selection =
  | { readonly state: 'empty' }
  | { readonly state: 'listing' }
  /** `id` changes with every pick, so a form keyed by it starts over (its start page may not exist in a new pick). */
  | { readonly state: 'ready'; readonly plan: Plan; readonly id: number }
  | { readonly state: 'invalid'; readonly error: string }

/**
 * Turns a drop or a picker's files into a plan, checked against the
 * account's remaining quota. Listing a dropped folder is asynchronous; a
 * newer pick replaces an older one still being listed.
 */
export function useSelection() {
  const [selection, setSelection] = useState<Selection>({ state: 'empty' })
  const session = useAtomValue(auth.session)
  const user = AsyncResult.isSuccess(session) ? Option.getOrUndefined(session.value)?.user : undefined
  const generation = useRef(0)

  const accept = useCallback(
    async (list: () => Promise<Picked> | Picked) => {
      const mine = ++generation.current
      setSelection({ state: 'listing' })
      let next: Selection
      try {
        const result = planOf(await list())
        const quota = result.ok && user ? quotaProblem(result.plan.size, user) : undefined
        next = !result.ok ? { state: 'invalid', error: result.error } : quota ? { state: 'invalid', error: quota } : { state: 'ready', plan: result.plan, id: mine }
      } catch (e) {
        next = { state: 'invalid', error: e instanceof Error ? e.message : 'The dropped items could not be read.' }
      }
      if (mine === generation.current) setSelection(next)
    },
    [user],
  )

  /** Call from the drop event itself: the browser empties the DataTransfer afterwards. */
  const fromDrop = useCallback(
    (data: DataTransfer) => {
      const dropped = entriesOf(data)
      void accept(() => (dropped[0] instanceof File ? fromFiles(dropped as File[]) : fromEntries(dropped as Entry[])))
    },
    [accept],
  )
  const fromInput = useCallback((files: FileList | null) => {
    if (files && files.length > 0) void accept(() => fromFiles([...files]))
  }, [accept])
  const clear = useCallback(() => {
    generation.current++
    setSelection({ state: 'empty' })
  }, [])
  return { selection, fromDrop, fromInput, clear }
}

/**
 * Runs a publish mutation (upload/atoms.ts) with progress and cancel.
 * Failures toast centrally; `start` resolves to the artifact, or undefined
 * when the publication failed or was cancelled. Leaving the page while it
 * runs asks first, since that cancels it: closing the tab or reloading gets
 * the browser's prompt, and navigating to another dashboard page is held by
 * a router blocker until `leave` is answered (render LeaveUploadDialog).
 */
export function usePublish<V>(
  mutation: Atom.AtomResultFn<PublishInput<V>, Artifact, unknown>,
  progressAtom: Atom.Writable<UploadProgress | undefined>,
) {
  const run = useAtomSet(mutation, { mode: 'promiseExit' })
  const control = useAtomSet(mutation)
  const progress = useAtomValue(progressAtom)
  const setProgress = useAtomSet(progressAtom)
  const [running, setRunning] = useState(false)
  // The blocker reads a ref, not `running`: a caller that navigates once
  // start() resolves (to the new artifact) does so before React re-renders.
  const active = useRef(false)
  const blockLeaving = useCallback<BlockerFunction>(
    // Only another page: the artifacts list keeps its search in the query.
    ({ currentLocation, nextLocation }) => active.current && currentLocation.pathname !== nextLocation.pathname,
    [],
  )
  const blocker = useBlocker(blockLeaving)

  useEffect(() => {
    if (!running) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [running])

  // The upload ended while the question was open: nothing is left to cancel.
  useEffect(() => {
    if (!running && blocker.state === 'blocked') blocker.reset()
  }, [running, blocker])

  const start = async (plan: Plan, values: V): Promise<Artifact | undefined> => {
    setProgress(undefined)
    setRunning(true)
    active.current = true
    try {
      const exit = await run({ plan, values })
      return Exit.isSuccess(exit) ? exit.value : undefined
    } finally {
      // Atom.fn keeps its last argument: drop the picked files and the password.
      control(Atom.Reset)
      setProgress(undefined)
      setRunning(false)
      active.current = false
    }
  }
  const cancel = () => control(Atom.Interrupt)
  /** Set while a navigation to another page waits for an answer. */
  const leave =
    blocker.state === 'blocked'
      ? {
          stay: () => blocker.reset(),
          go: () => {
            cancel()
            blocker.proceed()
          },
        }
      : undefined
  return { running, progress, start, cancel, leave }
}
