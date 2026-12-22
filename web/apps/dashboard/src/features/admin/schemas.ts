import { Effect, Option, Schema, Struct } from 'effect'
import { narrow } from '@/api/codecs'
import { ArtifactStatus } from '@/features/artifacts/schemas'
import { User } from '@/features/auth/schemas'
import * as Api from '@/lib/openapi.gen'
import { GB } from '@redrop/artifact-views/format'

// ---- wire (lib/openapi.gen.ts, narrowed where the dashboard reads more than the API declares) ----

export const Stats = Api.Stats
export type Stats = typeof Stats.Type

export { User }
export type User = typeof User.Type
export const UserList = narrow(Api.UserList, { items: Schema.NullOr(Schema.Array(User)) })

/**
 * Admins see metadata only (DESIGN.md "Admin privacy"): the fields picked
 * from Artifact leave out `url` and the owner-only ones, so even if the
 * server sent them, decoding would drop them.
 */
const AdminArtifactFields = Schema.Struct(
  Struct.pick(Api.Artifact.fields, [
    'id', 'title', 'kind', 'status', 'owner_username', 'has_password', 'max_views', 'views', 'size', 'total_size', 'versions',
    'created_at', 'expires_at', 'last_viewed_at', 'revoked_by_admin', 'e2e', 'online',
  ]),
)
export const AdminArtifact = narrow(AdminArtifactFields, {
  status: ArtifactStatus,
  /** The API omits an empty owner name (pkg/api.Artifact, omitempty); it reads as ''. */
  owner_username: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed(''))),
})
export type AdminArtifact = typeof AdminArtifact.Type
export const AdminArtifactList = narrow(Api.ArtifactList, { items: Schema.NullOr(Schema.Array(AdminArtifact)) })

/** A connected tunnel (GET /admin/tunnels): metadata only, never the link. */
export const AdminTunnel = Api.Tunnel
export type AdminTunnel = typeof AdminTunnel.Type
export const AdminTunnelList = Api.TunnelList

/** One audited action on a report. */
export const ReportAction = Api.ReportAction

export const ReportStatus = Schema.Literals(['open', 'resolved', 'dismissed'])
export type ReportStatus = typeof ReportStatus.Type

/**
 * An abuse report (DESIGN.md "Abuse handling"). `details`, `contact` and
 * system findings are untrusted text: render them as text only, never as
 * HTML or a link. `reported_url` is the one artifact link an admin sees:
 * the one the reporter submitted. `artifact` is a Go pointer, null once the
 * artifact is deleted.
 */
export const Report = narrow(Api.Report, {
  source: Schema.Literals(['visitor', 'system']),
  status: ReportStatus,
  artifact: Schema.NullOr(AdminArtifact),
}, { nullable: ['artifact'] })
export type Report = typeof Report.Type
export const ReportList = narrow(Api.ReportList, {
  items: Schema.NullOr(Schema.Array(Report)),
  total: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  page: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  page_size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
}, { nullable: ['artifact'] })
export type ReportList = typeof ReportList.Type

export const ReportStatusUpdate = narrow(Api.ReportStatusUpdate, { status: ReportStatus })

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

const InviteFields = {
  /** Latest send state of the invite email; the API declares a plain string. */
  email_status: Schema.optionalKey(Schema.Literals(['queued', 'sending', 'sent', 'failed'])),
}
/** A listed or resent invite: the one-time link is never part of it. */
export const Invite = Schema.Struct(Struct.omit(narrow(Api.Invite, InviteFields).fields, ['url']))
export type Invite = typeof Invite.Type
export const InviteList = narrow(Api.InviteList, { items: Schema.NullOr(Schema.Array(Invite)) })

/**
 * Returned only at creation. A link-only invite carries its URL, the
 * one-time secret. An emailed invite has none: the server mints the link
 * when it sends the email, so the link exists only in the email.
 */
export const CreatedInvite = narrow(Api.Invite, { ...InviteFields, url: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)) })
export type CreatedInvite = typeof CreatedInvite.Type

export const ResetLink = narrow(Api.ResetLink, { url: Schema.RedactedFromValue(Schema.String) })
export type ResetLink = typeof ResetLink.Type

export const AdminUpdateUserRequest = Api.AdminUpdateUserRequest
export const AdminResetRequest = Api.AdminResetRequest
/** `email` sends the invite link to that address; shown only when mail is configured. */
export const CreateInviteRequest = Api.CreateInviteRequest
/** Sets or clears the administrator's revocation; the owner's own revocation is unaffected. */
export const AdminArtifactUpdate = Api.AdminArtifactUpdate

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
