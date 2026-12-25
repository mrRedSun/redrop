import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHeadingIds } from './headings'
import { isValidLocation, resolveMarkdownUrl, type MarkdownLocation, type MarkdownUrlReason } from './urls'

const location: MarkdownLocation = {
  path: 'docs/README.md',
  version: 7,
  files: new Set(['docs/README.md', 'docs/local.png', 'images/diagram.png', 'docs/a b.png']),
}

function rejected(input: string, kind: 'link' | 'image' = 'link') {
  const result = resolveMarkdownUrl(input, kind, location)
  return result.ok ? `accepted ${result.url}` : result.reason
}

await test('active, data, blob and unknown schemes are blocked, in any case or encoding', () => {
  const blocked = ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'blob:https://elsewhere.example/id',
    'ftp://elsewhere.example', 'file:///etc/passwd', 'vbscript:x', '%6aavascript:alert(1)', 'javascript%3Aalert(1)']
  for (const input of blocked) assert.equal(rejected(input), 'blocked-scheme', input)
  assert.equal(rejected('java\tscript:alert(1)'), 'unsafe-characters')
  assert.equal(rejected('java\nscript:alert(1)'), 'unsafe-characters')
})

await test('an encoded colon in the first segment is read as a scheme, not a file name', () => {
  assert.equal(rejected('a%3ab'), 'blocked-scheme')
})

await test('network paths and root escapes are rejected', () => {
  const cases: readonly (readonly [string, MarkdownUrlReason])[] = [
    ['//elsewhere.example/x', 'network-path'], ['/%2felsewhere.example/x', 'network-path'], ['%2f%2felsewhere.example', 'network-path'],
    ['../../x', 'root-escape'], ['../../../x', 'root-escape'], ['/..', 'root-escape'], ['a/../../../x', 'root-escape'], ['%2e%2e/%2e%2e/x', 'root-escape'],
  ]
  for (const [input, reason] of cases) assert.equal(rejected(input), reason, input)
})

await test('redrop endpoints cannot be named, however they are spelled', () => {
  for (const input of ['/__redrop/source/x', '/__REDROP/x', '../%5f%5fredrop/x', '../__redrop', '/a/../__redrop/x', '..%2f__redrop']) {
    assert(['reserved-path', 'unsafe-characters'].includes(rejected(input)), input)
  }
  assert.equal(rejected('/__redrop/source/x'), 'reserved-path')
  assert.equal(rejected('../%5f%5fredrop/x'), 'reserved-path')
  assert.equal(rejected('/__redrop/feedback', 'image'), 'reserved-path')
})

await test('malformed or double encodings are rejected, never repaired', () => {
  for (const input of ['x%', '%E0%A4', '%C0%AFx', '%ED%A0%80', '%FF', 'x?bad=%FF', 'x#%FF', '%252e%252e/x', 'a%25b', '%2525']) {
    assert.equal(rejected(input), 'bad-encoding', input)
  }
  for (const input of ['a%2fb', 'a%5cb', 'a\\b', 'a%3fb', 'a%23b', 'b/a%3ab', ' x', 'x ', 'x\n', 'x%00', 'x%0a', 'a//b']) {
    assert.equal(rejected(input), 'unsafe-characters', JSON.stringify(input))
  }
})

await test('external links are limited to http, https and mailto', () => {
  const link = (input: string) => resolveMarkdownUrl(input, 'link', location)
  assert.deepEqual(link('https://guide.example/a b?q=1#h'), { ok: true, kind: 'external', url: 'https://guide.example/a%20b?q=1#h' })
  assert.deepEqual(link('HTTP://Guide.Example'), { ok: true, kind: 'external', url: 'http://guide.example/' })
  assert.deepEqual(link('mailto:help@example.com'), { ok: true, kind: 'external', url: 'mailto:help@example.com' })
  for (const input of ['https:elsewhere.example/x', 'https:/elsewhere.example', 'https://user:pass@elsewhere.example', 'https://', 'mailto:', 'mailto://x']) {
    assert.equal(rejected(input), 'invalid-external', input)
  }
  assert.equal(rejected(''), 'empty')
  assert.equal(rejected('   '), 'empty')
})

await test('external images are never allowed, since loading one is a tracking request', () => {
  for (const input of ['https://tracker.example/x.png', 'http://tracker.example/x.png', 'mailto:a@example.com']) {
    assert.equal(rejected(input, 'image'), 'external-image', input)
  }
  assert.equal(rejected('//tracker.example/x.png', 'image'), 'network-path')
  assert.equal(rejected('data:image/png;base64,AAAA', 'image'), 'blocked-scheme')
})

