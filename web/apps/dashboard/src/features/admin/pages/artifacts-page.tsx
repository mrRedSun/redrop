import { useState } from 'react'
import { useAtomSet, useAtomValue } from '@effect/atom-react'
import { Lock, Search } from 'lucide-react'
import { AsyncResultView } from '@/components/async-result-view'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { DataTable } from '@redrop/ui/components/data-table'
import { EmptyState } from '@redrop/ui/components/empty-state'
import { Badge } from '@redrop/ui/ui/badge'
import { RowActionsButton } from '@/components/row-actions-button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@redrop/ui/ui/dropdown-menu'
import { Input } from '@redrop/ui/ui/input'
import { useDebouncedValue } from '@/hooks/use-debounced-value'
import { formatBytes, relativeTime } from '@redrop/artifact-views/format'
import { useKeepPrevious } from '@/runtime/use-keep-previous'
import { ArtifactStatusBadge } from '@redrop/artifact-views/status-badge'
import { tunnelState } from '@/features/artifacts/schemas'
import * as admin from '../atoms'
import type { AdminArtifact } from '../schemas'

/** Every user's artifacts, metadata only: no links, no previews. Revoke or delete for abuse. */
export function Component() {
  const [draft, setDraft] = useState('')
  const q = useDebouncedValue(draft.trim(), 300)
  const result = useKeepPrevious(useAtomValue(admin.artifacts(admin.artifactsKey('all', q))))
  return (
    <div className="flex flex-col gap-4">
      <div className="relative w-full @xl/main:w-72">
        <Search className="text-muted-foreground absolute top-2.5 left-2.5 size-4" />
        <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Search title, id, or token" className="pl-8" />
      </div>
      <AsyncResultView result={result}>
        {(items, waiting) => (
          <DataTable<AdminArtifact>
            rows={[...items]}
            stale={waiting}
            rowKey={(a) => a.id}
            empty={<EmptyState icon={Search} title="No artifacts" />}
            columns={[
              {
                header: 'Title',
                cell: (a) => (
                  <span className="flex items-center gap-1.5">
                    {a.has_password && <Lock className="text-muted-foreground size-3.5" aria-label="Password protected" />}
                    <span className="max-w-64 truncate">{a.title || a.id}</span>
                    {a.e2e && <Badge variant="outline" title="End-to-end encrypted">e2e</Badge>}
                  </span>
                ),
              },
              { header: 'Owner', cell: (a) => a.owner_username },
              { header: 'Kind', className: 'hidden md:table-cell', cell: (a) => <span className="text-muted-foreground">{a.kind === 'tunnel' ? `tunnel, ${tunnelState(a)}` : a.kind}</span> },
              { header: 'Status', cell: (a) => <ArtifactStatusBadge artifact={a} /> },
              { header: 'Views', className: 'hidden md:table-cell', cell: (a) => (a.max_views ? `${a.views} / ${a.max_views}` : a.views) },
              { header: 'Size', className: 'hidden md:table-cell', cell: (a) => formatBytes(a.total_size) },
              { header: 'Expires', className: 'hidden lg:table-cell', cell: (a) => (a.expires_at ? relativeTime(a.expires_at) : 'never') },
              { header: '', className: 'w-10', cell: (a) => <ModerationActions artifact={a} /> },
            ]}
          />
        )}
      </AsyncResultView>
    </div>
  )
}

function ModerationActions({ artifact }: { artifact: AdminArtifact }) {
  const setRevoked = useAtomSet(admin.setArtifactRevoked(artifact.id))
  const remove = useAtomSet(admin.deleteArtifact(artifact.id), { mode: 'promise' })
  const endTunnel = useAtomSet(admin.endTunnel(artifact.id))
  const [confirming, setConfirming] = useState(false)
  // Restore clears only an administrator's revocation; an owner's own stays.
  const revoked = artifact.revoked_by_admin
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <RowActionsButton aria-label="Moderation actions" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setRevoked(!revoked)}>{revoked ? 'Restore' : 'Revoke'}</DropdownMenuItem>
          {artifact.kind === 'tunnel' && artifact.online && <DropdownMenuItem onSelect={() => endTunnel()}>End tunnel connection</DropdownMenuItem>}
          <DropdownMenuItem variant="destructive" onSelect={() => setConfirming(true)}>Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Delete this artifact?"
        description={<>“{artifact.title || artifact.id}” owned by {artifact.owner_username} is removed with all versions. The owner is not notified.</>}
        confirmLabel="Delete"
        destructive
        onConfirm={() => remove()}
      />
    </>
  )
}
