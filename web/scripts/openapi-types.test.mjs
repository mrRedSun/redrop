import assert from 'node:assert/strict'
import { test } from 'node:test'
import { generate, typeName } from './gen-openapi-types.mjs'

const spec = schemas => ({ components: { schemas } })

test('component schemas become readonly TypeScript types', () => {
  const out = generate(spec({
    Item: {
      type: 'object',
      required: ['id', 'tags', 'parent'],
      properties: {
        id: { type: 'string', description: 'Stable id' },
        size: { type: 'integer', format: 'int64' },
        state: { type: 'string', enum: ['open', 'closed'] },
        tags: { type: ['array', 'null'], items: { type: 'string' } },
        parent: { $ref: '#/components/schemas/Item' },
        at: { type: 'string', format: 'date-time', nullable: true },
        extra: { type: ['object', 'null'] },
      },
    },
    'unknown-interface': { description: 'unknown-interface schema' },
    Maybe: { type: 'object', nullable: true, properties: { id: { type: 'string' } } },
  }))
  assert.match(out, /export interface Item \{\n {2}\/\*\* Stable id \*\/\n {2}readonly id: string\n/)
  assert.match(out, /readonly size\?: number\n/)
  assert.match(out, /readonly state\?: "open" \| "closed"\n/)
  assert.match(out, /readonly tags: readonly string\[\] \| null\n/)
  assert.match(out, /readonly parent: Item\n/)
  assert.match(out, /readonly at\?: string \| null\n/)
  assert.match(out, /readonly extra\?: \{\n {4}readonly \[key: string\]: unknown\n {2}\} \| null\n/)
  assert.match(out, /export type UnknownInterface = unknown\n/)
  assert.match(out, /export type Maybe = \{\n {2}readonly id\?: string\n\} \| null\n/)
  assert.match(out, /readonly "unknown-interface": UnknownInterface\n/)
})

test('unsupported or inconsistent schemas fail loudly', () => {
  for (const [name, schema, pattern] of [
    ['ref', { $ref: '#/components/schemas/Missing' }, /unknown \$ref/],
    ['keyword', { type: 'string', oneOf: [] }, /unsupported keyword oneOf/],
    ['required', { type: 'object', required: ['x'], properties: {} }, /required x is not a property/],
    ['types', { type: ['string', 'integer'] }, /more than one non-null type/],
    ['enum', { type: 'string', enum: [1] }, /enum must list string values/],
  ]) assert.throws(() => generate(spec({ [name]: schema })), pattern, name)
  assert.throws(() => generate({}), /components\.schemas/)
})

test('schema names map to unique identifiers', () => {
  assert.equal(typeName('unknown-interface'), 'UnknownInterface')
  assert.equal(typeName('TOTPCode'), 'TOTPCode')
  assert.throws(() => generate(spec({ 'a-b': {}, AB: {} })), /one TypeScript name/)
})
