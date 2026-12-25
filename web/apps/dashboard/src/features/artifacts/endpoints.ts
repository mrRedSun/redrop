import { Effect } from 'effect'
import { RedropApi, bytes, json } from '@/api/redrop-api'
import {
  Artifact,
  ArtifactList,
  CommentList,
  Comment,
  CreateArtifactRequest,
  CreateUploadRequest,
  FileList,
  PreviewLink,
  PublishRequest,
  Upload,
  UpdateArtifactRequest,
  VersionList,
  ViewList,
  ResolveCommentRequest,
  type ArtifactFilter,
  type FeedbackStatus,
} from './schemas'

// Typed endpoint functions over RedropApi; the only artifacts module that knows paths.

export const list = (f: ArtifactFilter) =>
  RedropApi.use((api) =>
    api.call({ method: 'GET', path: ['artifacts'], query: { q: f.q, status: f.status }, response: ArtifactList }),
  ).pipe(Effect.map((r) => r.items ?? []))

export const get = (id: string) => RedropApi.use((api) => api.call({ method: 'GET', path: ['artifacts', id], response: Artifact }))

export const update = (id: string, req: UpdateArtifactRequest) =>
  RedropApi.use((api) =>
    api.call({ method: 'PATCH', path: ['artifacts', id], body: json(UpdateArtifactRequest, req), response: Artifact }),
  )

export const rotate = (id: string) =>
  RedropApi.use((api) => api.call({ method: 'POST', path: ['artifacts', id, 'rotate'], response: Artifact }))

export const remove = (id: string) => RedropApi.use((api) => api.call({ method: 'DELETE', path: ['artifacts', id] }))

/** Short-lived owner link that bypasses gates and does not count as a view. */
export const preview = (id: string) =>
  RedropApi.use((api) => api.call({ method: 'POST', path: ['artifacts', id, 'preview'], response: PreviewLink }))

export const versions = (id: string) =>
  RedropApi.use((api) => api.call({ method: 'GET', path: ['artifacts', id, 'versions'], response: VersionList })).pipe(
    Effect.map((r) => r.items ?? []),
  )

export const activateVersion = (id: string, n: number) =>
  RedropApi.use((api) => api.call({ method: 'POST', path: ['artifacts', id, 'versions', n, 'activate'], response: Artifact }))

export const deleteVersion = (id: string, n: number) =>
  RedropApi.use((api) => api.call({ method: 'DELETE', path: ['artifacts', id, 'versions', n] }))

/** Files of a version; `version` 0 means the current one. */
export const files = (id: string, version: number) =>
  RedropApi.use((api) =>
    api.call({
      method: 'GET',
      path: ['artifacts', id, 'files'],
      query: { version: version > 0 ? String(version) : undefined },
      response: FileList,
    }),
  ).pipe(Effect.map((r) => ({ version: r.version, items: r.items ?? [] })))

export const views = (id: string) =>
  RedropApi.use((api) => api.call({ method: 'GET', path: ['artifacts', id, 'views'], response: ViewList })).pipe(
    Effect.map((r) => r.items ?? []),
  )

/** Viewer comments, oldest first. Untrusted text. */
export const feedback = (id: string, status: FeedbackStatus) =>
  RedropApi.use((api) =>
    api.call({ method: 'GET', path: ['artifacts', id, 'feedback'], query: { status }, response: CommentList }),
  ).pipe(Effect.map((r) => r.items ?? []))

export const resolveComment = (id: string, commentId: string, resolved: boolean) =>
  RedropApi.use((api) =>
    api.call({
      method: 'PATCH',
      path: ['artifacts', id, 'feedback', commentId],
      body: json(ResolveCommentRequest, { resolved }),
      response: Comment,
    }),
  )

export const deleteComment = (id: string, commentId: string) =>
  RedropApi.use((api) => api.call({ method: 'DELETE', path: ['artifacts', id, 'feedback', commentId] }))

// ---- publishing (DESIGN.md "Uploads"); the upload engine drives these ----

export const createUpload = (req: CreateUploadRequest) =>
  RedropApi.use((api) => api.call({ method: 'POST', path: ['uploads'], body: json(CreateUploadRequest, req), response: Upload }))

/** How many bytes the server holds, to resume from. */
export const uploadStatus = (id: string) => RedropApi.use((api) => api.call({ method: 'GET', path: ['uploads', id], response: Upload }))

/**
 * One chunk at `offset`, which must equal the bytes the server holds (409 otherwise).
 * Bounded by 10 minutes rather than 30 s: a 32 MiB chunk on a slow uplink takes minutes.
 */
export const putChunk = (id: string, offset: number, chunk: Blob) =>
  RedropApi.use((api) =>
    api.call({ method: 'PUT', path: ['uploads', id], query: { offset: String(offset) }, body: bytes(chunk), timeout: '10 minutes', response: Upload }),
  )

export const create = (req: CreateArtifactRequest) =>
  RedropApi.use((api) => api.call({ method: 'POST', path: ['artifacts'], body: json(CreateArtifactRequest, req), response: Artifact }))

export const createVersion = (id: string, req: PublishRequest) =>
  RedropApi.use((api) =>
    api.call({ method: 'POST', path: ['artifacts', id, 'versions'], body: json(PublishRequest, req), response: Artifact }),
  )
