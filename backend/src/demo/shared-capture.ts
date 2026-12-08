import { and, asc, desc, eq, gte, inArray, lte, or } from 'drizzle-orm'
import { Decimal } from 'decimal.js'
import { z } from 'zod'
import type { Database } from '../db/client.js'
import { events, instruments, markets, sharedMarketObservations } from '../db/schema.js'
import { lifecycleAt, verifiedBinaryResolution } from '../tracking/lifecycle.js'
import { demoDatasetSchema, parseDemoDataset, type DemoDataset } from './dataset.js'

const iso = z.iso.datetime({ offset: true }).transform((value) => new Date(value).toISOString())
export const sharedDemoPlan = z.object({
  markets: z.array(z.object({ provider: z.enum(['kalshi', 'polymarket', 'hyperliquid', 'manifold', 'jupiter', 'dflow']),
    nativeMarket: z.string().min(1).max(128), category: z.string().max(100).nullable().default(null) }).strict()).min(1).max(20),
  capital: demoDatasetSchema.shape.capital,
  trades: z.array(demoDatasetSchema.shape.trades.element.omit({ quoteIndex: true, executionAt: true }).extend({
    marketIndex: z.number().int().min(0).max(19), side: z.enum(['YES', 'NO']), executionAt: iso,
    maxAgeSeconds: z.number().int().nonnegative().max(604_800).default(0),
  }).strict()).min(1).max(100),
}).strict()

