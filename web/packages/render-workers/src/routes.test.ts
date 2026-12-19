import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isAssetScriptURL, isBrowseURL, isSourceURL, isTreeURL, withVersion } from './routes.ts'

await test('route checks accept exactly the URLs the server builds', () => {
  assert.equal(isAssetScriptURL('/__redrop/assets/highlight-worker-Ab12_cd3.js'), true)
  for (const url of ['/__redrop/assets/x.js', '/__redrop/assets/../e2e-sw.js', '/elsewhere/a-Ab12_cd34.js']) assert.equal(isAssetScriptURL(url), false, url)
  assert.equal(isBrowseURL('/__redrop/browse/src/'), true)
  assert.equal(isBrowseURL('/__redrop/source/a'), false)
  assert.equal(isTreeURL(''), true)
  assert.equal(isTreeURL('/__redrop/browse/src/?redrop-format=tree'), true)
  assert.equal(isTreeURL('/__redrop/browse/src/'), false)
  assert.equal(isSourceURL('/__redrop/source/src/a.go?redrop-version=3'), true)
  for (const url of ['/__redrop/source/a.go', '/__redrop/source/a.go?redrop-version=0', '/__redrop/source/a\\b?redrop-version=1', '/__redrop/source/a b?redrop-version=1']) {
    assert.equal(isSourceURL(url), false, url)
  }
})

await test('withVersion sets redrop-version and keeps the rest of the query', () => {
  assert.equal(withVersion('/__redrop/browse/a.go', 3), '/__redrop/browse/a.go?redrop-version=3')
  assert.equal(withVersion('/a?x=1&redrop-version=9', 3), '/a?x=1&redrop-version=3')
})
