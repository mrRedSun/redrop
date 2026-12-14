import { Option, Schema } from 'effect'
import { ListOf, Timestamp } from '@/api/codecs'
import { formatBytes } from '@/lib/format'

// ---- wire ----

export const ArtifactStatus = Schema.Literals(['active', 'expired', 'exhausted', 'revoked'])
export type ArtifactStatus = typeof ArtifactStatus.Type

export const Artifact = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** `tunnel`: a live app served from the owner's computer by `redrop tunnel`; no files or versions. */
  kind: Schema.Literals(['html', 'file', 'bundle', 'tunnel', 'review']),
  status: ArtifactStatus,
  /** Secret link. Present for the owner only; admin views use AdminArtifact (no url field at all). */
  url: Schema.String,
  has_password: Schema.Boolean,
  max_views: Schema.Number,
  views: Schema.Number,
  previews: Schema.Number,
  files: Schema.Number,
  size: Schema.Number,
  total_size: Schema.Number,
  version: Schema.Number,
  versions: Schema.Number,
  token_name: Schema.optionalKey(Schema.String),
  created_at: Timestamp,
  updated_at: Timestamp,
  expires_at: Schema.NullOr(Timestamp),
  last_viewed_at: Schema.NullOr(Timestamp),
  purge_at: Schema.NullOr(Timestamp),
  /** Effective: the artifact's own setting, or the server default when it has none. */
  info_button: Schema.Boolean,
  /** Viewers can open older versions from the info panel. */
  viewer_old_versions: Schema.Boolean,
  /** Viewers can leave comments from the info panel (only while the info button is shown). */
  feedback: Schema.Boolean,
  /**
   * Viewers can browse every file of a bundle with an entry page (the owner's setting). Single files
   * and bundles without an entry page always list their files (DESIGN.md "Code browser").
   */
  browse_files: Schema.Boolean,
  /** An administrator revoked it (status `revoked`); only an administrator can restore it. */
  revoked_by_admin: Schema.Boolean,
  /** End-to-end encrypted: the server holds only ciphertext, and `url` lacks the key (DESIGN.md). */
  e2e: Schema.Boolean,
  /** End-to-end encrypted only: the link to give out, on this server's own origin, without its `#k=` key. */
  e2e_link: Schema.optionalKey(Schema.String),
  /** Tunnels only: the owner's `redrop tunnel` is connected. Always false for other kinds. */
  online: Schema.Boolean,
})
export type Artifact = typeof Artifact.Type

/** The link people open: an end-to-end encrypted artifact's goes through this server's key intake page. */
export const shareLink = (a: { readonly url: string; readonly e2e: boolean; readonly e2e_link?: string }): string =>
  a.e2e && a.e2e_link ? a.e2e_link : a.url

/** A tunnel's connection, for labels: online while its `redrop tunnel` runs. */
export const tunnelState = (a: { readonly online: boolean }): string => (a.online ? 'online' : 'offline')

/** The status as shown to people: an administrator's revocation is named as such. */
export const statusLabel = (a: { readonly status: ArtifactStatus; readonly revoked_by_admin: boolean }): string =>
  a.revoked_by_admin ? 'revoked by an administrator' : a.status
export const ArtifactList = ListOf(Artifact)

/** PATCH /artifacts/{id}. Absent key = unchanged. */
export const UpdateArtifactRequest = Schema.Struct({
  title: Schema.optionalKey(Schema.String),
  ttl: Schema.optionalKey(Schema.String),
  password: Schema.optionalKey(Schema.String),
  max_views: Schema.optionalKey(Schema.Number),
  reset_views: Schema.optionalKey(Schema.Boolean),
  spa: Schema.optionalKey(Schema.Boolean),
  info_button: Schema.optionalKey(Schema.Boolean),
  viewer_old_versions: Schema.optionalKey(Schema.Boolean),
  feedback: Schema.optionalKey(Schema.Boolean),
  browse_files: Schema.optionalKey(Schema.Boolean),
  revoked: Schema.optionalKey(Schema.Boolean),
})
export type UpdateArtifactRequest = typeof UpdateArtifactRequest.Type

