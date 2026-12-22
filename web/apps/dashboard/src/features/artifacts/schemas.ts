import { Option, Schema } from 'effect'
import { narrow } from '@/api/codecs'
import * as Api from '@/lib/openapi.gen'
import { formatBytes } from '@redrop/artifact-views/format'
import { ARTIFACT_KINDS, ARTIFACT_STATUSES } from '@redrop/artifact-views/model'

export { groupByVersion, shareLink, statusLabel, tunnelState } from '@redrop/artifact-views/model'

// ---- wire (lib/openapi.gen.ts, narrowed where the dashboard reads more than the API declares) ----

export const ArtifactStatus = Schema.Literals(ARTIFACT_STATUSES)
export type ArtifactStatus = typeof ArtifactStatus.Type

/**
 * `kind` and `status` are enums the API declares as plain strings. `tunnel`:
 * a live app served from the owner's computer by `redrop tunnel`; no files
 * or versions. `url` is present for the owner only; admin views use
 * AdminArtifact, which has no url field at all.
 */
export const Artifact = narrow(Api.Artifact, { kind: Schema.Literals(ARTIFACT_KINDS), status: ArtifactStatus })
export type Artifact = typeof Artifact.Type
export const ArtifactList = narrow(Api.ArtifactList, { items: Schema.NullOr(Schema.Array(Artifact)) })

/** PATCH /artifacts/{id}. Absent key = unchanged. */
export const UpdateArtifactRequest = Api.UpdateArtifactRequest
export type UpdateArtifactRequest = typeof UpdateArtifactRequest.Type

export const Version = Api.Version
export type Version = typeof Version.Type
export const VersionList = Api.VersionList

export const FileEntry = Api.FileEntry
export type FileEntry = typeof FileEntry.Type
export const FileList = Api.FileList

export const View = Api.View
export type View = typeof View.Type
export const ViewList = Api.ViewList

// ---- viewer feedback (every text field is untrusted viewer input: render as text only) ----

/** The text a comment is anchored to: a W3C text quote. */
export const TextQuote = Api.TextQuote
export type TextQuote = typeof TextQuote.Type

/** `quote` is a Go pointer, null for a comment on no selection. */
export const Comment = narrow(Api.Comment, { quote: Schema.NullOr(TextQuote) }, { nullable: ['quote'] })
export type Comment = typeof Comment.Type
export const CommentList = narrow(Api.CommentList, { items: Schema.NullOr(Schema.Array(Comment)) }, { nullable: ['quote'] })
export const ResolveCommentRequest = Api.ResolveCommentRequest

export type FeedbackStatus = 'open' | 'all'

export const PreviewLink = Api.PreviewLink
export type PreviewLink = typeof PreviewLink.Type

// ---- list filter (lives in the URL; this schema is its only parser) ----

export const StatusFilter = Schema.Literals(['active', 'expired', 'exhausted', 'revoked', 'all'])
export const ArtifactFilter = Schema.Struct({ q: Schema.String, status: StatusFilter })
export type ArtifactFilter = typeof ArtifactFilter.Type
export const defaultFilter: ArtifactFilter = { q: '', status: 'all' }

/** URL -> filter. Unknown or missing values fall back per field; never throws. */
export const filterFromSearch = (params: URLSearchParams): ArtifactFilter => ({
  q: params.get('q')?.trim() ?? defaultFilter.q,
  status: Option.getOrElse(Schema.decodeUnknownOption(StatusFilter)(params.get('status')), () => defaultFilter.status),
})

// ---- settings form ----

export const TtlChoice = Schema.Literals(['keep', '1h', '1d', '7d', '30d', '1y', 'never'])
export const PasswordAction = Schema.Literals(['keep', 'set', 'remove'])

const lifetimes = { '1h': '1 hour', '1d': '1 day', '7d': '7 days', '30d': '30 days', '1y': '1 year' } as const
/** Labels of TtlChoice: keep, or a lifetime counted from the submission. */
export const settingsTtlLabels: Record<typeof TtlChoice.Type, string> = {
  keep: 'Keep current expiry',
  ...(Object.fromEntries(Object.entries(lifetimes).map(([k, v]) => [k, `${v} from now`])) as Record<keyof typeof lifetimes, string>),
  never: 'Never expire',
}

const ViewLimit = Schema.NumberFromString.check(
  Schema.isInt({ message: 'Whole number' }),
  Schema.isBetween({ minimum: 0, maximum: 1_000_000 }, { message: '0 to 1,000,000 (0 = unlimited)' }),
)

const Title = Schema.Trim.check(Schema.isMaxLength(200, { message: 'At most 200 characters' }))

export const ArtifactSettingsForm = Schema.Struct({
  title: Title,
  ttl: TtlChoice,
  passwordAction: PasswordAction,
  password: Schema.String,
  maxViews: ViewLimit,
  resetViews: Schema.Boolean,
  spa: Schema.Boolean,
  infoButton: Schema.Boolean,
  oldVersions: Schema.Boolean,
  feedback: Schema.Boolean,
  browseFiles: Schema.Boolean,
}).check(
  Schema.makeFilter((v) =>
    v.passwordAction !== 'set' || v.password.length > 0 ? undefined : { path: ['password'], issue: 'Enter the new password' },
  ),
)
export type ArtifactSettings = typeof ArtifactSettingsForm.Type
export type ArtifactSettingsInput = typeof ArtifactSettingsForm.Encoded

/**
 * Artifact -> form defaults. Pure. The read model has no SPA flag; it is a
 * property of the current version, so callers pass that version's value.
 */
