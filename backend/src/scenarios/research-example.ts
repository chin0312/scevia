/* The Scenario Lab's curated research example: a versioned, reproducible hypothetical portfolio on real canonical
   prediction markets. Only the capital and the purchases are hypothetical. Markets are named by their venue-native
   identity and resolved to this database's canonical instruments; their prices are never part of the definition: the
   Lab freezes each market's archived reference at `referenceDate` through the normal scratch baseline, which applies
   the usual lifecycle and freshness rules. Variants are alternative purchase amounts over the same markets, evaluated
   by the scenario engine like any draft. Nothing here is a forecast or a recommendation. */
import { and, eq, inArray } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import type { Database } from '../db/client.js'
import { instruments, markets } from '../db/schema.js'
import { canonicalCategory } from '../tracking/classification.js'

export interface ResearchMarket { key: string; provider: 'polymarket' | 'kalshi' | 'hyperliquid' | 'jupiter'; nativeMarket: string }
export interface ResearchVariant { id: string; name: string; description: string; amounts: Record<string, string> }
export interface ResearchExample {
  id: string; version: string; name: string
  /** The cutoff whose archived references the example is frozen at (an explicit, past reference date). */
  referenceDate: string
  /** Virtual starting capital per venue, in that venue's settlement asset. */
  capital: Record<ResearchMarket['provider'], string>
  markets: ResearchMarket[]
  /** The first variant is the example itself; the others are alternatives to compare it with. */
  variants: ResearchVariant[]
}

export const RESEARCH_EXAMPLE: ResearchExample = {
  id: 'cross-venue-research', version: '2026-12-09.1', name: 'Cross-venue research example',
  referenceDate: '2026-12-09T16:00:00.000Z',
  capital: { polymarket: '600', kalshi: '600', hyperliquid: '300', jupiter: '200' },
  markets: [
    { key: 'btc-dip-40k', provider: 'polymarket', nativeMarket: '0x1e5564c1a2a6839cc2780a889437c63786a2c2ec5e95569b710ee659a3e8baa2' },
    { key: 'btc-dip-35k', provider: 'polymarket', nativeMarket: '0x2745c38ff0617cb345c1d2df19b4f74ea777508e07411e88eeb6ab3affcda2a2' },
    { key: 'japan-recession', provider: 'polymarket', nativeMarket: '0x8bc43739611f5d6e2c8b975b5f3a98425b8b1250995cb1c978ee722d2f075d3e' },
    { key: 'fed-hike-25', provider: 'kalshi', nativeMarket: 'KXFEDDECISION-27JAN-H25' },
    { key: 'hottest-year', provider: 'kalshi', nativeMarket: 'KXGTEMP-26-P0' },
    { key: 'arsenal-kalshi', provider: 'kalshi', nativeMarket: 'KXPREMIERLEAGUE-27-ARS' },
    { key: 'hype-50', provider: 'hyperliquid', nativeMarket: '60043' },
    { key: 'arsenal-hyperliquid', provider: 'hyperliquid', nativeMarket: '1473' },
    { key: 'newsom', provider: 'jupiter', nativeMarket: 'POLY-559652' },
  ],
  variants: [
    { id: 'balanced', name: 'Balanced across venues', description: 'The same amount on every market.',
      amounts: { 'btc-dip-40k': '100', 'btc-dip-35k': '100', 'japan-recession': '100', 'fed-hike-25': '100', 'hottest-year': '100',
        'arsenal-kalshi': '100', 'hype-50': '100', 'arsenal-hyperliquid': '100', newsom: '100' } },
    { id: 'crypto-downside', name: 'Crypto downside focus', description: 'Most of the capital on crypto price markets.',
      amounts: { 'btc-dip-40k': '250', 'btc-dip-35k': '250', 'japan-recession': '50', 'fed-hike-25': '50', 'hottest-year': '0',
        'arsenal-kalshi': '0', 'hype-50': '200', 'arsenal-hyperliquid': '0', newsom: '0' } },
    { id: 'macro-sports', name: 'Macro and sports focus', description: 'No crypto price markets.',
      amounts: { 'btc-dip-40k': '0', 'btc-dip-35k': '0', 'japan-recession': '150', 'fed-hike-25': '200', 'hottest-year': '150',
        'arsenal-kalshi': '150', 'hype-50': '0', 'arsenal-hyperliquid': '100', newsom: '100' } },
  ],
}

/** Jupiter lists a binary market's outcomes as up/down. */
const YES = { polymarket: ['yes'], kalshi: ['yes'], hyperliquid: ['yes'], jupiter: ['yes', 'up'] } as const

/** The example with each market resolved to this database's canonical YES instrument, or null where it isn't known. */
export async function resolveResearchExample(db: Pick<Database, 'select'>, example: ResearchExample,
  sampleCategory: (provider: string, nativeMarket: string, cutoff: string) => Promise<string | null>) {
  const rows = await db.select({ provider: markets.providerCode, native: markets.externalId, asset: markets.settlementAssetCode,
    category: markets.category, instrument: instruments.id, outcome: instruments.outcomeType })
    .from(markets).innerJoin(instruments, eq(instruments.marketId, markets.id))
    .where(and(inArray(markets.providerCode, [...new Set(example.markets.map((m) => m.provider))]),
      inArray(markets.externalId, example.markets.map((m) => m.nativeMarket))))
  const resolved = await Promise.all(example.markets.map(async (m) => {
    const legs = rows.filter((r) => r.provider === m.provider && r.native === m.nativeMarket && (YES[m.provider] as readonly string[]).includes(r.outcome ?? ''))
    const leg = legs.length === 1 ? legs[0]! : null
    const category = canonicalCategory(leg?.category ?? null) ?? canonicalCategory(await sampleCategory(m.provider, m.nativeMarket, example.referenceDate))
    return { ...m, instrument: leg?.instrument ?? null, asset: leg?.asset ?? null, category }
  }))
  return { id: example.id, version: example.version, name: example.name, referenceDate: example.referenceDate,
    capital: example.capital, markets: resolved, variants: example.variants,
    complete: resolved.every((m) => m.instrument && m.asset && m.category) }
}

export function registerResearchExample(app: FastifyInstance, db: Database,
  sampleCategory: (provider: string, nativeMarket: string, cutoff: string) => Promise<string | null>) {
  app.get('/scenario-examples/research', async () => resolveResearchExample(db, RESEARCH_EXAMPLE, sampleCategory))
}
