import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Option, Schema } from 'effect'
import { statusLabel } from '@/features/artifacts/schemas'
import { inviteWire, reportWire } from './test-support'
import { AdminArtifact, CreateInviteForm, Invite, Report, ReportList, Stats, createInviteDefaults, reportFilterFromSearch, reportSearch, reportedLink, toCreateInviteRequest, toUpdateUserRequest } from './schemas'

await test('admin statistics retain received staging and reserved bytes separately', () => {
  const value = { users: 1, artifacts: 2, active_artifacts: 1, logical_bytes: 100, stored_bytes: 80, staged_bytes: 20, reserved_bytes: 50, max_total_bytes: 1000, max_version_bytes: 500 }
  assert.deepEqual(Schema.decodeUnknownSync(Stats)(value), value)
  assert(Option.isNone(Schema.decodeUnknownOption(Stats)({ ...value, staged_bytes: '20' })))
  assert(Option.isNone(Schema.decodeUnknownOption(Stats)({ ...value, reserved_bytes: undefined })))
})

await test('invite and user forms omit an empty quota and convert GB to bytes', () => {
  const invite = Schema.decodeUnknownSync(CreateInviteForm)({ ...createInviteDefaults, note: 'test' })
  assert(!('quota_bytes' in toCreateInviteRequest(invite)))
  assert.equal(toUpdateUserRequest({ displayName: 'name', role: 'user', quotaGB: 1.5, disabled: false }).quota_bytes, 1_500_000_000)
})

await test('invite email form accepts empty or one bare address and omits empty email', () => {
  for (const email of ['', '   ']) {
    const values = Schema.decodeUnknownSync(CreateInviteForm)({ ...createInviteDefaults, email })
    assert.deepEqual(toCreateInviteRequest(values), { note: '', role: 'user', ttl: '7d' })
  }
  for (const email of ['recipient@example.com', 'first.last+invites@sub.example.com', 'recipient@localhost']) {
    const values = Schema.decodeUnknownSync(CreateInviteForm)({ ...createInviteDefaults, note: ' Welcome ', email: ` ${email} ` })
    assert.deepEqual(toCreateInviteRequest(values), { note: 'Welcome', role: 'user', ttl: '7d', email })
  }
  for (const email of ['not-an-email', '@example.com', 'recipient@', 'a@@example.com', 'a b@example.com', 'Name <a@example.com>', 'a@example.com,b@example.com', 'a@example.com\r\nBcc: b@example.com', '.a@example.com', 'a..b@example.com', 'a@example..com', 'a@-example.com', 'a'.repeat(243) + '@example.com']) {
    assert(Option.isNone(Schema.decodeUnknownOption(CreateInviteForm)({ ...createInviteDefaults, email })), email)
  }
  assert(Option.isSome(Schema.decodeUnknownOption(CreateInviteForm)({ ...createInviteDefaults, email: 'a'.repeat(242) + '@example.com' })))
})

await test('invite delivery metadata is optional', () => {
  const plain = Schema.decodeUnknownSync(Invite)(inviteWire())
  assert.equal(plain.email, undefined)
  assert.equal(plain.email_status, undefined)
  for (const email_status of ['queued', 'sending', 'sent', 'failed']) {
    const invite = Schema.decodeUnknownSync(Invite)(inviteWire({ email: 'recipient@example.com', email_status, email_error: 'Delivery rejected', email_at: '2026-11-20T10:01:00Z' }))
    assert.equal(invite.email_status, email_status)
    assert.equal(invite.email_error, 'Delivery rejected')
    assert.equal(invite.email_at?.toISOString(), '2026-11-20T10:01:00.000Z')
  }
  assert.equal(Schema.decodeUnknownSync(Invite)(inviteWire({ email_at: null })).email_at, null)
  for (const over of [{ email_status: 'unknown' }, { email_at: 'not a date' }, { email_error: 42 }, { email: 42 }]) {
    assert(Option.isNone(Schema.decodeUnknownOption(Invite)(inviteWire(over))))
  }
})

await test('an administrator\'s revocation is named and required on the wire', () => {
  assert.equal(statusLabel({ status: 'revoked', revoked_by_admin: true }), 'revoked by an administrator')
  assert.equal(statusLabel({ status: 'revoked', revoked_by_admin: false }), 'revoked')
  assert.equal(statusLabel({ status: 'active', revoked_by_admin: false }), 'active')
  const timestamp = '2026-11-13T12:00:00Z'
  const meta = { id: 'test', title: 'Report', kind: 'html', status: 'revoked', owner_username: 'fixture', has_password: false, max_views: 0, views: 0, size: 1, total_size: 1, versions: 1, created_at: timestamp, expires_at: null, last_viewed_at: null, e2e: false, online: false }
  assert(Schema.decodeUnknownSync(AdminArtifact)({ ...meta, revoked_by_admin: true }).revoked_by_admin)
  assert(Option.isNone(Schema.decodeUnknownOption(AdminArtifact)(meta)), 'the field is required on the wire')
})

