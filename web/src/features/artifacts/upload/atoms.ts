import { Atom } from 'effect/reactivity'
import { mutation } from '@/runtime/runtime'
import * as endpoints from '../endpoints'
import { toCreateArtifactRequest, toPublishRequest, type Artifact, type PublishValues, type VersionValues } from '../schemas'
import { publish } from './engine'
import { progressReporter, type UploadProgress } from './progress'
import type { Plan } from './selection'

/** Progress of the running publication, keyed by target: `new`, or the artifact ID for a new version. */
export const progress = Atom.family((_target: string) => Atom.make<UploadProgress | undefined>(undefined))

export const NEW = 'new'

export interface PublishInput<V> {
  readonly plan: Plan
  readonly values: V
}

/** Publishes picked files as a new artifact, with the form's settings. */
export const publishNew = mutation(
  (input: PublishInput<PublishValues>, get) =>
    publish(input.plan, input.values.entry, undefined, progressReporter((p) => get.set(progress(NEW), p)), (content) =>
      endpoints.create(toCreateArtifactRequest(content, input.values)),
    ),
  // Session: the account's used bytes change.
  { invalidates: ['artifacts', 'session'], success: 'Published' },
)

/** Publishes picked files as a new version of `id` (same link). */
export const publishVersion = Atom.family((id: string) =>
  mutation(
    (input: PublishInput<VersionValues>, get) =>
      publish(input.plan, input.values.entry, id, progressReporter((p) => get.set(progress(id), p)), (content) =>
        endpoints.createVersion(id, toPublishRequest(content, input.values)),
      ),
    { invalidates: ['artifacts', 'session'], success: (a: Artifact) => `Version ${a.version} is live` },
  ),
)
