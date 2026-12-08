import { and, eq, inArray, like } from 'drizzle-orm'
import type { Database } from '../db/client.js'
import { instruments, markets } from '../db/schema.js'

type Read = Pick<Database, 'select'>
const simulated = /^simulation:[0-9a-f]{64}:(.+)$/

/**
 * Demo and Scenario workspaces hold simulation copies of native markets: `simulation:<catalog revision>:<native id>`
 * for the market and each outcome, in the same provider and settlement asset. Reviewed settlement facts
 * (binary rules, constraints, underlying mappings) are recorded once on the native market. This resolves each
 * simulation market to its exact native market and outcome pairing so those facts apply to the copy. A copy
 * without an exact native counterpart (provider, market id, asset and every outcome) resolves to nothing.
 */
export async function simulationNatives(db: Read, marketIds: string[]) {
  const result = new Map<string, { native: string; outcomes: Map<string, string> }>()
  if (!marketIds.length) return result
  const copies = await db.select({ id: markets.id, provider: markets.providerCode, external: markets.externalId, asset: markets.settlementAssetCode,
    instrument: instruments.id, leg: instruments.externalId }).from(markets).innerJoin(instruments, eq(instruments.marketId, markets.id))
    .where(and(inArray(markets.id, marketIds), like(markets.externalId, 'simulation:%')))
  const byMarket = new Map<string, typeof copies>()
  for (const row of copies) byMarket.set(row.id, [...(byMarket.get(row.id) ?? []), row])
  for (const [id, legs] of byMarket) {
    const first = legs[0]!
    const nativeId = simulated.exec(first.external)?.[1]
    if (!nativeId || !first.asset) continue
    const prefix = first.external.slice(0, first.external.length - nativeId.length)
    const nativeLegs = await db.select({ market: markets.id, instrument: instruments.id, leg: instruments.externalId }).from(markets)
      .innerJoin(instruments, eq(instruments.marketId, markets.id))
      .where(and(eq(markets.providerCode, first.provider), eq(markets.externalId, nativeId), eq(markets.settlementAssetCode, first.asset)))
    const native = new Set(nativeLegs.map((row) => row.market))
    if (native.size !== 1 || nativeLegs.length !== legs.length) continue
    const outcomes = new Map<string, string>()
    for (const leg of legs) {
      const match = nativeLegs.find((row) => prefix + row.leg === leg.leg)
      if (match) outcomes.set(match.instrument, leg.instrument)
    }
    if (outcomes.size === legs.length) result.set(id, { native: [...native][0]!, outcomes })
  }
  return result
}

/** Native market id → simulation market ids, for translating native-keyed reviewed facts back onto held copies. */
export function nativeToSimulation(map: Awaited<ReturnType<typeof simulationNatives>>) {
  const reverse = new Map<string, string[]>()
  for (const [copy, { native }] of map) reverse.set(native, [...(reverse.get(native) ?? []), copy])
  return reverse
}
