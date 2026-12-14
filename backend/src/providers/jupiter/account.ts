import { and, eq } from 'drizzle-orm'
import { Decimal } from 'decimal.js'
import type { Database } from '../../db/client.js'
import { instruments, markets, positionSnapshots } from '../../db/schema.js'
import type { EntityCoverageReport, NormalizedRecord, ProviderCapabilities } from '../../domain/model.js'
import { ProviderAdapterError, type FetchPageRequest, type ProviderAdapter, type ProviderPage } from '../adapter.js'
import type { JupiterInventoryAdapter } from './adapter.js'
import type { ChainVerification } from '../solana/evidence.js'
import { verifyAndRecord } from '../solana/evidence.js'
import type { HeliusTransactions } from '../solana/helius.js'
import { jupiterMarketId, micro, type JupiterHistoryEvent, type JupiterPredictionService } from './prediction.js'

const maxPositionPages = 10

function lifecycle(status: string | null | undefined) {
  if (status === 'yes' || status === 'no') return 'resolved'
  if (status === 'open') return 'open'
  if (status === 'closed') return 'closed'
  return 'unknown'
}

/** Canonical market identity for a Jupiter-reported market. Outcomes are the YES and NO JUPUSD positions of that market. */
export function jupiterMarketRecord(row: Pick<JupiterHistoryEvent, 'marketId' | 'eventId' | 'marketMetadata' | 'eventMetadata'>): NormalizedRecord | null {
  if (!jupiterMarketId.safeParse(row.marketId).success || !row.eventId) return null
  const meta = row.marketMetadata
  const result = meta?.result === 'yes' || meta?.result === 'no' ? meta.result : null
  const closes = meta?.closeTime ?? row.eventMetadata?.closeTime ?? null
  const title = meta?.title?.trim() || row.marketId
  const eventName = row.eventMetadata?.title?.trim() || row.eventId
  return { kind: 'market', externalEventId: row.eventId, eventIdentityKind: 'provider_native', eventName, eventDescription: null,
    resolutionRules: null, eventLifecycle: lifecycle(meta?.status), eventResolvesAt: closes ? new Date(closes * 1000).toISOString() : null,
    externalMarketId: row.marketId, marketTitle: title === eventName ? title : eventName + ' — ' + title, marketLifecycle: lifecycle(meta?.status),
    settlementRules: null, settlementAssetCode: 'JUPUSD', eventSourceUpdatedAt: null, sourceUpdatedAt: null,
    outcomes: (['yes', 'no'] as const).map((side) => ({ externalId: row.marketId + ':' + side, name: side.toUpperCase(), outcomeType: side,
      payoutAmount: result === null ? null : result === side ? '1' : '0', settlementAssetCode: 'JUPUSD' })),
    rawPayload: { source: 'jupiter_prediction_history', upstreamProvider: meta?.provider ?? null, marketStatus: meta?.status ?? null, result } }
}

/**
 * Normalizes one owner's Jupiter Prediction history. Fills and settlements carry the program's finalized
 * signature and slot. Order creation, closure, failure and position updates are not financial facts here.
 * Cash refunds of unfilled deposits are outside this stream.
 */
