import assert from 'node:assert/strict'
import { test } from 'node:test'
import { testPage } from '../test-dom'
import { splitSourceLines } from './lines'
import { createLine, displayLineCount, lineElements, paintLines, readRenderedSource, showLines, spansByLine } from './source-view'

// Go's markup for "a\r\n<b>\rc" without a final break (browse.html).
const GO_LINES = '<span class="rd-line" id="L1"><a class="rd-ln" href="#L1" tabindex="-1" aria-hidden="true" data-n="1"></a><span class="rd-lc">a&#13;\n</span></span>' +
  '<span class="rd-line" id="L2"><a class="rd-ln" href="#L2" tabindex="-1" aria-hidden="true" data-n="2"></a><span class="rd-lc">&lt;b&gt;&#13;</span></span>' +
  '<span class="rd-line" id="L3"><a class="rd-ln" href="#L3" tabindex="-1" aria-hidden="true" data-n="3"></a><span class="rd-lc">c</span></span>'

function codeBlock() {
  const page = testPage(`<pre><code id="code">${GO_LINES}</code></pre>`)
  return { page, code: page.doc.getElementById('code')! }
}

await test('the rendered source keeps original line endings; numbers are not text', () => {
  const { page, code } = codeBlock()
  const source = readRenderedSource(code)
  assert.equal(source.source, 'a\r\n<b>\rc')
  assert.equal(displayLineCount(source), 3)
  page.restore()
})

await test('display lines ignore the empty position after a final break', () => {
  assert.equal(displayLineCount(splitSourceLines('')), 0)
  assert.equal(displayLineCount(splitSourceLines('a\n')), 1)
  assert.equal(displayLineCount(splitSourceLines('a\n\n')), 2)
  assert.equal(displayLineCount(splitSourceLines('a\r\nb')), 2)
})

await test('showing more lines completes a cut line and appends Go-shaped lines', () => {
  const { page, code } = codeBlock()
  const full = splitSourceLines('a\r\n<b>\rcontinued\n<img src=x onerror=alert(1)>\n')
  showLines(code, full, 4)
  const lines = lineElements(code)
  assert.equal(lines.length, 4)
  assert.equal(lines[2]!.querySelector('.rd-lc')!.textContent, 'continued\n')
  assert.equal(lines[3]!.id, 'L4')
  assert.equal(lines[3]!.querySelector('a.rd-ln')!.getAttribute('aria-hidden'), 'true')
  assert.equal(lines[3]!.querySelector('img'), null, 'source text never becomes markup')
  assert.equal(readRenderedSource(code).source, full.source)
  assert.equal(createLine(page.doc, 9, 'x').outerHTML, '<span class="rd-line" id="L9"><a class="rd-ln" href="#L9" tabindex="-1" aria-hidden="true" data-n="9"></a><span class="rd-lc">x</span></span>')
  page.restore()
})

await test('verified spans paint per line with text nodes; mismatches are left plain', () => {
  const { page, code } = codeBlock()
  const source = readRenderedSource(code)
  const spans = [{ role: 'keyword', text: 'a\r\n<' }, { role: 'plain', text: 'b>\rc' }] as const
  const pieces = spansByLine(source, spans, 0, 3)
  assert.deepEqual(pieces, [[{ role: 'keyword', text: 'a\r\n' }], [{ role: 'keyword', text: '<' }, { role: 'plain', text: 'b>\r' }], [{ role: 'plain', text: 'c' }]])
  paintLines(code, pieces, 0)
  const second = lineElements(code)[1]!.querySelector('.rd-lc')!
  assert.equal(second.innerHTML, '<span class="rd-tok-keyword">&lt;</span>b&gt;\r')
  assert.equal(readRenderedSource(code).source, source.source, 'painting never changes the text')
  paintLines(code, [[{ role: 'string', text: 'different' }]], 2)
  assert.equal(lineElements(code)[2]!.querySelector('.rd-lc')!.innerHTML, 'c')
  page.restore()
})
