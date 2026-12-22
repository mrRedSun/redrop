import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Option, Schema } from 'effect'
import { Artifact, ArtifactSettingsForm, Comment, CommentList, PublishForm, VersionForm, filterFromSearch, groupByVersion, publishDefaults, quotaProblem, settingsDefaults, shareLink, toCreateArtifactRequest, toPublishRequest, toUpdateRequest, tunnelState, versionDefaults } from './schemas'
import { commentWire } from './test-support'

await test('settings form validates numbers and keeps password/TTL omitted', () => {
  const input = { title: '  Report  ', ttl: 'keep', passwordAction: 'keep', password: '', maxViews: '12', resetViews: false, spa: true, infoButton: true, oldVersions: false, feedback: false, browseFiles: false }
  const values = Schema.decodeUnknownSync(ArtifactSettingsForm)(input)
  assert.deepEqual(toUpdateRequest(values, 'bundle'), { title: 'Report', max_views: 12, spa: true, info_button: true, viewer_old_versions: false, feedback: false, browse_files: false })
  assert(!('spa' in toUpdateRequest(values, 'file')))
  for (const maxViews of ['-1', '1.5', '1000001', 'not a number']) assert(Option.isNone(Schema.decodeUnknownOption(ArtifactSettingsForm)({ ...input, maxViews })))
})

await test('viewer settings: defaults from the artifact and both are always sent explicitly', () => {
  const artifact = {
    id: 'a1', title: 'Report', kind: 'html', status: 'active', url: 'https://x.usercontent.example/', has_password: false,
    max_views: 0, views: 0, previews: 0, files: 1, size: 10, total_size: 10, version: 1, versions: 1,
    created_at: new Date(), updated_at: new Date(), expires_at: null, last_viewed_at: null, purge_at: null,
    info_button: true, viewer_old_versions: false, feedback: false, browse_files: false, revoked_by_admin: false, e2e: false, online: false,
  } as const
  const defaults = settingsDefaults(artifact, false)
  assert.equal(defaults.infoButton, true)
  assert.equal(defaults.oldVersions, false, 'older versions are off unless the owner enabled them')
  const unchanged = Schema.decodeUnknownSync(ArtifactSettingsForm)(defaults)
  const body = toUpdateRequest(unchanged, 'html')
  assert.equal(body.info_button, true, 'the shown value is saved explicitly')
  assert.equal(body.viewer_old_versions, false)
  const changed = Schema.decodeUnknownSync(ArtifactSettingsForm)({ ...defaults, infoButton: false, oldVersions: true })
  assert.deepEqual([toUpdateRequest(changed, 'file').info_button, toUpdateRequest(changed, 'file').viewer_old_versions], [false, true])
  const decoded = Schema.decodeUnknownSync(Artifact)({ ...artifact, created_at: '2026-11-13T12:00:00Z', updated_at: '2026-11-13T12:00:00Z' })
  assert(decoded.info_button && !decoded.viewer_old_versions)
  assert(Option.isNone(Schema.decodeUnknownOption(Artifact)({ ...artifact, viewer_old_versions: undefined, created_at: '2026-11-13T12:00:00Z', updated_at: '2026-11-13T12:00:00Z' })), 'the field is required on the wire')
})

await test('share links use the key intake for e2e and the content URL for tunnels and other artifacts', () => {
  const link = { url: 'https://x.usercontent.example/', e2e: false, e2e_link: 'https://app.example/e/a1' }
  assert.equal(shareLink(link), link.url)
  assert.equal(shareLink({ ...link, e2e: true }), link.e2e_link)
  assert.equal(shareLink({ url: link.url, e2e: true }), link.url)
})