export function normalizeJupiterHistory(events: JupiterHistoryEvent[], verification: ReadonlyMap<number, ChainVerification> = new Map()) {
  const records: NormalizedRecord[] = []
  const marketsSeen = new Map<string, NormalizedRecord>()
  let excluded = 0
  for (const row of events) {
    const market = jupiterMarketRecord(row)
    if (!market || row.isYes == null) { excluded++; continue }
    const instrument = row.marketId + ':' + (row.isYes ? 'yes' : 'no')
    const occurredAt = new Date(row.timestamp * 1000).toISOString()
    const chain = verification.get(row.id) ?? { status: 'not_checked' as const }
    const evidence = { source: 'jupiter_prediction_history', historyId: row.id, signature: row.signature, slot: row.slot,
      positionAccount: row.positionPubkey ?? null, orderAccount: row.orderPubkey ?? null, orderId: row.orderId || null, chainVerification: chain }
    if (row.eventType === 'order_filled') {
      const quantity = micro(row.filledContractsMicro)
      const price = chain.status === 'verified' && chain.executionPrice ? chain.executionPrice : micro(row.avgFillPriceUsd)
      if (row.isBuy == null || !quantity || !price || !new Decimal(quantity).gt(0) || new Decimal(price).lte(0) || new Decimal(price).gte(1)) { excluded++; continue }
      const fee = micro(row.feeUsd)
      records.push({ kind: 'fill', identityKind: 'provider_native', externalId: 'fill:' + row.id, externalMarketId: row.marketId,
        externalInstrumentId: instrument, direction: row.isBuy ? 'buy' : 'sell', occurredAt, quantity, price,
        ...(chain.status === 'verified' && chain.executionNotional ? { verifiedNotional: chain.executionNotional } : {}),
        feeAmount: fee !== null && new Decimal(fee).gte(0) ? fee : null, feeStatus: fee !== null && new Decimal(fee).gte(0) ? 'reported' : 'unavailable',
        settlementAssetCode: 'JUPUSD', finality: chain.status === 'verified' ? 'final' : 'provider_reported',
        rawPayload: { ...evidence, grossProceeds: micro(row.grossProceedsUsd), netProceeds: micro(row.netProceedsUsd),
          transferAmount: micro(row.transferAmountToken) } })
    } else if (row.eventType === 'payout_claimed' || row.eventType === 'position_lost') {
      const quantity = micro(row.contractsSettledMicro)
      const payout = row.eventType === 'position_lost' ? '0' : micro(row.payoutAmountUsd)
      if (!quantity || !new Decimal(quantity).gt(0) || payout === null || new Decimal(payout).lt(0)) { excluded++; continue }
      const fee = row.eventType === 'payout_claimed' ? micro(row.feeUsd) : null
      records.push({ kind: 'settlement', externalId: 'settlement:' + row.id, externalMarketId: row.marketId, externalInstrumentId: instrument,
        settledAt: occurredAt, quantity, payoutAmount: payout, assetCode: 'JUPUSD',
        feeAmount: fee !== null && new Decimal(fee).gte(0) ? fee : null, feeStatus: fee !== null && new Decimal(fee).gte(0) ? 'reported' : 'unavailable',
        rawPayload: { ...evidence, eventType: row.eventType, realizedPnl: micro(row.realizedPnl) } })
    } else continue
    marketsSeen.set(row.marketId, market)
  }
  return { records: [...marketsSeen.values(), ...records], excluded }
}

/**
 * Read-only Jupiter wallet adapter. Forecast outcome mints are verified on-chain through Helius. General
 * Jupiter Prediction positions (Polymarket- and Kalshi-intermediated, JUPUSD-settled) and their fills and
 * payouts come from Jupiter's owner-scoped API, with each market registered canonically from the same rows.
 */
export class JupiterAccountAdapter implements ProviderAdapter {
  readonly capabilities: ProviderCapabilities

  constructor(private readonly db: Database, private readonly forecast?: JupiterInventoryAdapter,
    private readonly prediction?: Pick<JupiterPredictionService, 'positions' | 'history'>,
    private readonly chain?: Pick<HeliusTransactions, 'transaction'>) {
    if (!forecast && !prediction) throw new Error('jupiter_account_source_required')
    this.capabilities = {
      providerCode: 'jupiter', displayName: 'Jupiter Prediction public wallet', adapterKind: 'production', accountKinds: ['public_wallet'],
      operations: { positions: 'supported', markets: 'unsupported', prices: 'unsupported',
        fills: prediction ? 'supported' : 'unsupported', activity: 'unsupported', cash_balances: 'unsupported',
        cash_movements: 'unsupported', settlements: prediction ? 'supported' : 'unsupported' },
      streams: [
        { name: 'positions', entities: ['positions'], ...(prediction ? { referenceEntities: ['markets' as const] } : {}),
          strategy: 'provider_checkpoint', snapshotSemantics: { positions: 'incremental' } },
        ...(prediction ? [{ name: 'history', entities: ['fills' as const, 'settlements' as const], referenceEntities: ['markets' as const],
          strategy: 'provider_checkpoint' as const, snapshotSemantics: {} }] : []),
      ],
      pagination: 'unsupported', incrementalSync: 'unsupported',
    }
  }

  async fetchPage(request: FetchPageRequest): Promise<ProviderPage> {
    if (!request.providerAccountId || request.cursor !== null && request.streamName !== 'history') throw new ProviderAdapterError('jupiter_account_scope_invalid', false)
    if (request.streamName === 'positions') return this.positions(request)
    if (request.streamName === 'history' && this.prediction) {
      try { return await this.history(request) } catch (error) {
        if (error instanceof ProviderAdapterError) throw error
        throw new ProviderAdapterError(error instanceof Error && error.message === 'jupiter_rate_limited' ? 'jupiter_rate_limited'
          : error instanceof Error && error.message === 'provider_budget_exceeded' ? 'provider_budget_exceeded' : 'jupiter_account_unavailable', true)
      }
    }
    throw new ProviderAdapterError('jupiter_account_scope_invalid', false)
  }

