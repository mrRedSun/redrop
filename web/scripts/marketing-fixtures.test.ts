// The landing page's dashboard fixture is what the dashboard API sends. The
// page decodes it with its own small reader (marketing/fixtures.ts) so that
// the lazy marketing chunk does not carry Effect Schema's dashboard
// schemas; this test holds that reader to the real ones. For every artifact,
// version and comment of the committed fixture
// (internal/content/marketing/fixtures/dashboard.json):
//   - every member is a member of the dashboard's wire Schema, and
//   - each member the reader keeps equals what the dashboard's Schema
//     decodes from the same member, so no value, type or date reads
//     differently on the page than in the dashboard.
// internal/content/marketing/wire_test.go checks the same JSON against
// pkg/api's Go types.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Schema } from 'effect'
import { Artifact, Comment, Version } from '@/features/artifacts/schemas'
import { dashboardIsland } from '@redrop/marketing/fixtures'
import { testPage } from '@redrop/render-workers/test-dom'

const fixture = JSON.parse(
  readFileSync(new URL('../../internal/content/marketing/fixtures/dashboard.json', import.meta.url), 'utf8'),
) as { artifacts: Record<string, unknown>[]; versions: Record<string, unknown>[]; comments: Record<string, unknown>[] }

/** The schema of just the members a fixture object carries, taken from the dashboard's own Struct. */
function subset(wire: { readonly fields: Record<string, Schema.Top> }, row: Record<string, unknown>, what: string) {
  const fields: Record<string, Schema.Top> = {}
  for (const key of Object.keys(row)) {
    assert.ok(Object.hasOwn(wire.fields, key), `${what} has "${key}", which the dashboard's schema does not`)
    fields[key] = wire.fields[key]!
  }
  // The Struct is built from the dashboard's own field schemas, none of which needs services.
  return Schema.Struct(fields) as unknown as Schema.Codec<Record<string, unknown>, unknown>
}

function island() {
  const page = testPage('<!doctype html><html><body></body></html>', 'https://usercontent.example/')
  try {
    const script = page.doc.createElement('script')
    script.id = 'mk-dashboard-data'
    script.type = 'application/json'
    script.textContent = JSON.stringify(fixture)
    page.doc.body.append(script)
    return dashboardIsland(page.doc)
  } finally {
    page.restore()
  }
}

test('marketing/fixtures.ts reads the dashboard fixture as the dashboard schemas do', () => {
  const read = island()
  assert.equal(read.artifacts.length, fixture.artifacts.length)
  assert.equal(read.versions.length, fixture.versions.length)
  assert.equal(read.comments.length, fixture.comments.length)
  assert.ok(fixture.artifacts.length >= 5 && fixture.versions.length > 1 && fixture.comments.length > 0)
  const pairs: [string, { readonly fields: Record<string, Schema.Top> }, Record<string, unknown>[], readonly object[]][] = [
    ['artifact', Artifact, fixture.artifacts, read.artifacts],
    ['version', Version, fixture.versions, read.versions],
    ['comment', Comment, fixture.comments, read.comments],
  ]
  for (const [what, wire, rows, got] of pairs) {
    rows.forEach((row, i) => {
      const decoded = Schema.decodeUnknownSync(subset(wire, row, what))(row) as Record<string, unknown>
      // The reader keeps the members the page's components show (an artifact's
      // file count, for one, is not among them), so it may read fewer, never
      // different or more.
      const read = got[i] as Record<string, unknown>
      for (const key of Object.keys(read)) assert.ok(Object.hasOwn(decoded, key), `${what} ${i}: the reader invents "${key}"`)
      assert.deepEqual(read, Object.fromEntries(Object.keys(read).map(key => [key, decoded[key]])), `${what} ${i}`)
    })
  }
})

test('a fixture member the dashboard schema does not have, or types wrongly, is refused', () => {
  const row = { ...fixture.artifacts[0]!, surprise: true }
  assert.throws(() => subset(Artifact, row, 'artifact'), /surprise/)
  assert.throws(() => Schema.decodeUnknownSync(subset(Artifact, { views: 1 }, 'artifact'))({ views: '1' }))
})
