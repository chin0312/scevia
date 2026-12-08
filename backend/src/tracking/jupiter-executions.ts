import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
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
  for (let page = 0; page < maxPages; page++) {
    const added = await db.transaction(async (tx) => {
      const rows = await tx.select({ id: solanaExecutionEvidence.id, signature: solanaExecutionEvidence.signature,
        index: solanaExecutionEvidence.instructionIndex, instrumentId: instruments.id, notional: solanaExecutionEvidence.notional,
        contracts: solanaExecutionEvidence.contracts, blockTime: solanaExecutionEvidence.blockTime, retrievedAt: solanaExecutionEvidence.retrievedAt })
        .from(solanaExecutionEvidence)
        .innerJoin(markets, and(eq(markets.providerCode, 'jupiter'), eq(markets.externalId, solanaExecutionEvidence.nativeMarket)))
        .innerJoin(instruments, and(eq(instruments.marketId, markets.id), eq(instruments.settlementAssetCode, 'JUPUSD'),
          sql`${instruments.externalId} = ${solanaExecutionEvidence.nativeMarket} || ':' || ${solanaExecutionEvidence.side}`))
        .where(and(eq(solanaExecutionEvidence.attribution, 'jupiter_instruction_verified'), isNull(solanaExecutionEvidence.instrumentId),
          inArray(solanaExecutionEvidence.kind, ['buy_fill', 'sell_fill']), eq(solanaExecutionEvidence.transferVerified, true),
          sql`${solanaExecutionEvidence.blockTime} is not null and ${solanaExecutionEvidence.notional} > 0
            and ${solanaExecutionEvidence.notional} < ${solanaExecutionEvidence.contracts}`))
        .orderBy(asc(solanaExecutionEvidence.retrievedAt), asc(solanaExecutionEvidence.id)).limit(pageSize)
        .for('update', { skipLocked: true })
      if (!rows.length) return { scanned: 0, inserted: 0 }
      const values = rows.map((row) => ({ instrumentId: row.instrumentId, asset: 'JUPUSD', method: 'historical_execution',
        price: new Decimal(row.notional!).div(row.contracts!).toDecimalPlaces(18).toFixed(),
        observedAt: row.blockTime!, effectiveAt: row.blockTime!, retrievedAt: row.retrievedAt,
        source: 'jupiter_chain_verified_fill', liquidity: null,
        revision: digest(['jupiter_chain_verified_fill', row.signature, String(row.index)]) }))
      const result = await tx.insert(sharedMarketObservations).values(values).onConflictDoNothing().returning({ id: sharedMarketObservations.id })
      await tx.update(solanaExecutionEvidence).set({ instrumentId: sql`(select instrument.id from ${instruments} instrument
        join ${markets} market on market.id = instrument.market_id where market.provider_code = 'jupiter'
        and market.external_id = ${solanaExecutionEvidence.nativeMarket} and instrument.settlement_asset_code = 'JUPUSD'
        and instrument.external_id = ${solanaExecutionEvidence.nativeMarket} || ':' || ${solanaExecutionEvidence.side})` })
        .where(inArray(solanaExecutionEvidence.id, rows.map((row) => row.id)))
      return { scanned: rows.length, inserted: result.length }
    })
    candidates += added.scanned
    inserted += added.inserted
    if (added.scanned < pageSize) break
  }
  return { candidates, inserted }
}
