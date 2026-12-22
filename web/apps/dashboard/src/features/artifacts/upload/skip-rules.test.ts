import assert from 'node:assert/strict'
import { test } from 'node:test'
import { skipEntry, skipPath } from './skip-rules'

await test('skip rules match the CLI: editor/VCS files counted, secrets warned, examples kept', () => {
  for (const name of ['.DS_Store', 'Thumbs.db', '.git', 'page.html~', '.#lock', '#auto#', '.page.swp', '.page.swa', '.page.swx', 'x___jb_tmp___', '.goutputstream-1']) {
    assert.deepEqual(skipEntry(name, false), { skip: true, counted: true, secret: false }, name)
  }
  for (const name of ['#', '##', '4913', 'x.swp', '.logo.svg', '.schema.sql', '.key.sig', '.env.example', 'id_rsa.pub', 'notes.md']) {
    assert.equal(skipEntry(name, false).skip, false, name)
  }
  for (const name of ['.env', '.env.local', 'ID_RSA', 'server.key', 'cert.p12', '.npmrc', '.docker/config.json', '.kube/config']) {
    assert.deepEqual(skipEntry(name, false), { skip: true, counted: true, secret: true }, name)
  }
  assert.equal(skipEntry('docker/config.json', false).skip, false)
  assert.deepEqual(skipPath('node_modules/x/index.js'), { skip: true, counted: false, secret: false, at: 'node_modules' })
  assert.deepEqual(skipPath('a/.ssh/id'), { skip: true, counted: false, secret: true, at: 'a/.ssh' })
  assert.equal(skipPath('a/NODE_MODULES/b.js').skip, false, 'directory names match exactly')
})
