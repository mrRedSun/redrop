import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createRuntime } from './lifecycle.mjs'
import { assertDemoPortFree, buildDemo, bootDemo } from './server.mjs'
import { seedDemo } from './seed.mjs'
import { runScreenshots } from './screenshots.mjs'

const mode = process.argv[2]
assert(['serve', 'screenshots', 'check'].includes(mode), 'invalid demo mode')
const runtime = await createRuntime(process.cwd())

try {
  await assertDemoPortFree()
  await buildDemo(runtime)
  const server = await bootDemo(runtime)
  const demo = await seedDemo(runtime, server)
  console.log(
    `Demo ready: ${demo.app}\nLogins: demo-admin, demo-gardener, demo-reviewer\nPassword: ${demo.password}\nProtected share password: garden-review`,
  )
  console.log(
    `Viewer: ${demo.artifacts.report.url}\nCode: ${demo.artifacts.code.url}__redrop/browse/\nTunnel: ${demo.artifacts.tunnel.url}`,
  )
  // Do not print encrypted keys, API tokens or bootstrap links in capture mode.
  if (mode === 'serve') {
    console.log(`Encrypted share: ${demo.artifacts.e2e.url}`)
    console.log(
      'The encrypted link is a throwaway demo secret. Do not copy it into commits or logs.',
    )
    console.log('Ctrl-C stops this demo and removes its temporary data.')
    await once(server.server, 'exit')
    if (!runtime.cleanupPromise)
      throw new Error('Demo server stopped unexpectedly')
  } else {
    await runScreenshots(runtime, demo, mode === 'screenshots')
  }
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  await runtime.cleanup()
}
