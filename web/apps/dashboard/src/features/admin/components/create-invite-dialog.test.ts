import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { Schema } from 'effect'
import { CreatedInvite } from '../schemas'
import { inviteWire, renderInvites } from '../test-support'
import { CreatedInviteResult, InviteForm } from './create-invite-dialog'

await test('created invite: an emailed one says the link is in the email and Send again replaces it; a link-only one shows its link', () => {
  const emailed = Schema.decodeUnknownSync(CreatedInvite)(inviteWire({ email: 'recipient@example.com', email_status: 'queued' }))
  const html = renderInvites(createElement(CreatedInviteResult, { created: emailed }), true)
  assert.match(html, /Emailed to recipient@example.com/)
  assert.match(html, /sending again replaces it/)
  assert.doesNotMatch(html, /Copy it now|\/invite\//)
  const linkOnly = Schema.decodeUnknownSync(CreatedInvite)({ ...inviteWire(), url: 'https://app.example/invite/test-only' })
  const shown = renderInvites(createElement(CreatedInviteResult, { created: linkOnly }), true)
  assert.match(shown, /https:\/\/app\.example\/invite\/test-only/)
  assert.doesNotMatch(shown, /Emailed to/)
})

await test('invite form shows email only when mail is enabled and explains who sees the note', () => {
  const form = createElement(InviteForm, { onCreated: () => {} })
  const enabled = renderInvites(form, true)
  assert.match(enabled, /name="email"/)
  assert.match(enabled, /type="email"/)
  assert.match(enabled, /Email \(optional\)/)
  assert.match(enabled, /Included in the email if you enter a recipient/)
  const disabled = renderInvites(form, false)
  assert.doesNotMatch(disabled, /name="email"/)
  assert.match(disabled, /Only admins see it/)
})
