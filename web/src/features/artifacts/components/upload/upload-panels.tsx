import { useNavigate } from 'react-router'
import { paths } from '@/app/paths'
import { DropOverlay } from '@/components/drop-overlay'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { useFileDrop } from '@/hooks/use-file-drop'
import type { Artifact } from '../../schemas'
import * as uploads from '../../upload/atoms'
import { useSelection, usePublish } from '../../upload/hooks'
import { DropZone } from './drop-zone'
import { LeaveUploadDialog } from './leave-upload-dialog'
import { NewArtifactForm, NewVersionForm } from './publish-forms'
import { SelectionSummary } from './selection-summary'
import { UploadProgressView } from './upload-progress'

const hint = 'One file is shared as a page or file; several files or a folder become a site.'

/** Artifacts list: publish a new artifact by dropping anywhere on the page, or with the pickers. Opens it once published. */
export function NewArtifactUpload() {
  const { selection, fromDrop, fromInput, clear } = useSelection()
  const publish = usePublish(uploads.publishNew, uploads.progress(uploads.NEW))
  const navigate = useNavigate()
  const dragging = useFileDrop(fromDrop, !publish.running)
  return (
    <>
      <DropOverlay visible={dragging} title="Drop to publish" hint={hint} />
      <LeaveUploadDialog leave={publish.leave} progress={publish.progress} />
      {selection.state === 'ready' ? (
        <Card className="mb-6">
          <CardHeader><CardTitle className="text-base">New artifact</CardTitle></CardHeader>
          <CardContent className="space-y-6">
            <SelectionSummary plan={selection.plan} />
            <NewArtifactForm
              key={selection.id}
              plan={selection.plan}
              running={publish.running}
              onDiscard={clear}
              onSubmit={async (values) => {
                const artifact = await publish.start(selection.plan, values)
                if (artifact) navigate(paths.artifact(artifact.id))
              }}
              progress={<UploadProgressView progress={publish.progress} onCancel={publish.cancel} />}
            />
          </CardContent>
        </Card>
      ) : (
        <div className="mb-6">
          <DropZone
            title="Drop files or a folder here to publish"
            hint={hint}
            active={dragging}
            busy={selection.state === 'listing'}
            error={selection.state === 'invalid' ? selection.error : undefined}
            onFiles={fromInput}
          />
        </div>
      )}
    </>
  )
}

/**
 * Artifact page: publish a new version (same link). End-to-end encrypted
 * artifacts are refused plaintext by the server, so the zone is off and
 * points to the CLI, which encrypts locally.
 */
export function NewVersionUpload({ artifact }: { artifact: Artifact }) {
  const { selection, fromDrop, fromInput, clear } = useSelection()
  const publish = usePublish(uploads.publishVersion(artifact.id), uploads.progress(artifact.id))
  const dragging = useFileDrop(fromDrop, !artifact.e2e && !publish.running)
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">New version</CardTitle></CardHeader>
      <CardContent className="space-y-6">
        <DropOverlay visible={dragging} title="Drop to publish a new version" hint="The link stays the same." />
        <LeaveUploadDialog leave={publish.leave} progress={publish.progress} />
        {selection.state === 'ready' ? (
          <>
            <SelectionSummary plan={selection.plan} />
            <NewVersionForm
              key={selection.id}
              plan={selection.plan}
              running={publish.running}
              onDiscard={clear}
              onSubmit={async (values) => {
                if (await publish.start(selection.plan, values)) clear()
              }}
              progress={<UploadProgressView progress={publish.progress} onCancel={publish.cancel} />}
            />
          </>
        ) : (
          <DropZone
            title={artifact.e2e ? 'New versions of encrypted artifacts come from the CLI' : 'Drop files or a folder to publish a new version'}
            hint="The link stays the same; viewers get the new version."
            active={dragging}
            busy={selection.state === 'listing'}
            error={selection.state === 'invalid' ? selection.error : undefined}
            disabled={artifact.e2e}
            disabledReason={<>End-to-end encrypted: publish new versions with <code>redrop update {artifact.id} PATH</code>, which encrypts on your computer.</>}
            onFiles={fromInput}
          />
        )}
      </CardContent>
    </Card>
  )
}
