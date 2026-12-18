// Strict decoders for the review contract's untrusted JSON: guide.json, the
// stored demo log and the server's answers. A decoder either returns a new
// value holding only the keys it knows, or records an issue at the JSON path
// it failed at. Unknown keys are refused. Object-level rules (an excerpt's
// end after its start, ids used once) run only once every field decoded, so
// each problem names the field an author can fix.

/** A JSON path: member names and array indexes. */
export type IssuePath = readonly (string | number)[]

export interface Issue {
  readonly path: IssuePath
  readonly message: string
}

/** The outcome of a decode: the value, or what is wrong with the input. */
export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E }

export const succeed = <T>(value: T): Result<T, never> => ({ ok: true, value })
export const fail = <E>(error: E): Result<never, E> => ({ ok: false, error })

const INVALID: unique symbol = Symbol('invalid')
type Invalid = typeof INVALID

/** Decodes input at a path, pushing issues; returns INVALID when it found any. */
export type Decoder<T> = (input: unknown, path: IssuePath, issues: Issue[]) => T | Invalid
export type Infer<D> = D extends Decoder<infer T> ? T : never

/**
 * A rule on a decoded value: a message for the value itself, a list of issues relative to it,
 * or undefined (or an empty list) when it holds.
 */
export type Check<T> = (value: T) => string | readonly Issue[] | undefined

function describe(input: unknown): string {
  if (input === null) return 'null'
  if (Array.isArray(input)) return 'an array'
  return typeof input === 'object' ? 'an object' : typeof input
}

/** Adds rules that run on what the decoder produced. */
export function refine<T>(decoder: Decoder<T>, ...checks: readonly Check<T>[]): Decoder<T> {
  return (input, path, issues) => {
    const value = decoder(input, path, issues)
    if (value === INVALID) return INVALID
    let ok = true
    for (const check of checks) {
      const found = check(value)
      if (found === undefined) continue
      if (typeof found === 'string') issues.push({ path, message: found })
      else for (const issue of found) issues.push({ path: [...path, ...issue.path], message: issue.message })
      if (typeof found === 'string' || found.length > 0) ok = false
    }
    return ok ? value : INVALID
  }
}

/** Turns a decoded value into another, as stored text is cleaned on the way in. */
export function map<A, B>(decoder: Decoder<A>, transform: (value: A) => B): Decoder<B> {
  return (input, path, issues) => {
    const value = decoder(input, path, issues)
    return value === INVALID ? INVALID : transform(value)
  }
}

export const string: Decoder<string> = (input, path, issues) => {
  if (typeof input === 'string') return input
  issues.push({ path, message: `Expected a string, found ${describe(input)}` })
  return INVALID
}

export const boolean: Decoder<boolean> = (input, path, issues) => {
  if (typeof input === 'boolean') return input
  issues.push({ path, message: `Expected true or false, found ${describe(input)}` })
  return INVALID
}

/** A safe integer from minimum to maximum. */
export function int(minimum: number, maximum = Number.MAX_SAFE_INTEGER): Decoder<number> {
  return (input, path, issues) => {
    if (typeof input !== 'number' || !Number.isSafeInteger(input)) {
      issues.push({ path, message: `Expected an integer, found ${describe(input)}` })
      return INVALID
    }
    if (input < minimum || input > maximum) {
      issues.push({ path, message: `Expected an integer from ${minimum} to ${maximum}, found ${input}` })
      return INVALID
    }
    return input
  }
}

/** Exactly one of these strings or numbers. */
export function literal<const T extends readonly (string | number)[]>(...values: T): Decoder<T[number]> {
  return (input, path, issues) => {
    if (values.includes(input as T[number])) return input as T[number]
    issues.push({ path, message: `Expected ${values.map(value => JSON.stringify(value)).join(' or ')}, found ${JSON.stringify(input) ?? describe(input)}` })
    return INVALID
  }
}

/** A type guard for a literal decoder's values. */
export function isOneOf<const T extends readonly (string | number)[]>(values: T): (input: unknown) => input is T[number] {
  return (input): input is T[number] => values.includes(input as T[number])
}

export function nullOr<T>(decoder: Decoder<T>): Decoder<T | null> {
  return (input, path, issues) => (input === null ? null : decoder(input, path, issues))
}

