import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveMarkdownUrl, type MarkdownLocation } from './urls'

const origin = 'https://artifact.usercontent.example'
const marker = '/snapshot-root/'

/**
 * Independent oracle: WHATWG URL resolution under an extra directory sentinel. Root-clamping
 * removes the sentinel, so we can detect an escape without reproducing the resolver's segment
 * stack, percent decoder, membership validator, or heading mapper. This oracle covers ordinary
 * relative URLs; adversarial encodings have explicit independent negative cases below.
 */
function oracle(input: string, location: MarkdownLocation): URL | null {
  const base = new URL(marker + location.path, origin)
  const target = new URL(input.startsWith('/') ? marker.slice(0, -1) + input : input, base)
  if (target.origin !== origin || !target.pathname.startsWith(marker)) return null
  return target
}

await test('independent WHATWG URL oracle agrees on relative directories, Unicode and snapshot mapping', () => {
  const paths = ['README.md', 'docs/README.md', 'docs/deep/readme.md']
  const destinations = ['next.md', './next.md', '../next.md', '../../next.md', '../../../next.md',
    'sub/file.md', 'sub/../file.md', '/root.md', '/images/diagram.png',
    'space%20name.md', '日本語.md', 'caf%C3%A9.md', '../images/diagram.png',
    './', '../', '/', '.', '..', 'sub/.', 'sub/..', '?choice=source', '#intro', 'next.md?x=1#intro', 'next.md?redrop-version=88']
  for (const path of paths) {
    for (const version of [1, 7, Number.MAX_SAFE_INTEGER]) {
      const location: MarkdownLocation = { path, version, files: new Set(['images/diagram.png']) }
      for (const input of destinations) {
        const expected = oracle(input, location)
        const actual = resolveMarkdownUrl(input, 'link', location)
        if (!expected) { assert(!actual.ok, `${path}: ${input}`); continue }
        assert(actual.ok, `${path}: ${input}`)
        const browser = new URL(actual.url, origin)
        assert.equal(browser.origin, origin)
        assert.equal(decodeURIComponent(browser.pathname.slice('/__redrop/browse/'.length)), decodeURIComponent(expected.pathname.slice(marker.length)), `${path}: ${input}`)
        assert.equal(browser.searchParams.get('redrop-version'), String(version))
        assert.equal(browser.searchParams.getAll('redrop-version').length, 1)
        expected.searchParams.delete('redrop-version')
        browser.searchParams.delete('redrop-version')
        assert.equal(browser.search, expected.search)
        assert.equal(decodeURIComponent(browser.hash), decodeURIComponent(expected.hash))
      }
    }
  }
})

await test('oracle checks every accepted image names an existing file in exactly the selected snapshot', () => {
  const location: MarkdownLocation = { path: 'docs/README.md', version: 7, files: new Set(['images/diagram.png', 'docs/local.png']) }
  for (const input of ['../images/diagram.png', '/images/diagram.png', './local.png', 'local.png?cache=1#part']) {
    const expected = oracle(input, location)!
    const actual = resolveMarkdownUrl(input, 'image', location)
    assert(actual.ok, input)
    const browser = new URL(actual.url, origin)
    assert.equal(browser.origin, origin)
    assert.equal(browser.pathname, '/' + expected.pathname.slice(marker.length))
    assert.equal(browser.search, '?redrop-version=7')
    assert.equal(browser.hash, '')
    assert(location.files.has(decodeURIComponent(browser.pathname.slice(1))))
  }
  for (const input of ['https://tracker.example/pixel.png', '//tracker.example/pixel.png', '../missing.png', '../../images/diagram.png', '/__redrop/source/x', '/__redrop/v/7/images/diagram.png']) {
    assert(!resolveMarkdownUrl(input, 'image', location).ok, input)
  }
})

await test('independent adversarial URL matrix never yields active, ambiguous or reserved navigation', () => {
  const location: MarkdownLocation = { path: 'docs/README.md', version: 7, files: new Set() }
  const attacks = [
    'javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,x', 'blob:https://other.example/id',
    '//other.example/x', '/\\other.example/x', '\\other.example/x',
    '%6aavascript%3aalert(1)', '%2f%2fother.example/x', '/%2Fother.example/x',
    '../__redrop/feedback', '../%5F%5Fredrop/feedback', '/__REDROP/feedback',
    '%252e%252e/%252e%252e/__redrop/feedback', '..%2f..%2f__redrop/feedback',
    '%', '%ff', '%c0%af', '%ed%a0%80', 'x#%ff', 'x?bad=%ff',
    'https://user:pass@other.example/x', 'https:other.example/x',
  ]
  for (const input of attacks) assert(!resolveMarkdownUrl(input, 'link', location).ok, input)
})
