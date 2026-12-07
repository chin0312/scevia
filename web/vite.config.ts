import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'

const designSystem = fileURLToPath(new URL('../design-system', import.meta.url))
const prefix = '/scevia-local/v1'
// Only the routes the integrated pages use, each with its method. Query strings are validated by the backend; the path
// must match exactly (ids are UUIDs).
const id = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const readRoutes = new RegExp(`^/(?:portfolios|demo|providers|notifications|simulations|simulations/${id}/replays/${id}|market-references|market-catalog|market-evidence/hyperliquid|portfolios/${id}/(?:tracking/valuation|sources|imports|scenarios|scenarios/${id}|accounting/records|analytics/(?:exposure|performance|scope|denominations|trade-research|reporting-performance|allocation-history|resolved-positions)))$`)
// Writes: Demo initialization and refresh, market identification (shared market data, no financial effect), and the
// owner's own portfolio and record declarations: creating a portfolio, a manual account and a user-declared record,
// previewing and confirming a CSV import, previewing and confirming record adjustments, and Scenario Lab drafts
// (baseline, evaluate, save, compare: scenario-only results that never change the actual ledger), and marking one of
// the owner's notifications read (the owner-wide read-all is deliberately not forwarded).
const writeRoutes = new RegExp(`^/(?:demo|demo/refresh|simulations|simulations/${id}/replays|simulations/${id}/replays/evaluate|notifications/${id}/read|market-evidence|market-catalog/resolve|portfolios|portfolios/${id}/(?:accounting/(?:accounts|manual-records|manual-records/preview|manual-records/confirm|adjustments/preview|adjustments/confirm)|imports/preview|imports/${id}/confirm|scenarios|scenarios/(?:baseline|evaluate|compare)|analytics/overlap))$`)
// Updates: a portfolio's name, an account's label, and pausing or resuming tracking of a connected account.
const updateRoutes = new RegExp(`^/portfolios/${id}(?:/accounts/${id}|/tracking/accounts/${id})?$`)

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const token = env.SCEVIA_LOCAL_BACKEND_TOKEN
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
            && /^127\.0\.0\.1(?::[0-9]+)?$/.test(request.headers.host ?? '')
          const eligible = connect && loopback && request.headers['sec-fetch-site'] !== 'cross-site'
            && (!origin || origin === 'http://' + request.headers.host)
            && (request.method === 'GET' && readRoutes.test(route)
              || request.headers['content-type'] === 'application/json' && (request.method === 'POST' && writeRoutes.test(route)
                || request.method === 'PATCH' && updateRoutes.test(route)))
          if (eligible) return next()
          response.writeHead(403, { 'content-type': 'application/json' }).end('{"error":{"code":"local_proxy_scope"}}')
        })
      },
    }],
    resolve: { alias: { '@ds': designSystem } },
    server: { host: '127.0.0.1', port: 5173, fs: { allow: ['..'] }, ...(connect ? {
      proxy: { [prefix]: { target: 'http://127.0.0.1:3001', headers: { authorization: 'Bearer ' + token },
        rewrite: (path: string) => path.slice('/scevia-local'.length) } },
    } : {}) },
    test: { include: ['src/**/*.test.ts'], environment: 'node' },
  }
})
