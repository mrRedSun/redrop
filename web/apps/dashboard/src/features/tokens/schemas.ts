import { Schema } from 'effect'
import { narrow } from '@/api/codecs'
import * as Api from '@/lib/openapi.gen'

// ---- wire (lib/openapi.gen.ts, narrowed where the dashboard reads more than the API declares) ----

export const Token = Api.Token
export type Token = typeof Token.Type
export const TokenList = Api.TokenList

export const CreateTokenRequest = Api.CreateTokenRequest

/** The secret decodes straight into Redacted: it prints as <redacted> in logs, toasts and devtools. */
export const CreatedToken = narrow(Api.CreatedToken, { secret: Schema.RedactedFromValue(Schema.String) })
export type CreatedToken = typeof CreatedToken.Type

// ---- form ----

export const CreateTokenForm = Schema.Struct({
  name: Schema.Trim.check(Schema.isMinLength(1, { message: 'Name the token (e.g. the machine it runs on)' })),
  ttl: Schema.Literals(['30d', '90d', '1y', 'never']),
})
export type CreateTokenValues = typeof CreateTokenForm.Type
export const createTokenDefaults: typeof CreateTokenForm.Encoded = { name: '', ttl: '90d' }

/** Form -> request. Pure. */
export const toCreateTokenRequest = (v: CreateTokenValues): typeof CreateTokenRequest.Type => ({ name: v.name, ttl: v.ttl })
