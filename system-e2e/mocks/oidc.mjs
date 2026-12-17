// A small, deterministic OpenID Connect provider for the "proxy" profile.
// No dependencies; it runs on the Node that ships in the runner image and
// sits behind Caddy at https://oidc.redrop.test.
//
// It implements what redrop uses: discovery, JWKS, the authorization-code
// flow with PKCE (S256) and nonce, RS256 ID tokens, and /userinfo. Nobody
// types a password: /authorize signs in whoever the suite picked last with
// POST /_test/subject and redirects straight back with a code.
//
//   OIDC_ISSUER         public issuer URL (default https://oidc.redrop.test)
//   OIDC_CLIENT_ID      accepted client ID
//   OIDC_CLIENT_SECRET  accepted client secret (basic or form body)
//   OIDC_REDIRECT_URI   the only accepted redirect URI
//   PORT                listen port (default 9000)
//
// Test controls (not part of OIDC):
//   POST /_test/subject  {"sub","email","name","preferred_username","email_verified"}
//   GET  /_test/log      the requests the provider handled, newest last
import crypto from 'node:crypto'
import http from 'node:http'

const issuer = (process.env.OIDC_ISSUER ?? 'https://oidc.redrop.test').replace(/\/$/, '')
const clientId = process.env.OIDC_CLIENT_ID ?? 'redrop-system-e2e'
const clientSecret = process.env.OIDC_CLIENT_SECRET ?? ''
const redirectUri = process.env.OIDC_REDIRECT_URI ?? ''
const port = Number(process.env.PORT ?? 9000)
const kid = 'system-e2e-1'

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' }

let subject = { sub: 'sso-subject-1', email: 'sso@usercontent.test', name: 'SSO Tester', preferred_username: 'ssotester', email_verified: true }
/** @type {Map<string, {sub: typeof subject, nonce: string, challenge: string, redirectUri: string, exp: number}>} */
const codes = new Map()
/** @type {Map<string, typeof subject>} */
const accessTokens = new Map()
const log = []

const b64url = (buf) => Buffer.from(buf).toString('base64url')
const sha256 = (s) => crypto.createHash('sha256').update(s).digest()
const record = (entry) => log.push({ at: new Date().toISOString(), ...entry })

function signJwt(claims) {
  const input = `${b64url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }))}.${b64url(JSON.stringify(claims))}`
  return `${input}.${b64url(crypto.sign('RSA-SHA256', Buffer.from(input), privateKey))}`
}

function claimsOf(s) {
  return { sub: s.sub, email: s.email, email_verified: s.email_verified, name: s.name, preferred_username: s.preferred_username }
}

function json(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers })
  res.end(JSON.stringify(body))
}

