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
    <section id="agent-view" aria-labelledby="agent-view-title" className="appear mt-6 grid min-w-0 gap-3 rounded-xl border bg-card p-5 shadow-sm">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 id="agent-view-title" className="text-lg font-bold">Agent view <span className="font-normal text-muted-foreground">(demo)</span></h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            <code className="font-mono">redrop review wait --json</code> · {saved.length} saved
            {waiting > 0 && ` ${waiting} waiting to be saved.`}
          </p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Close agent view" onClick={onClose}><XIcon /></Button>
      </div>
      <pre
        ref={log}
        tabIndex={0}
        aria-label="Saved events"
        className="rd-focus min-w-0 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-4 font-mono text-[13px] leading-6"
      >
        {saved.length === 0 ? <span className="text-muted-foreground">No events yet.</span> : saved.map(entry => JSON.stringify(entry)).join('\n')}
      </pre>
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span>{demo.note ?? (demo.persistent ? 'Responses are kept in this browser.' : 'This browser blocks storage: responses last until reload.')}</span>
        <Button variant="outline" size="sm" className="ml-auto" onClick={demo.reset}>
          <Trash2Icon aria-hidden /> Reset demo
        </Button>
      </div>
    </section>
  )
}
