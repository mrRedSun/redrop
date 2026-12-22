import { Schema } from 'effect'
import { narrow } from '@/api/codecs'
import * as Api from '@/lib/openapi.gen'

// ---- wire (lib/openapi.gen.ts, narrowed where the dashboard reads more than the API declares) ----

/** `role` is an enum the API declares as a plain string. */
export const User = narrow(Api.User, { role: Schema.Literals(['admin', 'user']) })

export const Me = narrow(Api.Me, { user: User })
export type Me = typeof Me.Type

export const LoginRequest = Api.LoginRequest
export type LoginRequest = typeof LoginRequest.Type

// ---- domain ----

/** A password login either signs in or asks for the authenticator code. */
export type LoginOutcome =
  | { readonly _tag: 'SignedIn'; readonly me: Me }
  | { readonly _tag: 'TotpRequired' }

// ---- forms (Encoded = what inputs hold, Type = what the mutation receives) ----

export const CredentialsForm = Schema.Struct({
  username: Schema.Trim.check(Schema.isMinLength(1, { message: 'Enter your username' })),
  password: Schema.String.check(Schema.isMinLength(1, { message: 'Enter your password' })),
})
export type Credentials = typeof CredentialsForm.Type
export const credentialsDefaults: typeof CredentialsForm.Encoded = { username: '', password: '' }

export const TotpForm = Schema.Struct({
  code: Schema.Trim.check(Schema.isPattern(/^\d{6}$/, { message: 'Enter the 6-digit code' })),
})
export const totpDefaults: typeof TotpForm.Encoded = { code: '' }

/** Form values -> request. Pure; the only place that knows `totp` is a field of LoginRequest. */
export const toLoginRequest = (c: Credentials, totp?: string): LoginRequest =>
  totp === undefined ? { username: c.username, password: c.password } : { ...c, totp }

export const AuthProvider = Api.AuthProvider
export type AuthProvider = typeof AuthProvider.Type

export const AuthConfig = Api.AuthConfig
export type AuthConfig = typeof AuthConfig.Type
