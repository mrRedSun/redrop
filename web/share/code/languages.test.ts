import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LANGUAGES, LANGUAGE_IDS, isLanguageId, languageForFence, languageForFilename } from './languages'

await test('the allowlist is exactly the planned languages', () => {
  assert.deepEqual([...LANGUAGE_IDS].sort(), ['bash', 'css', 'diff', 'go', 'javascript', 'json', 'markdown', 'plaintext', 'python', 'typescript', 'xml', 'yaml'])
})

await test('no extension, file name or fence label maps to two languages', () => {
  const seen = new Map<string, string>()
  for (const language of LANGUAGES) {
    const keys = [
      ...language.extensions.map(extension => `ext:${extension}`),
      ...language.filenames.map(filename => `file:${filename}`),
      ...[language.id, ...language.aliases].map(alias => `fence:${alias}`),
    ]
    for (const key of keys) {
      assert.equal(seen.get(key), undefined, `${key} listed for ${seen.get(key)} and ${language.id}`)
      seen.set(key, language.id)
    }
  }
})

await test('every listed extension, file name and alias maps back, ignoring case and directories', () => {
  for (const language of LANGUAGES) {
    for (const extension of language.extensions) {
      assert.equal(languageForFilename(`dir/File.${extension.toUpperCase()}`), language.id, extension)
    }
    for (const filename of language.filenames) assert.equal(languageForFilename(`dir/${filename.toUpperCase()}`), language.id, filename)
    for (const label of [language.id, ...language.aliases]) assert.equal(languageForFence(label.toUpperCase()), language.id, label)
  }
})

await test('only the last extension counts and unknown names are plain text', () => {
  assert.equal(languageForFilename('src/app.test.ts'), 'typescript')
  assert.equal(languageForFilename('archive.tar.gz'), 'plaintext')
  for (const path of ['README', 'Makefile', '.gitignore', 'dir/', '', 'noextension.', '.go', 'a.go/', 'x.ruby']) {
    // `.go` is the file name of a dotfile, and a trailing slash names a directory: neither is Go.
    assert.equal(languageForFilename(path), path === '.go' ? 'go' : 'plaintext', path)
  }
})

await test('fence labels are exact aliases, never URLs, directives or inherited names', () => {
  for (const label of ['', 'https://elsewhere.example/go', 'go onclick=x', ' go', 'go ', '__proto__', 'constructor', 'toString', 'hasOwnProperty', 'ruby', '<script>', 'js\u0000']) {
    assert.equal(languageForFence(label), 'plaintext', JSON.stringify(label))
  }
  for (const name of ['__proto__', 'constructor', 'toString']) assert.equal(languageForFilename(`dir/${name}`), 'plaintext')
  assert.equal(languageForFilename('dir/x.__proto__'), 'plaintext')
})

await test('isLanguageId accepts only listed ids', () => {
  for (const id of LANGUAGE_IDS) assert(isLanguageId(id))
  for (const value of ['html', 'Go', '', 'constructor', undefined, null, 1, {}, ['go']]) assert(!isLanguageId(value))
})
