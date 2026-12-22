import { Schema } from 'effect'
import { narrow } from '@/api/codecs'
import * as Api from '@/lib/openapi.gen'
import { NewPassword } from '@/features/onboarding/schemas'

// ---- wire (lib/openapi.gen.ts, narrowed where the dashboard reads more than the API declares) ----

export const Identity = Api.Identity
export type Identity = typeof Identity.Type
export const IdentityList = Api.IdentityList

export const UpdateMeRequest = Api.UpdateMeRequest
export const ChangePasswordRequest = Api.ChangePasswordRequest
export const TotpCodeRequest = Api.TOTPCode

/** Enrollment secret: shown once while enabling, never logged. */
export const TotpSetup = narrow(Api.TOTPSetup, {
  secret: Schema.RedactedFromValue(Schema.String),
  otpauth_url: Schema.RedactedFromValue(Schema.String),
})
export type TotpSetup = typeof TotpSetup.Type

// ---- forms ----

export const ProfileForm = Schema.Struct({
  displayName: Schema.Trim.check(Schema.isMaxLength(64, { message: 'At most 64 characters' })),
})
export type ProfileValues = typeof ProfileForm.Type

export const PasswordForm = Schema.Struct({ current: Schema.String, password: NewPassword, confirm: Schema.String }).check(
  Schema.makeFilter((v) => (v.password === v.confirm ? undefined : { path: ['confirm'], issue: 'Passwords do not match' })),
)
export type PasswordValues = typeof PasswordForm.Type
export const passwordDefaults: typeof PasswordForm.Encoded = { current: '', password: '', confirm: '' }

export const TotpCodeForm = Schema.Struct({
  code: Schema.Trim.check(Schema.isPattern(/^\d{6}$/, { message: 'Enter the 6-digit code' })),
})
export type TotpCodeValues = typeof TotpCodeForm.Type
export const totpCodeDefaults: typeof TotpCodeForm.Encoded = { code: '' }

// ---- form -> request (pure) ----

export const toUpdateMeRequest = (v: ProfileValues): typeof UpdateMeRequest.Type => ({ display_name: v.displayName })
export const toChangePasswordRequest = (v: PasswordValues): typeof ChangePasswordRequest.Type => ({
  current_password: v.current,
  new_password: v.password,
})
