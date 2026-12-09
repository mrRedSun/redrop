import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseMarkdown } from './parser'
import { assertPolicy, corpusContext, loadCorpus, sanitizeHtml } from './test-support'

const corpus = loadCorpus()
const context = corpusContext(corpus)

await test('the corpus is a versioned, language-neutral document', () => {
  assert.equal(corpus.formatVersion, 1)
  assert(corpus.cases.length >= 40)
  const names = corpus.cases.map(fixture => fixture.name)
  assert.equal(new Set(names).size, names.length, 'case names are unique')
  for (const fixture of corpus.cases) {
    assert(['markdown', 'html'].includes(fixture.stage), fixture.name)
    assert(Array.isArray(fixture.links) && Array.isArray(fixture.images), fixture.name)
  }
})

for (const fixture of corpus.cases) {
  await test(`corpus: ${fixture.name}`, () => {
    let html = fixture.input
    if (fixture.stage === 'markdown') {
      const parsed = parseMarkdown(fixture.input)
      assert(parsed.ok)
      html = parsed.html
    }
    const fragment = sanitizeHtml(html, context)
    assertPolicy(fragment, context)
    if (fixture.textIncludes) assert(fragment.textContent?.includes(fixture.textIncludes), `missing text ${fixture.textIncludes}`)
    assert.deepEqual([...fragment.querySelectorAll('a')].map(anchor => anchor.getAttribute('href')), fixture.links)
    assert.deepEqual([...fragment.querySelectorAll('img')].map(image => image.getAttribute('src')), fixture.images)
  })
}
