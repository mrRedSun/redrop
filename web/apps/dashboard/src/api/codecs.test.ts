import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Option, Redacted, Schema } from 'effect'
import { narrow } from './codecs'

// Stand-ins for generated wire Structs. The @ts-expect-error lines are the
// type-level tests: `npm run typecheck` fails if any of them compiles.
const Item = Schema.Struct({ id: Schema.String, size: Schema.Int, note: Schema.optionalKey(Schema.String) })
const Wire = Schema.Struct({
  kind: Schema.String,
  count: Schema.Int,
  secret: Schema.String,
  item: Item,
  items: Schema.NullOr(Schema.Array(Item)),
})

// Literals and Redacted over a string, and list items that read fewer members, fit.
narrow(Wire, { kind: Schema.Literals(['a', 'b']), secret: Schema.RedactedFromValue(Schema.String) })
narrow(Wire, { items: Schema.NullOr(Schema.Array(Schema.Struct({ id: Schema.Literals(['x']) }))) })
narrow(Wire, { item: Schema.Struct({ note: Schema.optionalKey(Schema.String) }) })

// @ts-expect-error a changed wire type: the API sends an integer, not a string
narrow(Wire, { count: Schema.Literals(['a']) })
// @ts-expect-error a changed wire type: the API sends a string, not a number
narrow(Wire, { kind: Schema.Number })
// @ts-expect-error a field the generated Struct does not have
narrow(Wire, { kinds: Schema.Literals(['a']) })
// @ts-expect-error a member of the list items the API does not send
narrow(Wire, { items: Schema.NullOr(Schema.Array(Schema.Struct({ name: Schema.String }))) })
// @ts-expect-error an optional member of the API read as required
narrow(Wire, { item: Schema.Struct({ note: Schema.String }) })

// Null where the API declares none: only on fields named in `nullable`, at any depth.
narrow(Wire, { item: Schema.NullOr(Item) }, { nullable: ['item'] })
narrow(Wire, { items: Schema.NullOr(Schema.Array(Schema.Struct({ id: Schema.NullOr(Schema.String) }))) }, { nullable: ['id'] })
// @ts-expect-error null for a pointer not named in `nullable`
narrow(Wire, { item: Schema.NullOr(Item) })
// @ts-expect-error `nullable` names another field than the one that reads null
narrow(Wire, { items: Schema.NullOr(Schema.Array(Schema.Struct({ id: Schema.NullOr(Schema.String) }))) }, { nullable: ['size'] })

await test('narrow replaces only the named fields and keeps the rest of the generated Struct', () => {
  const Narrowed = narrow(Wire, { kind: Schema.Literals(['a']), secret: Schema.RedactedFromValue(Schema.String) })
  const wire = { kind: 'a', count: 2, secret: 'test-only-value', item: { id: 'i', size: 1 }, items: null }
  const value = Schema.decodeUnknownSync(Narrowed)(wire)
  assert.equal(Redacted.value(value.secret), 'test-only-value')
  assert.equal(value.count, 2)
  assert(Option.isNone(Schema.decodeUnknownOption(Narrowed)({ ...wire, kind: 'b' })), 'the literals are checked')
  assert(Option.isNone(Schema.decodeUnknownOption(Narrowed)({ ...wire, count: 1.5 })), 'generated fields keep their checks')
})