/** An array of at most max (and at least min) items, each decoded. */
export function array<T>(item: Decoder<T>, bounds: { readonly min?: number; readonly max?: number } = {}): Decoder<readonly T[]> {
  return (input, path, issues) => {
    if (!Array.isArray(input)) {
      issues.push({ path, message: `Expected an array, found ${describe(input)}` })
      return INVALID
    }
    // Bound the work before decoding: an oversized array fails on its length alone.
    if (bounds.max !== undefined && input.length > bounds.max) {
      issues.push({ path, message: `Expected at most ${bounds.max} items, found ${input.length}` })
      return INVALID
    }
    const out: T[] = []
    let ok = true
    input.forEach((element, index) => {
      const value = item(element, [...path, index], issues)
      if (value === INVALID) ok = false
      else out.push(value)
    })
    if (!ok) return INVALID
    if (bounds.min !== undefined && out.length < bounds.min) {
      issues.push({ path, message: `Expected at least ${bounds.min} ${bounds.min === 1 ? 'item' : 'items'}` })
      return INVALID
    }
    return out
  }
}

const OPTIONAL: unique symbol = Symbol('optional')
/** A member that may be absent; when present it must decode. */
export interface Optional<T> {
  readonly [OPTIONAL]: Decoder<T>
}
export const optional = <T>(decoder: Decoder<T>): Optional<T> => ({ [OPTIONAL]: decoder })

type Field = Decoder<unknown> | Optional<unknown>
type Fields = Readonly<Record<string, Field>>
type FieldType<F> = F extends Optional<infer T> ? T : F extends Decoder<infer T> ? T : never
type Simplify<T> = { [K in keyof T]: T[K] } & {}
export type StructType<F extends Fields> = Simplify<
  { readonly [K in keyof F as F[K] extends Optional<unknown> ? never : K]: FieldType<F[K]> } &
  { readonly [K in keyof F as F[K] extends Optional<unknown> ? K : never]?: FieldType<F[K]> }
>

const isObject = (input: unknown): input is Record<string, unknown> =>
  typeof input === 'object' && input !== null && !Array.isArray(input)

/** An object with exactly these members (optional ones may be absent); any other member is refused. */
export function struct<F extends Fields>(fields: F): Decoder<StructType<F>> {
  const entries = Object.entries(fields)
  return (input, path, issues) => {
    if (!isObject(input)) {
      issues.push({ path, message: `Expected an object, found ${describe(input)}` })
      return INVALID
    }
    const out: Record<string, unknown> = {}
    let ok = true
    for (const [key, field] of entries) {
      const isOptional = OPTIONAL in field
      if (!Object.hasOwn(input, key)) {
        if (!isOptional) {
          issues.push({ path: [...path, key], message: 'Missing member' })
          ok = false
        }
        continue
      }
      const decoder = isOptional ? field[OPTIONAL] : field
      const value = decoder(input[key], [...path, key], issues)
      if (value === INVALID) ok = false
      else out[key] = value
    }
    for (const key of Object.keys(input)) {
      if (Object.hasOwn(fields, key)) continue
      issues.push({ path: [...path, key], message: 'Unexpected member' })
      ok = false
    }
    return ok ? (out as StructType<F>) : INVALID
  }
}

/**
 * One of several object shapes, chosen by the string member `key` (an event's type, a
 * target's kind).
 */
export function tagged<const V extends Readonly<Record<string, Decoder<unknown>>>>(key: string, variants: V): Decoder<Infer<V[keyof V]>> {
  const names = Object.keys(variants)
  return (input, path, issues) => {
    if (!isObject(input)) {
      issues.push({ path, message: `Expected an object, found ${describe(input)}` })
      return INVALID
    }
    const tag = input[key]
    if (typeof tag !== 'string' || !Object.hasOwn(variants, tag)) {
      issues.push({ path: [...path, key], message: `Expected ${names.map(name => JSON.stringify(name)).join(' or ')}` })
      return INVALID
    }
    return variants[tag]!(input, path, issues) as Infer<V[keyof V]> | Invalid
  }
}

/** Runs a decoder over untrusted input: the value, or every issue found. */
export function decode<T>(decoder: Decoder<T>, input: unknown): Result<T, readonly Issue[]> {
  const issues: Issue[] = []
  const value = decoder(input, [], issues)
  return value === INVALID ? fail(issues) : succeed(value)
}
