import { Effect, Option, Schema } from 'effect'
import { ListOf, Timestamp } from '@/api/codecs'
import { ArtifactStatus } from '@/features/artifacts/schemas'
import { User } from '@/features/auth/schemas'
import { GB } from '@redrop/artifact-views/format'

// ---- wire ----

export const Stats = Schema.Struct({
  users: Schema.Number,
  artifacts: Schema.Number,
  active_artifacts: Schema.Number,
  logical_bytes: Schema.Number,
  stored_bytes: Schema.Number,
  staged_bytes: Schema.Number,
  reserved_bytes: Schema.Number,
  max_total_bytes: Schema.Number,
  max_version_bytes: Schema.Number,
})
export type Stats = typeof Stats.Type

export { User }
export type User = typeof User.Type
export const UserList = ListOf(User)

/**
 * Admins see metadata only (DESIGN.md "Admin privacy"). This Schema has no
 * `url`: even if the server sent one, decoding would drop it.
 */
export const AdminArtifact = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  kind: Schema.String,
  status: ArtifactStatus,
  /** The API omits an empty owner name (pkg/api.Artifact, omitempty); it reads as ''. */
  owner_username: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed(''))),
  has_password: Schema.Boolean,
  max_views: Schema.Number,
  views: Schema.Number,
  size: Schema.Number,
  total_size: Schema.Number,
  versions: Schema.Number,
  created_at: Timestamp,
  expires_at: Schema.NullOr(Timestamp),
  last_viewed_at: Schema.NullOr(Timestamp),
  /** Set by an administrator; "Restore" clears only this, never the owner's own revocation. */
  revoked_by_admin: Schema.Boolean,
  /** End-to-end encrypted: nobody on the server can read the content. */
  e2e: Schema.Boolean,
  /** Tunnels only: the owner's `redrop tunnel` is connected. */
  online: Schema.Boolean,
})
export type AdminArtifact = typeof AdminArtifact.Type
export const AdminArtifactList = ListOf(AdminArtifact)

/** A connected tunnel (GET /admin/tunnels): metadata only, never the link. */
export const AdminTunnel = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  owner_username: Schema.String,
  token_name: Schema.String,
  connected_at: Timestamp,
  streams: Schema.Number,
  bytes_this_hour: Schema.Number,
})
export type AdminTunnel = typeof AdminTunnel.Type
export const AdminTunnelList = ListOf(AdminTunnel)

/** One audited action on a report. */
export const ReportAction = Schema.Struct({
  at: Timestamp,
  actor: Schema.String,
  action: Schema.String,
  detail: Schema.String,
})

/**
 * An abuse report (DESIGN.md "Abuse handling"). `details`, `contact` and
 * system findings are untrusted text: render them as text only, never as
 * HTML or a link. `reported_url` is the one artifact link an admin sees:
 * the one the reporter submitted.
 */
export const Report = Schema.Struct({
  id: Schema.String,
  source: Schema.Literals(['visitor', 'system']),
  category: Schema.String,
  details: Schema.String,
  contact: Schema.String,
  reported_url: Schema.String,
  version: Schema.Number,
  status: Schema.Literals(['open', 'resolved', 'dismissed']),
  created_at: Timestamp,
  closed_at: Schema.NullOr(Timestamp),
  closed_by: Schema.String,
  artifact_id: Schema.String,
  artifact: Schema.NullOr(AdminArtifact),
  owner_username: Schema.String,
  owner_suspended: Schema.Boolean,
  history: Schema.NullOr(Schema.Array(ReportAction)),
})
export type Report = typeof Report.Type
const NonNegativeInteger = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))
const PositiveInteger = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))
export const ReportList = Schema.Struct({
  items: Schema.NullOr(Schema.Array(Report)),
  total: NonNegativeInteger,
  page: PositiveInteger,
  page_size: PositiveInteger,
})
export type ReportList = typeof ReportList.Type

export const ReportStatus = Schema.Literals(['open', 'resolved', 'dismissed'])
export type ReportStatus = typeof ReportStatus.Type
export const ReportStatusUpdate = Schema.Struct({ status: ReportStatus })

export const ReportStatusFilter = Schema.Literals(['open', 'resolved', 'dismissed', 'all'])
export type ReportStatusFilter = typeof ReportStatusFilter.Type
export const ReportSourceFilter = Schema.Literals(['all', 'visitor', 'system'])
export type ReportSourceFilter = typeof ReportSourceFilter.Type
export type ReportFilter = { readonly status: ReportStatusFilter; readonly source: ReportSourceFilter; readonly page: number }

/** Invalid URL filters fall back to the first page of the open queue. */
export const reportFilterFromSearch = (params: URLSearchParams): ReportFilter => {
  const page = Number(params.get('page'))
  return {
    status: Option.getOrElse(Schema.decodeUnknownOption(ReportStatusFilter)(params.get('status')), () => 'open' as const),
    source: Option.getOrElse(Schema.decodeUnknownOption(ReportSourceFilter)(params.get('source')), () => 'all' as const),
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  }
}

/** Changing either filter starts at page one; paging preserves both filters. */
export const reportSearch = (params: URLSearchParams, patch: Partial<ReportFilter>): URLSearchParams => {
  const next = new URLSearchParams(params)
  if (patch.status !== undefined) {
    if (patch.status === 'open') next.delete('status')
    else next.set('status', patch.status)
  }
  if (patch.source !== undefined) {
    if (patch.source === 'all') next.delete('source')
    else next.set('source', patch.source)
  }
  const page = patch.status !== undefined || patch.source !== undefined ? 1 : patch.page
  if (page !== undefined) {
    if (page === 1) next.delete('page')
    else next.set('page', String(page))
  }
  return next
}

