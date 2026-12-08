import { createHash } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Database } from '../db/client.js'
import { automaticMarketWatches, financialImportBatches, instruments, markets, marketTracking, portfolios, providerAccounts, users } from '../db/schema.js'
import type { FinancialObservation } from './model.js'

const venues = z.enum(['polymarket', 'kalshi', 'jupiter', 'hyperliquid'])
const assets = z.enum(['USD', 'USDC', 'PUSD', 'JUPUSD'])
const allowed: Record<z.infer<typeof venues>, ReadonlySet<string>> = {
  polymarket: new Set(['USDC', 'PUSD']), kalshi: new Set(['USD']),
  jupiter: new Set(['USDC', 'JUPUSD']), hyperliquid: new Set(['USDC']),
}

export const paperCreation = z.object({
  name: z.string().trim().min(1).max(120),
  inception: z.iso.datetime({ offset: true }),
  clientId: z.uuid(),
  settlementDelaySeconds: z.number().int().min(0).max(604800).optional(),
  funding: z.array(z.object({
    venue: venues, asset: assets, cash: z.string().regex(/^\d{1,20}(?:\.\d{1,18})?$/),
  }).strict()).min(1).max(6),
}).strict().refine((input) => input.funding.every((bucket) => allowed[bucket.venue].has(bucket.asset))
  && new Set(input.funding.map(({ venue, asset }) => venue + ':' + asset)).size === input.funding.length)

export const paperBucketIdentity = (asset: string) => 'paper:' + asset

export type PaperOpening = { venue: string; asset: string; instrumentId: string; quantity: string; basis: string; reference?: { price: string; revision: string; asOf: string; source: string } }
type PaperTransaction = Parameters<Parameters<Database['transaction']>[0]>[0]
export async function createPaperPortfolio(database: Database, ownerId: string, input: z.infer<typeof paperCreation>,
  opening: PaperOpening[] = [], source?: { revision: string; identity?: NonNullable<NonNullable<typeof portfolios.$inferSelect.paper>['source']>; stillCurrent: (tx: PaperTransaction) => Promise<boolean> }) {
  const inception = new Date(input.inception).toISOString()
  const funding = [...input.funding].sort((a, b) => a.venue.localeCompare(b.venue) || a.asset.localeCompare(b.asset))
  const revision = createHash('sha256').update(JSON.stringify([input.name, inception, funding, opening, source?.revision, ...(input.settlementDelaySeconds ? [input.settlementDelaySeconds] : [])])).digest('hex')
  return database.transaction(async (tx) => {
    await tx.insert(users).values({ id: ownerId, authSubject: 'development:' + ownerId }).onConflictDoNothing()
    await tx.select({ id: users.id }).from(users).where(eq(users.id, ownerId)).for('update')
    const [existing] = await tx.select().from(portfolios).where(and(eq(portfolios.ownerId, ownerId),
      sql`${portfolios.paper}->>'clientId' = ${input.clientId}`)).limit(1)
    if (existing && existing.paper?.revision !== revision) return null
    if (!existing && source && !await source.stillCurrent(tx)) return null
    const watch = new Set<string>()
    if (!existing) for (const position of opening) {
      const [identity] = await tx.select({ id: instruments.id, marketId: markets.id }).from(instruments)
        .innerJoin(markets, eq(instruments.marketId, markets.id))
        .where(and(eq(instruments.id, position.instrumentId), eq(markets.providerCode, position.venue),
          eq(markets.settlementAssetCode, position.asset), eq(instruments.settlementAssetCode, position.asset),
          sql`${markets.externalId} not like 'simulation:%'`)).limit(1)
      if (!identity) return null
      watch.add(identity.marketId)
    }
    const portfolio = existing ?? (await tx.insert(portfolios).values({ ownerId, name: input.name,
      paper: { clientId: input.clientId, inception, revision, ...(input.settlementDelaySeconds ? { settlementDelaySeconds: input.settlementDelaySeconds } : {}), ...(source?.identity ? { source: source.identity } : {}) } }).returning())[0]!
    if (!existing) for (const bucket of funding) {
      const [account] = await tx.insert(providerAccounts).values({ portfolioId: portfolio.id, providerCode: bucket.venue,
        externalAccountId: paperBucketIdentity(bucket.asset), label: bucket.venue + ' ' + bucket.asset + ' virtual',
        kind: 'file_import', disabledAt: new Date() }).returning()
      const initial = { venue: bucket.venue, account: account!.id, timestamp: inception,
        asset: bucket.asset, quantity: null, fee: null, feeAsset: null, instrument: null, price: null, amount: null }
      const observations: FinancialObservation[] = [
        { ...initial, id: 'paper-opening-inventory', sequence: 0, type: 'opening_inventory' },
        { ...initial, id: 'paper-opening-cash', sequence: 1, type: 'opening_cash', amount: bucket.cash },
        { ...initial, id: 'paper-history', sequence: 2, type: 'history_complete', coveredThrough: '9999-12-31T23:59:59.999Z' },
      ]
      for (const position of opening.filter((row) => row.venue === bucket.venue && row.asset === bucket.asset)) {
        observations.push({ ...initial, id: 'paper-opening:' + position.instrumentId, sequence: observations.length,
          type: 'opening_position', instrument: position.instrumentId, canonicalInstrumentId: position.instrumentId,
          quantity: position.quantity, amount: position.basis, openingAcquisitionNotional: position.basis, openingAcquisitionFees: '0', ...(position.reference ? { paperInceptionReference: position.reference } : {}) })
      }
      const now = new Date()
      await tx.insert(financialImportBatches).values({ portfolioId: portfolio.id, associatedAccountId: account!.id,
        contentHash: createHash('sha256').update(account!.id).digest('hex'), observations, confirmedAt: now, expiresAt: now, manual: true })
    }
    if (watch.size) {
      await tx.insert(marketTracking).values([...watch].map((marketId) => ({ marketId }))).onConflictDoNothing()
      await tx.insert(automaticMarketWatches).values([...watch].map((marketId) => ({ marketId, portfolioId: portfolio.id }))).onConflictDoNothing()
    }
    const accounts = await tx.select({ id: providerAccounts.id, venue: providerAccounts.providerCode,
      identifier: providerAccounts.externalAccountId }).from(providerAccounts).where(eq(providerAccounts.portfolioId, portfolio.id))
    return { id: portfolio.id, name: portfolio.name, mode: 'paper' as const, inception, settlementDelaySeconds: portfolio.paper?.settlementDelaySeconds ?? 0, source: portfolio.paper?.source ?? null,
      funding: accounts.map(({ identifier, ...row }) => ({ ...row, asset: identifier.slice('paper:'.length) }))
        .sort((a, b) => a.venue.localeCompare(b.venue) || a.asset.localeCompare(b.asset)) }
  })
}