await test('local links resolve against the file directory and always carry the selected version', () => {
  const link = (input: string) => resolveMarkdownUrl(input, 'link', location)
  assert.deepEqual(link('next.md?x=1&redrop-version=99&redrop-version=88#intro'), { ok: true, kind: 'local', path: 'docs/next.md', url: '/__redrop/browse/docs/next.md?x=1&redrop-version=7#intro' })
  assert.deepEqual(link('../top.md'), { ok: true, kind: 'local', path: 'top.md', url: '/__redrop/browse/top.md?redrop-version=7' })
  assert.deepEqual(link('/docs/./sub/../x.md'), { ok: true, kind: 'local', path: 'docs/x.md', url: '/__redrop/browse/docs/x.md?redrop-version=7' })
  assert.deepEqual(link('sub/'), { ok: true, kind: 'local', path: 'docs/sub', url: '/__redrop/browse/docs/sub/?redrop-version=7' })
  assert.deepEqual(link('../'), { ok: true, kind: 'local', path: '', url: '/__redrop/browse/?redrop-version=7' })
  assert.deepEqual(link('日本語 é.md'), { ok: true, kind: 'local', path: 'docs/日本語 é.md', url: '/__redrop/browse/docs/%E6%97%A5%E6%9C%AC%E8%AA%9E%20%C3%A9.md?redrop-version=7' })
  assert.deepEqual(link('?choice=source'), { ok: true, kind: 'local', path: 'docs/README.md', url: '/__redrop/browse/docs/README.md?choice=source&redrop-version=7' })
})

await test('heading links map to namespaced IDs and unknown headings are rejected', () => {
  const headings = createHeadingIds('doc')
  headings.next('Setup')
  const link = (input: string) => resolveMarkdownUrl(input, 'link', location, headings)
  assert.deepEqual(link('#setup'), { ok: true, kind: 'fragment', url: '#rd-md-doc-setup', path: 'docs/README.md' })
  assert.deepEqual(link('README.md#setup'), { ok: true, kind: 'fragment', url: '#rd-md-doc-setup', path: 'docs/README.md' })
  assert.deepEqual(link('#nowhere'), { ok: false, reason: 'unknown-heading' })
  assert.equal(link('other.md#nowhere').ok, true)
  assert.deepEqual(link('#%E0'), { ok: false, reason: 'bad-encoding' })
})

await test('images must be files of this snapshot and use a versioned file URL', () => {
  const image = (input: string) => resolveMarkdownUrl(input, 'image', location)
  assert.deepEqual(image('local.png?redrop-version=99#ignored'), { ok: true, kind: 'local', path: 'docs/local.png', url: '/docs/local.png?redrop-version=7' })
  assert.deepEqual(image('../images/diagram.png'), { ok: true, kind: 'local', path: 'images/diagram.png', url: '/images/diagram.png?redrop-version=7' })
  assert.deepEqual(image('a%20b.png'), { ok: true, kind: 'local', path: 'docs/a b.png', url: '/docs/a%20b.png?redrop-version=7' })
  for (const input of ['missing.png', 'LOCAL.png', '.', '../', '/', 'local.png/', '../../images/diagram.png']) {
    assert(!image(input).ok, input)
  }
  assert.equal(rejected('missing.png', 'image'), 'missing-image')
})

await test('resolution never fetches: it only reads the supplied file list', () => {
  const original = globalThis.fetch
  globalThis.fetch = () => { throw new Error('network use is forbidden') }
  try {
    resolveMarkdownUrl('local.png', 'image', location)
    resolveMarkdownUrl('https://tracker.example/x.png', 'image', location)
  } finally {
    globalThis.fetch = original
  }
})

await test('an invalid location is refused before any input is read', () => {
  const bad: readonly MarkdownLocation[] = [
    { ...location, path: '' }, { ...location, path: '../x.md' }, { ...location, path: 'a/./x.md' }, { ...location, path: 'a//x.md' },
    { ...location, path: '/x.md' }, { ...location, path: '__redrop/x.md' }, { ...location, path: 'a\\x.md' }, { ...location, path: 'a\nb.md' },
    { ...location, version: 0 }, { ...location, version: -1 }, { ...location, version: 1.5 }, { ...location, version: Number.NaN },
  ]
  for (const candidate of bad) {
    assert.equal(isValidLocation(candidate), false, candidate.path)
    assert.deepEqual(resolveMarkdownUrl('x.md', 'link', candidate), { ok: false, reason: 'invalid-context' })
  }
  assert(isValidLocation(location))
  // File names may contain characters that are special inside a URL: they are encoded on output.
  const awkward: MarkdownLocation = { path: 'dir/100% #1?.md', version: 2, files: new Set() }
  assert(isValidLocation(awkward))
  assert.deepEqual(resolveMarkdownUrl('x.md', 'link', awkward), { ok: true, kind: 'local', path: 'dir/x.md', url: '/__redrop/browse/dir/x.md?redrop-version=2' })
})
