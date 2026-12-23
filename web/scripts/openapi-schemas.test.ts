import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Option, Schema } from 'effect'
import { generate, schemaName } from './gen-openapi-schemas.ts'

const spec = (schemas: Record<string, unknown>) => ({ components: { schemas } })

const sample = spec({
  Item: {
    type: 'object',
    required: ['id', 'tags', 'parent', 'at'],
    properties: {
      id: { type: 'string', description: 'Stable id' },
      size: { type: 'integer', format: 'int64' },
      state: { type: 'string', enum: ['open', 'closed'] },
      tags: { type: ['array', 'null'], items: { type: 'string' } },
      parent: { $ref: '#/components/schemas/Parent' },
      at: { type: 'string', format: 'date-time', nullable: true },
      extra: { type: ['object', 'null'] },
    },
  },
  Parent: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
  'unknown-interface': { description: 'unknown-interface schema' },
})

test('component schemas become Effect Schemas, each after the ones it refers to', () => {
  const out = generate(sample)
  assert.match(out, /^import \{ Schema \} from 'effect'$/m)
  assert.match(out, /export const Item = \/\*#__PURE__\*\/ Schema\.Struct\(\{\n {2}\/\*\* Stable id \*\/\n {2}id: Schema\.String,\n/)
  assert.match(out, /size: \/\*#__PURE__\*\/ Schema\.optionalKey\(Schema\.Int\),\n/)
  assert.match(out, /state: \/\*#__PURE__\*\/ Schema\.optionalKey\(\/\*#__PURE__\*\/ Schema\.Literals\(\["open", "closed"\]\)\),\n/)
  assert.match(out, /tags: \/\*#__PURE__\*\/ Schema\.NullOr\(\/\*#__PURE__\*\/ Schema\.Array\(Schema\.String\)\),\n/)
  assert.match(out, /parent: Parent,\n/)
  assert.match(out, /at: \/\*#__PURE__\*\/ Schema\.NullOr\(DateTime\),\n/)
  assert.match(out, /extra: \/\*#__PURE__\*\/ Schema\.optionalKey\(\/\*#__PURE__\*\/ Schema\.NullOr\(\/\*#__PURE__\*\/ Schema\.Record\(Schema\.String, Schema\.Unknown\)\)\),\n/)
  assert.match(out, /export const UnknownInterface = Schema\.Unknown\n/)
  assert(out.indexOf('export const Parent') < out.indexOf('export const Item'), 'a referenced schema is declared first')
})

test('the generated module decodes what the document declares and refuses the rest', async (t) => {
  // Under web/node_modules so the module resolves effect; plain JavaScript, so Node runs it as is.
  const dir = new URL('../node_modules/.tmp/', import.meta.url)
  const file = new URL(`openapi-schemas-${process.pid}.mjs`, dir)
  await mkdir(dir, { recursive: true })
  await writeFile(file, generate(sample))
  t.after(() => rm(file, { force: true }))
  const { Item } = await import(file.href) as { Item: Schema.Codec<{ readonly at: Date | null }, unknown> }
  const wire = { id: 'i1', tags: null, parent: { id: 'p1' }, at: '2026-11-20T10:00:00Z', ignored: 1 }
  const item = Schema.decodeUnknownSync(Item)(wire)
  assert.equal(item.at?.toISOString(), '2026-11-20T10:00:00.000Z')
  assert(!('ignored' in item), 'members the document does not name are dropped')
  assert.equal(Schema.decodeUnknownSync(Item)({ ...wire, at: null, size: 3, state: 'open', extra: { any: [1] } }).at, null)
  for (const bad of [{ tags: undefined }, { parent: {} }, { at: 'yesterday' }, { size: 1.5 }, { size: '3' }, { state: 'other' }, { extra: [] }]) {
    assert(Option.isNone(Schema.decodeUnknownOption(Item)({ ...wire, ...bad })), JSON.stringify(bad))
  }
})

test('unsupported or inconsistent schemas fail loudly', () => {
  for (const [name, schema, pattern] of [
    ['ref', { $ref: '#/components/schemas/Missing' }, /unknown \$ref/],
    ['keyword', { type: 'string', oneOf: [] }, /unsupported keyword oneOf/],
    ['required', { type: 'object', required: ['x'], properties: {} }, /required x is not a property/],
    ['types', { type: ['string', 'integer'] }, /more than one non-null type/],
    ['enum', { type: 'string', enum: [1] }, /enum must list string values/],
    ['cycle', { type: 'object', properties: { self: { $ref: '#/components/schemas/cycle' } } }, /cycle through cycle/],
  ] as const) assert.throws(() => generate(spec({ [name]: schema })), pattern, name)
  assert.throws(() => generate({}), /components\.schemas/)
})

test('schema names map to unique identifiers', () => {
  assert.equal(schemaName('unknown-interface'), 'UnknownInterface')
  assert.equal(schemaName('TOTPCode'), 'TOTPCode')
  assert.throws(() => generate(spec({ 'a-b': {}, AB: {} })), /one TypeScript name/)
})
