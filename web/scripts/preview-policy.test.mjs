import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { generate, validate } from './gen-preview-policy.mjs'

const policy = JSON.parse(await readFile(new URL('../packages/design/specs/preview-policy.json', import.meta.url), 'utf8'))
const edit = change => {
  const copy = structuredClone(policy)
  change(copy)
  return copy
}

test('the generated Go and TypeScript policy match the source', async () => {
  await generate(true)
})

test('the policy source is validated before generation', () => {
  assert.equal(validate(policy).length, Object.keys(policy.limits).length)
  const invalid = {
    'unknown top-level key': p => { p.extra = 1 },
    'zero value': p => { p.limits.ssrBytes.value = 0 },
    'fractional value': p => { p.limits.ssrLines.value = 1.5 },
    'unknown unit': p => { p.limits.ssrLines.unit = 'pages' },
    'missing doc': p => { delete p.limits.ssrLines.doc },
    'Go field injection': p => { p.limits.ssrLines.go = 'SSR.Lines = 1; os.Exit' },
    'duplicate Go field': p => { p.limits.ssrLines.go = 'SSR.Bytes' },
    'comment injection': p => { p.limits.ssrLines.doc = 'x */ evil()' },
    'line break': p => { p.limits.ssrLines.doc = 'x\ny' },
    'SSR above the enhanced cap': p => { p.limits.ssrBytes.value = p.limits.enhancedBytes.value + 1 },
    'line cap above the file cap': p => { p.limits.highlightLineBytes.value = p.limits.highlightBytes.value + 1 },
    'missing limit': p => { delete p.limits.enhancedLines },
  }
  for (const [name, change] of Object.entries(invalid)) {
    assert.throws(() => validate(edit(change)), /preview-policy\.json/, name)
  }
})
