import { defineConfig } from '@playwright/test'

/** Lightweight browser checks for the main journeys. Locally uses installed Chrome; CI installs Chromium. */
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: 'http://localhost:4173',
    viewport: { width: 1440, height: 900 },
    channel: process.env.CI ? undefined : 'chrome',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'app', testIgnore: /(live|onboarding)\.spec\.ts/ },
    // Backend-connected pages against representative contract fixtures: the development connection is enabled (no
    // backend token, so the proxy never forwards) and every backend request is answered by route interception.
    { name: 'live-contracts', testMatch: /(live|onboarding)\.spec\.ts$/, use: { baseURL: 'http://localhost:4174' } },
  ],
  webServer: [{
    command: 'npx vite --port 4173 --strictPort',
    url: 'http://localhost:4173',
    env: { VITE_SCEVIA_NATIVE: '', SCEVIA_LOCAL_BACKEND_TOKEN: '' },
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  }, {
    command: 'npx vite --port 4174 --strictPort',
    url: 'http://localhost:4174',
    env: { VITE_SCEVIA_NATIVE: '1', SCEVIA_LOCAL_BACKEND_TOKEN: '' },
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  }],
})
