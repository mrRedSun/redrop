import { Schema } from 'effect'
import * as Api from '@/lib/openapi.gen'

/**
 * Shared helpers over the generated wire Schemas (lib/openapi.gen.ts).
 * Feature schemas compose these; nothing else lives here.
 */

type IsArray<T> = [T] extends [readonly unknown[]] ? true : false
type IsObject<T> = [T] extends [object] ? (IsArray<T> extends true ? false : true) : false
type OptionalKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? K : never }[keyof T]
type All<B> = false extends B ? false : true

/**
 * Whether JSON of type C, what a refinement decodes, fits A, what the API
 * declares there. A leaf fits when C is assignable to A: literals over a
 * string, Redacted over a string. An object fits when each member it reads
 * is a member of A, optional where A's is, and fits; it may leave out
 * members A has (decoding ignores them). An array fits when its items fit.
 * C may accept null where A has none only on a field named in N.
 */
type Fits<C, A, N extends PropertyKey> = [C] extends [A]
  ? true
  : null extends C
    ? null extends A
      ? FitsPresent<Exclude<C, null>, Exclude<A, null>, N>
      : false
    : FitsPresent<C, Exclude<A, null>, N>

type FitsPresent<C, A, N extends PropertyKey> = [C] extends [A]
  ? true
  : IsArray<C> extends true
    ? IsArray<A> extends true
      ? Fits<C extends readonly (infer CI)[] ? CI : never, A extends readonly (infer AI)[] ? AI : never, N>
      : false
    : IsObject<C> extends true
      ? IsObject<A> extends true
        ? All<{ [K in keyof C]-?: FitsMember<C, A, K, N> }[keyof C]>
        : false
      : false

type FitsMember<C, A, K extends keyof C, N extends PropertyKey> = K extends keyof A
  ? K extends OptionalKeys<A>
    ? K extends OptionalKeys<C>
      ? FitsField<Exclude<C[K], undefined>, Exclude<A[K], undefined>, K, N>
      : false
    : FitsField<Exclude<C[K], undefined>, A[K], K, N>
  : false

type FitsField<C, A, K, N extends PropertyKey> = K extends N ? Fits<Exclude<C, null>, A, N> : Fits<C, A, N>

type Encoded<S> = S extends { readonly Encoded: infer E } ? E : never

/** Each replacement: a field the generated Struct has, decoding JSON that fits what the API declares for it. */
type Checked<F extends Schema.Struct.Fields, R, N extends PropertyKey> = {
  readonly [K in keyof R]: K extends keyof F
    ? FitsField<Encoded<R[K]>, Encoded<F[K]>, K, N> extends true
      ? R[K]
      : `${K & string}: the API sends another type here`
    : never
}

type Narrowed<F extends Schema.Struct.Fields, R> = { readonly [K in keyof F]: K extends keyof R ? Extract<R[K], Schema.Top> : F[K] }

/**
 * A generated wire Struct with some fields replaced by the dashboard's
 * reading of them: literals for a string the API declares no enum for,
 * Redacted for a secret, refined list items. Each replacement must name a
 * field the generated Struct has and decode only JSON that fits what the API
 * declares there, so a renamed field or a changed wire type fails
 * `npm run typecheck`.
 *
 * `nullable` names the fields, at any depth of the replacements, that may
 * read null where the API declares none: Go pointers, which are null on the
 * wire, while OpenAPI cannot mark a $ref nullable. It only widens the check;
 * the replacement still says NullOr.
 */
export const narrow = <F extends Schema.Struct.Fields, const R extends { readonly [K in keyof F]?: Schema.Top }, const N extends ReadonlyArray<string> = []>(
  struct: Schema.Struct<F>,
  fields: R & Checked<F, R, N[number]>,
  _options?: { readonly nullable: N },
): Schema.Struct<Narrowed<F, R>> => Schema.Struct({ ...struct.fields, ...fields }) as unknown as Schema.Struct<Narrowed<F, R>>

/** Successful commands without a payload still have a validated response. */
export const Ok = Api.OK
