import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keepFragmentOnSubmit } from './fragment.ts'
import { testPage } from '@redrop/render-workers/test-dom'

const GATE = `<form method="post" action="/__redrop/open" data-keep-fragment><input type="hidden" name="next" value="/"><button>Open</button></form>
<form method="post" action="/other"><button>Other</button></form>`

// submit fires the form's submit event as a submission would, without
// navigating the test page.
function submit(form: HTMLFormElement): void {
  form.addEventListener('submit', event => event.preventDefault())
  form.dispatchEvent(new form.ownerDocument.defaultView!.Event('submit', { cancelable: true }))
}

await test('Open carries the page fragment on the form action', () => {
  const page = testPage(GATE)
  try {
    keepFragmentOnSubmit(page.doc, { hash: '#k=key-text' })
    const [open, other] = [...page.doc.forms]
    submit(open!)
    assert.equal(open!.getAttribute('action'), '/__redrop/open#k=key-text')
    submit(other!)
    assert.equal(other!.getAttribute('action'), '/other', 'only marked forms change')
  } finally { page.restore() }
})

await test('a repeated submit does not stack fragments, and no fragment leaves the action alone', () => {
  const page = testPage(GATE)
  try {
    const location = { hash: '#part' }
    keepFragmentOnSubmit(page.doc, location)
    const open = page.doc.forms[0]!
    submit(open)
    submit(open)
    assert.equal(open.getAttribute('action'), '/__redrop/open#part', 'the fragment is added once')
    location.hash = ''
    submit(open)
    assert.equal(open.getAttribute('action'), '/__redrop/open', 'a cleared fragment leaves the server action')
  } finally { page.restore() }
})
