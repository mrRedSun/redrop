import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Redacted, Schema } from 'effect'
import { harness, response } from '@/api/test-support'
import * as reportEndpoints from '@/features/reports/endpoints'
import { inviteWire, reportWire } from './test-support'
import * as adminEndpoints from './endpoints'
import { CreateInviteForm, createInviteDefaults, toCreateInviteRequest } from './schemas'

await test('invite endpoints encode email on creation and decode the resend Invite response', async () => {
  const wire = inviteWire({ email: 'recipient@example.com', email_status: 'queued' })
  // An emailed invite comes back without a URL: the link is only in the email.
  const h = harness(() => response(wire))
  const req = toCreateInviteRequest(Schema.decodeUnknownSync(CreateInviteForm)({ ...createInviteDefaults, email: 'recipient@example.com' }))
  const created = await h.run(adminEndpoints.createInvite(req))
  assert.equal(created.url, undefined)
  assert.equal(created.email, 'recipient@example.com')
  const linkOnly = await harness(() => response({ ...inviteWire(), url: 'https://app.example/invite/test-only' })).run(adminEndpoints.createInvite({ note: '' }))
  assert.equal(linkOnly.url && Redacted.value(linkOnly.url), 'https://app.example/invite/test-only')
  const resent = await h.run(adminEndpoints.resendInvite('i/1'))
  assert.equal(resent.email_status, 'queued')
  assert(resent.expires_at instanceof Date)
  assert(!('url' in resent), 'resending does not expose the one-time secret')
  assert.deepEqual(h.requests, [
    // Bodies encode in the OpenAPI document's field order.
    { method: 'POST', path: '/api/v1/admin/invites', csrf: '1', body: '{"email":"recipient@example.com","note":"","role":"user","ttl":"7d"}' },
    { method: 'POST', path: '/api/v1/admin/invites/i%2F1/resend', csrf: '1', body: undefined },
  ])
})

await test('report endpoints: page and source queries, bodies and the CSRF header', async () => {
  const h = harness((path) => (path.startsWith('/api/v1/admin/reports') && !path.endsWith('/reports') ? response(reportWire()) : path.endsWith('/admin/reports') ? response({ items: null, total: 501, page: 11, page_size: 50 }) : response({ ok: true }, 202)))
  await h.run(reportEndpoints.submit({ url: 'https://x.example/', category: 'spam' }))
  assert.deepEqual(await h.run(adminEndpoints.reports('all', 'visitor', 11)), { items: [], total: 501, page: 11, page_size: 50 })
  await h.run(adminEndpoints.setReportStatus('r/1', { status: 'resolved' }))
  await h.run(adminEndpoints.revokeReported('r1'))
  await h.run(adminEndpoints.suspendReportedOwner('r1'))
  assert.deepEqual(h.requests, [
    { method: 'POST', path: '/api/v1/reports', csrf: '1', body: '{"category":"spam","url":"https://x.example/"}' },
    { method: 'GET', path: '/api/v1/admin/reports?status=all&source=visitor&page=11', csrf: '1', body: undefined },
    { method: 'PATCH', path: '/api/v1/admin/reports/r%2F1', csrf: '1', body: '{"status":"resolved"}' },
    { method: 'POST', path: '/api/v1/admin/reports/r1/revoke', csrf: '1', body: undefined },
    { method: 'POST', path: '/api/v1/admin/reports/r1/suspend', csrf: '1', body: undefined },
  ])
})
