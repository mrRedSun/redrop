import assert from 'node:assert/strict'
import { test } from 'node:test'
import { testPage } from '@redrop/render-workers/test-dom'
import { parseUnifiedDiff } from '../diff/parse.ts'
import { tinyDiffText } from '../testdata/fixtures.ts'
import { sideSource, splitSpansByLine } from './highlight.ts'
import { confineGuideLinks } from './markdown.ts'

await test('each side of a file is one source with its line numbers', () => {
  const result = parseUnifiedDiff(tinyDiffText)
  assert.ok(result.ok)
  const file = result.diff.files[0]!
  const next = sideSource(file, 'new')
  assert.deepEqual(next.numbers, [1, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.equal(next.source.split('\n')[2], '// Greet greets name, or the world when name is empty.')
  assert.deepEqual(sideSource(file, 'old').numbers, [1, 2, 3, 4, 5, 6, 7])
})

await test('spans split back into lines, empty lines included', () => {
  const lines = splitSpansByLine([
    { role: 'keyword', text: 'func' },
    { role: 'plain', text: ' a()\n\n' },
    { role: 'string', text: '"x\ny"' },
  ], 4)
  assert.deepEqual(lines, [
    [{ role: 'keyword', text: 'func' }, { role: 'plain', text: ' a()' }],
    [],
    [{ role: 'string', text: '"x' }],
    [{ role: 'string', text: 'y"' }],
  ])
  assert.equal(splitSpansByLine([], 3).length, 3)
})

await test('only web and mail links stay links in guide Markdown', () => {
  const page = testPage('<!doctype html><body></body>')
  try {
    const template = page.doc.createElement('template')
    template.innerHTML = '<p><a href="https://example.com/x">web</a> <a href="mailto:a@example.com">mail</a> ' +
      '<a href="/__redrop/browse/x">local</a> <a href="#top">heading</a></p>'
    const fragment = template.content
    confineGuideLinks(fragment)
    assert.deepEqual([...fragment.querySelectorAll('a')].map(anchor => anchor.textContent), ['web', 'mail'])
    assert.equal(fragment.textContent, 'web mail local heading')
  } finally {
    page.restore()
  }
})
