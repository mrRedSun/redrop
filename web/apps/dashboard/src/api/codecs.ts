import { Schema } from 'effect'
import * as Api from '@/lib/openapi.gen'

/**
 * Shared helpers over the generated wire Schemas (lib/openapi.gen.ts).
 * Feature schemas compose these; nothing else lives here.
 */

type Narrowed<F extends Schema.Struct.Fields, R> = { readonly [K in keyof F]: K extends keyof R ? Extract<R[K], Schema.Top> : F[K] }

/**
 * A generated wire Struct with some fields replaced by the dashboard's
 * reading of them: literals for a string the API declares no enum for,
 * Redacted for a secret, null for a Go pointer (OpenAPI cannot mark a $ref
 * nullable), refined list items. A replacement must name a field the
 * generated Struct has, so a renamed or removed field fails `npm run typecheck`.
 */
export const narrow = <F extends Schema.Struct.Fields, const R extends { readonly [K in keyof F]?: Schema.Top }>(
  struct: Schema.Struct<F>,
  fields: R & Record<Exclude<keyof R, keyof F>, never>,
): Schema.Struct<Narrowed<F, R>> => Schema.Struct({ ...struct.fields, ...fields }) as unknown as Schema.Struct<Narrowed<F, R>>

/** Successful commands without a payload still have a validated response. */
export const Ok = Api.OK
