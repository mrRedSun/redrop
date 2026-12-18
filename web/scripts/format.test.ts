// formatBytes against the golden cases the Go server's humanize.Bytes also
// passes (internal/humanize), so a size reads the same on a server page, in an
// error message and in the dashboard.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { formatBytes } from '@redrop/artifact-views/format'

const golden = JSON.parse(readFileSync(new URL('../packages/design/specs/byte-format.json', import.meta.url), 'utf8')) as {
  cases: { bytes: number; text: string }[]
}

test('formatBytes passes the shared golden cases', () => {
  assert.ok(golden.cases.length >= 20)
  for (const { bytes, text } of golden.cases) assert.equal(formatBytes(bytes), text, String(bytes))
})

test('formatBytes handles values that are not whole byte counts', () => {
  assert.equal(formatBytes(Number.NaN), '—')
  assert.equal(formatBytes(Number.POSITIVE_INFINITY), '—')
  assert.equal(formatBytes(12.4), '12 B')
  assert.equal(formatBytes(1234.56), '1.2 kB')
})