  private async positions(request: FetchPageRequest): Promise<ProviderPage> {
    const forecast = this.forecast ? await this.forecast.fetchPage(request) : null
    if (!this.prediction) return forecast!
    const owner = request.externalAccountId
    const rows = []
    let start: number | null = 0
    let received = 0
    try {
      for (let page = 0; start !== null && page < maxPositionPages; page++) {
        const result = await this.prediction.positions(owner, start, request.signal)
        rows.push(...result.positions)
        received += result.received
        start = result.nextStart
      }
    } catch (error) {
      throw new ProviderAdapterError(error instanceof Error && error.message === 'jupiter_rate_limited' ? 'jupiter_rate_limited' : 'jupiter_account_unavailable', true)
    }
    const complete = start === null && received === rows.length
    const observedAt = new Date().toISOString()
    const held = new Map<string, (typeof rows)[number]>()
    for (const row of rows) {
      if (!jupiterMarketId.safeParse(row.marketId).success) continue
      const id = row.marketId + ':' + row.side
      if (held.has(id)) throw new ProviderAdapterError('jupiter_position_duplicate', false)
      held.set(id, row)
    }
    // A general instrument absent from a complete listing is now zero. With an incomplete listing, absence proves nothing.
    const previous = complete ? await this.db.select({ id: instruments.externalId, market: markets.externalId }).from(positionSnapshots)
      .innerJoin(instruments, eq(positionSnapshots.instrumentId, instruments.id)).innerJoin(markets, eq(instruments.marketId, markets.id))
      .where(and(eq(positionSnapshots.providerAccountId, request.providerAccountId!), eq(positionSnapshots.isCurrent, true),
        eq(markets.providerCode, 'jupiter'), eq(instruments.settlementAssetCode, 'JUPUSD'))).limit(2001) : []
    if (previous.length > 2000) throw new ProviderAdapterError('jupiter_account_instrument_limit', false)
    const marketRecords = new Map<string, NormalizedRecord>()
    const positions: NormalizedRecord[] = [...held].map(([id, row]) => {
      const market = jupiterMarketRecord({ marketId: row.marketId, eventId: row.eventId ?? row.marketId, marketMetadata: row.marketMetadata ?? null,
        eventMetadata: row.eventMetadata ?? null })
      if (market) marketRecords.set(row.marketId, market)
      return { kind: 'position', externalId: id, externalMarketId: row.marketId, externalInstrumentId: id, observedAt,
        quantity: row.contracts, averageCostPrice: row.averagePrice, markPrice: null, markAt: null, settlementAssetCode: 'JUPUSD',
        origin: 'provider_reported', reconciliationStatus: 'not_started', providerStatus: row.claimed ? 'claimed' : row.claimable ? 'claimable' : null,
        redeemable: row.claimable ?? null,
        providerReported: { currentValue: row.value, realizedPnl: row.realizedPnl, unrealizedPnl: row.unrealizedPnl, totalPnl: null,
          entryCost: null, entryFees: row.feesPaid, totalCost: row.costBasis, totalSize: row.contracts, percentPnl: null },
        rawPayload: { source: 'jupiter_prediction_positions', positionAccount: row.position } }
    })
    for (const row of previous) {
      if (held.has(row.id)) continue
      positions.push({ kind: 'position', externalId: row.id, externalMarketId: row.market, externalInstrumentId: row.id, observedAt,
        quantity: '0', averageCostPrice: null, markPrice: null, markAt: null, settlementAssetCode: 'JUPUSD', origin: 'provider_reported',
        reconciliationStatus: 'not_started', rawPayload: { source: 'jupiter_prediction_positions', absentFromCompleteListing: true } })
    }
    const general: EntityCoverageReport = { status: complete ? 'complete' : 'partial', sourceAsOf: observedAt, coverageStart: null, coverageEnd: null,
      reasonCode: complete ? null : 'jupiter_position_listing_truncated' }
    const records = [...(forecast?.payload as NormalizedRecord[] | undefined ?? []), ...marketRecords.values(), ...positions]
    const forecastCoverage = forecast?.coverage.positions
    return { payload: records, nextCursor: null, checkpoint: forecast?.checkpoint ?? request.checkpoint,
      coverage: { positions: forecastCoverage ? { ...general, status: 'partial', reasonCode: forecastCoverage.reasonCode ?? general.reasonCode ?? null } : general },
      diagnostics: { upstreamRowsReceived: received, sourceRowsRetained: positions.length, excludedRecords: rows.length - held.size } }
  }

