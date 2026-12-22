// Test support for admin unit tests: wire fixtures and rendering under the app's providers.
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { RegistryContext } from '@effect/atom-react'
import { Schema } from 'effect'
import { AsyncResult, AtomRegistry } from 'effect/reactivity'
import { TooltipProvider } from '@redrop/ui/ui/tooltip'
import * as authAtoms from '@/features/auth/atoms'
import { AuthConfig } from '@/features/auth/schemas'
import * as adminAtoms from './atoms'
import type { Invite } from './schemas'

export const inviteWire = (over: Record<string, unknown> = {}) => ({
  id: 'i1', note: 'Welcome', role: 'user', quota_bytes: 0,
  created_at: '2026-11-20T10:00:00Z', expires_at: '2026-12-20T10:00:00Z', used_at: null, ...over,
})
export const authConfigWire = { version: 'fixture', setup_required: false, password_login: true, providers: null, admin_requires_sso: false, mail: true, public_url: 'https://app.example', content_url: 'https://usercontent.example' }

export const reportWire = (over: Record<string, unknown> = {}) => ({
  id: 'r1', source: 'visitor', category: 'phishing', details: '<img src=x onerror=alert(1)>', contact: 'sam', reported_url: 'https://amber-otter-quilt-river.usercontent.example/',
  version: 0, status: 'open', created_at: '2026-11-18T10:00:00Z', closed_at: null, closed_by: '', artifact_id: 'a1', artifact: null,
  owner_username: 'bob', owner_suspended: false, history: [{ at: '2026-11-18T10:05:00Z', actor: 'admin', action: 'report.dismissed', detail: '' }], ...over,
})

/** Renders `node` with the auth config and invite list atoms set. */
export function renderInvites(node: ReactNode, mail: boolean, invites: ReadonlyArray<Invite> = [], waiting = false) {
  const registry = AtomRegistry.make({ initialValues: [
    [authAtoms.config, AsyncResult.success(Schema.decodeUnknownSync(AuthConfig)({ ...authConfigWire, mail }))],
    [adminAtoms.invites, AsyncResult.success(invites, { waiting })],
  ] })
  // The app mounts everything under a TooltipProvider (src/app/providers);
  // CopyField's copy button needs it.
  const under = createElement(TooltipProvider, null, node)
  try { return renderToStaticMarkup(createElement(RegistryContext.Provider, { value: registry }, under)) }
  finally { registry.dispose() }
}
