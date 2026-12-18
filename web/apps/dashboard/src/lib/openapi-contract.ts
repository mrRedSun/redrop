/**
 * Compile-time contract lock between the dashboard's wire Schemas and the
 * server's OpenAPI description (openapi.gen.ts, generated from
 * web/openapi.json). Types only: nothing imports this module and it emits no
 * code, but `npm run typecheck` (tsc -b) checks it. A mismatch fails with a
 * string naming the Schema, the field and the problem.
 *
 * Every exported Struct Schema of a feature's schemas.ts, forms aside, must
 * appear in that feature's map below, so a new wire Schema cannot skip the
 * check. Rules, on each Schema's Encoded side (the JSON on the wire):
 *
 * - response: every field the Schema reads is in the API, required there when
 *   the Schema requires it, nullable only where the Schema accepts null, and
 *   of a compatible type. A Schema may narrow a string to literals (the API
 *   has no enums) and may ignore fields (AdminArtifact never reads url).
 * - request: every field the Schema sends is in the API with an assignable
 *   type, and every field the API requires the Schema always sends.
 * - local: not a wire shape (a URL filter).
 */
import type * as codecs from '@/api/codecs'
import type * as account from '@/features/account/schemas'
import type * as admin from '@/features/admin/schemas'
import type * as artifacts from '@/features/artifacts/schemas'
import type * as auth from '@/features/auth/schemas'
import type * as onboarding from '@/features/onboarding/schemas'
import type * as reports from '@/features/reports/schemas'
import type * as tokens from '@/features/tokens/schemas'
import type { OpenApiSchemas } from './openapi.gen'

type ApiName = keyof OpenApiSchemas
type Entry = readonly ['response' | 'request', ApiName] | 'local'

/** Struct Schemas a module exports, forms (`*Form`) aside. */
type WireKeys<M> = { [K in keyof M]: M[K] extends { readonly fields: object; readonly Encoded: unknown } ? (K extends `${string}Form` ? never : K) : never }[keyof M]

type RequiredKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? never : K }[keyof T]
type IsArray<T> = [T] extends [readonly unknown[]] ? true : false
type IsRecord<T> = [T] extends [object] ? (IsArray<T> extends true ? false : true) : false
type Defined<T> = Exclude<T, undefined>

// ---- response: the API's value (A) must decode with the Schema's Encoded (C) ----

type ReadValue<C, A, P extends string> = null extends A
  ? null extends C ? ReadPresent<Exclude<C, null>, Exclude<A, null>, P> : `${P}: the API may send null`
  : ReadPresent<Exclude<C, null>, A, P>

type ReadPresent<C, A, P extends string> = IsArray<A> extends true
  ? IsArray<C> extends true
    ? ReadValue<C extends readonly (infer CI)[] ? CI : never, A extends readonly (infer AI)[] ? AI : never, `${P}[]`>
    : `${P}: the API sends an array`
  : IsRecord<A> extends true
    ? IsRecord<C> extends true ? ReadRecord<C, A, P> : `${P}: the API sends an object`
    : [A] extends [C] ? never : [C] extends [A] ? never : `${P}: incompatible types`

type ReadRecord<C, A, P extends string> = {
  [K in keyof C & string]-?: K extends keyof A
    ? K extends RequiredKeys<C>
      ? K extends RequiredKeys<A> ? ReadValue<C[K], A[K], `${P}.${K}`> : `${P}.${K}: required by the Schema, optional in the API`
      : ReadValue<Defined<C[K]>, Defined<A[K]>, `${P}.${K}`>
    : `${P}.${K}: not in the API`
}[keyof C & string]

// ---- request: the Schema's Encoded (C) must be a body the API accepts (A) ----

type WriteValue<C, A, P extends string> = null extends C
  ? null extends A ? WritePresent<Exclude<C, null>, Exclude<A, null>, P> : `${P}: the API refuses null`
  : WritePresent<C, Exclude<A, null>, P>

type WritePresent<C, A, P extends string> = IsArray<C> extends true
  ? IsArray<A> extends true
    ? WriteValue<C extends readonly (infer CI)[] ? CI : never, A extends readonly (infer AI)[] ? AI : never, `${P}[]`>
    : `${P}: the API takes no array`
  : IsRecord<C> extends true
    ? IsRecord<A> extends true ? WriteRecord<C, A, P> : `${P}: the API takes no object`
    : [C] extends [A] ? never : `${P}: incompatible types`

type WriteRecord<C, A, P extends string> =
  | { [K in keyof C & string]-?: K extends keyof A ? WriteValue<Defined<C[K]>, Defined<A[K]>, `${P}.${K}`> : `${P}.${K}: not in the API` }[keyof C & string]
  | { [K in RequiredKeys<A> & string]: K extends RequiredKeys<C> ? never : `${P}.${K}: required by the API` }[RequiredKeys<A> & string]

