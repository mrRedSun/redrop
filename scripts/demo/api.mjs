import assert from 'node:assert/strict'

/** @typedef {{ username: string, password: string }} Credentials */
/** @typedef {{ url: string }} Invite */
/** @typedef {{ secret: string }} Token */
/** @template T @typedef {{ value: T, cookie: string }} ApiResult */

export class DemoApi {
  /** @param {string} app */
  constructor(app) {
    this.app = app
  }

  /**
   * @template T
   * @param {string} route
   * @param {object} body
   * @param {string} [cookie]
   * @returns {Promise<ApiResult<T>>}
   */
  async post(route, body, cookie = '') {
    const response = await fetch(this.app + '/api/v1' + route, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Redrop-Request': '1',
        Origin: this.app,
        Cookie: cookie,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    })
    assert(
      response.ok,
      `${route}: HTTP ${response.status}: ${(await response.clone().text()).slice(0, 500)}`,
    )
    return {
      value: await response.json(),
      cookie: response.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .join('; '),
    }
  }

  /** @param {string} token @param {Credentials} credentials */
  setup(token, credentials) {
    return this.post('/setup', { token, ...credentials })
  }

  /** @param {string} username @param {string} cookie @returns {Promise<ApiResult<Invite>>} */
  invite(username, cookie) {
    return this.post(
      '/admin/invites',
      { note: `Fictional ${username}`, role: 'user' },
      cookie,
    )
  }

  /** @param {string} token @param {Credentials} credentials */
  acceptInvite(token, credentials) {
    return this.post(`/invites/${token}/accept`, credentials)
  }

  /** @param {string} name @param {string} cookie @returns {Promise<ApiResult<Token>>} */
  createToken(name, cookie) {
    return this.post('/tokens', { name }, cookie)
  }

  /** @param {string} url @param {string} details */
  report(url, details) {
    return this.post('/reports', { url, category: 'other', details })
  }
}
