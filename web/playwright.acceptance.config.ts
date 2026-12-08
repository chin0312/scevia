import { defineConfig } from '@playwright/test'

/** Real integrated acceptance: drives the running dev server (127.0.0.1:5173, proxied to a running PR #11 backend on
 *  127.0.0.1:3087 via web/.env.local). Never part of `npm run check` or `test:e2e`. Only journeys 29–30 intercept a route, labelled fault injection. Run with
 *  `npx playwright test -c playwright.acceptance.config.ts` only against an isolated acceptance backend. */
export default defineConfig({
  testDir: './acceptance',
  timeout: 120_000,
  workers: 1,
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5173', viewport: { width: 1440, height: 900 }, channel: 'chrome', trace: 'retain-on-failure' },
})