// ---- one map per module ----

type Encoded<S> = S extends { readonly Encoded: infer E } ? E : never

type Issues<M, Map extends { readonly [K in WireKeys<M>]: Entry }> =
  | { [K in keyof Map & keyof M & string]: Map[K] extends readonly ['response', infer N extends ApiName]
      ? ReadValue<Encoded<M[K]>, OpenApiSchemas[N], K>
      : Map[K] extends readonly ['request', infer N extends ApiName]
        ? WriteValue<Encoded<M[K]>, OpenApiSchemas[N], K>
        : never
    }[keyof Map & keyof M & string]
  | Exclude<keyof Map, WireKeys<M>>

/** Compiles only when T is never; otherwise the error shows each mismatch. */
type Locked<T extends never> = T

export type CodecsContract = Locked<Issues<typeof codecs, {
  Ok: ['response', 'OK']
}>>

export type AuthContract = Locked<Issues<typeof auth, {
  User: ['response', 'User']
  Me: ['response', 'Me']
  LoginRequest: ['request', 'LoginRequest']
  AuthProvider: ['response', 'AuthProvider']
  AuthConfig: ['response', 'AuthConfig']
}>>

export type AccountContract = Locked<Issues<typeof account, {
  Identity: ['response', 'Identity']
  IdentityList: ['response', 'IdentityList']
  UpdateMeRequest: ['request', 'UpdateMeRequest']
  ChangePasswordRequest: ['request', 'ChangePasswordRequest']
  TotpCodeRequest: ['request', 'TOTPCode']
  TotpSetup: ['response', 'TOTPSetup']
}>>

export type OnboardingContract = Locked<Issues<typeof onboarding, {
  InviteInfo: ['response', 'InviteInfo']
  ResetInfo: ['response', 'ResetInfo']
  SetupRequest: ['request', 'SetupRequest']
  AcceptInviteRequest: ['request', 'AcceptInviteRequest']
  ResetPasswordRequest: ['request', 'ResetPasswordRequest']
}>>

export type ReportsContract = Locked<Issues<typeof reports, {
  ReportRequest: ['request', 'ReportRequest']
}>>

export type TokensContract = Locked<Issues<typeof tokens, {
  Token: ['response', 'Token']
  TokenList: ['response', 'TokenList']
  CreateTokenRequest: ['request', 'CreateTokenRequest']
  CreatedToken: ['response', 'CreatedToken']
}>>

export type ArtifactsContract = Locked<Issues<typeof artifacts, {
  Artifact: ['response', 'Artifact']
  ArtifactList: ['response', 'ArtifactList']
  UpdateArtifactRequest: ['request', 'UpdateArtifactRequest']
  Version: ['response', 'Version']
  VersionList: ['response', 'VersionList']
  FileEntry: ['response', 'FileEntry']
  FileList: ['response', 'FileList']
  View: ['response', 'View']
  ViewList: ['response', 'ViewList']
  TextQuote: ['response', 'TextQuote']
  Comment: ['response', 'Comment']
  CommentList: ['response', 'CommentList']
  ResolveCommentRequest: ['request', 'ResolveCommentRequest']
  PreviewLink: ['response', 'PreviewLink']
  ArtifactFilter: 'local'
  CreateUploadRequest: ['request', 'CreateUploadRequest']
  Upload: ['response', 'Upload']
  PublishRequest: ['request', 'PublishRequest']
  CreateArtifactRequest: ['request', 'CreateArtifactRequest']
}>>

export type AdminContract = Locked<Issues<typeof admin, {
  Stats: ['response', 'Stats']
  User: ['response', 'User']
  UserList: ['response', 'UserList']
  AdminArtifact: ['response', 'Artifact']
  AdminArtifactList: ['response', 'ArtifactList']
  AdminTunnel: ['response', 'Tunnel']
  AdminTunnelList: ['response', 'TunnelList']
  ReportAction: ['response', 'ReportAction']
  Report: ['response', 'Report']
  ReportList: ['response', 'ReportList']
  ReportStatusUpdate: ['request', 'ReportStatusUpdate']
  Invite: ['response', 'Invite']
  InviteList: ['response', 'InviteList']
  CreatedInvite: ['response', 'Invite']
  ResetLink: ['response', 'ResetLink']
  AdminUpdateUserRequest: ['request', 'AdminUpdateUserRequest']
  AdminResetRequest: ['request', 'AdminResetRequest']
  CreateInviteRequest: ['request', 'CreateInviteRequest']
  AdminArtifactUpdate: ['request', 'AdminArtifactUpdate']
}>>
