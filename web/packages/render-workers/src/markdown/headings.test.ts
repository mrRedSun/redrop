import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHeadingIds, headingPrefix, headingSlug, isHeadingNamespace } from './headings'
import { assertPolicy, context, renderMarkdown } from './test-support'

await test('slugs are lowercase, normalized and never empty', () => {
  assert.equal(headingSlug('  Café & Code!  '), 'café-code')
  assert.equal(headingSlug('é'), 'é')
  assert.equal(headingSlug('日本語'), '日本語')
  assert.equal(headingSlug('!!!'), 'section')
  assert.equal(headingSlug(''), 'section')
})

await test('namespaces are fixed-shape and prefixes cannot be forged', () => {
  for (const namespace of ['a', 'corpus', 'doc-1']) assert(isHeadingNamespace(namespace))
  for (const namespace of ['', '1a', 'A', 'bad space', 'constructor <script>', '-x', 'a'.repeat(65)]) {
    assert(!isHeadingNamespace(namespace), namespace)
    assert.throws(() => headingPrefix(namespace), TypeError)
  }
  assert.equal(headingPrefix('doc'), 'rd-md-doc-')
})

await test('duplicate headings get unique IDs, including suffix collisions', () => {
  const ids = createHeadingIds('document')
  assert.equal(ids.next('A'), 'rd-md-document-a')
  assert.equal(ids.next('A'), 'rd-md-document-a-2')
  assert.equal(ids.next('A-2'), 'rd-md-document-a-2-2')
  assert.equal(ids.next('A'), 'rd-md-document-a-3')
})

await test('authored links resolve to the first matching heading and never to unknown or inherited names', () => {
  const ids = createHeadingIds('document')
  ids.next('A')
  ids.next('A')
  assert.equal(ids.resolve('a'), 'rd-md-document-a')
  assert.equal(ids.resolve('rd-md-document-a-2'), 'rd-md-document-a-2')
  for (const fragment of ['', 'b', 'rd-md-document-b', 'rd-md-other-a', '__proto__', 'constructor', 'toString']) {
    assert.equal(ids.resolve(fragment), null, fragment)
  }
})

await test('rendered headings are namespaced and links to them are rewritten', () => {
  const fragment = renderMarkdown('# A\n\n# A\n\n# A-2\n\n# 日本語\n\n[x](#a) [y](#rd-md-corpus-a-2) [z](#日本語) [bad](#unknown) [clobber](#location)')
  assert.deepEqual([...fragment.querySelectorAll('h1')].map(heading => heading.id), ['rd-md-corpus-a', 'rd-md-corpus-a-2', 'rd-md-corpus-a-2-2', 'rd-md-corpus-日本語'])
  assert.deepEqual([...fragment.querySelectorAll('a')].map(anchor => anchor.getAttribute('href')), ['#rd-md-corpus-a', '#rd-md-corpus-a-2', '#rd-md-corpus-%E6%97%A5%E6%9C%AC%E8%AA%9E'])
  assertPolicy(fragment)
  assert.equal(context.namespace, 'corpus')
})
