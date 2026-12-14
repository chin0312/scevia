import { loadConfig } from './config.js'
import { createDatabase } from './db/client.js'
import { buildApp } from './http/app.js'
import { instrumentPool } from './observability/profile.js'

async function start(): Promise<void> {
  const config = loadConfig()
  const publicDemo = config.authMode === 'public_demo'
  const { database, pool } = createDatabase(config, undefined, publicDemo)
  instrumentPool(pool)
  // Requests in the public demo read through a read-only pool. Authorized background acquisition (tracking, FX,
  // provider budgets) needs its own small writable pool; no request handler receives it.
  const acquisition = publicDemo && (config.tracking || config.ecbReferenceAuthorized || config.krakenFxAuthorized
    || config.coingeckoPusdKey || config.coingeckoJupUsdKey || config.coingeckoBenchmarkKey) ? createDatabase(config, 4) : null
  const app = await buildApp({ config, database, ...(acquisition ? { acquisitionDatabase: acquisition.database } : {}) }).catch(async (error: unknown) => {
    await pool.end()
    await acquisition?.pool.end()
    throw error
  })
  let stopping = false

  const shutdown = async (): Promise<void> => {
    if (stopping) return
    stopping = true
    await app.close()
    await pool.end()
    await acquisition?.pool.end()
  }

  process.once('SIGINT', () => { void shutdown() })
  process.once('SIGTERM', () => { void shutdown() })

  try {
    const address = await app.listen({ host: config.host, port: config.port })
    app.log.info({ address }, 'Scevia API listening')
  } catch (error) {
    app.log.error({ errorName: error instanceof Error ? error.name : 'unknown' }, 'API startup failed')
    await shutdown()
    process.exitCode = 1
  }
}

await start()
