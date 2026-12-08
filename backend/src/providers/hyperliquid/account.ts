import { and, eq, inArray } from 'drizzle-orm'
import { Decimal } from 'decimal.js'
import { z } from 'zod'
import type { Database } from '../../db/client.js'
import { instruments, markets, positionSnapshots } from '../../db/schema.js'
import type { NormalizedRecord, ProviderCapabilities } from '../../domain/model.js'
import { ProviderAdapterError, type FetchPageRequest, type ProviderAdapter, type ProviderPage } from '../adapter.js'
import type { HyperliquidOutcomes } from './outcomes.js'

const token = /^\+([1-9][0-9]{0,8}[01])$/
const coin = /^#([1-9][0-9]{0,8})([01])$/
const decimal = z.string().regex(/^-?\d{1,20}(?:\.\d{1,18})?$/)
const balance = z.object({ coin: z.string().regex(token), total: decimal.refine((value) => new Decimal(value).gte(0)) })
const fill = z.object({
  coin: z.string().regex(coin), px: decimal.refine((value) => new Decimal(value).gte(0) && new Decimal(value).lte(1)),
  sz: decimal.refine((value) => new Decimal(value).gt(0)), side: z.enum(['B', 'A']),
  tid: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  time: z.number().int().positive().max(4_102_444_800_000), fee: decimal.optional(), feeToken: z.string().max(64).optional(),
})

export class HyperliquidAccountAdapter implements ProviderAdapter {
  readonly capabilities: ProviderCapabilities = {
    providerCode: 'hyperliquid', displayName: 'Hyperliquid outcome wallet', adapterKind: 'production', accountKinds: ['public_wallet'],
    operations: { positions: 'supported', fills: 'supported', markets: 'unsupported', prices: 'unsupported',
      activity: 'unsupported', cash_balances: 'unsupported', cash_movements: 'unsupported', settlements: 'unsupported' },
    streams: [
      { name: 'positions', entities: ['positions'], strategy: 'full_refresh', snapshotSemantics: { positions: 'incremental' } },
      { name: 'fills', entities: ['fills'], strategy: 'full_refresh', snapshotSemantics: {} },
    ],
    pagination: 'unsupported', incrementalSync: 'unsupported',
  }

  constructor(private readonly db: Pick<Database, 'select'>, private readonly source: Pick<HyperliquidOutcomes, 'accountBalances' | 'accountFills'>) {}

  private async reviewedInstruments(candidates: string[]) {
    if (!candidates.length) return new Map<string, string>()
    const rows = await this.db.select({ instrument: instruments.externalId, side: instruments.outcomeType, market: markets.externalId })
      .from(instruments).innerJoin(markets, eq(instruments.marketId, markets.id))
      .where(and(eq(markets.providerCode, 'hyperliquid'), eq(markets.settlementAssetCode, 'USDC'),
        eq(instruments.settlementAssetCode, 'USDC'), inArray(instruments.externalId, [...new Set(candidates)]))).limit(2001)
    if (rows.length > 2000) throw new Error('hyperliquid_account_instrument_limit')
    return new Map(rows.flatMap((row) => {
      const match = coin.exec(row.instrument)
      return match?.[1] === row.market && (match[2] === '0' ? row.side === 'yes' : row.side === 'no')
        ? [[row.instrument, row.market] as const] : []
    }))
  }

  async fetchPage(request: FetchPageRequest): Promise<ProviderPage> {
    if (!request.providerAccountId || request.cursor !== null || request.checkpoint !== null
      || !['positions', 'fills'].includes(request.streamName)) throw new ProviderAdapterError('hyperliquid_account_scope_invalid', false)
    try {
      return request.streamName === 'positions' ? await this.positions(request) : await this.fills(request)
    } catch (error) {
      if (error instanceof ProviderAdapterError) throw error
      throw new ProviderAdapterError('hyperliquid_outcome_account_unavailable', true)
    }
  }

