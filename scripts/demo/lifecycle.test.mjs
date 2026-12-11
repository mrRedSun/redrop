// Slow smoke checks for the demo runner itself, independent of screenshots.
// node --test scripts/demo/lifecycle.test.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import test from 'node:test'
import { demoPort } from './server.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))

async function run(env, args, interruptWhenReady = false) {
  const child = spawn('./scripts/demo.sh', args, {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  let errors = ''
  // The default demo prints its encrypted link. Keep output in memory only;
  // never include it in assertion messages, logs or snapshots.
  child.stdout.on('data', (chunk) => {
    output = (output + chunk).slice(-10000)
    if (interruptWhenReady && output.includes('Ctrl-C stops this demo'))
      child.kill('SIGINT')
  })
  child.stderr.on('data', (chunk) => {
    errors = (errors + chunk).slice(-4000)
  })
  const timer = setTimeout(() => child.kill('SIGTERM'), 120000)
  try {
    const [code] = await once(child, 'exit')
    return { code, output, errors }
  } finally {
    clearTimeout(timer)
  }
}

test(
  'interactive demo ignores inherited settings and removes state on Ctrl-C',
  { timeout: 150000 },
  async () => {
    const parent = await mkdtemp(path.join(tmpdir(), 'redrop-demo-lifecycle-'))
    try {
      const { code, output } = await run(
        {
          ...process.env,
          TMPDIR: parent,
          REDROP_DATA_DIR: '/proc/demo-must-not-use-this',
          REDROP_SMTP_ADDR: 'invalid.example:587',
          REDROP_PUBLIC_URL: 'https://redrop.example.com',
          REDROP_URL: 'https://redrop.example.com',
          REDROP_TOKEN: 'must-not-inherit',
        },
        [],
        true,
      )
      assert.equal(code, 0)
      assert(output.includes('Demo ready: http://127.0.0.1:47853'))
      assert(output.includes('demo-admin, demo-gardener, demo-reviewer'))
      assert(output.includes('Encrypted share: http://127.0.0.1:'))
      assert.deepEqual(
        await readdir(parent),
        [],
        'all task data and child caches must be removed',
      )
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  },
)

test('occupied demo port fails without contacting the existing listener', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'redrop-demo-occupied-'))
  let requests = 0
  const listener = createServer((request, response) => {
    requests++
    response.end('existing service')
  })
  listener.listen(demoPort, '127.0.0.1')
  await once(listener, 'listening')
  try {
    const { code, errors } = await run({ ...process.env, TMPDIR: parent }, [
      'check',
    ])
    assert.equal(code, 1)
    assert.match(errors, /loopback port 47853 is free/)
    assert.equal(requests, 0, 'must not send setup requests to another service')
    assert.deepEqual(await readdir(parent), [])
  } finally {
    await new Promise((resolve) => listener.close(resolve))
    await rm(parent, { recursive: true, force: true })
  }
})

test('build failure removes state and exits unsuccessfully', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'redrop-demo-failure-'))
  try {
    await mkdir(path.join(parent, 'bin'))
    await mkdir(path.join(parent, 'tmp'))
    await writeFile(path.join(parent, 'bin/npm'), '#!/bin/sh\nexit 42\n', {
      mode: 0o700,
    })
    const { code, errors } = await run(
      {
        ...process.env,
        TMPDIR: path.join(parent, 'tmp'),
        PATH: path.join(parent, 'bin') + path.delimiter + process.env.PATH,
      },
      ['check'],
    )
    assert.equal(code, 1)
    assert.match(errors, /npm run failed \(42\)/)
    assert.deepEqual(await readdir(path.join(parent, 'tmp')), [])
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})
