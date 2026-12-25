import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { checkSchema, generate, validateLimits } from './gen-review-limits.mjs'

const read = async name => JSON.parse(await readFile(new URL(name, import.meta.url), 'utf8'))
const clone = value => structuredClone(value)

test('the committed limits, schema and generated files agree', async () => {
  const source = validateLimits(await read('../packages/design/specs/review-limits.json'))
  checkSchema(source, await read('../../internal/review/guide.schema.json'))
  await generate(true)
  // The page limits the schema carries are really named, not silently skipped.
  const named = Object.values(source.limits).filter(item => item.schema).length
  assert.ok(named >= 20, `only ${named} limits name schema pointers`)
})

test('a schema that disagrees with a limit, or lacks its pointer, fails the check', async () => {
  const source = validateLimits(await read('../packages/design/specs/review-limits.json'))
  const schema = await read('../../internal/review/guide.schema.json')
  const changed = clone(schema)
  changed.properties.title.maxLength += 1
  assert.throws(() => checkSchema(source, changed), /title.*guide\.schema\.json \/properties\/title\/maxLength is 201/s)
  const missing = clone(schema)
  delete missing.$defs.path.maxLength
  assert.throws(() => checkSchema(source, missing), /pathChars.*undefined/s)
})

test('a malformed limits file is rejected', async () => {
  const source = await read('../packages/design/specs/review-limits.json')
  const mutate = change => {
    const copy = clone(source)
    change(copy)
    return copy
  }
  assert.throws(() => validateLimits(mutate(s => { s.limits.stops.value = 0 })), /positive integer/)
  assert.throws(() => validateLimits(mutate(s => { s.limits.stops.value = 1.5 })), /positive integer/)
  assert.throws(() => validateLimits(mutate(s => { s.round.roundEvents.go = s.limits.stops.go })), /duplicate Go name/)
  assert.throws(() => validateLimits(mutate(s => { s.limits.stops.ts = true })), /only ever false/)
  assert.throws(() => validateLimits(mutate(s => { s.limits.stops.schema = ['properties/stops'] })), /JSON pointers/)
  assert.throws(() => validateLimits(mutate(s => { s.limits.stops.extra = 1 })), /unknown member/)
  assert.throws(() => validateLimits(mutate(s => { s.round.stops = s.round.roundEvents })), /duplicate key/)
})
