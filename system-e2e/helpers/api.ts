import { request, type APIRequestContext, type APIResponse } from '@playwright/test'
import { appOrigin } from './env'
import { trackSecret } from './secrets'

export interface Me {
  user: { id: string; username: string; role: 'admin' | 'user'; display_name?: string; quota_bytes: number; disabled: boolean }
  auth_method: 'password' | 'token' | 'oidc'
  token_name?: string
  can_admin: boolean
}

export interface ApiArtifact {
  id: string
  url: string
  title: string
  kind: string
  status: string
  version: number
  versions: number
  views: number
  feedback: boolean
  info_button: boolean
  browse_files: boolean
  e2e: boolean
  has_password: boolean
  max_views: number
  size: number
}

export interface ApiToken {
  id: string
  name: string
  prefix: string
}

export interface ApiInvite {
  id: string
  url?: string
  email?: string
  email_status?: string
  role: string
}

export interface ApiUser {
  id: string
  username: string
  role: string
  disabled?: boolean
  quota_bytes: number
}

export interface ApiReport {
  id: string
  artifact_id: string
  category: string
  status: string
  details: string
  contact: string
}

/**
 * The dashboard's JSON API as a signed-in browser calls it: cookies from a
 * saved session, plus the CSRF header the server demands on writes. Specs use
 * it to set things up and to read back what the UI did; the UI itself is
 * exercised through the browser.
 */
export class Api {
  private constructor(readonly ctx: APIRequestContext) {}

  /** A session from saved storage state (cookies), or none for anonymous calls. */
  static async open(storageState?: string): Promise<Api> {
    const ctx = await request.newContext({
      baseURL: appOrigin,
      storageState,
      extraHTTPHeaders: { 'X-Redrop-Request': '1', Accept: 'application/json' },
    })
    return new Api(ctx)
  }

  /** Signs in with a password and keeps the session cookies. */
  static async login(username: string, password: string): Promise<Api> {
    const api = await Api.open()
    await api.expectOk(await api.ctx.post('/api/v1/auth/login', { data: { username, password } }), 'login')
    return api
  }

  async expectOk(res: APIResponse, what: string): Promise<APIResponse> {
    if (!res.ok()) throw new Error(`${what}: HTTP ${res.status()} ${await res.text()}`)
    return res
  }

  async get<T>(path: string): Promise<T> {
    return (await (await this.expectOk(await this.ctx.get(path), `GET ${path}`)).json()) as T
  }

  /** The `items` of a list endpoint. */
  async list<T>(path: string): Promise<T[]> {
    return (await this.get<{ items: T[] }>(path)).items
  }

  async post<T>(path: string, data?: unknown): Promise<T> {
    const res = await this.expectOk(await this.ctx.post(path, { data }), `POST ${path}`)
    return (res.status() === 204 ? undefined : await res.json()) as T
  }

  async patch<T>(path: string, data: unknown): Promise<T> {
    return (await (await this.expectOk(await this.ctx.patch(path, { data }), `PATCH ${path}`)).json()) as T
  }

  async del(path: string): Promise<void> {
    await this.expectOk(await this.ctx.delete(path), `DELETE ${path}`)
  }

  me(): Promise<Me> {
    return this.get<Me>('/api/v1/me')
  }

  async createToken(name: string): Promise<{ id: string; secret: string }> {
    return this.post('/api/v1/tokens', { name })
  }

  async artifact(id: string): Promise<ApiArtifact> {
    return this.get<ApiArtifact>(`/api/v1/artifacts/${id}`)
  }

  async dispose(): Promise<void> {
    await this.ctx.dispose()
  }
}

/** A throwaway user created through an invite, with the signed-in session the invite acceptance returns. */
export interface TestUser {
  username: string
  password: string
  api: Api
}

/** Invites and accepts through the API, so no password login (and no sign-in rate limit) is spent. */
export async function createUser(admin: Api, username: string, password: string): Promise<TestUser> {
  const invite = await admin.post<ApiInvite>('/api/v1/admin/invites', { note: `system e2e ${username}`, role: 'user' })
  if (!invite.url) throw new Error('the invite has no link')
  const token = invite.url.split('/').pop()!
  trackSecret(`invite token (${username})`, token)
  trackSecret(`password (${username})`, password)
  const api = await Api.open()
  await api.post(`/api/v1/invites/${token}/accept`, { username, password })
  return { username, password, api }
}