/** Freeze a curated virtual portfolio on independently acquired canonical evidence. */
export async function captureSharedDemo(db: Pick<Database, 'select'>, input: unknown, capturedAt = new Date().toISOString()) {
  const plan = sharedDemoPlan.parse(input)
  if (plan.trades.some((trade) => !plan.markets[trade.marketIndex] || trade.executionAt > capturedAt)) throw new Error('invalid_demo_trade_scope')
  const cutoff = new Date(capturedAt)
  const selected: DemoDataset['markets'] = []
  const quotes: DemoDataset['quotes'] = []
  const trades: DemoDataset['trades'] = []
  for (const [index, item] of plan.markets.entries()) {
    if (item.nativeMarket.startsWith('simulation:')) throw new Error('demo_native_identity_required')
    const [entry] = await db.select({ market: markets, event: events }).from(markets).innerJoin(events, eq(markets.eventId, events.id))
      .where(and(eq(markets.providerCode, item.provider), eq(markets.externalId, item.nativeMarket))).limit(1)
    if (!entry || !entry.market.settlementAssetCode) throw new Error('demo_native_identity_required')
    const legs = await db.select().from(instruments).where(eq(instruments.marketId, entry.market.id))
    // Forecast rounds use up/down legs; general Jupiter Prediction markets use yes/no.
    const sideFor = (outcome: string) => item.provider === 'jupiter' && ['up', 'down'].includes(outcome) ? outcome === 'up' ? 'yes' : 'no' : outcome
    if (legs.length !== 2 || new Set(legs.map((leg) => leg.outcomeType)).size !== 2
      || legs.some((leg) => !['yes', 'no'].includes(sideFor(leg.outcomeType) ?? '') || leg.settlementAssetCode !== entry.market.settlementAssetCode)) {
      throw new Error('demo_binary_instrument_required')
    }
    const journal = (await lifecycleAt(db, [entry.market.id], capturedAt, 501)).get(entry.market.id) ?? []
    if (journal.length > 500) throw new Error('demo_lifecycle_evidence_limit')
    const window = journal.at(-1)
    const proof = verifiedBinaryResolution(journal, item.provider, capturedAt)
    const resolved = proof?.resolution
    const resolution = resolved && window?.lifecycle === 'resolved' && resolved.knownAt <= proof.retrievedAt.toISOString() && legs.some((leg) => leg.externalId === resolved.winningInstrument) ? {
      knownAt: resolved.knownAt, winningInstrument: resolved.winningInstrument, unitPayout: resolved.unitPayout,
      evidence: { source: 'reviewed_provider_evidence' as const, reference: proof.revision, verifiedAt: proof.retrievedAt.toISOString() },
    } : undefined
    const lifecycle = window?.lifecycle ?? entry.market.lifecycle
    if (!['open', 'closed', 'resolved'].includes(lifecycle) || window?.conflict) throw new Error('demo_lifecycle_unverified')
    const scope = { provider: item.provider, nativeMarket: item.nativeMarket }
    const market = demoDatasetSchema.shape.markets.element.parse({ ...scope, nativeEvent: entry.event.externalId, asset: entry.market.settlementAssetCode,
      title: entry.market.title, eventTitle: entry.event.name, category: item.category ?? entry.market.category,
      lifecycle: lifecycle === 'open' && window?.tradingClosesAt && window.tradingClosesAt <= cutoff ? 'closed' : lifecycle,
      tradingOpensAt: window?.tradingOpensAt?.toISOString() ?? null, tradingClosesAt: window?.tradingClosesAt?.toISOString() ?? null,
      resolvesAt: window?.expectedResolutionAt?.toISOString() ?? null, retrievedAt: (window?.retrievedAt ?? entry.market.updatedAt).toISOString(),
      source: 'authorized_capture', ...(resolution ? { resolution } : {}), outcomes: legs.map((leg) => ({ instrument: leg.externalId, name: sideFor(leg.outcomeType)?.toUpperCase() })) })
    selected.push(market)
    const table = sharedMarketObservations
    for (const trade of plan.trades.filter((value) => value.marketIndex === index)) {
      const leg = legs.find((value) => sideFor(value.outcomeType) === trade.side.toLowerCase())!
      const through = new Date(trade.executionAt)
      const floor = new Date(+through - trade.maxAgeSeconds * 1000)
      const publicExecutionReference = item.provider === 'jupiter' ? and(eq(table.method, 'historical_execution'),
        eq(table.source, 'jupiter_trade_feed')) : undefined
      const archivedReference = or(inArray(table.method, ['historical_close', 'historical_sample']), publicExecutionReference)
      const eligible = await db.select().from(table).where(and(eq(table.instrumentId, leg.id), eq(table.asset, market.asset),
        or(archivedReference, eq(table.method, 'book_midpoint')), gte(table.effectiveAt, floor),
        lte(table.effectiveAt, through), lte(table.retrievedAt, cutoff),
        // A live midpoint is eligible only once it was retrieved; an archival close at its own observation time.
        or(archivedReference, lte(table.retrievedAt, through))))
        .orderBy(desc(table.effectiveAt), asc(table.revision)).limit(12)
      const row = eligible[0]
      if (!row || !row.observedAt && row.method !== 'book_midpoint' || eligible.length === 12 && eligible.at(-1)?.effectiveAt.getTime() === row.effectiveAt.getTime()
        || eligible.some((candidate) => candidate.effectiveAt.getTime() === row.effectiveAt.getTime()
          && !new Decimal(candidate.price).eq(row.price))) throw new Error('demo_historical_reference_missing_or_conflicting')
      const quoteIndex = quotes.length
      quotes.push({ ...scope, instrument: leg.externalId, price: new Decimal(row.price).toFixed(),
        method: row.method === 'historical_close' ? 'historical_close' : row.method === 'book_midpoint' ? 'book_midpoint' : 'historical_reference',
        source: 'authorized_capture', observedAt: row.observedAt?.toISOString() ?? null, retrievedAt: row.retrievedAt.toISOString(),
        canonicalEvidence: { source: row.source, revision: row.revision } })
      const { id, quantity, direction, assumedFee, executionAt } = trade
      trades.push({ id, quantity, direction, assumedFee, executionAt, quoteIndex })
    }
  }
  const byId = new Map(trades.map((row) => [row.id, row]))
  return parseDemoDataset({ evidenceKind: 'authorized_capture', capturedAt, capital: plan.capital,
    markets: selected, quotes, trades: plan.trades.map((row) => byId.get(row.id)) })
}
