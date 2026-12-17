import { defineConfig } from '@playwright/test'
import { env } from './helpers/env'

// The proxy profile's suite (system-e2e/run.sh --profile proxy). Everything
// goes through https://app.redrop.test and https://<slug>.usercontent.test
// with the throwaway CA trusted by Chromium's NSS database: HTTPS errors are
// never ignored.
//
// One worker, no retries: the server rate-limits by client network and the
// specs share one admin account, so a run is a deterministic sequence. Specs
// wait for events (a message in Mailpit, a response, a URL), never for time.
export default defineConfig({
  testDir: './tests',
  outputDir: process.env.E2E_RESULTS_DIR ?? '/tmp/pw-results',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  reporter: [['list']],
  use: {
    baseURL: env.appUrl,
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ignoreHTTPSErrors: false,
    locale: 'en-US',
    colorScheme: 'light',
  },
  projects: [
    // First run: the one-time setup link creates the admin the others use.
    { name: 'setup', testMatch: /setup\.spec\.ts/ },
    {
      name: 'main',
      dependencies: ['setup'],
      testIgnore: [/setup\.spec\.ts/, /after-restart\.spec\.ts/],
    },
    // Run by system-e2e/run.sh after it restarts the server.
    { name: 'after-restart', testMatch: /after-restart\.spec\.ts/ },
  ],
})
