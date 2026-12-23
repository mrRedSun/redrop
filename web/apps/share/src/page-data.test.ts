import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeFeedback, decodeLive, decodeMedia, decodePanel, decodePlainFrame, decodeTime, decodeVersion } from './page-data.ts'
import { testPage } from '@redrop/render-workers/test-dom'

const FORM = `<form id="rd-fb" data-version="2" data-current="3" hidden>
<div id="rd-fb-quote" hidden><q id="rd-fb-quote-text"></q><button type="button" id="rd-fb-unquote">x</button></div>
<textarea id="rd-fb-body"></textarea><input id="rd-fb-name"><button id="rd-fb-send">Send</button><p id="rd-fb-status"></p></form>`

await test('versions decode only as Go renders them', () => {
  for (const ok of ['1', '42', '9007199254740991']) assert.equal(decodeVersion(ok), Number(ok))
  for (const bad of [null, '', '0', '01', '-1', '+1', '1.0', '1e3', ' 1', '1 ', '0x10', '9007199254740993', '12345678901234567']) {
    assert.equal(decodeVersion(bad), null, String(bad))
  }
})

await test('times decode only as RFC 3339 UTC', () => {
  assert.equal(decodeTime('2026-12-01T12:00:00Z')?.toISOString(), '2026-12-01T12:00:00.000Z')
  assert.equal(decodeTime('2026-12-01T12:00:00.123456789Z')?.getUTCMilliseconds(), 123)
  for (const bad of [null, '', 'yesterday', '2026-12-01', '2026-12-01T12:00:00+01:00', '2026-13-01T12:00:00Z', '<b>2026-12-01T12:00:00Z']) {
    assert.equal(decodeTime(bad), null, String(bad))
  }
})

await test('the feedback form decodes with its controls and versions, or not at all', () => {
  const page = testPage(FORM)
  try {
    const data = decodeFeedback(page.doc)
    assert.ok(data)
    assert.deepEqual([data.version, data.current], [2, 3])
    page.doc.getElementById('rd-fb')!.setAttribute('data-current', '3x')
    assert.equal(decodeFeedback(page.doc), null, 'a bad version')
    page.doc.getElementById('rd-fb')!.setAttribute('data-current', '3')
    // An ID clash with an element of another type is a missing control.
    page.doc.getElementById('rd-fb-body')!.outerHTML = '<div id="rd-fb-body"></div>'
    assert.equal(decodeFeedback(page.doc), null)
  } finally { page.restore() }
  const empty = testPage('<p>no form</p>')
  try { assert.equal(decodeFeedback(empty.doc), null) } finally { empty.restore() }
})

await test('the live row, panel and frame decode; encrypted frames are not the plaintext entry\'s', () => {
  const page = testPage(`<button popovertarget="rd-info">i</button><details class="rd-info-toggle"><summary>i</summary></details><div id="rd-info" popover></div>
<ul><li id="rd-live" data-version="4" hidden></li></ul><iframe id="rd-frame" src="/a.html"></iframe>`)
  try {
    assert.equal(decodeLive(page.doc)?.version, 4)
    assert.ok(decodePanel(page.doc))
    page.doc.querySelector('details')!.remove()
    assert.equal(decodePanel(page.doc), null, 'the panel needs its details fallback')
    assert.equal(decodePlainFrame(page.doc)?.getAttribute('src'), '/a.html')
    page.doc.getElementById('rd-live')!.setAttribute('data-version', 'NaN')
    assert.equal(decodeLive(page.doc), null)
    page.doc.getElementById('rd-frame')!.setAttribute('data-e2e', '')
    assert.equal(decodePlainFrame(page.doc), null)
  } finally { page.restore() }
})

await test('a media preview decodes only when its element matches its declared kind', () => {
  const html = (kind: string, tag: string) => `<main data-file-viewer><span id="rd-media-info"></span><div data-media="${kind}"><${tag} src="/x"></${tag}></div></main>`
  for (const [kind, tag, ok] of [['video', 'video', true], ['audio', 'audio', true], ['image', 'img', true], ['video', 'audio', false], ['image', 'video', false], ['pdf', 'iframe', false]] as const) {
    const page = testPage(html(kind, tag))
    try { assert.equal(decodeMedia(page.doc)?.kind ?? null, ok ? kind : null, `${kind}/${tag}`) } finally { page.restore() }
  }
})
