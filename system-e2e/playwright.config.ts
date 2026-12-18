import { defineConfig, devices } from '@playwright/test'
import { env } from './helpers/env'

// The proxy and upgrade profiles' suites (system-e2e/run.sh). The proxy
// profile goes through https://app.redrop.test and https://<slug>.usercontent.test
// with the throwaway CA trusted by Chromium's NSS database; the upgrade
// profile runs on loopback (http://127.0.0.1:8080, *.usercontent.localhost),
// a secure context in every engine. HTTPS errors are never ignored.
//
// One worker, no retries: the server rate-limits by client network and the
// specs share one admin account, so a run is a deterministic sequence. Specs
// wait for events (a message in Mailpit, a response, a URL), never for time.
const upgradeSpecs = [/upgrade-(seed|verify)\.spec\.ts/, /encrypted-cross-browser\.spec\.ts/]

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
      testIgnore: [/setup\.spec\.ts/, /after-restart\.spec\.ts/, ...upgradeSpecs],
    },
    // Run by system-e2e/run.sh after it restarts the server.
    { name: 'after-restart', testMatch: /after-restart\.spec\.ts/ },

    // Upgrade profile: on the previous release, then on the candidate after
    // run.sh swapped the image on the same data volume.
    { name: 'upgrade-seed', dependencies: ['setup'], testMatch: /upgrade-seed\.spec\.ts/ },
    { name: 'upgrade-verify', testMatch: /upgrade-verify\.spec\.ts/ },
    // The encrypted viewer in the other engines, after upgrade-verify.
    { name: 'firefox', dependencies: ['upgrade-verify'], testMatch: /encrypted-cross-browser\.spec\.ts/, use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', dependencies: ['upgrade-verify'], testMatch: /encrypted-cross-browser\.spec\.ts/, use: { ...devices['Desktop Safari'] } },
  ],
})
