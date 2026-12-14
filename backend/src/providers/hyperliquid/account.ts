import { and, eq, inArray } from 'drizzle-orm'
import { Decimal } from 'decimal.js'
import { z } from 'zod'
import type { Database } from '../../db/client.js'
import { instruments, markets, positionSnapshots } from '../../db/schema.js'
import type { NormalizedRecord, ProviderCapabilities } from '../../domain/model.js'
import { ProviderAdapterError, type FetchPageRequest, type ProviderAdapter, type ProviderPage } from '../adapter.js'
import { hyperliquidMarketRecord, type HyperliquidOutcomes } from './outcomes.js'

const token = /^\+([1-9][0-9]{0,8}[01])$/
const coin = /^#([1-9][0-9]{0,8})([01])$/
const decimal = z.string().regex(/^-?\d{1,20}(?:\.\d{1,18})?$/)
const balance = z.object({ coin: z.string().regex(token), total: decimal.refine((value) => new Decimal(value).gte(0)) })
/** Fills per `userFillsByTime` reply, and the venue's retained history per account. */
const FILL_PAGE = 2000
/** Fills per normalized page: with one market record each at most, a page stays within the ingestion record limit. */
const FILL_CHUNK = 240
/** How long a full reply is cut into further pages before it's read again. */
const REPLY_REUSE_MS = 60_000
const FILL_RETENTION = 10_000
/** Each incremental pass starts this far before the last fill read, so late-arriving fills are read again. */
const FILL_OVERLAP_MS = 24 * 3_600_000
const fill = z.object({
  coin: z.string().regex(coin), px: decimal.refine((value) => new Decimal(value).gte(0) && new Decimal(value).lte(1)),
  sz: decimal.refine((value) => new Decimal(value).gt(0)), side: z.enum(['B', 'A']),
  tid: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  time: z.number().int().positive().max(4_102_444_800_000), fee: decimal.optional(), feeToken: z.string().max(64).optional(),
  dir: z.string().max(64).optional(),
  /** The account's position in the outcome before this fill: it orders fills that share a millisecond. */
  startPosition: decimal.optional(),
})

export class HyperliquidAccountAdapter implements ProviderAdapter {
  /** The latest full fill reply per account, for the pages cut from it (Hyperliquid weighs each reply by its size). */
  private readonly replies = new Map<string, { at: number; start: number; timed: { item: unknown; time: number }[] }>()
  readonly capabilities: ProviderCapabilities = {
    providerCode: 'hyperliquid', displayName: 'Hyperliquid outcome wallet', adapterKind: 'production', accountKinds: ['public_wallet'],
    operations: { positions: 'supported', fills: 'supported', markets: 'unsupported', prices: 'unsupported',
      activity: 'unsupported', cash_balances: 'unsupported', cash_movements: 'unsupported', settlements: 'supported' },
    streams: [
      { name: 'positions', entities: ['positions'], referenceEntities: ['markets'], strategy: 'full_refresh', snapshotSemantics: { positions: 'incremental' } },
      { name: 'fills', entities: ['fills', 'settlements'], referenceEntities: ['markets'], strategy: 'provider_checkpoint', snapshotSemantics: {} },
    ],
    pagination: 'supported', incrementalSync: 'supported',
  }

  constructor(private readonly db: Pick<Database, 'select'>, private readonly source: Pick<HyperliquidOutcomes, 'accountBalances' | 'accountFillsByTime'>
    & Partial<Pick<HyperliquidOutcomes, 'supportedOutcomes'>>) {}