await test('tunnels: decode as their own kind and never send a view limit or older versions', () => {
  const tunnel = Schema.decodeUnknownSync(Artifact)({
    id: 't1', title: 'localhost:3000', kind: 'tunnel', status: 'active', url: 'https://x.usercontent.example/', has_password: true,
    max_views: 0, views: 0, previews: 0, files: 0, size: 0, total_size: 0, version: 1, versions: 1,
    created_at: '2026-11-13T12:00:00Z', updated_at: '2026-11-13T12:00:00Z', expires_at: null, last_viewed_at: null, purge_at: null,
    info_button: true, viewer_old_versions: false, feedback: false, browse_files: false, revoked_by_admin: false, e2e: false, online: true,
  })
  assert.equal(tunnelState(tunnel), 'online')
  assert.equal(tunnelState({ ...tunnel, online: false }), 'offline')
  const values = Schema.decodeUnknownSync(ArtifactSettingsForm)({ ...settingsDefaults(tunnel, false), resetViews: true, ttl: '1d' })
  const body = toUpdateRequest(values, 'tunnel')
  assert.deepEqual(body, { title: 'localhost:3000', ttl: '1d', info_button: true, feedback: false })
  const wire: Record<string, unknown> = { ...Schema.encodeSync(Artifact)(tunnel) }
  delete wire.online
  assert(Option.isNone(Schema.decodeUnknownOption(Artifact)(wire)), 'online is required on the wire')
})

await test('feedback setting: defaults from the artifact, always sent explicitly, required on the wire', () => {
  const artifact = Schema.decodeUnknownSync(Artifact)({
    id: 'a1', title: 'Report', kind: 'html', status: 'active', url: 'https://x.usercontent.example/', has_password: false,
    max_views: 0, views: 0, previews: 0, files: 1, size: 10, total_size: 10, version: 1, versions: 1,
    created_at: '2026-11-13T12:00:00Z', updated_at: '2026-11-13T12:00:00Z', expires_at: null, last_viewed_at: null, purge_at: null,
    info_button: true, viewer_old_versions: false, feedback: true, browse_files: false, revoked_by_admin: false, e2e: false, online: false,
  })
  const defaults = settingsDefaults(artifact, false)
  assert.equal(defaults.feedback, true)
  assert.equal(toUpdateRequest(Schema.decodeUnknownSync(ArtifactSettingsForm)(defaults), 'html').feedback, true, 'the shown value is saved explicitly')
  assert.equal(toUpdateRequest(Schema.decodeUnknownSync(ArtifactSettingsForm)({ ...defaults, feedback: false }), 'file').feedback, false)
  const wire: Record<string, unknown> = { ...Schema.encodeSync(Artifact)(artifact) }
  delete wire.feedback
  assert(Option.isNone(Schema.decodeUnknownOption(Artifact)(wire)), 'the field is required on the wire')
})

await test('browse files setting: off by default, always sent for stored content, never for tunnels, required on the wire', () => {
  const wireArtifact = {
    id: 'a1', title: 'Site', kind: 'bundle', status: 'active', url: 'https://x.usercontent.example/', has_password: false,
    max_views: 0, views: 0, previews: 0, files: 2, size: 10, total_size: 10, version: 1, versions: 1,
    created_at: '2026-11-13T12:00:00Z', updated_at: '2026-11-13T12:00:00Z', expires_at: null, last_viewed_at: null, purge_at: null,
    info_button: true, viewer_old_versions: false, feedback: false, browse_files: true, revoked_by_admin: false, e2e: false, online: false,
  }
  const artifact = Schema.decodeUnknownSync(Artifact)(wireArtifact)
  const defaults = settingsDefaults(artifact, false)
  assert.equal(defaults.browseFiles, true, 'the form shows the stored value')
  assert.equal(toUpdateRequest(Schema.decodeUnknownSync(ArtifactSettingsForm)(defaults), 'bundle').browse_files, true, 'the shown value is saved explicitly')
  assert.equal(toUpdateRequest(Schema.decodeUnknownSync(ArtifactSettingsForm)({ ...defaults, browseFiles: false }), 'file').browse_files, false)
  assert(!('browse_files' in toUpdateRequest(Schema.decodeUnknownSync(ArtifactSettingsForm)(defaults), 'tunnel')), 'a tunnel has no stored files')
  const missing: Record<string, unknown> = { ...wireArtifact }
  delete missing.browse_files
  assert(Option.isNone(Schema.decodeUnknownOption(Artifact)(missing)), 'the field is required on the wire')
})

