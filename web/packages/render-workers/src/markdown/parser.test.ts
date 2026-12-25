import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseMarkdown } from './parser'
import { markdownHtmlBudget } from './protocol'
import { amplifyingSource, assertPolicy, renderMarkdown, repeatedReferenceSource } from './test-support'

await test('basic GFM renders as allowlisted elements', () => {
  const source = '# Heading\n\n**bold** and *em* and ~~removed~~\n\n> quote\n\n- one\n- two\n\n3. three\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n```ts\nconst x: string = "<script>";\n```\n\n---\n'
  const fragment = renderMarkdown(source)
  for (const tag of ['h1', 'strong', 'em', 's', 'blockquote', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'th', 'td', 'pre', 'code', 'hr']) {
    assert(fragment.querySelector(tag), tag)
  }
  assert.equal(fragment.querySelector('ol')?.getAttribute('start'), '3')
  assert.equal(fragment.querySelector('pre code')?.textContent, 'const x: string = "<script>";\n')
  assertPolicy(fragment)
})

await test('fence labels map to allowlisted languages by their first word only', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['ts', 'rd-language-typescript'], ['JSON', 'rd-language-json'], ['sh title="x"', 'rd-language-bash'],
    ['', 'rd-language-plaintext'], ['ruby', 'rd-language-plaintext'], ['https://bad.example/grammar', 'rd-language-plaintext'],
    ['"><script>', 'rd-language-plaintext'], ['__proto__', 'rd-language-plaintext'],
  ]
  for (const [label, expected] of cases) {
    const fragment = renderMarkdown(`\`\`\`${label}\ntext\n\`\`\``)
    assert.equal(fragment.querySelector('code')?.getAttribute('class'), expected, label)
  }
})

await test('raw HTML in the source is shown as text and never becomes elements', () => {
  const fragment = renderMarkdown('<div onclick="x()">hi</div>\n\ntext <b>bold</b> <script>x</script>')
  assert.equal(fragment.querySelectorAll('div,b,script').length, 0)
  assert(fragment.textContent?.includes('<div onclick="x()">'))
  assertPolicy(fragment)
})

await test('the source string is never modified', () => {
  const source = '# A\n\n[x](javascript:alert(1))\n'
  const before = source.slice()
  assert(parseMarkdown(source).ok)
  assert.equal(source, before)
})

await test('source size is bounded in UTF-8 bytes', () => {
  assert(parseMarkdown('x'.repeat(512 * 1024)).ok)
  assert.deepEqual(parseMarkdown('x'.repeat(512 * 1024 + 1)), { ok: false, reason: 'source-too-large' })
  assert(parseMarkdown('é'.repeat(256 * 1024)).ok)
  assert.deepEqual(parseMarkdown('é'.repeat(256 * 1024 + 1)), { ok: false, reason: 'source-too-large' })
})

await test('token count is bounded', () => {
  assert.deepEqual(parseMarkdown('*x* '.repeat(20_000)), { ok: false, reason: 'too-many-nodes' })
  assert(parseMarkdown('*x* '.repeat(1_000)).ok)
})

await test('pathological nesting does not recurse without bound', () => {
  for (const source of ['> '.repeat(5_000) + 'x', '- '.repeat(5_000) + 'x', '['.repeat(5_000) + 'x' + ']'.repeat(5_000), '*'.repeat(50_000)]) {
    const parsed = parseMarkdown(source)
    assert(parsed.ok || parsed.reason === 'too-many-nodes', source.slice(0, 8))
  }
})

await test('HTML is bounded by the source: amplified output is refused and repeated references stay bounded', () => {
  const source = amplifyingSource()
  assert.deepEqual(parseMarkdown(source), { ok: false, reason: 'output-too-large' })
  // One long reference URL repeated 16,000 times must stay within the HTML budget (whether
  // capped by markdown-it's reference budget or refused by markdownHtmlBudget).
  const repeated = repeatedReferenceSource()
  assert(repeated.length > 96_000 && repeated.length < 98_000, `source is ${repeated.length} characters`)
  const repeatedParsed = parseMarkdown(repeated)
  assert(!repeatedParsed.ok || repeatedParsed.html.length <= markdownHtmlBudget(repeated.length))
  // The same references to a short URL stay within the budget and render.
  const short = parseMarkdown(`${'[a][r]'.repeat(16_000)}\n\n[r]: https://example.com/\n`)
  assert(short.ok && short.html.length <= 8 * 96_027 + 64 * 1024)
  // A small document always has the slack, however much its HTML grows per character.
  assert(parseMarkdown('[a][r] '.repeat(100) + `\n\n[r]: https://example.com/${'p'.repeat(200)}\n`).ok)
})
