import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { Decimal } from 'decimal.js'
import type { Database } from '../db/client.js'
import { instruments, markets, sharedMarketObservations, solanaExecutionEvidence } from '../db/schema.js'
import { digest } from '../accounting/decisions.js'
import type { JupiterPredictionService } from '../providers/jupiter/prediction.js'

async function registered(db: Database, externalIds: string[]) {
  if (!externalIds.length) return new Map<string, string>()
  const rows = await db.select({ id: instruments.id, externalId: instruments.externalId }).from(instruments)
    .innerJoin(markets, eq(markets.id, instruments.marketId))
    .where(and(eq(markets.providerCode, 'jupiter'), eq(instruments.settlementAssetCode, 'JUPUSD'), inArray(instruments.externalId, externalIds)))
  return new Map(rows.map((row) => [row.externalId, row.id]))
}

/**
 * Persists Jupiter's exchange-wide recent fills for registered markets as `historical_execution` observations.
 * Each row is the price of the side traded at its execution time. Executions are trade evidence, never marks.
 */
export async function collectJupiterTrades(db: Database, service: Pick<JupiterPredictionService, 'trades'>, signal: AbortSignal) {
  const { trades, retrievedAt, received } = await service.trades(signal)
  const known = await registered(db, [...new Set(trades.map((row) => row.marketId + ':' + row.side))])
  const rows = trades.flatMap((row) => {
    const instrumentId = known.get(row.marketId + ':' + row.side)
    return instrumentId ? [{ instrumentId, asset: 'JUPUSD', method: 'historical_execution', price: row.price, observedAt: row.executedAt,
      effectiveAt: row.executedAt, retrievedAt, source: 'jupiter_trade_feed', liquidity: null,
      revision: digest(['jupiter_trade_feed', String(row.tradeId)]) }] : []
  })
  const inserted = rows.length ? await db.insert(sharedMarketObservations).values(rows).onConflictDoNothing()
    .returning({ id: sharedMarketObservations.id }) : []
  return { received, matched: rows.length, inserted: inserted.length }
}

/**
 * Projects chain-verified, market-attributed Jupiter fills into `historical_execution` observations. The price is
 * the settled notional divided by contracts, rounded to the observation scale; the exact amounts stay in
 * `solana_execution_evidence`.
 */
export async function projectChainExecutions(db: Database, pageSize = 250, maxPages = 20) {
  let candidates = 0
  let inserted = 0
  // Newest first; the revision's unique index drops repeats, and a page that adds nothing ends the walk.
  for (let page = 0; page < maxPages; page++) {
    const rows = await db.select({ signature: solanaExecutionEvidence.signature, index: solanaExecutionEvidence.instructionIndex,
      market: solanaExecutionEvidence.nativeMarket, side: solanaExecutionEvidence.side, notional: solanaExecutionEvidence.notional,
      contracts: solanaExecutionEvidence.contracts, blockTime: solanaExecutionEvidence.blockTime, retrievedAt: solanaExecutionEvidence.retrievedAt })
      .from(solanaExecutionEvidence).where(and(eq(solanaExecutionEvidence.attribution, 'jupiter_history_attributed'),
        inArray(solanaExecutionEvidence.kind, ['buy_fill', 'sell_fill']), eq(solanaExecutionEvidence.transferVerified, true),
        sql`${solanaExecutionEvidence.blockTime} is not null and ${solanaExecutionEvidence.side} in ('yes', 'no')`))
      .orderBy(desc(solanaExecutionEvidence.retrievedAt), desc(solanaExecutionEvidence.id)).limit(pageSize).offset(page * pageSize)
    candidates += rows.length
    const known = await registered(db, [...new Set(rows.flatMap((row) => row.market && row.side ? [row.market + ':' + row.side] : []))])
    const values = rows.flatMap((row) => {
      const instrumentId = row.market && row.side ? known.get(row.market + ':' + row.side) : undefined
      if (!instrumentId || !row.notional || !row.contracts || new Decimal(row.contracts).isZero()) return []
      const price = new Decimal(row.notional).div(row.contracts).toDecimalPlaces(18)
      if (price.lte(0) || price.gte(1)) return []
      return [{ instrumentId, asset: 'JUPUSD', method: 'historical_execution', price: price.toFixed(), observedAt: row.blockTime!,
        effectiveAt: row.blockTime!, retrievedAt: row.retrievedAt, source: 'jupiter_chain_fill', liquidity: null,
        revision: digest(['jupiter_chain_fill', row.signature, String(row.index)]) }]
    })
    const added = values.length ? (await db.insert(sharedMarketObservations).values(values).onConflictDoNothing()
      .returning({ id: sharedMarketObservations.id })).length : 0
    inserted += added
    if (rows.length < pageSize || values.length > 0 && added === 0) break
  }
  return { candidates, inserted }
}
