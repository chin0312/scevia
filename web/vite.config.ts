import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'

const designSystem = fileURLToPath(new URL('../design-system', import.meta.url))
const prefix = '/scevia-local/v1'
// Only the routes the integrated pages use, each with its method. Query strings are validated by the backend; the path
// must match exactly (ids are UUIDs).
const id = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
// Scenario routes exist for an owned portfolio and, identically, for an independent simulation collection.
const scenarioBase = `(?:portfolios|simulations)/${id}/scenarios`
const bundle = 'denomination-scenarios'
// Reads: portfolio lists and read models, the Sample (and its Demo alias), notifications, simulation collections,
// replays and scenarios, market and event detail, reference marks, and the catalog.
const readRoutes = new RegExp(`^/(?:portfolios|sample|demo|providers|product-capabilities|notifications|simulations|scenario-examples/research|fx/reference|preferences/reporting|benchmarks/search`
  + `|simulations/${id}/replays|simulations/${id}/replays/${id}|markets/${id}|markets/details|market-events/${id}|market-events/details|market-events/names|market-references|market-catalog`
  + `|market-evidence/hyperliquid|${scenarioBase}|${scenarioBase}/${id}|${scenarioBase}/${bundle}|${scenarioBase}/${bundle}/${id}`
  + `|portfolios/${id}/(?:tracking|tracking/valuation|sources|account-sync|imports|accounting/records|accounting/position-detail|accounting/instrument-catalog|analytics/(?:exposure|performance|scope|denominations|trade-research|reporting-performance|benchmark-comparison|allocation-history|resolved-positions|settlement)|analytics/underlying-stress/${id}))$`)
// Writes: Sample initialization and refresh, research reads posted as JSON (reference history, aligned history,
// market calibration), market identification, and the owner's own declarations: creating an Actual or Paper
// portfolio, archiving or restoring it, manual accounts and records, CSV imports, record adjustments, Paper
// settlements, Scenario Lab and Replay drafts (scenario-only results that never change an actual ledger), marking one
// notification read, identifying a public account (lookup only) and registering a read-only public wallet (Polymarket,
// Hyperliquid, Jupiter) with its bounded sync.
// A Kalshi read-only API key is forwarded once to be verified and sealed by the backend. The owner-wide read-all and
// every other delete are not forwarded; the
// only deletes are the owner's own saved scenarios and replays, each revision-checked and confirmed in the UI.
const writeRoutes = new RegExp(`^/(?:sample|demo|demo/refresh|simulations|notifications/${id}/read|market-evidence|market-catalog/resolve`
  + `|market-references/(?:history|aligned|calibration)|portfolios|portfolios/paper`
  + `|simulations/${id}/replays|simulations/${id}/replays/(?:evaluate|compare)|simulations/${id}/replays/${id}/duplicate`
  + `|${scenarioBase}|${scenarioBase}/(?:baseline|baseline/instruments|evaluate|evaluate-denominations|compare)`
  + `|${scenarioBase}/${id}/(?:duplicate|delete|instruments|rebase|refresh-references|paper/preview|paper/confirm)`
  + `|${scenarioBase}/${bundle}|${scenarioBase}/${bundle}/compare|${scenarioBase}/${bundle}/${id}/(?:draft|duplicate|delete|instruments|rebase|paper/preview|paper/confirm)`
  + `|portfolios/${id}/analytics/underlying-stress`
  + `|portfolios/${id}/(?:archive|restore|accounting/(?:accounts|manual-records|manual-records/preview|manual-records/confirm|adjustments/preview|adjustments/confirm|paper-settlements)`
  + `|imports/preview|imports/${id}/confirm|analytics/(?:overlap|conditional-settlement)|sources/(?:polymarket|hyperliquid|jupiter|kalshi))`
  + `|provider-accounts/${id}/sync|account-lookup)$`)
// Updates: a portfolio's name, an account's label, a scenario or replay draft, and pausing, resuming, disconnecting or
// reconnecting tracking of a connected account.
// Deletes: a saved replay of the owner's simulation collection (DELETE with its revision), nothing else.
const deleteRoutes = new RegExp(`^/simulations/${id}/replays/${id}$`)
const updateRoutes = new RegExp(`^/(?:portfolios/${id}(?:/accounts/${id}|/tracking/accounts/${id})?|${scenarioBase}/${id}|${scenarioBase}/${bundle}/${id}|simulations/${id}/replays/${id})$`)

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const token = env.SCEVIA_LOCAL_BACKEND_TOKEN
  // The documented local integration port (backend/docs/FRONTEND_INTEGRATION.md); loopback only.
  const port = /^[0-9]{2,5}$/.test(env.SCEVIA_LOCAL_BACKEND_PORT ?? '') ? env.SCEVIA_LOCAL_BACKEND_PORT : '3087'
  const connect = command === 'serve' && mode === 'development' && env.VITE_SCEVIA_NATIVE === '1' && Boolean(token)
  return {
    plugins: [react(), {
      name: 'scevia-local-read-model',
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          const path = request.url?.split('?')[0] ?? ''
          if (!path.startsWith(prefix)) return next()
          const route = path.slice(prefix.length)
          const origin = request.headers.origin
          const loopback = request.socket.remoteAddress === '127.0.0.1'
            && /^(?:127\.0\.0\.1|localhost)(?::[0-9]+)?$/.test(request.headers.host ?? '') // loopback names only (no DNS rebinding)
          const eligible = connect && loopback && request.headers['sec-fetch-site'] !== 'cross-site'
            && (!origin || origin === 'http://' + request.headers.host)
            && (request.method === 'GET' && readRoutes.test(route)
              || request.headers['content-type'] === 'application/json' && (request.method === 'POST' && writeRoutes.test(route)
                || request.method === 'PATCH' && updateRoutes.test(route))
              || request.method === 'DELETE' && deleteRoutes.test(route))
          if (eligible) return next()
          response.writeHead(403, { 'content-type': 'application/json' }).end('{"error":{"code":"local_proxy_scope"}}')
        })
      },
    }],
    resolve: { alias: { '@ds': designSystem } },
    server: { host: '127.0.0.1', port: 5173, fs: { allow: ['..'] }, ...(connect ? {
      proxy: { [prefix]: { target: 'http://127.0.0.1:' + port, headers: { authorization: 'Bearer ' + token },
        rewrite: (path: string) => path.slice('/scevia-local'.length) } },
    } : {}) },
    test: { include: ['src/**/*.test.ts'], environment: 'node' },
  }
})