  /**
   * One Jupiter history page per call. History is newest-first, so resuming an offset after new events arrive
   * re-reads rows (deduplicated by history id) and never skips one. The durable checkpoint is the newest
   * history id of the last completed pass, capped below any row whose transaction was not yet finalized, so
   * that row is verified again on the next pass. A later pass stops at the first row at or below it.
   */
  private async history(request: FetchPageRequest): Promise<ProviderPage> {
    const parsed = request.cursor === null ? null : /^s(\d{1,6}):t(\d{1,15}):c(\d{1,15}|-)$/.exec(request.cursor)
    if (request.cursor !== null && !parsed) throw new ProviderAdapterError('jupiter_account_cursor_invalid', false)
    const position = parsed ? { start: Number(parsed[1]), top: Number(parsed[2]), cap: parsed[3] === '-' ? null : Number(parsed[3]) }
      : { start: 0, top: 0, cap: null as number | null }
    // `v3:<id>` checkpoints were written under instruction-level verification, verified notional and lost-position
    // attribution by stored position identity. A `v2:` or bare id comes from an earlier verification generation; it
    // is accepted but forces one full re-verification pass, which upgrades stored fills in place (same external ids)
    // and re-attributes their chain evidence.
    const checkpoint = request.checkpoint === null ? null : /^v3:(\d{1,15})$/.exec(request.checkpoint)
    if (request.checkpoint !== null && !checkpoint && !/^(?:v2:)?\d{1,15}$/.test(request.checkpoint)) throw new ProviderAdapterError('jupiter_account_checkpoint_invalid', false)
    const floor = checkpoint ? Number(checkpoint[1]) : 0
    const result = await this.prediction!.history(request.externalAccountId, position.start, request.signal)
    const fresh = result.events.filter((row) => row.id > floor)
    const verification = new Map<number, ChainVerification>()
    if (this.chain) {
      const pending = fresh.filter((row) => row.eventType === 'order_filled' || row.eventType === 'payout_claimed' || row.eventType === 'position_lost')
      for (let i = 0; i < pending.length; i += 3) {
        await Promise.all(pending.slice(i, i + 3).map(async (row) => {
          try { verification.set(row.id, await verifyAndRecord(this.db, this.chain!, row, request.signal)) }
          catch (error) {
            const code = error instanceof Error && /^[a-z_]{1,40}$/.test(error.message) ? error.message : 'chain_read_unavailable'
            verification.set(row.id, { status: 'not_finalized', reason: code })
          }
        }))
      }
    }
    const unfinished = [...verification].filter(([, item]) => item.status === 'not_finalized').map(([id]) => id - 1)
    const cap = unfinished.length ? Math.min(position.cap ?? Number.MAX_SAFE_INTEGER, ...unfinished) : position.cap
    const top = Math.max(position.top, ...result.events.map((row) => row.id))
    const reachedCheckpoint = result.events.some((row) => row.id <= floor)
    // A pass ends at the end of the venue's history, at the previous pass's checkpoint, or at the 20,000-row bound;
    // only the first two mean everything the venue returns has been read.
    const truncated = result.nextStart !== null && !reachedCheckpoint && position.start + result.received > 20_000
    const done = result.nextStart === null || reachedCheckpoint || truncated
    const { records, excluded } = normalizeJupiterHistory(fresh, verification)
    const unique = new Map(records.map((record) => [record.kind + ':' + (record.kind === 'market' ? record.externalMarketId : record.externalId), record]))
    const coverage: EntityCoverageReport = { status: done && !truncated ? 'complete' : 'partial', sourceAsOf: result.retrievedAt.toISOString(),
      coverageStart: null, coverageEnd: result.retrievedAt.toISOString(),
      reasonCode: truncated ? 'jupiter_history_row_limit' : done ? null : 'jupiter_history_pass_in_progress' }
    return { payload: [...unique.values()], nextCursor: done ? null : 's' + result.nextStart + ':t' + top + ':c' + (cap ?? '-'),
      checkpoint: done ? 'v3:' + Math.max(floor, Math.min(top, cap ?? top)) : request.checkpoint, coverage: { fills: coverage, settlements: coverage },
      diagnostics: { upstreamRowsReceived: result.received, sourceRowsRetained: unique.size, excludedRecords: excluded,
        invalidRecords: result.received - result.events.length } }
  }

  normalizePage(page: ProviderPage): NormalizedRecord[] { return page.payload as NormalizedRecord[] }
}
