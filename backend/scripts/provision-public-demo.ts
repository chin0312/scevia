/* Provisions what the public read-only demo needs but can't create at request time (it refuses writes):
   the demo owner's independent simulation collection, so visitors can build scenarios from scratch with virtual funds.
   Scenario previews and evaluations in that collection persist nothing; saving stays refused by the read-only gate.
   Idempotent. Run against the hosted database before switching AUTH_MODE to public_demo:
     PUBLIC_DEMO_PRINCIPAL_ID=<owner uuid> npm run demo:provision */
import { z } from 'zod'
import { loadConfig } from '../src/config.js'
import { createDatabase } from '../src/db/client.js'
import { ensureSimulationCollection } from '../src/http/simulations.js'

const owner = z.uuid().parse(process.env.PUBLIC_DEMO_PRINCIPAL_ID)
const { database, pool } = createDatabase(loadConfig(), 1)
try {
  const id = await ensureSimulationCollection(database, owner)
  if (!id) throw new Error('The public demo owner is not provisioned in this database')
  process.stdout.write(JSON.stringify({ simulationCollection: id }) + '\n')
} finally { await pool.end() }
