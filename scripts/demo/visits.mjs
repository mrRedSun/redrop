import { request } from 'node:http'

// Node need not resolve *.localhost. Connect to loopback with the real Host,
// like a local reverse proxy. Node fetch overrides Host, so use http.request.
export function createVisitor(app) {
  return async function visit(
    url,
    { body, ip = '192.0.2.40', agent = 'Mozilla/5.0 DemoBrowser/1.0' } = {},
  ) {
    const artifactUrl = new URL(url)
    await new Promise((resolve, reject) => {
      const pending = request(
        app + artifactUrl.pathname + artifactUrl.search,
        {
          method: body ? 'POST' : 'GET',
          headers: {
            Host: artifactUrl.host,
            Origin: artifactUrl.origin,
            'Content-Type': 'application/json',
            'X-Forwarded-For': ip,
            'User-Agent': agent,
          },
          signal: AbortSignal.timeout(15000),
        },
        (response) => {
          response.resume()
          response.on('end', () => {
            if (response.statusCode >= 200 && response.statusCode < 300) {
              resolve()
            } else {
              reject(new Error(`demo visit: HTTP ${response.statusCode}`))
            }
          })
          response.on('error', reject)
        },
      )
      pending.on('error', reject)
      pending.end(body ? JSON.stringify(body) : undefined)
    })
  }
}
