import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { Schema } from 'effect'
import { Invite } from '../schemas'
import { inviteWire, renderInvites } from '../test-support'
import { Component as InvitesPage } from './invites-page'

await test('invite list renders delivery states and failure reasons as text', (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-11-27T12:00:00Z'))
  for (const email_status of ['queued', 'sending', 'sent', 'failed']) {
    const invite = Schema.decodeUnknownSync(Invite)(inviteWire({ email: 'recipient@example.com', email_status, email_error: '<img src=x onerror=alert(1)>', email_at: '2026-11-20T10:01:00Z' }))
    const html = renderInvites(createElement(InvitesPage), true, [invite])
    assert.match(html, /Email status/)
    assert.match(html, /recipient@example.com/)
    assert(html.includes(`>${email_status}</span>`))
    if (email_status === 'failed') assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
    else assert.doesNotMatch(html, /onerror/)
    assert.doesNotMatch(html, /<img/)
  }
})

await test('Send again is limited to unused, unexpired emailed invites while mail is enabled', (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-11-27T12:00:00Z'))
  const active = Schema.decodeUnknownSync(Invite)(inviteWire({ email: 'recipient@example.com', email_status: 'sent' }))
  const page = createElement(InvitesPage)
  assert.match(renderInvites(page, true, [active]), />Send again</)
  assert.doesNotMatch(renderInvites(page, false, [active]), />Send again</)
  for (const over of [{ email: undefined }, { email: '' }, { used_at: new Date('2026-11-26T12:00:00Z') }, { expires_at: new Date('2026-11-26T12:00:00Z') }]) {
    assert.doesNotMatch(renderInvites(page, true, [{ ...active, ...over }]), />Send again</)
  }
  assert.match(renderInvites(page, true, [active], true), /disabled=""[^>]*>Send again</)
  assert.match(renderInvites(page, true, [Schema.decodeUnknownSync(Invite)(inviteWire())]), /No email/)
})
