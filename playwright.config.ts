import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:3217'
export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.spec.ts',
  workers: 1,
  timeout: 65000,
  expect: { timeout: 20000 },
  reporter: 'list',
  use: {
    baseURL,
    channel: process.env.NEXUS_TEST_BROWSER || (process.platform === 'win32' ? 'msedge' : undefined),
    screenshot: process.env.NEXUS_SCREENSHOTS === '0' ? 'off' : 'only-on-failure',
  },
  webServer: {
    command: 'node scripts/local.mjs --e2e',
    url: baseURL + '/api/v1/health',
    timeout: 120000,
    reuseExistingServer: false,
    env: { NEXT_TELEMETRY_DISABLED: '1' },
  },
})
