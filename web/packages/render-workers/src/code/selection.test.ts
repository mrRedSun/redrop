import assert from 'node:assert/strict'
import { test } from 'node:test'
import { testPage } from '../test-dom'
import { copyText } from './clipboard'
import { anchorMessage, mountLineSelection, typedFragment } from './selection'
import { createLine } from './source-view'
import { mountWrap, wrapKey } from './wrap'

function lines(count: number, hash = '') {
  const page = testPage('<pre><code id="code"></code></pre><p id="status"></p>')
  const scrolled: string[] = []
  page.win.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { scrolled.push(this.id) } // jsdom has no layout
  const code = page.doc.getElementById('code')!
  for (let n = 1; n <= count; n++) code.append(createLine(page.doc, n, `line ${n}\n`))
  const location = { hash }
  const history = { replaceState: (_data: unknown, _title: string, url?: string | URL | null) => { location.hash = String(url) } }
  const said: string[] = []
  const selection = mountLineSelection({
    code, lineCount: () => count, complete: () => false, say: message => said.push(message),
    location, history, win: page.win,
  })
  const selected = () => [...code.querySelectorAll('[data-selected]')].map(line => line.id)
  const click = (n: number, shiftKey = false) => code.querySelector(`#L${n} a.rd-ln`)!.dispatchEvent(new page.win.MouseEvent('click', { bubbles: true, cancelable: true, shiftKey }))
  return { page, code, selection, selected, click, location, said, scrolled }
}

await test('a #L10-L12 fragment selects an inclusive range', () => {
  const t = lines(20, '#L12-L10')
  assert.deepEqual(t.selected(), ['L10', 'L11', 'L12'])
  assert.deepEqual(t.selection.current(), { start: 10, end: 12 })
  assert.deepEqual(t.scrolled, ['L10'], 'a range fragment scrolls to its first line')
  t.selection.dispose()
  assert.deepEqual(t.selected(), [])
  t.page.restore()
})

await test('click and Shift-click choose a range and update the fragment', () => {
  const t = lines(20)
  t.click(4)
  assert.equal(t.location.hash, '#L4')
  t.click(2, true)
  assert.equal(t.location.hash, '#L2-L4')
  assert.deepEqual(t.selected(), ['L2', 'L3', 'L4'])
  t.click(7, true) // the range still starts from the clicked line
  assert.equal(t.location.hash, '#L4-L7')
  t.page.restore()
})

await test('typed ranges are the keyboard equivalent; invalid anchors explain themselves', () => {
  assert.equal(typedFragment('10'), '#L10')
  assert.equal(typedFragment(' L3 - L5 '), '#L3-L5')
  assert.equal(typedFragment('#L8'), '#L8')
  for (const bad of ['0', '-1', 'abc', '1.5', '10-', 'javascript:alert(1)']) assert.equal(typedFragment(bad), null, bad)
  const t = lines(20)
  assert.equal(t.selection.select('5-6'), true)
  assert.deepEqual(t.selected(), ['L5', 'L6'])
  assert.equal(t.selection.select('99'), false)
  assert.match(t.said.at(-1)!, /beyond the 20 lines shown so far/)
  assert.deepEqual(t.selected(), [], 'a deep link beyond the preview never points at another line')
  t.page.restore()
  assert.match(anchorMessage('out-of-bounds', 1, true), /has 1 line\./)
  assert.match(anchorMessage('range-too-large', 5000, true), /2,000/)
})

await test('copying reports success only after the clipboard accepts', async () => {
  const page = testPage('<textarea id="fallback" hidden></textarea>')
  const fallback = page.doc.getElementById('fallback') as HTMLTextAreaElement
  const written: string[] = []
  assert.equal(await copyText('a\r\nb', { writeText: async text => { written.push(text) } }, fallback), 'copied')
  assert.deepEqual(written, ['a\r\nb'])
  assert.equal(fallback.hidden, true)
  assert.equal(await copyText('kept', { writeText: async () => { throw new Error('denied') } }, fallback), 'fallback')
  assert.equal(fallback.hidden, false)
  assert.equal(fallback.value, 'kept')
  assert.equal(await copyText('no api', undefined, fallback), 'fallback')
  page.restore()
})

await test('wrap defaults off for code and on for prose, and survives blocked storage', () => {
  const page = testPage('<button id="b"></button><div id="t"></div>')
  const button = page.doc.getElementById('b') as HTMLButtonElement
  const target = page.doc.getElementById('t')!
  const store = new Map<string, string>()
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } }
  let dispose = mountWrap({ button, target, prose: false, storage: () => storage })
  assert.equal(button.getAttribute('aria-pressed'), 'false')
  button.click()
  assert.equal(target.hasAttribute('data-wrap'), true)
  assert.equal(store.get(wrapKey(false)), '1')
  dispose()
  dispose = mountWrap({ button, target, prose: true, storage: () => { throw new Error('blocked') } })
  assert.equal(button.getAttribute('aria-pressed'), 'true')
  button.click()
  assert.equal(button.getAttribute('aria-pressed'), 'false', 'the choice applies without storage')
  dispose()
  page.restore()
})