export const Version = Schema.Struct({
  number: Schema.Number,
  kind: Schema.String,
  size: Schema.Number,
  files: Schema.Number,
  entry: Schema.String,
  spa: Schema.Boolean,
  note: Schema.String,
  /** Viewers see the note in the info panel. False for notes written before notes were shown. */
  note_public: Schema.Boolean,
  created_at: Timestamp,
  token_name: Schema.optionalKey(Schema.String),
  current: Schema.Boolean,
})
export type Version = typeof Version.Type
export const VersionList = ListOf(Version)

export const FileEntry = Schema.Struct({ path: Schema.String, size: Schema.Number, content_type: Schema.String })
export type FileEntry = typeof FileEntry.Type
export const FileList = Schema.Struct({ version: Schema.Number, items: Schema.NullOr(Schema.Array(FileEntry)) })

export const View = Schema.Struct({
  at: Timestamp,
  outcome: Schema.String,
  country: Schema.String,
  client: Schema.String,
})
export type View = typeof View.Type
export const ViewList = ListOf(View)

// ---- viewer feedback (every text field is untrusted viewer input: render as text only) ----

/** The text a comment is anchored to: a W3C text quote. */
export const TextQuote = Schema.Struct({ exact: Schema.String, prefix: Schema.String, suffix: Schema.String })
export type TextQuote = typeof TextQuote.Type

export const Comment = Schema.Struct({
  id: Schema.String,
  /** The version on screen when it was posted. */
  version: Schema.Number,
  /** pathname + search + hash inside the artifact. */
  page: Schema.String,
  body: Schema.String,
  /** Optional, unverified name the viewer typed. */
  name: Schema.String,
  quote: Schema.NullOr(TextQuote),
  created_at: Timestamp,
  resolved_at: Schema.NullOr(Timestamp),
})
export type Comment = typeof Comment.Type
export const CommentList = ListOf(Comment)
export const ResolveCommentRequest = Schema.Struct({ resolved: Schema.Boolean })

export type FeedbackStatus = 'open' | 'all'

/** Comments grouped by version, newest version first; oldest comment first inside a group. Pure. */
export const groupByVersion = (comments: ReadonlyArray<Comment>): Array<{ version: number; comments: Comment[] }> => {
  const groups = new Map<number, Comment[]>()
  for (const c of comments) {
    const list = groups.get(c.version) ?? []
    list.push(c)
    groups.set(c.version, list)
  }
  return [...groups.entries()]
    .sort(([a], [b]) => b - a)
    .map(([version, list]) => ({ version, comments: list.sort((x, y) => x.created_at.getTime() - y.created_at.getTime()) }))
}

export const PreviewLink = Schema.Struct({ url: Schema.String, expires_at: Timestamp })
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

export const ContentKind = Schema.Literals(['html', 'file', 'bundle'])
export type ContentKind = typeof ContentKind.Type

/** POST /uploads. `artifact_id` declares a new version, so the server refuses plaintext for an encrypted artifact up front. */
export const CreateUploadRequest = Schema.Struct({ size: Schema.Number, artifact_id: Schema.optionalKey(Schema.String) })
export type CreateUploadRequest = typeof CreateUploadRequest.Type

export const Upload = Schema.Struct({
  id: Schema.String,
  size: Schema.Number,
  received: Schema.Number,
  chunk_size: Schema.Number,
  expires_at: Timestamp,
})
export type Upload = typeof Upload.Type

/** POST /artifacts/{id}/versions, and the content half of a new artifact. Absent key = server default. */
export const PublishRequest = Schema.Struct({
  upload_id: Schema.String,
  sha256: Schema.String,
  kind: ContentKind,
  filename: Schema.optionalKey(Schema.String),
  entry: Schema.optionalKey(Schema.String),
  note: Schema.optionalKey(Schema.String),
})
export type PublishRequest = typeof PublishRequest.Type

/** POST /artifacts. */
export const CreateArtifactRequest = Schema.Struct({
  ...PublishRequest.fields,
  title: Schema.optionalKey(Schema.String),
  ttl: Schema.optionalKey(Schema.String),
  password: Schema.optionalKey(Schema.String),
  max_views: Schema.optionalKey(Schema.Number),
})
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
