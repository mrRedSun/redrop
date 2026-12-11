import { defineConfig } from '@playwright/test'
import { launchOptions } from '../scripts/browser-launch.ts'

export default defineConfig({
  testDir: '.',
  testMatch: 'screenshots.spec.mjs',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30000,
  globalTimeout: 180000,
  reporter: 'list',
  outputDir: process.env.REDROP_DEMO_RESULTS,
  use: {
    browserName: 'chromium',
    launchOptions: launchOptions('chromium'),
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 2,
    locale: 'en-GB',
    timezoneId: 'UTC',
    colorScheme: 'light',
    reducedMotion: 'reduce',
    // No traces or videos: demo sessions and encrypted keys are ephemeral.
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
})
