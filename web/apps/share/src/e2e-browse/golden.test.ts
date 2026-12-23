// Compare the DOM builder with Go's real browse.html output, not a second
// markup fixture. Only the documented encrypted/SSR differences are projected
// out below; all other elements and attributes must match exactly.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { splitSourceLines } from '@redrop/render-workers/code/lines'
import { showLines } from '@redrop/render-workers/code/source-view'
import { testPage } from '@redrop/render-workers/test-dom'
import { folderEntries, folderPage } from './listing'
import { localContent } from './local-fetch'
import { formatRoute, ROOT } from './route'
import * as view from './view'
import type { EncryptedSnapshot } from '@redrop/security-core/snapshot'

const href: view.RouteHref = route => '/__redrop/browse/?redrop-e2e=1' + formatRoute(route)
const big = Array.from({ length: 2500 }, (_, i) => `line ${i + 1}\n`).join('')
const files = Object.entries({
  'README.md': '# Title\n\nSee [main](src/main.go).\n', 'src/main.go': 'package main\n',
  'src/util/a.go': 'package util\n', 'docs/x.md': 'x\n', 'logo.png': '12345678', 'big.txt': big,
}).map(([path, text]) => ({ path, size: new TextEncoder().encode(text).length, type: 'text/plain' }))

interface Shape { tag: string; attrs: Array<[string, string]>; children: Shape[] }
function shape(el: Element): Shape {
  return {
    tag: el.tagName.toLowerCase(),
    // Routes differ deliberately: plaintext paths vs fragment paths. Attribute
    // presence still matters, as do every class, id, data-* and aria-* value.
    attrs: [...el.attributes].map(a => [a.name, a.name === 'href' || a.name === 'data-tree-url' ? '<route>' :
      a.name === 'class' ? a.value.split(/\s+/).sort().join(' ') : a.value] as [string, string]).sort(([a], [b]) => a.localeCompare(b)),
    children: [...el.children].map(shape),
  }
}

function same(actual: Element, expected: Element, label: string) {
  assert.deepEqual(shape(actual), shape(expected), label)
}

// The controller passes these facts as typed arguments, so encrypted sections
// don't need the SSR decoder's metadata. Assert each difference explicitly,
// rather than ignoring all data attributes in the structural comparison.
function removeSSRMetadata(expected: Element, actual: Element, names: string[]) {
  for (const name of names) {
    assert.ok(expected.hasAttribute(name), `golden has ${name}`)
    assert.equal(actual.hasAttribute(name), false, `encrypted has no SSR ${name}`)
    expected.removeAttribute(name)
  }
}

await test('encrypted layout, folder, README and file structures match Go goldens', () => {
  const page = testPage('')
  const { doc } = page
  try {
    for (const [golden, path] of [['dir', ''], ['file', 'big.txt'], ['markdown', 'README.md']] as const) {
      const holder = doc.createElement('div')
      holder.innerHTML = readFileSync(new URL(`../browse/testdata/${golden}.golden.html`, import.meta.url), 'utf8')
      const local = localContent({ snapshot: { version: 1 } as EncryptedSnapshot, files, href, onEnded: () => assert.fail('no fetch during DOM rendering') })
      const route = { ...ROOT, path }
      const layout = view.layout(doc, 'Files', route, '', local.treePage(files, '', 0)!, null, href)
      same(layout.root.querySelector('.rd-crumbs')!, holder.querySelector('.rd-crumbs')!, `${golden} crumbs`)
      same(layout.tree, holder.querySelector('.rd-tree')!, `${golden} tree, including active file`)
      const expectedGrid = holder.querySelector('.rd-browse-layout')!.cloneNode(true) as Element
      expectedGrid.querySelector('.rd-doc')!.replaceChildren()
      same(layout.root.querySelector('.rd-browse-layout')!, expectedGrid, `${golden} layout`)

      const expected = holder.querySelector('.rd-doc > section')!
      if (!path) {
        const folder = folderPage(folderEntries(files, '')!, 0)!
        const actual = view.folderSection(doc, '', folder.entries, folder.next, href)
        const expectedReadme = expected.querySelector('.rd-readme')!
        const readme = view.readmeSection(doc, 'README.md', href)
        const pre = doc.createElement('pre')
        pre.className = 'rd-readme-source'
        readme.body.append(view.markdownSlot(doc), pre)
        // Encrypted sections have a body wrapper for replacing previews.
        readme.body.replaceWith(...readme.body.childNodes)
        removeSSRMetadata(expectedReadme, readme.section, ['data-readme', 'data-name', 'data-source', 'data-etag', 'data-size', 'data-complete'])
        removeSSRMetadata(expectedReadme.querySelector('pre')!, pre, ['data-text'])
        removeSSRMetadata(expectedReadme.querySelector('[data-markdown]')!, readme.section.querySelector('[data-markdown]')!, ['data-images'])
        same(readme.section, expectedReadme, 'README structure')
        expectedReadme.remove()
        // Raw file URLs cannot appear in encrypted listings. The file page
        // retains Open raw through the encrypted viewer instead.
        assert.equal(expected.querySelectorAll('.rd-raw').length, 3)
        assert.equal(actual.querySelector('.rd-raw'), null)
        expected.querySelectorAll('.rd-raw').forEach(a => a.remove())
        same(actual, expected, 'folder section')
        assert.deepEqual([...actual.querySelectorAll('tbody tr td:nth-child(2)')].map(td => td.textContent),
          [...expected.querySelectorAll('tbody tr td:nth-child(2)')].map(td => td.textContent), 'type labels also match')
      } else {
        const markdown = path === 'README.md'
        const actual = view.fileSection(doc, { path, size: files.find(f => f.path === path)!.size, type: 'text/plain', raw: '/?redrop-e2e=1#/' + path,
          markdown: markdown ? { chosen: 'rendered', rendered: href({ ...route, view: 'rendered' }), source: href({ ...route, view: 'source' }) } : null })
        const block = view.codeBlock(doc, path)
        const source = [...expected.querySelectorAll('.rd-lc')].map(l => l.textContent!)
        showLines(block.code, splitSourceLines(source.join('')), source.length)
        if (markdown) actual.body.append(view.markdownSlot(doc))
        actual.body.append(block.region)
        if (!markdown) actual.body.append(view.truncatedNote(doc, source.length))
        actual.body.replaceWith(...actual.body.childNodes)
        removeSSRMetadata(expected, actual.section, ['data-file', 'data-name', 'data-source', 'data-etag', 'data-size', 'data-state', 'data-loaded-bytes', 'data-loaded-lines', 'data-prose', ...(markdown ? ['data-complete'] : [])])
        // No-JS fallback text is server-only. Encrypted pages require JS.
        if (markdown) {
          assert.equal(expected.querySelectorAll('[data-markdown-note]').length, 1)
          expected.querySelector('[data-markdown-note]')!.remove()
          removeSSRMetadata(expected.querySelector('[data-markdown]')!, actual.section.querySelector('[data-markdown]')!, ['data-images'])
        } else {
          assert.equal(expected.querySelectorAll('#rd-truncated a').length, 2)
          expected.querySelectorAll('#rd-truncated a').forEach(a => a.remove())
        }
        // Downloads decrypt on click, so the encrypted action is a button.
        const download = expected.querySelector('.rd-file-actions > a.rd-button:not(.rd-button-secondary)')!
        const button = doc.createElement('button')
        button.className = download.className
        button.type = 'button'
        download.replaceWith(button)
        same(actual.section, expected, `${golden} file section`)
      }
    }
  } finally { page.restore() }
})
