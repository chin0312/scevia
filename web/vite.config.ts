import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'

const designSystem = fileURLToPath(new URL('../design-system', import.meta.url))
const prefix = '/scevia-local/v1'
// Only the routes the integrated pages use. Query strings are validated by the backend; the path must match exactly.
const readRoutes = /^\/(?:portfolios|demo|providers|market-references|market-catalog|market-evidence\/hyperliquid|portfolios\/[0-9a-f-]+\/(?:tracking\/valuation|sources|accounting\/records|analytics\/(?:exposure|performance|scope|denominations)))$/
// Writes: Demo initialization and refresh, market identification (shared market data, no financial effect), and the
// owner's own portfolio and record declarations: creating a portfolio, a manual account and a user-declared record.
const writeRoutes = /^\/(?:demo|demo\/refresh|market-evidence|market-catalog\/resolve|portfolios|portfolios\/[0-9a-f-]+\/accounting\/(?:accounts|manual-records))$/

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
              || request.method === 'POST' && request.headers['content-type'] === 'application/json' && writeRoutes.test(route))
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