await test('metadata decoding strips links', () => {
  const timestamp = '2026-11-13T12:00:00Z'
  const decoded = Schema.decodeUnknownSync(AdminArtifact)({ id: 'test', title: 'Report', kind: 'html', status: 'active', owner_username: 'fixture', has_password: false, max_views: 0, views: 0, size: 1, total_size: 1, versions: 1, created_at: timestamp, expires_at: null, last_viewed_at: null, revoked_by_admin: false, e2e: true, online: false, url: 'must-be-stripped' })
  assert(!('url' in decoded))
  assert(decoded.e2e, 'admins see that an artifact is end-to-end encrypted')
  // The API omits an empty owner name (omitempty); the row still decodes.
  const ownerless = { id: 'test', title: 'Report', kind: 'html', status: 'active', has_password: false, max_views: 0, views: 0, size: 1, total_size: 1, versions: 1, created_at: timestamp, expires_at: null, last_viewed_at: null, revoked_by_admin: false, e2e: false, online: false }
  assert.equal(Schema.decodeUnknownSync(AdminArtifact)(ownerless).owner_username, '')
})

await test('admin reports decode; the artifact stays metadata only; only http(s) links are links', () => {
  const artifact = { id: 'a1', title: 't', kind: 'html', status: 'revoked', owner_username: 'bob', has_password: false, max_views: 0, views: 0, size: 1, total_size: 1,
    versions: 1, e2e: false, created_at: '2026-11-18T10:00:00Z', expires_at: null, last_viewed_at: null, revoked_by_admin: true, online: false, url: 'https://secret.example/' }
  const r = Schema.decodeUnknownSync(Report)(reportWire({ artifact }))
  assert.equal(r.details, '<img src=x onerror=alert(1)>')
  assert(r.artifact && !('url' in r.artifact))
  assert.equal(r.history?.[0].at.toISOString(), '2026-11-18T10:05:00.000Z')
  assert.equal(Schema.decodeUnknownSync(Report)(reportWire({ history: null })).history, null)
  assert(Option.isNone(Schema.decodeUnknownOption(Report)(reportWire({ status: 'pending' }))))
  assert.equal(reportedLink(r), 'https://amber-otter-quilt-river.usercontent.example/')
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', '//evil.example/', '']) assert.equal(reportedLink({ reported_url: bad }), undefined)
})

await test('report queue filters validate URL state and reset paging on a filter change', () => {
  assert.deepEqual(reportFilterFromSearch(new URLSearchParams('status=dismissed&source=system&page=12')), { status: 'dismissed', source: 'system', page: 12 })
  assert.deepEqual(reportFilterFromSearch(new URLSearchParams('status=bogus&source=bogus&page=0')), { status: 'open', source: 'all', page: 1 })
  assert.deepEqual(reportFilterFromSearch(new URLSearchParams('')), { status: 'open', source: 'all', page: 1 })
  for (const page of ['-1', '1.5', 'Infinity', 'NaN', '2x', '9007199254740992']) {
    assert.equal(reportFilterFromSearch(new URLSearchParams({ page })).page, 1)
  }
  const current = new URLSearchParams('status=resolved&source=visitor&page=8&keep=yes')
  assert.equal(reportSearch(current, { status: 'dismissed' }).toString(), 'status=dismissed&source=visitor&keep=yes')
  assert.equal(reportSearch(current, { source: 'system' }).toString(), 'status=resolved&source=system&keep=yes')
  assert.equal(reportSearch(current, { page: 9 }).toString(), 'status=resolved&source=visitor&page=9&keep=yes')
  assert.equal(reportSearch(current, { status: 'open', source: 'all' }).toString(), 'keep=yes')
  assert.equal(current.get('page'), '8')
})

await test('report queue pages require a total and preserve the paging metadata', () => {
  const page = Schema.decodeUnknownSync(ReportList)({ items: [reportWire()], total: 501, page: 11, page_size: 50 })
  assert.equal(page.items?.length, 1)
  assert.equal(page.total, 501)
  assert.equal(page.page, 11)
  assert.equal(page.page_size, 50)
  for (const invalid of [
    { items: [] },
    { items: [], total: -1, page: 1, page_size: 50 },
    { items: [], total: 0, page: 0, page_size: 50 },
    { items: [], total: 0, page: 1, page_size: 0 },
    { items: [], total: 0.5, page: 1, page_size: 50 },
  ]) assert(Option.isNone(Schema.decodeUnknownOption(ReportList)(invalid)))
})
