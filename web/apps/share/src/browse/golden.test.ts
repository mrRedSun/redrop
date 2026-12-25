// The page decoders and the folder column against what the Go server
// renders: the golden pages internal/content's TestBrowseGolden writes into
// testdata (go test ./internal/content -run TestBrowseGolden -update).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ICONS } from '@redrop/design/icons'
import { testPage } from '@redrop/render-workers/test-dom'
import { decodeBrowsePage, decodeFile, decodeMarkdownSlot, decodeReadme } from './page-data'
import { decodeTreePage, treeRow } from './tree'

const golden = (name: string) => readFileSync(new URL(`./testdata/${name}`, import.meta.url), 'utf8')

// withGolden parses one golden page; its window's constructors are the
// globals until fn returns, so one page is open at a time.
function withGolden(name: string, fn: (doc: Document) => void): void {
  const page = testPage(`<!doctype html><body>${golden(name)}</body>`, 'https://abc.usercontent.example/__redrop/browse/')
  try { fn(page.doc) } finally { page.restore() }
}

await test('the decoders accept every golden page', () => {
  withGolden('file.golden.html', doc => {
    const data = decodeBrowsePage(doc)!
    assert.ok(data.highlightWorker && data.markdownWorker, 'both worker URLs decode')
    const big = decodeFile(data.main)!
    assert.equal(big.name, 'big.txt')
    assert.equal(big.prose, true, 'plain text wraps by default')
    assert.equal(big.complete, false)
    assert.ok(big.code && big.region && big.truncated)
  })
  withGolden('dir.golden.html', doc => {
    const data = decodeBrowsePage(doc)!
    assert.equal(decodeFile(data.main), null)
    const readme = decodeReadme(data.main)!
    assert.equal(readme.name, 'README.md')
    assert.deepEqual([...decodeMarkdownSlot(readme.section)!.images], ['logo.png'])
  })
  withGolden('markdown.golden.html', doc => {
    const md = decodeFile(decodeBrowsePage(doc)!.main)!
    assert.equal(md.prose, true)
    assert.ok(decodeMarkdownSlot(md.section))
  })
})

await test('a row the folder column adds has the shape of the rows the server rendered', () => {
  withGolden('dir.golden.html', doc => {
    const listing = decodeTreePage(golden('tree.golden.json'))!
    assert.deepEqual(listing.entries.map(e => [e.name, e.icon]), [['util', 'folder'], ['main.go', 'code']])
    const rendered = [...doc.querySelectorAll<HTMLElement>('[data-tree-root] > li')]
    const shape = (li: HTMLElement) => ({
      tree: li.hasAttribute('data-tree-dir'),
      svg: [...li.querySelector('svg')!.attributes].map(a => `${a.name}=${a.value}`).sort(),
      link: li.querySelector('a')!.getAttribute('href')!.startsWith('/__redrop/browse/'),
      children: [...li.children].map(child => child.tagName),
    })
    for (const entry of listing.entries) {
      const row = treeRow(doc, entry)
      const twin = rendered.find(r => r.hasAttribute('data-tree-dir') === entry.dir)!
      assert.deepEqual(shape(row), shape(twin), entry.name)
      // The icon's paths are the registry's, which the server draws from too.
      assert.deepEqual([...row.querySelectorAll('svg path')].map(p => p.getAttribute('d')), ICONS[entry.icon].map(p => p.d), entry.name)
    }
    for (const li of rendered) {
      const drawn = [...li.querySelectorAll('svg path')].map(p => p.getAttribute('d'))
      assert.ok(Object.values(ICONS).some(paths => paths.map(p => p.d).join() === drawn.join()), 'every server icon is a registry icon')
    }
  })
})