await test('comments decode with or without a quote and resolution, keeping text as is', () => {
  const open = Schema.decodeUnknownSync(Comment)(commentWire())
  assert.equal(open.quote, null)
  assert.equal(open.resolved_at, null)
  assert.equal(open.body, '<img src=x onerror=alert(1)>\nline two', 'text is data, not markup')
  const done = Schema.decodeUnknownSync(Comment)(commentWire({ quote: { exact: 'totals', prefix: 'The ', suffix: ' are' }, resolved_at: '2026-11-14T08:00:00Z' }))
  assert.deepEqual(done.quote, { exact: 'totals', prefix: 'The ', suffix: ' are' })
  assert(done.resolved_at instanceof Date)
  assert(Option.isNone(Schema.decodeUnknownOption(Comment)(commentWire({ quote: { exact: 'x' } }))), 'a quote has all three fields')
  assert.equal(Schema.decodeUnknownSync(CommentList)({ items: null }).items, null)
})

await test('comments group by version, newest version first, oldest comment first', () => {
  const c = (id: string, version: number, at: string) => Schema.decodeUnknownSync(Comment)(commentWire({ id, version, created_at: at }))
  const groups = groupByVersion([c('a', 1, '2026-11-13T12:00:00Z'), c('b', 3, '2026-11-13T14:00:00Z'), c('c', 1, '2026-11-13T10:00:00Z'), c('d', 3, '2026-11-13T13:00:00Z')])
  assert.deepEqual(groups.map((g) => [g.version, g.comments.map((x) => x.id)]), [[3, ['d', 'b']], [1, ['c', 'a']]])
  assert.deepEqual(groupByVersion([]), [])
})

await test('filter fallback', () => {
  assert.deepEqual(filterFromSearch(new URLSearchParams('status=bad&q=%20report%20')), { status: 'all', q: 'report' })
})

await test('publish form maps to the fields redrop share sends; defaults are omitted', () => {
  const content = { uploadId: 'u1', sha256: 'ab', kind: 'bundle' as const, filename: 'site', entry: '' }
  const defaults = Schema.decodeUnknownSync(PublishForm)(publishDefaults)
  assert.deepEqual(toCreateArtifactRequest(content, defaults), { upload_id: 'u1', sha256: 'ab', kind: 'bundle', filename: 'site' })
  const set = Schema.decodeUnknownSync(PublishForm)({ title: ' Report ', ttl: '30d', password: 'example-test-only', maxViews: '1', note: ' first ', entry: 'docs/a.html' })
  assert.deepEqual(toCreateArtifactRequest({ ...content, entry: set.entry }, set), {
    upload_id: 'u1', sha256: 'ab', kind: 'bundle', filename: 'site', entry: 'docs/a.html', note: 'first', title: 'Report', ttl: '30d', password: 'example-test-only', max_views: 1,
  })
  assert.deepEqual(toPublishRequest(content, Schema.decodeUnknownSync(VersionForm)(versionDefaults)), { upload_id: 'u1', sha256: 'ab', kind: 'bundle', filename: 'site' })
  assert.throws(() => Schema.decodeUnknownSync(PublishForm)({ ...publishDefaults, maxViews: '-1' }))
  assert.throws(() => Schema.decodeUnknownSync(VersionForm)({ ...versionDefaults, note: 'x'.repeat(501) }))
})

await test('quota: no quota passes; otherwise the bytes must fit what is left', () => {
  assert.equal(quotaProblem(10 ** 12, { quota_bytes: 0, used_bytes: 5 }), undefined)
  assert.equal(quotaProblem(500, { quota_bytes: 1000, used_bytes: 500 }), undefined)
  assert.match(quotaProblem(501, { quota_bytes: 1000, used_bytes: 500 }) ?? '', /only 500 B of your 1.0 kB quota is left/)
  assert.match(quotaProblem(1, { quota_bytes: 1000, used_bytes: 2000 }) ?? '', /only 0 B/)
})
