import { and, eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import type { Database } from '../db/client.js'
import { portfolios, users } from '../db/schema.js'
import { fiatReferenceSource, fxEvidenceMode, fxReferenceSource, loadFx, referenceFamily, reportingCurrency, selectRate, stablecoinReferenceSource } from '../fx/reference.js'
import { z } from 'zod'

const reportingPreference = { currency: users.reportingCurrency, fiatSource: users.fiatReferenceSource,
  stablecoinSource: users.stablecoinReferenceSource }

export function registerOwnerPreferences(app: FastifyInstance, db: Database) {
  app.get('/fx/reference', async (request, reply) => {
    const query = z.object({ base: z.enum(['USD', 'SGD', 'EUR', 'GBP', 'MYR', 'USDC', 'PUSD', 'JUPUSD']),
      currency: reportingCurrency, mode: fxEvidenceMode.optional(), source: fxReferenceSource.optional(), asOf: z.iso.datetime({ offset: true }).optional() }).strict().safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_fx_scope' } })
    const asOf = new Date(query.data.asOf ?? Date.now()).toISOString()
    const [preference] = await db.select(reportingPreference).from(users).where(eq(users.id, request.principalId!)).limit(1)
    return { base: query.data.base, currency: query.data.currency, asOf,
      ...selectRate(await loadFx(db, asOf, asOf, { assets: [query.data.base], currency: query.data.currency, ...(query.data.mode ? { mode: query.data.mode } : {}) }),
        query.data.base, query.data.currency, asOf, { ...preference, mode: query.data.mode, source: query.data.source }), evidenceMode: query.data.mode ?? 'knowledge' }
  })
  app.get('/simulations', async (request) => {
    const [collection] = await db.select({ id: portfolios.id }).from(portfolios).where(and(
      eq(portfolios.ownerId, request.principalId!), eq(portfolios.simulationOnly, true))).limit(1)
    return { collection: collection ?? null }
  })
  app.post('/simulations', async (request, reply) => {
    // A first-time owner can research before creating any portfolio: their owner row is created on demand, as for
    // POST /portfolios and Paper creation. (The public read-only demo refuses this write before it reaches here.)
    await db.insert(users).values({ id: request.principalId!, authSubject: 'development:' + request.principalId! }).onConflictDoNothing()
    const id = await ensureSimulationCollection(db, request.principalId!)
    return id ? { collection: { id } } : reply.code(404).send({ error: { code: 'not_found' } })
  })
  app.get('/preferences/reporting', async (request) => {
    const [row] = await db.select(reportingPreference).from(users).where(eq(users.id, request.principalId!)).limit(1)
    const stablecoin = stablecoinReferenceSource.safeParse(row?.stablecoinSource).data
    return { currency: row?.currency ?? 'USD', fiatSource: fiatReferenceSource.safeParse(row?.fiatSource).data ?? null,
      stablecoinSource: stablecoin ? referenceFamily(stablecoin) : null, methodology: 'point_in_time_reference' }
  })
  app.put('/preferences/reporting', async (request, reply) => {
    const parsed = z.object({ currency: reportingCurrency, fiatSource: fiatReferenceSource.nullable().optional(), stablecoinSource: stablecoinReferenceSource.nullable().optional() }).strict().safeParse(request.body)
    if (!parsed.success) return reply.code(422).send({ error: { code: 'invalid_reporting_currency' } })
    const [row] = await db.update(users).set({ reportingCurrency: parsed.data.currency,
      ...(parsed.data.fiatSource !== undefined ? { fiatReferenceSource: parsed.data.fiatSource } : {}),
      ...(parsed.data.stablecoinSource !== undefined ? { stablecoinReferenceSource: parsed.data.stablecoinSource && referenceFamily(parsed.data.stablecoinSource) } : {}) }).where(eq(users.id, request.principalId!))
      .returning(reportingPreference)
    return row ?? reply.code(404).send({ error: { code: 'not_found' } })
  })
}

/** The owner's independent simulation collection, created once (idempotent). Used by `POST /simulations` and by the
 *  public demo's provisioning script, since the read-only demo refuses that write at request time. */
export async function ensureSimulationCollection(db: Database, owner: string): Promise<string | null> {
  return db.transaction(async (tx) => {
    const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, owner)).for('update')
    if (!user) return null
    const [existing] = await tx.select({ id: portfolios.id }).from(portfolios)
      .where(and(eq(portfolios.ownerId, owner), eq(portfolios.simulationOnly, true))).limit(1)
    if (existing) return existing.id
    const [row] = await tx.insert(portfolios).values({ ownerId: owner, name: 'Independent simulations', simulationOnly: true })
      .returning({ id: portfolios.id })
    return row!.id
  })
}