export const settingsDefaults = (a: Artifact, spa: boolean): ArtifactSettingsInput => ({
  title: a.title,
  ttl: 'keep',
  passwordAction: 'keep',
  password: '',
  maxViews: String(a.max_views),
  resetViews: false,
  spa,
  infoButton: a.info_button,
  oldVersions: a.viewer_old_versions,
  feedback: a.feedback,
  browseFiles: a.browse_files,
})

/**
 * Form -> PATCH body. Keep omits expiry/password instead of resetting
 * them. Explicit TTL choices are relative to the submission time. `spa`
 * only applies to bundles. The viewer switches are always sent, so saving
 * stores the values the owner saw as the artifact's own. Tunnels have no
 * view limit, older versions or stored files, so those are never sent for them.
 * Review guides take responses on their own page: no feedback or file browsing.
 */
export const toUpdateRequest = (v: ArtifactSettings, kind: Artifact['kind']): UpdateArtifactRequest => ({
  title: v.title,
  ...(kind !== 'tunnel' && { max_views: v.maxViews }),
  ...(v.ttl !== 'keep' && { ttl: v.ttl }),
  ...(v.passwordAction === 'set' && { password: v.password }),
  ...(v.passwordAction === 'remove' && { password: '' }),
  ...(v.resetViews && kind !== 'tunnel' && { reset_views: true }),
  ...(kind === 'bundle' && { spa: v.spa }),
  info_button: v.infoButton,
  ...(kind !== 'tunnel' && { viewer_old_versions: v.oldVersions }),
  ...(kind !== 'review' && { feedback: v.feedback }),
  ...(kind !== 'tunnel' && kind !== 'review' && { browse_files: v.browseFiles }),
})

// ---- publishing (DESIGN.md "Uploads": chunked, resumable, then finalized) ----

/** POST /uploads. `artifact_id` declares a new version, so the server refuses plaintext for an encrypted artifact up front. */
export const CreateUploadRequest = Api.CreateUploadRequest
export type CreateUploadRequest = typeof CreateUploadRequest.Type

export const Upload = Api.Upload
export type Upload = typeof Upload.Type

/** What the dashboard publishes: never a review guide, which only `redrop review publish` creates. */
export const ContentKind = Schema.Literals(['html', 'file', 'bundle'])
export type ContentKind = typeof ContentKind.Type

/** POST /artifacts/{id}/versions, and the content half of a new artifact. Absent key = server default. */
export const PublishRequest = narrow(Api.PublishRequest, { kind: ContentKind })
export type PublishRequest = typeof PublishRequest.Type

/** POST /artifacts. */
export const CreateArtifactRequest = narrow(Api.CreateArtifactRequest, { kind: ContentKind })
export type CreateArtifactRequest = typeof CreateArtifactRequest.Type

/** Content ready to publish: what was uploaded and how the server should read it. */
export interface PublishedContent {
  readonly uploadId: string
  readonly sha256: string
  readonly kind: ContentKind
  readonly filename: string
  /** Bundle start page; empty lets the server pick index.html, or list the files. */
  readonly entry: string
}

const Note = Schema.Trim.check(Schema.isMaxLength(500, { message: 'At most 500 characters' }))

/** Expiry of a new artifact: the server default, or a lifetime from now. */
export const NewTtlChoice = Schema.Literals(['default', '1h', '1d', '7d', '30d', '1y', 'never'])
export const newTtlLabels: Record<typeof NewTtlChoice.Type, string> = { default: 'Server default', ...lifetimes, never: 'Never expire' }

export const PublishForm = Schema.Struct({
  title: Title,
  ttl: NewTtlChoice,
  /** Empty: anyone with the link can open it. */
  password: Schema.String,
  maxViews: ViewLimit,
  note: Note,
  /** Bundle start page; empty = the CLI default (index.html when present, else a file listing). */
  entry: Schema.String,
})
export type PublishValues = typeof PublishForm.Type
export const publishDefaults: typeof PublishForm.Encoded = { title: '', ttl: 'default', password: '', maxViews: '0', note: '', entry: '' }

export const VersionForm = Schema.Struct({ note: Note, entry: Schema.String })
export type VersionValues = typeof VersionForm.Type
export const versionDefaults: typeof VersionForm.Encoded = { note: '', entry: '' }

const content = (c: PublishedContent, note: string): PublishRequest => ({
  upload_id: c.uploadId,
  sha256: c.sha256,
  kind: c.kind,
  ...(c.filename && { filename: c.filename }),
  ...(c.entry && { entry: c.entry }),
  ...(note && { note }),
})

/** Form + upload -> POST /artifacts body, with the same fields `redrop share` sends. Pure. */
export const toCreateArtifactRequest = (c: PublishedContent, v: PublishValues): CreateArtifactRequest => ({
  ...content(c, v.note),
  ...(v.title && { title: v.title }),
  ...(v.ttl !== 'default' && { ttl: v.ttl }),
  ...(v.password && { password: v.password }),
  ...(v.maxViews > 0 && { max_views: v.maxViews }),
})

/** Upload -> POST /artifacts/{id}/versions body, as `redrop update` sends it. Pure. */
export const toPublishRequest = (c: PublishedContent, v: VersionValues): PublishRequest => content(c, v.note)

/**
 * Why `bytes` more can't be stored, or undefined when it fits or there is no
 * quota. Checked before anything is read or sent; the server stays authoritative.
 */
export const quotaProblem = (bytes: number, user: { readonly quota_bytes: number; readonly used_bytes: number }): string | undefined => {
  if (user.quota_bytes <= 0) return undefined
  const left = Math.max(0, user.quota_bytes - user.used_bytes)
  return bytes > left ? `This needs ${formatBytes(bytes)}, but only ${formatBytes(left)} of your ${formatBytes(user.quota_bytes)} quota is left.` : undefined
}
