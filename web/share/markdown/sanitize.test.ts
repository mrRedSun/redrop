import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MARKDOWN_SANITIZER_POLICY, markdownSanitizerConfig } from './policy.ts'
import { sanitizeMarkdown } from './sanitize'
import { assertPolicy, context, sanitizeHtml, testWindow } from './test-support'

await test('worker-chosen IDs, names, targets and rel values are discarded', () => {
  const fragment = sanitizeHtml('<h1 id="location">Safe</h1><p id="rd-md-corpus-trusted" name="constructor">text</p><a href="#safe" target="_self" rel="opener">go</a><code class="rd-language-go" src="https://bad.example/x">x</code>')
  assertPolicy(fragment)
  assert.equal(fragment.querySelector('h1')?.id, 'rd-md-corpus-safe')
  assert.equal(fragment.querySelector('p')?.hasAttribute('id'), false)
  assert.equal(fragment.querySelector('p')?.hasAttribute('name'), false)
  const anchor = fragment.querySelector('a')!
  assert.equal(anchor.getAttribute('href'), '#rd-md-corpus-safe')
  assert.equal(anchor.getAttribute('rel'), 'noopener noreferrer nofollow')
  assert.equal(anchor.hasAttribute('target'), false)
  assert.equal(fragment.querySelector('code')?.hasAttribute('src'), false)
})

await test('attributes are kept only on the elements that use them', () => {
  const fragment = sanitizeHtml('<p href="https://a.example/" src="x.png" alt="x" start="3" colspan="2">p</p><ol start="3"><li>i</li></ol><ol start="x"><li>i</li></ol><table><tr><td colspan="2" rowspan="1000">c</td></tr></table>')
  const paragraph = fragment.querySelector('p')!
  for (const name of ['href', 'src', 'alt', 'start', 'colspan']) assert.equal(paragraph.hasAttribute(name), false, name)
  assert.deepEqual([...fragment.querySelectorAll('ol')].map(list => list.getAttribute('start')), ['3', null])
  const cell = fragment.querySelector('td')!
  assert.equal(cell.getAttribute('colspan'), '2')
  assert.equal(cell.hasAttribute('rowspan'), false)
})

await test('unresolvable links keep their text and lose the link', () => {
  const fragment = sanitizeHtml('<p><a href="javascript:alert(1)"><strong>bold</strong> text</a></p>')
  assert.equal(fragment.querySelector('a'), null)
  assert.equal(fragment.querySelector('p')?.textContent, 'bold text')
  assert(fragment.querySelector('strong'))
})

await test('unresolvable images become their alt text', () => {
  const fragment = sanitizeHtml('<p><img src="https://tracker.example/x.png" alt="pixel"><img src="missing.png"></p>')
  assert.equal(fragment.querySelector('img'), null)
  assert.equal(fragment.querySelector('p')?.textContent, 'pixel')
})

await test('output is a detached fragment that the caller adopts into its own document', () => {
  const fragment = sanitizeHtml('<p>x</p>')
  assert.equal(fragment.nodeType, 11)
  assert.equal(fragment.parentNode, null)
  const target = testWindow.document.createElement('div')
  target.append(testWindow.document.adoptNode(fragment))
  assert.equal(target.innerHTML, '<p>x</p>')
})

await test('insertion limits: HTML size, DOM node count and context', () => {
  const within = sanitizeMarkdown('<br>'.repeat(50_000), testWindow, context)
  assert(within.ok)
  assert.equal(within.nodeCount, 50_000)
  assert.deepEqual(sanitizeMarkdown('<br>'.repeat(50_001), testWindow, context), { ok: false, reason: 'too-many-nodes' })
  assert.deepEqual(sanitizeMarkdown('x'.repeat(8 * 512 * 1024 + 64 * 1024 + 1), testWindow, context), { ok: false, reason: 'output-too-large' })
  const invalidContexts = [
    { ...context, namespace: 'bad space' }, { ...context, namespace: '' }, { ...context, version: 0 },
    { ...context, version: 1.5 }, { ...context, path: '../bad' }, { ...context, path: '__redrop/x' }, { ...context, path: '/abs.md' },
  ]
  for (const bad of invalidContexts) {
    assert.deepEqual(sanitizeMarkdown('<p>x</p>', testWindow, bad), { ok: false, reason: 'invalid-context' })
  }
})

await test('the sanitizer policy is frozen and configs cannot weaken it', () => {
  const mutable = markdownSanitizerConfig()
  mutable.ALLOWED_TAGS!.push('script')
  assert(!MARKDOWN_SANITIZER_POLICY.ALLOWED_TAGS.includes('script'))
  assert(!markdownSanitizerConfig().ALLOWED_TAGS!.includes('script'))
  assert(Object.isFrozen(MARKDOWN_SANITIZER_POLICY))
  assert(Object.isFrozen(MARKDOWN_SANITIZER_POLICY.ALLOWED_TAGS))
  for (const tag of ['script', 'style', 'iframe', 'form', 'svg', 'math', 'base']) {
    assert(MARKDOWN_SANITIZER_POLICY.FORBID_TAGS.includes(tag), tag)
    assert(!MARKDOWN_SANITIZER_POLICY.ALLOWED_TAGS.includes(tag), tag)
  }
  for (const attribute of ['id', 'name', 'style', 'srcset']) assert(MARKDOWN_SANITIZER_POLICY.FORBID_ATTR.includes(attribute), attribute)
})

await test('a hook added to one sanitizer call does not leak into the next', () => {
  assert(sanitizeMarkdown('<p>one</p>', testWindow, context).ok)
  const second = sanitizeHtml('<a href="https://a.example/">a</a>')
  assert.equal(second.querySelector('a')?.getAttribute('href'), 'https://a.example/')
})
