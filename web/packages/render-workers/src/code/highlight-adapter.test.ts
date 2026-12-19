import assert from 'node:assert/strict'
import { test } from 'node:test'
import { highlightSource, prepareHighlightLanguage, spansFromHighlightHtml } from './highlight-adapter'
import { decodeHighlightResponse, type HighlightRequest } from './highlight-protocol'
import { LANGUAGE_IDS, type LanguageId } from './languages'

const request: HighlightRequest = { type: 'highlight', id: 7, language: 'go', source: 'package main\n' }

const SAMPLES: Readonly<Record<LanguageId, string>> = {
  plaintext: 'text\r\n<&>"\'😀',
  go: 'package main\n// comment\nvar a = "x"\n',
  javascript: 'const value = "x"; // comment\n',
  typescript: 'const value: string = "x";\n',
  xml: '<div title="x">&amp; <script>const x = 1;</script></div>\n',
  css: 'body { color: red; }\n',
  json: '{"a": 123, "b": true}\n',
  bash: '#!/bin/sh\necho "$HOME"\n',
  python: '# comment\nprint("x")\n',
  yaml: 'key: true\nlist:\n  - x\n',
  markdown: '# Heading\n\n```js\nconst x = 1;\n```\n',
  diff: '@@ -1 +1 @@\n-old\n+new\n',
}

await test('markup is decoded to spans with a stack, without a DOM', () => {
  const source = '<tag a="x">&\''
  assert.deepEqual(spansFromHighlightHtml('&lt;tag a=&quot;x&quot;&gt;&amp;&#x27;', source), { ok: true, value: [{ role: 'plain', text: source }] })
  const nested = '<span class="hljs-keyword">if<span class="hljs-title"> x</span></span> y'
  assert.deepEqual(spansFromHighlightHtml(nested, 'if x y'), {
    ok: true, value: [{ role: 'keyword', text: 'if x' }, { role: 'plain', text: ' y' }],
  })
  assert.deepEqual(spansFromHighlightHtml('<span class="hljs-string hljs-title">x</span>', 'x'), { ok: true, value: [{ role: 'string', text: 'x' }] })
  assert.deepEqual(spansFromHighlightHtml('', ''), { ok: true, value: [] })
})

await test('anything but highlight.js span markup is refused', () => {
  const invalid = [
    '<script>x</script>', '<span onclick="x">x</span>', '<span class="a" id="b">x</span>', '<span class="hljs-keyword">x',
    '</span>x', 'x</span>', '&unknown;', 'x&amp', 'x&', '<b>x</b>', '<!-- x -->x', 'x<', '<span class="">x</span>',
    '<span class="hljs-keyword">changed</span>', '<span class=\'x\'>x</span>', '<span class="x"x>x</span>',
  ]
  for (const html of invalid) assert.equal(spansFromHighlightHtml(html, 'x').ok, false, html)
})

await test('nesting and span counts are bounded', () => {
  const deep = '<span class="x">'.repeat(200) + 'x' + '</span>'.repeat(200)
  assert.deepEqual(spansFromHighlightHtml(deep, 'x'), { ok: false, reason: 'invalid-output' })
  const tooMany = '<span class="hljs-keyword">a</span>b'.repeat(50_001)
  assert.deepEqual(spansFromHighlightHtml(tooMany, 'ab'.repeat(50_001)), { ok: false, reason: 'too-many-spans' })
})

await test('every allowlisted grammar highlights losslessly', async () => {
  for (const language of LANGUAGE_IDS) {
    await prepareHighlightLanguage(language)
    for (const source of [SAMPLES[language], '', '<>&"\'😀\r\n']) {
      const job = { ...request, language, source }
      const response = highlightSource(job)
      assert.equal(response.type, 'result', language)
      assert.equal(decodeHighlightResponse(response, job).ok, true, language)
      if (response.type === 'result') assert.equal(response.spans.map(span => span.text).join(''), source, language)
    }
  }
})

await test('highlighting assigns syntax roles', async () => {
  await prepareHighlightLanguage('go')
  const response = highlightSource({ ...request, source: 'package main // note\nvar a = "x" + 12\n' })
  assert.equal(response.type, 'result')
  const roles = new Set(response.type === 'result' ? response.spans.map(span => span.role) : [])
  for (const role of ['keyword', 'comment', 'string', 'number'] as const) assert(roles.has(role), role)
  await prepareHighlightLanguage('diff')
  const diff = highlightSource({ ...request, language: 'diff', source: '-old\n+new\n' })
  const marked = diff.type === 'result' ? diff.spans.filter(span => span.role !== 'plain') : []
  assert.deepEqual(marked, [{ role: 'deletion', text: '-old' }, { role: 'addition', text: '+new' }])
})

await test('an unlisted language is refused, never guessed from the source', () => {
  // `rust` is not an allowlisted id, so the codec refuses before any lexer runs.
  assert.deepEqual(highlightSource({ ...request, language: 'rust' as LanguageId }), { type: 'error', id: 7, reason: 'unsupported-language' })
})

await test('oversized input yields an error and never reaches the lexer', () => {
  assert.deepEqual(highlightSource({ ...request, source: 'a'.repeat(16385) }), { type: 'error', id: 7, reason: 'line-too-large' })
  assert.deepEqual(highlightSource({ ...request, source: 'a\n'.repeat(131_073) }), { type: 'error', id: 7, reason: 'file-too-large' })
  assert.deepEqual(highlightSource({ ...request, id: -1 }), { type: 'error', id: -1, reason: 'invalid-request' })
})
