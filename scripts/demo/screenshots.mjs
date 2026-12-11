import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

export async function runScreenshots(runtime, demo, capture) {
  const fixture = path.join(runtime.work, 'demo.json')
  await writeFile(fixture, JSON.stringify(demo), { mode: 0o600 })
  console.log(
    capture
      ? 'Running screenshot tests and writing docs/images/*.png...'
      : 'Running screenshot assertions only; images are not written...',
  )
  const runner = runtime.start(
    'node',
    [
      'node_modules/@playwright/test/cli.js',
      'test',
      '--config',
      'demo/playwright.config.mjs',
    ],
    {
      cwd: path.join(runtime.root, 'web'),
      env: {
        ...runtime.env,
        REDROP_DEMO_FIXTURE: fixture,
        REDROP_DEMO_CAPTURE: capture ? '1' : '0',
        REDROP_DEMO_RESULTS: path.join(runtime.work, 'results'),
      },
      stdio: 'inherit',
    },
  )
  const [code] = await once(runner, 'exit')
  assert.equal(code, 0, 'demo screenshot tests failed')
  if (capture) await checkPngBudget(runtime)
}

async function checkPngBudget(runtime) {
  const imagesDirectory = path.join(runtime.root, 'docs/images')
  const pngs = (await readdir(imagesDirectory))
    .filter((name) => name.endsWith('.png'))
    .map((name) => path.join(imagesDirectory, name))
  try {
    await runtime.command('oxipng', ['-o', '2', '--strip', 'safe', ...pngs])
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    console.log('oxipng is not installed; using Chromium PNG compression.')
  }
  const sizes = await Promise.all(pngs.map((filename) => stat(filename)))
  const bytes = sizes.reduce((sum, file) => sum + file.size, 0)
  assert(
    bytes <= 6 * 1024 * 1024,
    'README PNGs exceed the 6 MiB budget; reduce capture sizes',
  )
  console.log(
    `${pngs.length} screenshots, ${(bytes / 1024 / 1024).toFixed(2)} MiB total.`,
  )
}