/** Only an http(s) address becomes a link, whatever the server sent. */
export const reportedLink = (r: Pick<Report, 'reported_url'>): string | undefined => (/^https?:\/\//i.test(r.reported_url) ? r.reported_url : undefined)

export const Invite = Schema.Struct({
  id: Schema.String,
  note: Schema.String,
  role: Schema.String,
  quota_bytes: Schema.Number,
  created_at: Timestamp,
  expires_at: Timestamp,
  used_at: Schema.NullOr(Timestamp),
  used_by: Schema.optionalKey(Schema.String),
  /** Where the invite link is emailed; empty when the invite has none. */
  email: Schema.optionalKey(Schema.String),
  /** Latest send state of the invite email: queued, sending, sent, failed. */
  email_status: Schema.optionalKey(Schema.Literals(['queued', 'sending', 'sent', 'failed'])),
  /** Why the invite email failed, when it did. */
  email_error: Schema.optionalKey(Schema.String),
  /** When the invite email's send state last changed. */
  email_at: Schema.optionalKey(Schema.NullOr(Timestamp)),
})
export type Invite = typeof Invite.Type
export const InviteList = ListOf(Invite)

/**
 * Returned only at creation. A link-only invite carries its URL, the
 * one-time secret. An emailed invite has none: the server mints the link
 * when it sends the email, so the link exists only in the email.
 */
export const CreatedInvite = Schema.Struct({ ...Invite.fields, url: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)) })
export type CreatedInvite = typeof CreatedInvite.Type

export const ResetLink = Schema.Struct({ url: Schema.RedactedFromValue(Schema.String), expires_at: Timestamp })
export type ResetLink = typeof ResetLink.Type

export const AdminUpdateUserRequest = Schema.Struct({
  quota_bytes: Schema.optionalKey(Schema.Number),
  disabled: Schema.optionalKey(Schema.Boolean),
  role: Schema.optionalKey(Schema.Literals(['admin', 'user'])),
  display_name: Schema.optionalKey(Schema.String),
})
export const AdminResetRequest = Schema.Struct({ clear_totp: Schema.Boolean })
export const CreateInviteRequest = Schema.Struct({
  note: Schema.String,
  role: Schema.optionalKey(Schema.Literals(['admin', 'user'])),
  quota_bytes: Schema.optionalKey(Schema.Number),
  ttl: Schema.optionalKey(Schema.String),
  /** Sends the invite link to this address; shown only when mail is configured. */
  email: Schema.optionalKey(Schema.String),
})
/** Sets or clears the administrator's revocation; the owner's own revocation is unaffected. */
export const AdminArtifactUpdate = Schema.Struct({ revoked: Schema.Boolean })

// ---- forms ----

const QuotaGB = Schema.NumberFromString.check(Schema.isGreaterThanOrEqualTo(0, { message: '0 or more (0 = only the server total applies)' }))
const Role = Schema.Literals(['admin', 'user'])

export const EditUserForm = Schema.Struct({
  displayName: Schema.Trim.check(Schema.isMaxLength(64, { message: 'At most 64 characters' })),
  role: Role,
  quotaGB: QuotaGB,
  disabled: Schema.Boolean,
})
export type EditUserValues = typeof EditUserForm.Type
export const editUserDefaults = (u: User): typeof EditUserForm.Encoded => ({
  displayName: u.display_name,
  role: u.role,
  quotaGB: String(u.quota_bytes / GB),
  disabled: u.disabled,
})
/** Absolute values only, so re-sending changes nothing. */
export const toUpdateUserRequest = (v: EditUserValues): typeof AdminUpdateUserRequest.Type => ({
  display_name: v.displayName,
  role: v.role,
  quota_bytes: Math.round(v.quotaGB * GB),
  disabled: v.disabled,
})

export const InviteTtl = Schema.Literals(['1d', '7d', '30d'])
// One bare address, or empty for a link-only invite. The server validates it again.
const Email = Schema.Trim.check(
  Schema.isMaxLength(254, { message: 'At most 254 characters' }),
  Schema.isPattern(/^(?:[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*)?$/, { message: 'Enter a valid email address' }),
)
export const CreateInviteForm = Schema.Struct({
  note: Schema.Trim.check(Schema.isMaxLength(200, { message: 'At most 200 characters' })),
  role: Role,
  /** Empty = the server's default quota. */
  quotaGB: Schema.Trim,
  ttl: InviteTtl,
  /** Empty = no email; shown only when the server has mail configured. */
  email: Email,
}).check(
  Schema.makeFilter((v) =>
    v.quotaGB === '' || Option.isSome(Schema.decodeUnknownOption(QuotaGB)(v.quotaGB)) ? undefined : { path: ['quotaGB'], issue: 'A number of GB, or empty for the default' },
  ),
)
export type CreateInviteValues = typeof CreateInviteForm.Type
export const createInviteDefaults: typeof CreateInviteForm.Encoded = { note: '', role: 'user', quotaGB: '', ttl: '7d', email: '' }
export const toCreateInviteRequest = (v: CreateInviteValues): typeof CreateInviteRequest.Type => ({
  note: v.note,
  role: v.role,
  ttl: v.ttl,
  ...(v.email !== '' && { email: v.email }),
  ...(v.quotaGB !== '' && { quota_bytes: Math.round(Number(v.quotaGB) * GB) }),
})

export const ResetLinkForm = Schema.Struct({ clearTotp: Schema.Boolean })
export type ResetLinkValues = typeof ResetLinkForm.Type
