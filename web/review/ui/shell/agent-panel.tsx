import { useLayoutEffect, useRef } from 'react'
import { Trash2Icon, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { CommittedEvent } from '../../contract/events.ts'
import { unsavedCount } from '../../responses/session.ts'
import { useReviewEnvironment, useSessionSnapshot } from '../../hooks/review-context.ts'

/**
 * Demo only: the stream the publishing agent reads, one committed event per line with its sequence
 * number, as `redrop review wait --json` prints it (its response field), so the format can be judged.
 */
export function AgentPanel({ onClose }: { readonly onClose: () => void }) {
  const { demo } = useReviewEnvironment()
  const snapshot = useSessionSnapshot()
  const log = useRef<HTMLPreElement>(null)
  const saved: readonly CommittedEvent[] = demo ? demo.history() : []
  const waiting = unsavedCount(snapshot)

  useLayoutEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight })
  }, [saved.length, snapshot.lastSeq])

  if (!demo) return null
  return (
    <section id="agent-view" aria-labelledby="agent-view-title" className="grid gap-3 rounded-lg border bg-card p-4">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 id="agent-view-title" className="text-sm font-semibold">Agent view <span className="font-normal text-muted-foreground">(demo)</span></h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            What <code className="font-mono">redrop review wait --json</code> would print: one committed event per line, with the server's sequence number, time and quotes.
            {waiting > 0 && ` ${waiting} waiting to be saved.`}
          </p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Close agent view" onClick={onClose}><XIcon /></Button>
      </div>
      <pre
        ref={log}
        tabIndex={0}
        aria-label="Saved events"
        className="rd-focus max-h-80 overflow-auto rounded-md bg-muted p-3 font-mono text-[0.6875rem] leading-5"
      >
        {saved.length === 0 ? <span className="text-muted-foreground">No events yet.</span> : saved.map(entry => JSON.stringify(entry)).join('\n')}
      </pre>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>{demo.persistent ? 'Responses are kept in this browser.' : 'This browser blocks storage: responses last until reload.'}</span>
        <Button variant="outline" size="xs" className="ml-auto" onClick={demo.reset}>
          <Trash2Icon aria-hidden /> Reset demo
        </Button>
      </div>
    </section>
  )
}
