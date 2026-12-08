import { defineConfig } from '@playwright/test'

/** Real integrated acceptance, isolated from the demonstration environment. It starts its own dev server on
 *  127.0.0.1:5174, proxied to a dedicated acceptance backend on 127.0.0.1:3088 (its own PostgreSQL database and its own
 *  owner, `DEV_PRINCIPAL_ID`), with the token from web/.env.local. The demonstration backend (3087) and its owner are
 *  never touched. The suite records every portfolio it creates and archives them afterwards, also after a failure.
 *  Never part of `npm run check` or `test:e2e`. Only journeys 29–30 intercept a route, labelled fault injection.
 *  Run with `npx playwright test -c playwright.acceptance.config.ts`; override the backend with
 *  SCEVIA_ACCEPTANCE_BACKEND_PORT. */
const backend = process.env.SCEVIA_ACCEPTANCE_BACKEND_PORT ?? '3088'
export default defineConfig({
  testDir: './acceptance',
  timeout: 120_000,
  workers: 1,
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5174', viewport: { width: 1440, height: 900 }, channel: 'chrome', trace: 'retain-on-failure' },
  webServer: {
    command: 'npx vite --port 5174 --strictPort',
    url: 'http://127.0.0.1:5174',
    env: { SCEVIA_LOCAL_BACKEND_PORT: backend },
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
