import type { LaunchOptions } from '@playwright/test'

export type Engine = 'chromium' | 'firefox' | 'webkit'

// launchOptions returns the Playwright launch options for one engine.
// CHROMIUM names a Chromium executable to use instead of Playwright's pinned
// build; it is launched with its sandbox on, so a sandboxed wrapper works.
// Without it, Playwright's own Chromium runs as before, without the sandbox,
// which the owner approved for local disposable fixtures only.
export function launchOptions(engine: Engine, env: Record<string, string | undefined> = process.env): LaunchOptions {
  const options: LaunchOptions = { headless: true, timeout: 30000 }
  if (engine !== 'chromium') return options
  if (env.CHROMIUM) return { ...options, executablePath: env.CHROMIUM, chromiumSandbox: true }
  return { ...options, chromiumSandbox: false }
}
