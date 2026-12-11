import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { access, readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { DemoApi } from './api.mjs'
import { createRuntime } from './lifecycle.mjs'
import { makeMedia } from './media.mjs'
import { isRedropHealth } from './server.mjs'
import { createVisitor } from './visits.mjs'
import { transcriptPage } from '../../web/demo/transcript.mjs'

async function withServer(handler, run) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    await run(`http://127.0.0.1:${server.address().port}`)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('API client sends JSON and CSRF headers and returns session cookies', async () => {
  let received
  await withServer(
    async (request, response) => {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      received = {
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: JSON.parse(Buffer.concat(chunks).toString()),
      }
      response.setHeader('Set-Cookie', [
        'session=fixture; HttpOnly',
        'csrf=demo; SameSite=Lax',
      ])
      response.end(JSON.stringify({ secret: 'fictional-token' }))
    },
    async (app) => {
      const client = new DemoApi(app)
      const result = await client.createToken('Demo token', 'session=owner')
      assert.deepEqual(result, {
        value: { secret: 'fictional-token' },
        cookie: 'session=fixture; csrf=demo',
      })
      assert.equal(received.method, 'POST')
      assert.equal(received.url, '/api/v1/tokens')
      assert.equal(received.headers.origin, app)
      assert.equal(received.headers['x-redrop-request'], '1')
      assert.equal(received.headers.cookie, 'session=owner')
      assert.deepEqual(received.body, { name: 'Demo token' })
    },
  )
})

test('API client rejects failed responses with bounded diagnostics', async () => {
  await withServer(
    (request, response) => {
      response.writeHead(403).end('denied'.repeat(1000))
    },
    async (app) => {
      await assert.rejects(
        new DemoApi(app).createToken('Demo token', ''),
        (error) => {
          assert.match(error.message, /^\/tokens: HTTP 403: denied/)
          assert(error.message.length < 550)
          return true
        },
      )
    },
  )
})

test('visitor connects to loopback with the artifact Host and fictional client', async () => {
  let received
  await withServer(
    async (request, response) => {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      received = {
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: JSON.parse(Buffer.concat(chunks).toString()),
      }
      response.writeHead(201).end()
    },
    async (app) => {
      await createVisitor(app)(
        'http://demo-artifact.localhost:47853/__redrop/feedback?version=3',
        {
          body: { name: 'Demo reviewer', body: 'Fictional feedback' },
        },
      )
      assert.equal(received.method, 'POST')
      assert.equal(received.url, '/__redrop/feedback?version=3')
      assert.equal(received.headers.host, 'demo-artifact.localhost:47853')
      assert.equal(
        received.headers.origin,
        'http://demo-artifact.localhost:47853',
      )
      assert.equal(received.headers['x-forwarded-for'], '192.0.2.40')
      assert.equal(
        received.headers['user-agent'],
        'Mozilla/5.0 DemoBrowser/1.0',
      )
      assert.deepEqual(received.body, {
        name: 'Demo reviewer',
        body: 'Fictional feedback',
      })
    },
  )
})

test('visitor rejects an unsuccessful HTTP response', async () => {
  await withServer(
    (request, response) => {
      response.writeHead(404).end()
    },
    async (app) => {
      await assert.rejects(
        createVisitor(app)('http://demo-artifact.localhost/missing'),
        /HTTP 404/,
      )
    },
  )
})

test('runtime cleanup is idempotent and stops only its owned child', async () => {
  const runtime = await createRuntime(process.cwd())
  try {
    assert.equal((await stat(runtime.work)).mode & 0o777, 0o700)
    assert.equal((await stat(runtime.scratch)).mode & 0o7777, 0o1777)
    assert.equal(runtime.env.REDROP_CONFIG, path.join(runtime.work, 'cli.json'))
    const child = runtime.start(process.execPath, [
      '-e',
      'setInterval(() => {}, 1000)',
    ])
    await once(child, 'spawn')
    const cleanup = runtime.cleanup()
    assert.equal(runtime.cleanup(), cleanup)
    await cleanup
    assert.notEqual(child.signalCode, null)
    await assert.rejects(access(runtime.work), { code: 'ENOENT' })
    await assert.rejects(access(runtime.scratch), { code: 'ENOENT' })
  } finally {
    await runtime.cleanup()
  }
})

test('missing commands reject without leaving child processes or state', async () => {
  const runtime = await createRuntime(process.cwd())
  try {
    await assert.rejects(
      runtime.command(path.join(runtime.work, 'missing-command'), []),
      { code: 'ENOENT' },
    )
    assert.equal(runtime.children.size, 0)
  } finally {
    await runtime.cleanup()
  }
  await assert.rejects(access(runtime.work), { code: 'ENOENT' })
})

test('media fixtures retain the original WAV and PDF bytes', async () => {
  const runtime = await createRuntime(process.cwd())
  try {
    await makeMedia(runtime.work)
    const expectedHashes = {
      'garden-chord.wav':
        '5e17f628e4277c1973735688a14af5c78734b7f98e31f92e4bb9a7116da17d03',
      'spring-review.pdf':
        '1f6647f49502e706ba83b5e4bf382884b7b1547a980f8618415f8a924bd4614e',
    }
    for (const [filename, expected] of Object.entries(expectedHashes)) {
      const bytes = await readFile(path.join(runtime.work, filename))
      assert.equal(createHash('sha256').update(bytes).digest('hex'), expected)
    }
  } finally {
    await runtime.cleanup()
  }
})

test('transcript markup escapes actual output without interpreting HTML', () => {
  const transcript =
    '$ redrop share "<demo>&.html"\nurl: http://demo.localhost:47853/\n'
  const markup = transcriptPage(transcript)
  assert(
    markup.includes(
      '<pre>$ redrop share "&lt;demo&gt;&amp;.html"\nurl: http://demo.localhost:47853/\n</pre>',
    ),
  )
  assert(!markup.includes('<demo>'))
})

test('health probe accepts only the redrop /healthz response', async () => {
  const cases = [
    [200, 'text/plain', 'ok\n', true],
    [200, 'text/plain; charset=utf-8', 'ok\n', true],
    [200, 'text/plain', 'existing service', false],
    [200, 'application/json', 'ok\n', false],
    [200, null, 'ok\n', false],
    [500, 'text/plain', 'ok\n', false],
  ]
  for (const [status, type, body, expected] of cases) {
    const headers = type ? { 'content-type': type } : {}
    const bytes = new TextEncoder().encode(body)
    const response = new Response(bytes, { status, headers })
    assert.equal(await isRedropHealth(response), expected, `${status} ${type}`)
  }
})