  /**
   * Outcome instruments mapped to their market: those already registered, then those Hyperliquid lists in a supported
   * family, whose market records are returned to register with the page. Anything else stays unmapped.
   */
  private async mapInstruments(candidates: string[], signal: AbortSignal) {
    const known = await this.reviewedInstruments(candidates)
    const missing = new Set(candidates.filter((id) => !known.has(id)))
    const markets: NormalizedRecord[] = []
    if (missing.size && this.source.supportedOutcomes) {
      const retrievedAt = new Date()
      for (const row of await this.source.supportedOutcomes(signal)) {
        if (!row.outcomes.some((leg) => missing.has(leg.id))) continue
        markets.push(hyperliquidMarketRecord(row, row.deadline <= retrievedAt ? 'closed' : 'unknown', retrievedAt))
        for (const leg of row.outcomes) if (missing.has(leg.id)) known.set(leg.id, row.id)
      }
    }
    return { known, markets }
  }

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
    if (!request.providerAccountId || !['positions', 'fills'].includes(request.streamName)
      || request.streamName === 'positions' && (request.cursor !== null || request.checkpoint !== null)) throw new ProviderAdapterError('hyperliquid_account_scope_invalid', false)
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
    const { known, markets } = await this.mapInstruments(candidates, request.signal)
    // Held outcome tokens no supported market accounts for. USDC and ordinary spot balances are outside this stream.
    const unmapped = [...balances].filter(([instrument, quantity]) => !known.has(instrument) && new Decimal(quantity).gt(0)).length
    const records: NormalizedRecord[] = [...markets, ...[...known].map(([instrument, market]): NormalizedRecord => ({
      kind: 'position', externalId: instrument, externalMarketId: market, externalInstrumentId: instrument,
      observedAt, quantity: balances.get(instrument) ?? '0', averageCostPrice: null, markPrice: null, markAt: null,
      settlementAssetCode: 'USDC', origin: 'provider_reported', reconciliationStatus: 'not_started',
      rawPayload: { source: 'spotClearinghouseState', outcomeToken: '+' + instrument.slice(1) },
    }))]
    const complete = !incomplete && unmapped === 0
    return { payload: records, nextCursor: null, checkpoint: null, coverage: { positions: {
      status: complete ? 'complete' : 'partial', sourceAsOf: observedAt, coverageStart: null, coverageEnd: null,
      reasonCode: complete ? null : incomplete ? 'hyperliquid_outcome_balance_malformed' : 'hyperliquid_outcome_market_unsupported',
    } }, diagnostics: { upstreamRowsReceived: rows.length, sourceRowsRetained: records.length - markets.length, excludedRecords: unmapped } }
  }

  /**
   * One `userFillsByTime` reply per page, oldest first. A full reply continues from its last fill's time (that
   * millisecond is read again; fills are deduplicated by trade id). The checkpoint is the newest fill time of the last
   * completed pass and whether that pass saw the account's whole retained history: a first pass from time 0 that read
   * fewer than the venue's 10,000 retained fills did. Later passes start a day before the checkpoint.
   */
  private async fills(request: FetchPageRequest): Promise<ProviderPage> {
    const cursor = request.cursor === null ? null : /^t(\d{1,15}):n(\d{1,9}):h(\d{1,15}):s([cw]):x(\d{1,9})$/.exec(request.cursor)
    const saved = request.checkpoint === null ? null : /^v3:(\d{1,15}):([cw])$/.exec(request.checkpoint)
    if (request.cursor !== null && !cursor) throw new ProviderAdapterError('hyperliquid_fill_cursor_invalid', false)
    // A pass registers every supported market it meets, so a later pass has nothing earlier to recover. An earlier
    // checkpoint generation (`v1:`, written before markets were registered from fills; `v2:`, before fills were recorded
    // as confirmed L1 state with the position each started from) or an unknown one starts a full pass, which updates the
    // stored fills in place.
    const pass = cursor ? { start: Number(cursor[1]), read: Number(cursor[2]), newest: Number(cursor[3]), from: cursor[4] as 'c' | 'w', unmapped: Number(cursor[5]) }
      : saved ? { start: Math.max(0, Number(saved[1]) - FILL_OVERLAP_MS), read: 0, newest: Number(saved[1]), from: saved[2] as 'c' | 'w', unmapped: 0 }
        : { start: 0, read: 0, newest: 0, from: 'c' as 'c' | 'w', unmapped: 0 }
    // A reply holds up to FILL_PAGE fills but a page keeps FILL_CHUNK, so the next page is cut from the same recent reply
    // while it still holds more than a page from the new start (every millisecond before its last is whole in it).
    const cached = this.replies.get(request.externalAccountId)
    const reuse = cached && Date.now() - cached.at < REPLY_REUSE_MS && cached.start <= pass.start
      ? cached.timed.filter((row) => row.time >= pass.start) : null
    let reply: unknown[]
    let timed: { item: unknown; time: number }[]
    if (reuse && reuse.length > FILL_CHUNK) { timed = reuse; reply = reuse }
    else {
      reply = await this.source.accountFillsByTime(request.externalAccountId, pass.start, request.signal)
      timed = reply.flatMap((item) => {
        const time = item && typeof item === 'object' && 'time' in item ? item.time : null
        return typeof time === 'number' && Number.isSafeInteger(time) && time >= pass.start ? [{ item, time }] : []
      }).sort((left, right) => left.time - right.time)
      this.replies.delete(request.externalAccountId)
      if (reply.length >= FILL_PAGE) {
        if (this.replies.size >= 100) this.replies.delete(this.replies.keys().next().value!)
        this.replies.set(request.externalAccountId, { at: Date.now(), start: pass.start, timed })
      }
    }
    const retrievedAt = new Date().toISOString()
    // A page keeps whole milliseconds and at most FILL_CHUNK fills (with their markets, within the page record limit);
    // the next page starts at the first millisecond left out. A millisecond holding more than a page is cut, and the
    // rest of it skipped.
    let consumed = timed
    let next: number | null = null
    let stalled = false
    if (timed.length > FILL_CHUNK) {
      const boundary = timed[FILL_CHUNK]!.time
      const before = timed.filter((row) => row.time < boundary)
      if (before.length) { consumed = before; next = boundary } else {
        consumed = timed.slice(0, FILL_CHUNK); next = boundary + 1; stalled = true
      }
    } else if (reply.length >= FILL_PAGE) {
      // A full reply whose fills mostly lack a time: continue after the newest one.
      next = (timed.at(-1)?.time ?? pass.start) + 1; stalled = true
    }
    const parsed = consumed.flatMap(({ item }) => {
      const record = fill.safeParse(item).data
      return record && record.time <= Date.parse(retrievedAt) ? [record] : []
    })
    const { known, markets } = await this.mapInstruments([...new Set(parsed.map((row) => row.coin))], request.signal)
    const fills: NormalizedRecord[] = parsed.flatMap((row): NormalizedRecord[] => {
      const market = known.get(row.coin)
      if (!market) return []
      const occurredAt = new Date(row.time).toISOString()
      if (row.dir === 'Settlement') {
        // The venue converts a settled outcome token into USDC at the settlement fraction, as a settlement fill of the
        // account itself: quantity settled, rate (the fill price) and the payout received with it.
        if (row.side !== 'A') return []
        return [{ kind: 'settlement', externalId: `${row.coin}:${row.tid}`, externalMarketId: market, externalInstrumentId: row.coin,
          settledAt: occurredAt, quantity: row.sz, payoutAmount: new Decimal(row.px).mul(row.sz).toFixed(), assetCode: 'USDC',
          feeAmount: null, feeStatus: 'unavailable',
          rawPayload: { source: 'userFillsByTime', ...row, settlementEvidence: { status: 'verified', kind: 'hyperliquid_settlement_fill', rate: new Decimal(row.px).toFixed() } } }]
      }
      // Only a nonnegative USDC fee is safe to put into the single-denomination normalized fee field.
      const reported = row.feeToken === 'USDC' && row.fee !== undefined && new Decimal(row.fee).gte(0)
      return [{ kind: 'fill', identityKind: 'provider_native', externalId: `${row.coin}:${row.tid}`,
        externalMarketId: market, externalInstrumentId: row.coin, direction: row.side === 'B' ? 'buy' : 'sell',
        occurredAt, quantity: row.sz, price: row.px, settlementAssetCode: 'USDC',
        // Read from the L1's committed state (HyperBFT blocks are final once committed), with its transaction hash and trade id.
        feeAmount: reported ? row.fee! : null, feeStatus: reported ? 'reported' : 'unavailable', finality: 'confirmed',
        rawPayload: { source: 'userFillsByTime', ...row } }]
    })
    const records = [...markets, ...fills]
    // Outcome fills no supported market accounts for (perpetual and spot fills are outside this stream).
    const unmapped = pass.unmapped + parsed.filter((row) => !known.has(row.coin)).length
    const read = pass.read + consumed.length
    const newest = Math.max(pass.newest, ...consumed.map((row) => row.time))
    const done = next === null || read >= FILL_RETENTION * 2
    // The pass saw the whole retained history only from a complete start, without a skipped millisecond, and below the
    // venue's retention (beyond it, older fills are gone).
    const whole = pass.from === 'c' && !stalled && read < FILL_RETENTION
    const from = whole ? 'c' : 'w'
    return { payload: records,
      nextCursor: done ? null : `t${next}:n${read}:h${newest}:s${from}:x${unmapped}`,
      checkpoint: done ? `v3:${newest}:${from}` : request.checkpoint,
      coverage: { fills: { status: done && whole && unmapped === 0 ? 'complete' : 'partial', sourceAsOf: retrievedAt, coverageStart: null, coverageEnd: retrievedAt,
        reasonCode: !done ? 'hyperliquid_fill_pass_in_progress' : !whole ? 'hyperliquid_fill_history_window'
          : unmapped ? 'hyperliquid_outcome_market_unsupported' : null } },
      diagnostics: { upstreamRowsReceived: consumed.length, sourceRowsRetained: fills.length, excludedRecords: consumed.length - fills.length } }
  }

  normalizePage(page: ProviderPage): NormalizedRecord[] { return page.payload as NormalizedRecord[] }
}
