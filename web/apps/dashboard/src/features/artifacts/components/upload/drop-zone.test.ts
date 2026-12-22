import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DropZone } from './drop-zone'

await test('drop zone: a labelled group with picker buttons; disabled with its reason for encrypted artifacts; errors described', () => {
  const html = renderToStaticMarkup(createElement(DropZone, { title: 'Drop here', hint: 'Any file', active: false, error: 'Nothing to publish', onFiles: () => undefined }))
  const labelled = /role="group" aria-labelledby="([^"]+)" aria-describedby="([^" ]+) ([^"]+)"/.exec(html)
  assert(labelled, html)
  assert(html.includes(`id="${labelled[1]}"`) && html.includes(`id="${labelled[2]}"`) && html.includes(`id="${labelled[3]}"`))
  assert.match(html, /<button[^>]*type="button"[^>]*>.*Choose files<\/button>/)
  assert.match(html, /Nothing to publish/)
  assert(!/disabled=""/.test(html))
  const off = renderToStaticMarkup(createElement(DropZone, { title: 'Drop here', hint: 'Any file', active: false, disabled: true, disabledReason: 'Use redrop update', onFiles: () => undefined }))
  assert.match(off, /Use redrop update/)
  assert(!off.includes('Any file'))
  assert.match(off, /<button[^>]*disabled=""/)
})