async function readBody(req, max = 1 << 16) {
  const chunks = []
  let size = 0
  for await (const c of req) {
    size += c.length
    if (size > max) throw new Error('body too large')
    chunks.push(c)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function safeEqual(a, b) {
  const x = sha256(a)
  const y = sha256(b)
  return crypto.timingSafeEqual(x, y)
}

function clientAuth(req, form) {
  let id = form.get('client_id') ?? ''
  let secret = form.get('client_secret') ?? ''
  const basic = /^Basic (.+)$/i.exec(req.headers.authorization ?? '')
  if (basic) {
    const [rawId, ...rest] = Buffer.from(basic[1], 'base64').toString('utf8').split(':')
    id = decodeURIComponent(rawId.replace(/\+/g, ' '))
    secret = decodeURIComponent(rest.join(':').replace(/\+/g, ' '))
  }
  return id === clientId && safeEqual(secret, clientSecret)
}

function authorize(url, res) {
  const q = url.searchParams
  const bad = (msg) => {
    record({ route: 'authorize', ok: false, error: msg })
    res.writeHead(400, { 'content-type': 'text/plain' })
    res.end(`bad authorize request: ${msg}\n`)
  }
  if (q.get('client_id') !== clientId) return bad('unknown client_id')
  if (q.get('response_type') !== 'code') return bad('response_type must be code')
  if (q.get('redirect_uri') !== redirectUri) return bad('redirect_uri not registered')
  if (q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge')) return bad('PKCE S256 is required')
  if (!q.get('nonce')) return bad('nonce is required')
  if (!(q.get('scope') ?? '').split(' ').includes('openid')) return bad('scope must include openid')
  const code = b64url(crypto.randomBytes(24))
  codes.set(code, { sub: subject, nonce: q.get('nonce'), challenge: q.get('code_challenge'), redirectUri, exp: Date.now() + 60_000 })
  const target = new URL(redirectUri)
  target.searchParams.set('code', code)
  target.searchParams.set('state', q.get('state') ?? '')
  record({ route: 'authorize', ok: true, sub: subject.sub })
  res.writeHead(302, { location: target.toString(), 'cache-control': 'no-store' })
  res.end()
}

async function token(req, res) {
  const form = new URLSearchParams(await readBody(req))
  const fail = (status, error) => {
    record({ route: 'token', ok: false, error })
    json(res, status, { error })
  }
  if (!clientAuth(req, form)) return fail(401, 'invalid_client')
  if (form.get('grant_type') !== 'authorization_code') return fail(400, 'unsupported_grant_type')
  const grant = codes.get(form.get('code') ?? '')
  codes.delete(form.get('code') ?? '')
  if (!grant || grant.exp < Date.now()) return fail(400, 'invalid_grant')
  if (form.get('redirect_uri') !== grant.redirectUri) return fail(400, 'invalid_grant')
  if (b64url(sha256(form.get('code_verifier') ?? '')) !== grant.challenge) return fail(400, 'invalid_grant')
  const now = Math.floor(Date.now() / 1000)
  const access = b64url(crypto.randomBytes(24))
  accessTokens.set(access, grant.sub)
  record({ route: 'token', ok: true, sub: grant.sub.sub })
  json(res, 200, {
    access_token: access,
    token_type: 'Bearer',
    expires_in: 300,
    id_token: signJwt({ iss: issuer, aud: clientId, iat: now, exp: now + 300, nonce: grant.nonce, ...claimsOf(grant.sub) }),
  })
}

async function setSubject(req, res) {
  let body
  try {
    body = JSON.parse(await readBody(req))
  } catch {
    return json(res, 400, { error: 'invalid json' })
  }
  if (typeof body.sub !== 'string' || !body.sub) return json(res, 400, { error: 'sub is required' })
  subject = {
    sub: body.sub,
    email: body.email ?? `${body.sub}@usercontent.test`,
    name: body.name ?? body.sub,
    preferred_username: body.preferred_username ?? body.sub,
    email_verified: body.email_verified ?? true,
  }
  json(res, 200, { ok: true, subject })
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', issuer)
  try {
    const route = `${req.method} ${url.pathname}`
    switch (route) {
      case 'GET /healthz':
        return json(res, 200, { ok: true })
      case 'GET /.well-known/openid-configuration':
        return json(res, 200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          userinfo_endpoint: `${issuer}/userinfo`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
          code_challenge_methods_supported: ['S256'],
          scopes_supported: ['openid', 'profile', 'email'],
          claims_supported: ['sub', 'email', 'email_verified', 'name', 'preferred_username'],
        })
      case 'GET /jwks':
        return json(res, 200, { keys: [jwk] })
      case 'GET /authorize':
        return authorize(url, res)
      case 'POST /token':
        return await token(req, res)
      case 'GET /userinfo': {
        const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')
        const who = bearer && accessTokens.get(bearer[1])
        if (!who) return json(res, 401, { error: 'invalid_token' }, { 'www-authenticate': 'Bearer error="invalid_token"' })
        record({ route: 'userinfo', ok: true, sub: who.sub })
        return json(res, 200, claimsOf(who))
      }
      case 'POST /_test/subject':
        return await setSubject(req, res)
      case 'GET /_test/log':
        return json(res, 200, log)
      default:
        return json(res, 404, { error: 'not found' })
    }
  } catch (err) {
    record({ route: 'error', error: String(err) })
    if (!res.headersSent) json(res, 500, { error: 'server error' })
    else res.end()
  }
})

server.listen(port, '0.0.0.0', () => console.log(`mock-oidc ${issuer} listening on :${port}`))
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => process.exit(0)))