  private async positions(request: FetchPageRequest): Promise<ProviderPage> {
    const rows = await this.source.accountBalances(request.externalAccountId, request.signal)
    const observedAt = new Date().toISOString()
    const balances = new Map<string, string>()
    // Malformed or duplicate outcome inventory makes zero-by-absence unsafe.
    let incomplete = false
    for (const item of rows) {
      if (!item || typeof item !== 'object' || !('coin' in item) || typeof item.coin !== 'string' || !token.test(item.coin)) continue
      const row = balance.safeParse(item).data
      if (!row) { incomplete = true; continue }
      const instrument = '#' + row.coin.slice(1)
      if (balances.has(instrument)) throw new Error('hyperliquid_outcome_balance_duplicate')
      balances.set(instrument, new Decimal(row.total).toFixed())
    }
    const previous = await this.db.select({ id: instruments.externalId }).from(positionSnapshots)
      .innerJoin(instruments, eq(positionSnapshots.instrumentId, instruments.id))
      .where(and(eq(positionSnapshots.providerAccountId, request.providerAccountId!), eq(positionSnapshots.isCurrent, true))).limit(2001)
    if (previous.length > 2000) throw new Error('hyperliquid_account_instrument_limit')
    const candidates = [...balances.keys(), ...(incomplete ? [] : previous.map((row) => row.id))]
    const known = await this.reviewedInstruments(candidates)
    const records: NormalizedRecord[] = [...known].map(([instrument, market]) => ({
      kind: 'position', externalId: instrument, externalMarketId: market, externalInstrumentId: instrument,
      observedAt, quantity: balances.get(instrument) ?? '0', averageCostPrice: null, markPrice: null, markAt: null,
      settlementAssetCode: 'USDC', origin: 'provider_reported', reconciliationStatus: 'not_started',
      rawPayload: { source: 'spotClearinghouseState', outcomeToken: '+' + instrument.slice(1) },
    }))
    return { payload: records, nextCursor: null, checkpoint: null, coverage: { positions: {
      status: 'partial', sourceAsOf: observedAt, coverageStart: null, coverageEnd: null, reasonCode: 'registered_hyperliquid_outcomes_only',
    } }, diagnostics: { upstreamRowsReceived: rows.length, sourceRowsRetained: records.length, excludedRecords: rows.length - records.filter((record) =>
      record.kind === 'position' && balances.has(record.externalId)).length } }
  }

  private async fills(request: FetchPageRequest): Promise<ProviderPage> {
    const rows = await this.source.accountFills(request.externalAccountId, request.signal)
    const retrievedAt = new Date().toISOString()
    const parsed = rows.flatMap((item) => {
      const record = fill.safeParse(item).data
      return record && record.time <= Date.parse(retrievedAt) ? [record] : []
    })
    const known = await this.reviewedInstruments(parsed.map((row) => row.coin))
    const records: NormalizedRecord[] = parsed.flatMap((row) => {
      const market = known.get(row.coin)
      if (!market) return []
      // Only a nonnegative USDC fee is safe to put into the single-denomination normalized fee field.
      const reported = row.feeToken === 'USDC' && row.fee !== undefined && new Decimal(row.fee).gte(0)
      return [{ kind: 'fill', identityKind: 'provider_native', externalId: `${row.coin}:${row.tid}`,
        externalMarketId: market, externalInstrumentId: row.coin, direction: row.side === 'B' ? 'buy' : 'sell',
        occurredAt: new Date(row.time).toISOString(), quantity: row.sz, price: row.px, settlementAssetCode: 'USDC',
        feeAmount: reported ? row.fee! : null, feeStatus: reported ? 'reported' : 'unavailable', finality: 'provider_reported',
        rawPayload: { source: 'userFills', ...row } }]
    })
    return { payload: records, nextCursor: null, checkpoint: null, coverage: { fills: {
      status: 'partial', sourceAsOf: retrievedAt, coverageStart: null, coverageEnd: null, reasonCode: 'bounded_recent_registered_hyperliquid_fills',
    } }, diagnostics: { upstreamRowsReceived: rows.length, sourceRowsRetained: records.length, excludedRecords: rows.length - records.length } }
  }

  normalizePage(page: ProviderPage): NormalizedRecord[] { return page.payload as NormalizedRecord[] }
}
