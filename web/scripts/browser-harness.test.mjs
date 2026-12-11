import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { watchCSP } from './browser-harness.mjs'

// A console message as Playwright reports it: its text and where it came from.
const message = (text, url) => ({ text: () => text, location: () => ({ url, lineNumber: 1, columnNumber: 1 }) })
const blocked = what => `Content-Security-Policy: The page's settings blocked the loading of a resource (img-src) at ${what}`

test('watchCSP keeps the page\'s own CSP reports and skips the browser\'s', () => {
  const page = new EventEmitter()
  const violations = watchCSP(page)
  page.emit('console', message(blocked('http://127.0.0.1:1/x.png'), 'http://127.0.0.1:1/page'))
  page.emit('console', message(blocked('http://127.0.0.1:1/w.png'), ''))
  page.emit('console', message('unrelated log line', 'http://127.0.0.1:1/page'))
  // Firefox's own favicon request for a page that links no icon.
  page.emit('console', message(blocked('http://127.0.0.1:1/favicon.ico'), 'resource:///modules/FaviconLoader.sys.mjs'))
  page.emit('console', message(blocked('http://127.0.0.1:1/y.png'), 'chrome://global/content/x.js'))
  assert.deepEqual(violations, [blocked('http://127.0.0.1:1/x.png'), blocked('http://127.0.0.1:1/w.png')])
})

test('watchCSP keeps at most limit reports', () => {
  const page = new EventEmitter()
  const violations = watchCSP(page, 2)
  for (let i = 0; i < 5; i++) page.emit('console', message(blocked(`http://127.0.0.1:1/${i}.png`), 'http://127.0.0.1:1/page'))
  assert.equal(violations.length, 2)
})
