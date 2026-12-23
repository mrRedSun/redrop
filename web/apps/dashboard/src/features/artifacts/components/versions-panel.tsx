import { useState } from 'react'
import { useAtomSet, useAtomValue } from '@effect/atom-react'
import { AsyncResultView } from '@/components/async-result-view'
import { ConfirmDialog } from '@/components/confirm-dialog'
import * as artifacts from '../atoms'
import { VersionList } from '@redrop/artifact-views/version-list'

/** Version history: make an older version current (rollback) or delete it. The link stays the same. */
export function VersionsPanel({ id }: { id: string }) {
  const result = useAtomValue(artifacts.versions(id))
  const activate = useAtomSet(artifacts.activateVersion(id))
  const remove = useAtomSet(artifacts.deleteVersion(id), { mode: 'promise' })
  const [deleting, setDeleting] = useState<number | null>(null)
  return (
    <AsyncResultView result={result}>
      {(versions) => (
        <>
          <p className="text-muted-foreground mb-4 text-sm">Notes on new versions are shown to viewers in the info panel's version list. Notes written before that stay private.</p>
          <VersionList versions={versions} onActivate={(v) => activate(v.number)} onDelete={(v) => setDeleting(v.number)} />
          <ConfirmDialog
            open={deleting !== null}
            onOpenChange={(o) => !o && setDeleting(null)}
            title={`Delete version ${deleting}?`}
            description="This version's files are removed. The live version is not affected."
            confirmLabel="Delete version"
            destructive
            onConfirm={() => (deleting === null ? undefined : remove(deleting))}
          />
        </>
      )}
    </AsyncResultView>
  )
}
