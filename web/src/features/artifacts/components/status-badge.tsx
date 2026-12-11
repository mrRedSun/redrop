import { StatusBadge, type StatusTone } from '@/components/status-badge'
import { type ArtifactStatus, statusLabel } from '../schemas'

const tones: Record<ArtifactStatus, StatusTone> = {
  active: 'success',
  expired: 'neutral',
  exhausted: 'neutral',
  revoked: 'destructive',
}

export function ArtifactStatusBadge({ artifact }: { artifact: { readonly status: ArtifactStatus; readonly revoked_by_admin: boolean } }) {
  return <StatusBadge tone={tones[artifact.status]}>{statusLabel(artifact)}</StatusBadge>
}
