import type { OrderFillEvidence, PolymarketCollateralReader } from './collateral.js'
import { createHash } from 'node:crypto'
import { Decimal } from 'decimal.js'
import { z } from 'zod'
import { normalizedRecordSchema, type EntityCoverageReport, type NormalizedRecord, type ProviderCapabilities } from '../../domain/model.js'
import { ProviderAdapterError, type FetchPageRequest, type ProviderAdapter, type ProviderPage } from '../adapter.js'
import { decimalString, PolymarketHttpClient, PolymarketRequestError } from './http.js'
import { PolygonPositionLedger, baseUnits, polygonPositionManager } from './position-ledger.js'
import { positionTransactionSchema, resolutionEvidence, resolutionEvidenceSchema, verifyPositionTransaction,
  type PositionTransactionEvidence, type ResolutionEvidence } from './position-evidence.js'

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/
const TOKEN_ID_PATTERN = /^\d{1,100}$/
const PAGE_SIZE = 100
/** Trades per page when each transaction's receipt is verified: the receipt reads must fit one page's time budget. */
const VERIFIED_TRADES_PAGE_SIZE = 25
const RECEIPT_CONCURRENCY = 8
/** Activity and resolution rows per page when position conversions and settlements are verified on chain. */
const VERIFIED_POSITION_PAGE_SIZE = 10
/** On-chain work per page, so each page stays well inside the page timeout; the rest is read on a later page or pass. */
const POSITION_CHAIN_BUDGET_MS = 6_000
/** Time a page keeps after its chain work for metadata reads and returning. */
const POSITION_CHAIN_MARGIN_MS = 1_500
const chainBudget = (request: FetchPageRequest) => Math.min(POSITION_CHAIN_BUDGET_MS, (request.deadline ?? Number.POSITIVE_INFINITY) - Date.now() - POSITION_CHAIN_MARGIN_MS)
const POSITION_CONVERSIONS = new Set(['REDEEM', 'SPLIT', 'MERGE', 'DEPOSIT', 'WITHDRAWAL'])
/** Activity verification version: 2 adds deposits and withdrawals, so a window saved at 1 is read again once. */
const ACTIVITY_VERIFICATION = 2
const RESOLUTION_RETRY = 'again:'
const RESOLUTION_CLOSED = 'closed:'
const RESOLUTION_CONCURRENCY = 2
const RESOLUTION_MIN_BUDGET_MS = 1000
/** A page to read again; the attempt time keeps the cursor advancing. */
const retryCursor = (cursor: string | null) => `${RESOLUTION_RETRY}${Date.now()}:${cursor ?? ''}`
const HISTORY_OVERLAP_SECONDS = 7 * 24 * 60 * 60

const envelopeSchema = z.object({
  data: z.union([z.array(z.record(z.string(), z.unknown())), z.null()]),
  pagination: z.object({ next_cursor: z.string().max(4096).nullable().optional() }).passthrough().optional(),
}).passthrough()

const tokenEnvelopeSchema = z.object({
  data: z.array(z.record(z.string(), z.unknown())).nullable(),
}).passthrough()

interface TimeWindow {
  start: number
  end: number
  /** The window was read with on-chain verification, at this version (`true` is version 1). Trades verify fills (1);
   *  activity verifies conversions (1) and, from version 2, deposits and withdrawals. */
  verified?: true | number
  /** Trades: the earliest fill time whose verification a later pass must retry (not yet finalized, chain unreadable). */
  hold?: number
}

const resolvedHoldingSchema = z.object({ ledger: z.enum(['ctf', 'pm']), quantity: z.string().regex(/^\d{1,40}\.\d{6}$/),
  finalizedBlock: z.string().regex(/^\d{1,20}$/), finalizedBlockHash: z.string().regex(/^0x[0-9a-f]{64}$/), resolution: resolutionEvidenceSchema }).strict()
type ResolvedHolding = z.infer<typeof resolvedHoldingSchema>

const chainEvidenceSchema: z.ZodType<OrderFillEvidence> = z.union([
  z.object({ status: z.literal('verified'), blockNumber: z.string().regex(/^\d{1,20}$/), blockHash: z.string().regex(/^0x[0-9a-f]{64}$/),
    fills: z.array(z.object({ generation: z.enum(['v1', 'v2']), exchange: z.string().regex(/^0x[0-9a-f]{40}$/), logIndex: z.string().regex(/^\d{1,10}$/),
      instrument: z.string().regex(TOKEN_ID_PATTERN), side: z.enum(['BUY', 'SELL']), quantity: z.string().regex(/^\d{1,40}\.\d{6}$/),
      grossCollateral: z.string().regex(/^\d{1,40}\.\d{6}$/), fee: z.string().regex(/^\d{1,40}\.\d{6}$/) }).strict()).max(500) }).strict(),
  z.object({ status: z.enum(['not_finalized', 'failed']), reason: z.string().regex(/^[a-z0-9_]{1,64}$/) }).strict(),
])

interface PagePayload {
  stream: 'positions' | 'closed_positions' | 'trades' | 'activity' | 'polygon_resolutions'
  positionStatus?: 'OPEN' | 'CLOSED'
  rows: Record<string, unknown>[]
  tokenRows: Record<string, unknown>[]
  retrievedAt: string
  /** Trades: finalized-receipt evidence of the wallet's order fills, by transaction hash. */
  chain?: Record<string, OrderFillEvidence>
  /** Activity: verified REDEEM, SPLIT and MERGE transactions, by transaction hash. */
  positionChain?: Record<string, PositionTransactionEvidence>
  /** Resolutions: resolved positions the wallet still holds in a finalized block, by token id. */
  resolutions?: Record<string, ResolvedHolding>
}

export class PolymarketAdapter implements ProviderAdapter {
  readonly capabilities: ProviderCapabilities = {
    providerCode: 'polymarket',
    displayName: 'Polymarket public wallet',
    adapterKind: 'production',
    accountKinds: ['public_wallet'],
    operations: {
      markets: 'supported',
      fills: 'supported',
      activity: 'supported',
      cash_movements: 'supported',
      settlements: 'unsupported',
      positions: 'supported',
      cash_balances: 'unsupported',
      prices: 'supported',
    },
    streams: [
      {
        name: 'positions',
        entities: ['positions', 'prices'],
        referenceEntities: ['markets'],
        auxiliaryEntities: ['activity'],
        strategy: 'full_refresh',
        snapshotSemantics: { positions: 'incremental' },
      },
      {
        name: 'closed_positions',
        entities: [],
        auxiliaryEntities: ['activity'],
        strategy: 'provider_checkpoint',
        snapshotSemantics: {},
      },
      {
        name: 'trades',
        entities: ['markets', 'fills'],
        auxiliaryEntities: ['activity'],
        strategy: 'provider_checkpoint',
        snapshotSemantics: {},
      },
      {
        name: 'activity',
        entities: ['activity', 'cash_movements'],
        strategy: 'provider_checkpoint',
        snapshotSemantics: {},
      },
    ],
    pagination: 'supported',
    incrementalSync: 'supported',
  }

  private readonly ledger?: PolygonPositionLedger

  constructor(private readonly client = new PolymarketHttpClient(), private readonly collateral?: PolymarketCollateralReader) {
    if (collateral) {
      this.ledger = new PolygonPositionLedger(collateral)
      // Redemptions and resolutions are settled from the outcome-token ledgers; splits and merges convert collateral.
      this.capabilities.operations.settlements = 'supported'
      const activity = this.capabilities.streams.find((stream) => stream.name === 'activity')!
      activity.auxiliaryEntities = ['settlements']
      activity.referenceEntities = ['markets']
      // Before trade history: whether a held position has already resolved decides what's open now.
      this.capabilities.streams.splice(this.capabilities.streams.findIndex((stream) => stream.name === 'trades'), 0,
        { name: 'polygon_resolutions', entities: ['settlements'], referenceEntities: ['markets'], strategy: 'full_refresh', snapshotSemantics: {}, current: true })
      this.capabilities.operations.cash_balances = 'supported'
      this.capabilities.streams.unshift({ name: 'polygon_pusd_balance', entities: ['cash_balances'], strategy: 'full_refresh',
        snapshotSemantics: { cash_balances: 'complete' } })
    }
  }

  async fetchPage(request: FetchPageRequest): Promise<ProviderPage> {
    if (!ADDRESS_PATTERN.test(request.externalAccountId)) {
      throw new ProviderAdapterError('invalid_polymarket_wallet_address', false)
    }
    try {
      if (request.streamName === 'polygon_pusd_balance' && this.collateral) {
        const record = await this.collateral.balance(request.externalAccountId, request.signal)
        return { payload: [record], nextCursor: null, checkpoint: null,
          coverage: { cash_balances: { status: 'complete', sourceAsOf: record.kind === 'cash_balance' ? record.observedAt : null,
            reasonCode: 'polygon_finalized_pusd_wallet_balance_only' } } }
      }
      if (request.streamName === 'positions' || request.streamName === 'closed_positions') return await this.fetchPositions(request)
      if (request.streamName === 'trades') return await this.fetchTrades(request)
      if (request.streamName === 'activity') return await this.fetchActivity(request)
      if (request.streamName === 'polygon_resolutions' && this.ledger) return await this.fetchResolutions(request)
      throw new ProviderAdapterError('unknown_polymarket_stream', false)
    } catch (error) {
      if (error instanceof ProviderAdapterError) throw error
      if (error instanceof PolymarketRequestError) {
        throw new ProviderAdapterError(error.code, error.retryable, error.retryAfterMs)
      }
      throw new ProviderAdapterError('polymarket_provider_response_invalid', false)
    }
  }

  normalizePage(page: ProviderPage, streamName: string): NormalizedRecord[] {
    if (streamName === 'polygon_pusd_balance') return z.array(normalizedRecordSchema).parse(page.payload)
    const parsedPayload = z.object({
      stream: z.enum(['positions', 'closed_positions', 'trades', 'activity', 'polygon_resolutions']),
      positionStatus: z.enum(['OPEN', 'CLOSED']).optional(),
      rows: z.array(z.record(z.string(), z.unknown())).max(PAGE_SIZE),
      tokenRows: z.array(z.record(z.string(), z.unknown())).max(PAGE_SIZE * 4),
      retrievedAt: z.string().datetime({ offset: true }),
      chain: z.record(z.string().regex(/^0x[0-9a-f]{64}$/), chainEvidenceSchema).optional(),
      positionChain: z.record(z.string().regex(/^0x[0-9a-f]{64}$/), positionTransactionSchema).optional(),
      resolutions: z.record(z.string().regex(TOKEN_ID_PATTERN), resolvedHoldingSchema).optional(),
    }).strict().safeParse(page.payload)
    if (!parsedPayload.success || parsedPayload.data.stream !== streamName) {
      throw new ProviderAdapterError('invalid_provider_payload', false)
    }
    const { rows, tokenRows, retrievedAt } = parsedPayload.data
    const records: unknown[] = []
    let sourceRowsRetained = 0
    let invalidRecords = 0

    if (streamName === 'polygon_resolutions') {
      const resolutions = parsedPayload.data.resolutions ?? {}
      for (const row of rows) {
        const tokenId = nonEmptyString(row.token_id)
        const holding = tokenId ? resolutions[tokenId] : undefined
        const market = holding ? marketFromPosition(row) : null
        if (!holding || !market || nonEmptyString(row.condition_id)?.toLowerCase() !== holding.resolution.condition) continue
        records.push(market, resolutionSettlement(holding.resolution, holding.quantity,
          { source: 'finalized_balance', block: holding.finalizedBlock, blockHash: holding.finalizedBlockHash }, nonEmptyString(row.condition_id)!))
        sourceRowsRetained += 1
      }
    } else if (streamName === 'positions' || streamName === 'closed_positions') {
      for (const row of rows) {
        const historical = streamName === 'closed_positions'
          || parsedPayload.data.positionStatus === 'CLOSED'
          || nonEmptyString(row.status)?.toUpperCase() === 'CLOSED'
        const market = historical ? null : marketFromPosition(row)
        if (market) records.push(market)
        const position = historical ? null : positionFromProviderRow(row, retrievedAt, parsedPayload.data.positionStatus)
        if (position) {
          sourceRowsRetained += 1
          records.push(position)
          const price = priceFromPosition(row, retrievedAt)
          if (price) records.push(price)
        } else {
          const unresolved = hasRetainableSourceEvidence(row)
            ? activityFactFromRow(row, 'unresolved', historical ? 'historical_closure_not_current_balance' : 'position_fields_invalid',
              'positions', historical ? 'POSITION_CLOSURE' : 'POSITION_UNRESOLVED')
            : null
          if (unresolved) {
            records.push({
              ...unresolved,
              rawPayload: { ...(unresolved.rawPayload as Record<string, unknown>), ...minimalPositionPayload(row) },
            })
            sourceRowsRetained += 1
          } else invalidRecords += 1
        }
      }
    } else if (streamName === 'trades') {
      const tokensById = new Map(tokenRows.flatMap((token) => {
        const tokenId = nonEmptyString(token.token_id)
        return tokenId ? [[tokenId, token] as const] : []
      }))
      const emittedMarkets = new Set<string>()
      const aggregated = aggregateTransactionFills(rows)
      const verification = parsedPayload.data.chain ? verifyTransactionFills(aggregated, parsedPayload.data.chain) : new Map()
      for (const row of aggregated) {
        const tokenId = nonEmptyString(row.token_id)
        const token = tokenId ? tokensById.get(tokenId) : undefined
        const oppositeId = token ? nonEmptyString(token.opposite_token_id) : null
        const opposite = oppositeId ? tokensById.get(oppositeId) : undefined
        if (!token || !opposite) {
          const unresolved = unresolvedTradeFact(row, !token ? 'token_metadata_missing' : 'opposite_token_metadata_missing')
          if (unresolved) { records.push(unresolved); sourceRowsRetained += 1 } else invalidRecords += 1
          continue
        }
        const market = marketFromTokenPair(token, opposite, row)
        if (!market) {
          const unresolved = unresolvedTradeFact(row, 'market_metadata_invalid')
          if (unresolved) { records.push(unresolved); sourceRowsRetained += 1 } else invalidRecords += 1
          continue
        }
        const externalMarketId = nonEmptyString(market.externalMarketId)
        if (!externalMarketId) {
          const unresolved = unresolvedTradeFact(row, 'market_identity_missing')
          if (unresolved) { records.push(unresolved); sourceRowsRetained += 1 } else invalidRecords += 1
          continue
        }
        if (!emittedMarkets.has(externalMarketId)) {
          emittedMarkets.add(externalMarketId)
          records.push(market)
        }
        const fill = fillFromProviderRow(row, token, verification.get(row))
        if (fill) { records.push(fill); sourceRowsRetained += 1 }
        else {
          const unresolved = unresolvedTradeFact(row, nativeTradeId(row) ? 'trade_fields_invalid' : 'trade_identity_ambiguous')
          if (unresolved) { records.push(unresolved); sourceRowsRetained += 1 } else invalidRecords += 1
        }
      }
    } else {
      const positionChain = parsedPayload.data.positionChain ?? {}
      const tokensById = new Map(tokenRows.flatMap((token) => {
        const tokenId = nonEmptyString(token.token_id)
        return tokenId ? [[tokenId, token] as const] : []
      }))
      const verifiedTransactions = new Map<string, boolean>()
      for (const row of rows) {
        const type = nonEmptyString(row.type)?.toUpperCase().slice(0, 64)
        const hash = nonEmptyString(row.transaction_hash)?.toLowerCase()
        const evidence = type && POSITION_CONVERSIONS.has(type) && hash ? positionChain[hash] : undefined
        if (hash && evidence?.status === 'verified') {
          if (!verifiedTransactions.has(hash)) {
            const built = positionRecords(evidence, tokensById)
            verifiedTransactions.set(hash, built !== null)
            if (built) records.push(...built)
          }
          if (verifiedTransactions.get(hash)) { sourceRowsRetained += 1; continue }
        }
        if (!type) {
          const unresolved = hasRetainableSourceEvidence(row)
            ? activityFactFromRow(row, 'unresolved', 'activity_type_missing', 'activity', 'UNKNOWN_ACTIVITY')
            : null
          if (unresolved) { records.push(unresolved); sourceRowsRetained += 1 } else invalidRecords += 1
          continue
        }
        if (type === 'TRADE') {
          const overlap = activityFactFromRow(row, 'overlap_candidate', null, 'activity')
          if (overlap) { records.push(overlap); sourceRowsRetained += 1 } else invalidRecords += 1
          continue
        }
        if (type === 'DEPOSIT' || type === 'WITHDRAWAL') {
          const nativeId = nativeActivityId(row)
          const movement = nativeId ? cashMovementFromActivity(row, nativeId) : null
          if (movement) { records.push(movement); sourceRowsRetained += 1 }
          else {
            const unresolved = activityFactFromRow(row, 'unresolved', nativeId ? 'cash_movement_fields_invalid' : 'cash_movement_identity_ambiguous', 'activity')
            if (unresolved) { records.push(unresolved); sourceRowsRetained += 1 } else invalidRecords += 1
          }
          continue
        }
        const activityFact = activityFactFromRow(row)
        if (activityFact) { records.push(activityFact); sourceRowsRetained += 1 } else invalidRecords += 1
      }
    }

    page.diagnostics = { ...page.diagnostics, sourceRowsRetained, invalidRecords }
    const unresolvedRows = records.filter((record) => typeof record === 'object' && record !== null
      && (record as { kind?: unknown }).kind === 'activity_fact'
      && (record as { classification?: unknown }).classification === 'unresolved').length
    const coverageReason = invalidRecords > 0 ? 'provider_records_rejected'
      : unresolvedRows > 0 && streamName === 'trades' ? 'unresolved_trade_rows'
        : unresolvedRows > 0 ? 'unresolved_activity_rows' : null
    if (coverageReason !== null) {
      const affectedEntities = streamName === 'positions' ? ['positions']
        : streamName === 'trades' ? ['fills']
          : ['activity', 'cash_movements']
      for (const entity of affectedEntities) {
        const prior = page.coverage[entity as keyof ProviderPage['coverage']]
        if (prior && prior.reasonCode !== 'account_identity_mismatch') {
          page.coverage[entity as keyof ProviderPage['coverage']] = { ...prior, status: 'partial', reasonCode: coverageReason }
        }
      }
    }
    try {
      return records.map((record) => normalizedRecordSchema.parse(record))
    } catch {
      throw new ProviderAdapterError('invalid_normalized_polymarket_record', false)
    }
  }

  private async fetchPositions(request: FetchPageRequest): Promise<ProviderPage> {
    const status = request.streamName === 'closed_positions' ? 'CLOSED' : 'OPEN'
    const positionPage = { status, cursor: decodePositionCursor(request.cursor).cursor }
    const query = new URLSearchParams({
      user: request.externalAccountId.toLowerCase(),
      limit: String(PAGE_SIZE),
      status: positionPage.status,
      sort_by: 'TIMESTAMP',
      sort_direction: 'DESC',
      filter_type: 'TOKENS',
      filter_amount: '0',
    })
    // v2 accepts `include_archived` only for open-lifecycle statuses (OPEN, REDEEMABLE, …); it rejects it for CLOSED.
    if (positionPage.status === 'OPEN') query.set('include_archived', 'true')
    if (positionPage.cursor) query.set('cursor', positionPage.cursor)
    const envelope = envelopeSchema.parse(await this.client.getData('positions', query, request.signal))
    const returnedRows = envelope.data ?? []
    const { rows, excludedRecords } = validateAccountRows(returnedRows, request.externalAccountId)
    const nextCursor = envelope.pagination?.next_cursor ?? null
    const cursorAfterPage = nextCursor !== null
      ? encodePositionCursor(status, nextCursor)
      : null
    const retrievedAt = new Date().toISOString()
    return {
      payload: { stream: status === 'OPEN' ? 'positions' : 'closed_positions', positionStatus: status, rows, tokenRows: [], retrievedAt } satisfies PagePayload,
      nextCursor: cursorAfterPage,
      checkpoint: null,
      diagnostics: { upstreamRowsReceived: returnedRows.length, excludedRecords },
      coverage: status === 'CLOSED' ? {} : {
        positions: partialCoverage(excludedRecords > 0 ? 'account_identity_mismatch' : 'provider_position_filter_and_snapshot_order'),
        prices: partialCoverage('provider_mark_timestamp_unavailable'),
      },
    }
  }

  private async fetchTrades(request: FetchPageRequest): Promise<ProviderPage> {
    const window = windowForRequest(request, new Date(), this.collateral ? 1 : 0)
    const query = new URLSearchParams({
      user: request.externalAccountId.toLowerCase(),
      limit: String(this.collateral ? VERIFIED_TRADES_PAGE_SIZE : PAGE_SIZE),
      taker_only: 'false',
      start: String(window.start),
      end: String(window.end),
    })
    if (request.cursor) query.set('cursor', request.cursor)
    const envelope = envelopeSchema.parse(await this.client.getData('trades', query, request.signal))
    const returnedRows = envelope.data ?? []
    const validated = validateAccountRows(returnedRows, request.externalAccountId)
    const { excludedRecords } = validated
    // v2 trades carry no trade id: a fill is identified by its transaction, token, side and price. One transaction can
    // hold several rows, and a page boundary can split them, so the transactions at each boundary are read whole.
    const rows = await this.completeBoundaryTransactions(validated.rows, request, request.cursor !== null, envelope.pagination?.next_cursor != null)
    const firstIds = uniqueTokenIds(rows.map((row) => row.token_id))
    const firstTokenRows = await this.fetchTokenRows(firstIds, request.signal)
    const oppositeIds = uniqueTokenIds(firstTokenRows.map((row) => row.opposite_token_id))
    const known = new Set(firstTokenRows.map((row) => nonEmptyString(row.token_id)).filter((id): id is string => id !== null))
    const missingOppositeIds = oppositeIds.filter((id) => !known.has(id))
    const secondTokenRows = missingOppositeIds.length > 0
      ? await this.fetchTokenRows(missingOppositeIds, request.signal)
      : []
    const chain = this.collateral ? await this.transactionEvidence(rows, request) : undefined
    // A fill whose transaction can't be verified yet holds the next pass's start at or before it, so it is read again.
    const retry = chain ? rows.flatMap((row) => {
      const hash = nonEmptyString(row.transaction_hash)?.toLowerCase()
      const time = Number(row.timestamp)
      return hash && Number.isSafeInteger(time) && (!chain[hash] || chain[hash]!.status === 'not_finalized') ? [time] : []
    }) : []
    const hold = retry.length ? Math.min(window.hold ?? Number.MAX_SAFE_INTEGER, ...retry) : window.hold
    return {
      payload: {
        stream: 'trades', rows, tokenRows: [...firstTokenRows, ...secondTokenRows], retrievedAt: new Date().toISOString(),
        ...(chain ? { chain } : {}),
      } satisfies PagePayload,
      nextCursor: envelope.pagination?.next_cursor ?? null,
      checkpoint: JSON.stringify({ ...window, ...(hold !== undefined ? { hold } : {}) }),
      diagnostics: { upstreamRowsReceived: returnedRows.length, excludedRecords },
      coverage: {
        fills: partialCoverage(excludedRecords > 0 ? 'account_identity_mismatch' : 'provider_trade_id_not_exposed'),
        markets: partialCoverage('wallet_scoped_market_metadata'),
      },
    }
  }

  /** Finalized-receipt evidence for each transaction on the page, read a few at a time. A transaction whose read
   *  fails is left out (its fills stay unverified and are retried on the next pass). */
  private async transactionEvidence(rows: Record<string, unknown>[], request: FetchPageRequest) {
    const evidence: Record<string, OrderFillEvidence> = {}
    const hashes = [...new Set(rows.flatMap((row) => {
      const hash = nonEmptyString(row.transaction_hash)?.toLowerCase()
      return hash && /^0x[0-9a-f]{64}$/.test(hash) && !nativeTradeId(row) ? [hash] : []
    }))]
    if (!hashes.length) return evidence
    let finalized: { number: bigint }
    try { finalized = await this.collateral!.finalizedBlock(request.signal) } catch { return evidence }
    let pending = hashes
    try {
      for (const [hash, item] of await this.collateral!.orderFillEvidenceBatch(request.externalAccountId, hashes, finalized, request.signal)) evidence[hash] = item
      // A load-balanced endpoint can answer a batch from a node without an older receipt: those are read again alone.
      pending = hashes.filter((hash) => evidence[hash]?.status === 'not_finalized' && evidence[hash].reason === 'polygon_receipt_not_found')
    } catch { /* the endpoint doesn't batch: one transaction at a time */ }
    for (let index = 0; index < pending.length; index += RECEIPT_CONCURRENCY) {
      await Promise.all(pending.slice(index, index + RECEIPT_CONCURRENCY).map(async (hash) => {
        // Load-balanced public endpoints answer some reads from a node that can't serve them; a few attempts settle most.
        for (let attempt = 0; attempt < 3 && !request.signal.aborted; attempt += 1) {
          try {
            const item = await this.collateral!.orderFillEvidence(request.externalAccountId, hash, finalized, request.signal)
            evidence[hash] = item
            if (item.status !== 'not_finalized' || item.reason !== 'polygon_receipt_not_found') break
          } catch { /* unreadable now: retried, then on the next pass */ }
        }
      }))
    }
    return evidence
  }

  private async completeBoundaryTransactions(rows: Record<string, unknown>[], request: FetchPageRequest, continued: boolean, continues: boolean) {
    const boundary = [continued ? rows[0] : undefined, continues ? rows.at(-1) : undefined].filter((row): row is Record<string, unknown> => !!row)
    let complete = rows
    for (const row of boundary) {
      const hash = nonEmptyString(row.transaction_hash)?.toLowerCase()
      const condition = nonEmptyString(row.condition_id)
      const timestamp = Number(row.timestamp)
      // Only rows identified by their transaction are summed across rows; others keep their own identity.
      if (!hash || !/^0x[0-9a-f]{64}$/.test(hash) || nativeTradeId(row) || !condition || !Number.isSafeInteger(timestamp)) continue
      const whole: Record<string, unknown>[] = []
      let cursor: string | null = null
      do {
        const query = new URLSearchParams({ user: request.externalAccountId.toLowerCase(), limit: String(PAGE_SIZE), taker_only: 'false',
          condition, start: String(timestamp), end: String(timestamp) })
        if (cursor) query.set('cursor', cursor)
        const page = envelopeSchema.parse(await this.client.getData('trades', query, request.signal))
        whole.push(...validateAccountRows(page.data ?? [], request.externalAccountId).rows)
        cursor = page.pagination?.next_cursor ?? null
      } while (cursor)
      const same = (candidate: Record<string, unknown>) => nonEmptyString(candidate.transaction_hash)?.toLowerCase() === hash
      if (!whole.some(same)) continue
      complete = [...complete.filter((candidate) => !same(candidate)), ...whole.filter(same)]
    }
    return complete
  }

  private async fetchActivity(request: FetchPageRequest): Promise<ProviderPage> {
    const window = windowForRequest(request, new Date(), this.ledger ? ACTIVITY_VERIFICATION : 0)
    const query = new URLSearchParams({
      user: request.externalAccountId.toLowerCase(),
      limit: String(this.ledger ? VERIFIED_POSITION_PAGE_SIZE : PAGE_SIZE),
      exclude_deposits_withdrawals: 'false',
      start: String(window.start),
      end: String(window.end),
    })
    if (request.cursor) query.set('cursor', request.cursor)
    const envelope = envelopeSchema.parse(await this.client.getData('activity', query, request.signal))
    const returnedRows = envelope.data ?? []
    const { rows, excludedRecords } = validateAccountRows(returnedRows, request.externalAccountId)
    const positionChain = this.ledger ? await this.positionEvidence(rows, request) : undefined
    // Tokens of verified transactions need their market (both outcomes) registered with the settlement or conversion.
    const tokenRows = positionChain ? await this.tokenPairs(Object.values(positionChain).flatMap((item) => item.status !== 'verified' ? []
      : item.kind === 'redeem' ? item.legs.map((leg) => leg.resolution.token) : item.kind === 'split' || item.kind === 'merge' ? [item.primary, item.counter] : []), request.signal) : []
    // A conversion that can't be verified yet holds the next pass's start at or before it, so it is read again.
    const retry = positionChain ? rows.flatMap((row) => {
      const type = nonEmptyString(row.type)?.toUpperCase()
      const hash = nonEmptyString(row.transaction_hash)?.toLowerCase()
      const time = Number(row.timestamp)
      return type && POSITION_CONVERSIONS.has(type) && !((type === 'DEPOSIT' || type === 'WITHDRAWAL') && nativeActivityId(row)) && hash && Number.isSafeInteger(time)
        && (!positionChain[hash] || positionChain[hash]!.status === 'not_finalized') ? [time] : []
    }) : []
    const hold = retry.length ? Math.min(window.hold ?? Number.MAX_SAFE_INTEGER, ...retry) : window.hold
    return {
      payload: {
        stream: 'activity', rows, tokenRows, retrievedAt: new Date().toISOString(), ...(positionChain ? { positionChain } : {}),
      } satisfies PagePayload,
      nextCursor: envelope.pagination?.next_cursor ?? null,
      checkpoint: JSON.stringify({ ...window, ...(hold !== undefined ? { hold } : {}) }),
      diagnostics: { upstreamRowsReceived: returnedRows.length, excludedRecords },
      coverage: {
        activity: partialCoverage(excludedRecords > 0 ? 'account_identity_mismatch' : 'provider_activity_id_not_exposed'),
        cash_movements: partialCoverage('provider_cash_asset_identity_unavailable'),
      },
    }
  }

  /** Finalized-ledger evidence for the page's REDEEM, SPLIT and MERGE transactions, within the page's chain budget. A
   *  transaction left out (budget, unreadable endpoint) stays unverified and is read again on a later pass. */
  private async positionEvidence(rows: Record<string, unknown>[], request: FetchPageRequest) {
    const evidence: Record<string, PositionTransactionEvidence> = {}
    const transactions = new Map<string, { type: string; conditions: Set<string>; amount?: string }>()
    for (const row of rows) {
      const type = nonEmptyString(row.type)?.toUpperCase()
      const hash = nonEmptyString(row.transaction_hash)?.toLowerCase()
      if (!type || !POSITION_CONVERSIONS.has(type) || !hash || !/^0x[0-9a-f]{64}$/.test(hash)) continue
      // A cash row with a provider id keeps that identity; only rows without one are identified by their transaction.
      if ((type === 'DEPOSIT' || type === 'WITHDRAWAL') && nativeActivityId(row)) continue
      const item = transactions.get(hash) ?? { type, conditions: new Set<string>() }
      if (item.type !== type || (item.amount !== undefined && (type === 'DEPOSIT' || type === 'WITHDRAWAL'))) { evidence[hash] = { status: 'failed', reason: 'polygon_conversion_types_mixed' }; continue }
      if (type === 'DEPOSIT' || type === 'WITHDRAWAL') {
        const amount = decimalString(row.usdc_size)
        if (amount !== null) item.amount = amount
      }
      const condition = nonEmptyString(row.condition_id)
      if (condition) item.conditions.add(condition)
      transactions.set(hash, item)
    }
    if (!transactions.size) return evidence
    const started = Date.now()
    const budget = chainBudget(request)
    if (budget <= 0) return evidence
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(budget)])
    let finalized: { number: bigint; hash: string }
    try { finalized = await this.ledger!.finalized(signal) } catch { return evidence }
    // Cash movements need one receipt each; conversions may need the ledger's results, so they're checked after.
    const cash = (type: string) => type === 'DEPOSIT' || type === 'WITHDRAWAL' ? 0 : 1
    for (const [hash, item] of [...transactions].sort(([, left], [, right]) => cash(left.type) - cash(right.type))) {
      if (evidence[hash] || Date.now() - started > budget || signal.aborted) continue
      try {
        evidence[hash] = await verifyPositionTransaction(this.ledger!, request.externalAccountId, hash, item.type as 'REDEEM' | 'SPLIT' | 'MERGE' | 'DEPOSIT' | 'WITHDRAWAL',
          [...item.conditions], finalized, signal, item.amount)
      } catch { /* unreadable now: read again on a later pass */ }
    }
    return evidence
  }

  /** Resolved positions the wallet still holds: each is settled from its finalized ledger balance and the ledger's
   *  result. A position whose result isn't stored yet, or that the wallet no longer holds, adds nothing. */
  private async fetchResolutions(request: FetchPageRequest): Promise<ProviderPage> {
    // `again:` re-reads a page whose rows weren't all checked within the run's time (or through a transient RPC failure).
    let cursor = request.cursor
    while (cursor?.startsWith(RESOLUTION_RETRY)) cursor = /^again:\d*:?(.*)$/s.exec(cursor)?.[1] || null
    // Two passes: redeemable positions, then closed positions that still leave a balance (a residual share the
    // provider lists as closed: it's still held, and settles with its market).
    const closed = cursor?.startsWith(RESOLUTION_CLOSED) ?? false
    const pageCursor = closed ? cursor!.slice(RESOLUTION_CLOSED.length) || null : cursor
    const query = new URLSearchParams({ user: request.externalAccountId.toLowerCase(), limit: String(VERIFIED_POSITION_PAGE_SIZE), status: closed ? 'CLOSED' : 'REDEEMABLE',
      sort_by: 'TIMESTAMP', sort_direction: 'DESC', filter_type: 'TOKENS', filter_amount: '0' })
    // v2 accepts `include_archived` only for open-lifecycle statuses.
    if (!closed) query.set('include_archived', 'true')
    if (request.deadline !== undefined && chainBudget(request) < RESOLUTION_MIN_BUDGET_MS) {
      // Too little of the run is left to check a row: let the run reach its deadline and resume this page next time.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.max(0, request.deadline! - Date.now()))
        request.signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
      })
      return { payload: { stream: 'polygon_resolutions', rows: [], tokenRows: [], retrievedAt: new Date().toISOString(), resolutions: {} } satisfies PagePayload,
        nextCursor: retryCursor(cursor), checkpoint: null, diagnostics: { upstreamRowsReceived: 0, excludedRecords: 0 },
        coverage: { settlements: partialCoverage('polygon_resolution_pending') } }
    }
    if (pageCursor) query.set('cursor', pageCursor)
    const envelope = envelopeSchema.parse(await this.client.getData('positions', query, request.signal))
    const returnedRows = envelope.data ?? []
    const validated = validateAccountRows(returnedRows, request.externalAccountId)
    const excludedRecords = validated.excludedRecords
    const rows = closed ? validated.rows.filter((row) => Number(row.current_size) > 0) : validated.rows
    const resolutions: Record<string, ResolvedHolding> = {}
    // Pending: the ledger doesn't (yet) confirm the row. Deferred: not checked yet; the page is read again.
    let pending = 0
    let deferred = 0
    const started = Date.now()
    const budget = chainBudget(request)
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(Math.max(1, budget))])
    let finalized: { number: bigint; hash: string } | null = null
    if (budget > 0) try { finalized = await this.ledger!.finalized(signal) } catch { /* every row is deferred */ }
    const resolve = async (row: Record<string, unknown>) => {
      const token = nonEmptyString(row.token_id)
      const condition = nonEmptyString(row.condition_id)?.toLowerCase()
      if (!token || !TOKEN_ID_PATTERN.test(token) || !condition) return
      if (!finalized || Date.now() - started > budget || signal.aborted) { deferred += 1; return }
      try {
        // The token's ledger is the one that holds it: a legacy CTF ID can share the V2 module prefix by chance.
        const balances = await Promise.all((['ctf', 'pm'] as const).map((ledger) => this.ledger!.balance(request.externalAccountId, ledger, token, finalized!, signal)))
        const held = (['ctf', 'pm'] as const).filter((_, index) => balances[index]! > 0n)
        if (held.length !== 1) { if (held.length > 1) pending += 1; return }
        const ledger = held[0]!
        const resolution = await this.ledger!.resolution(ledger, token, [condition], finalized, signal)
        // A residual share of an unresolved market is simply still open; a redeemable one must resolve.
        if (closed && resolution.status === 'unresolved') return
        const evidence = resolution.status === 'resolved' ? resolutionEvidence(resolution) : null
        if (!evidence || evidence.condition !== condition) { pending += 1; return }
        resolutions[token] = { ledger, quantity: baseUnits(balances[ledger === 'ctf' ? 0 : 1]!), finalizedBlock: finalized.number.toString(),
          finalizedBlockHash: finalized.hash, resolution: evidence }
      } catch (error) { if (error instanceof ProviderAdapterError && !error.retryable) pending += 1; else deferred += 1 }
    }
    for (let index = 0; index < rows.length; index += RESOLUTION_CONCURRENCY) await Promise.all(rows.slice(index, index + RESOLUTION_CONCURRENCY).map(resolve))
    return {
      payload: { stream: 'polygon_resolutions', rows, tokenRows: [], retrievedAt: new Date().toISOString(), resolutions } satisfies PagePayload,
      // A deferred page is read again: the run's deadline ends the stream as partial and the next run resumes here.
      nextCursor: deferred ? retryCursor(cursor) : envelope.pagination?.next_cursor
        ? (closed ? RESOLUTION_CLOSED : '') + envelope.pagination.next_cursor : closed ? null : RESOLUTION_CLOSED,
      checkpoint: null,
      diagnostics: { upstreamRowsReceived: returnedRows.length, excludedRecords },
      coverage: { settlements: pending || deferred || excludedRecords
        ? partialCoverage(excludedRecords ? 'account_identity_mismatch' : 'polygon_resolution_pending')
        : { status: 'complete', coverageStart: null, coverageEnd: null, sourceAsOf: finalized ? new Date().toISOString() : null, reasonCode: 'polygon_finalized_ledger_results' } },
    }
  }

  /** Token metadata for `tokenIds` and their opposite outcomes. */
  private async tokenPairs(tokenIds: string[], signal: AbortSignal) {
    const first = await this.fetchTokenRows(uniqueTokenIds(tokenIds), signal)
    const known = new Set(first.map((row) => nonEmptyString(row.token_id)))
    const missing = uniqueTokenIds(first.map((row) => row.opposite_token_id)).filter((id) => !known.has(id))
    return [...first, ...(missing.length ? await this.fetchTokenRows(missing, signal) : [])]
  }

  private async fetchTokenRows(tokenIds: string[], signal: AbortSignal): Promise<Record<string, unknown>[]> {
    const rows: Record<string, unknown>[] = []
    for (let index = 0; index < tokenIds.length; index += 50) {
      const query = new URLSearchParams({ token_id: tokenIds.slice(index, index + 50).join(',') })
      const envelope = tokenEnvelopeSchema.parse(await this.client.getData('tokens', query, signal))
      rows.push(...(envelope.data ?? []))
    }
    return rows
  }
}

/** The pass's time window. With on-chain verification, a window saved without it (or at an earlier version) is read
 *  again from the start once, which verifies records stored before (same external ids, updated in place). */
function windowForRequest(request: FetchPageRequest, now: Date, version: number): TimeWindow {
  const saved = request.checkpoint === null ? null : parseWindow(request.checkpoint)
  if (request.cursor !== null) {
    if (!saved) throw new ProviderAdapterError('polymarket_sync_window_missing', false)
    return saved
  }
  const end = Math.floor(now.getTime() / 1_000)
  const savedVersion = saved?.verified === true ? 1 : saved?.verified ?? 0
  const resume = saved && savedVersion >= version ? Math.min(saved.end, saved.hold ?? saved.end) : null
  return { start: resume === null ? 1 : Math.max(1, resume - HISTORY_OVERLAP_SECONDS), end,
    ...(version === 1 ? { verified: true as const } : version > 1 ? { verified: version } : {}) }
}

function parseWindow(value: string): TimeWindow | null {
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>
    if (typeof parsed.start !== 'number' || typeof parsed.end !== 'number' || parsed.start < 1 || parsed.end < parsed.start) return null
    if (parsed.hold !== undefined && (typeof parsed.hold !== 'number' || !Number.isSafeInteger(parsed.hold) || parsed.hold < 1)) return null
    return { start: parsed.start, end: parsed.end, ...(parsed.verified === true ? { verified: true as const }
      : typeof parsed.verified === 'number' && Number.isSafeInteger(parsed.verified) && parsed.verified > 1 ? { verified: parsed.verified } : {}),
      ...(typeof parsed.hold === 'number' ? { hold: parsed.hold } : {}) }
  } catch {
    return null
  }
}

function partialCoverage(reasonCode: string): EntityCoverageReport {
  return { status: 'partial', coverageStart: null, coverageEnd: null, sourceAsOf: null, reasonCode }
}

function decodePositionCursor(value: string | null): { status: 'OPEN' | 'CLOSED'; cursor: string | null } {
  if (value === null) return { status: 'OPEN', cursor: null }
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>
    if ((parsed.status === 'OPEN' || parsed.status === 'CLOSED')
      && (parsed.cursor === null || typeof parsed.cursor === 'string')) {
      return { status: parsed.status, cursor: parsed.cursor as string | null }
    }
  } catch {
    // Older checkpoints stored the provider cursor directly; resume them as OPEN.
  }
  return { status: 'OPEN', cursor: value }
}

function encodePositionCursor(status: 'OPEN' | 'CLOSED', cursor: string | null): string {
  return JSON.stringify({ status, cursor })
}

function validateAccountRows(
  rows: Record<string, unknown>[],
  requestedAccount: string,
): { rows: Record<string, unknown>[]; excludedRecords: number } {
  const normalizedRequested = requestedAccount.toLowerCase()
  const validRows: Record<string, unknown>[] = []
  let excludedRecords = 0
  for (const row of rows) {
    const hasProxyWallet = Object.hasOwn(row, 'proxy_wallet') || Object.hasOwn(row, 'proxyWallet')
    const returnedAccount = nonEmptyString(row.proxy_wallet) ?? nonEmptyString(row.proxyWallet)
    // The documented request is scoped by `user`; older response shapes may omit proxy_wallet.
    if (!hasProxyWallet) {
      validRows.push(row)
      continue
    }
    if (returnedAccount === null || !ADDRESS_PATTERN.test(returnedAccount) || returnedAccount.toLowerCase() !== normalizedRequested) {
      excludedRecords += 1
      continue
    }
    validRows.push(row)
  }
  return { rows: validRows, excludedRecords }
}

function marketFromPosition(row: Record<string, unknown>): Record<string, unknown> | null {
  const conditionId = nonEmptyString(row.condition_id)
  const tokenId = nonEmptyString(row.token_id)
  const oppositeTokenId = nonEmptyString(row.opposite_token_id)
  const title = nonEmptyString(row.title)
  if (!conditionId || !tokenId || !oppositeTokenId || !title) return null
  const outcome = nonEmptyString(row.outcome) ?? 'Outcome 0'
  const oppositeOutcome = nonEmptyString(row.opposite_outcome) ?? 'Outcome 1'
  const eventIdentity = providerEventIdentity(row.event_id, row.event_slug, conditionId)
  const eventName = nonEmptyString(row.event_slug) ?? title
  return {
    kind: 'market',
    externalEventId: eventIdentity.externalId,
    eventIdentityKind: eventIdentity.kind,
    eventName,
    eventDescription: null,
    resolutionRules: null,
    // A wallet position can indicate market state, but it cannot determine the event lifecycle.
    eventLifecycle: 'unknown',
    eventResolvesAt: null,
    externalMarketId: conditionId,
    marketTitle: title,
    marketLifecycle: 'unknown',
    settlementRules: null,
    settlementAssetCode: null,
    eventSourceUpdatedAt: null,
    sourceUpdatedAt: null,
    outcomes: [
      { externalId: tokenId, name: outcome, outcomeType: 'provider_outcome', payoutAmount: null, settlementAssetCode: null },
      { externalId: oppositeTokenId, name: oppositeOutcome, outcomeType: 'provider_outcome', payoutAmount: null, settlementAssetCode: null },
    ],
    rawPayload: minimalPositionPayload(row),
  }
}

function positionFromProviderRow(
  row: Record<string, unknown>,
  retrievedAt: string,
  queriedStatus: 'OPEN' | 'CLOSED' | undefined,
): Record<string, unknown> | null {
  const externalId = nonEmptyString(row.token_id)
  const externalMarketId = nonEmptyString(row.condition_id)
  const providerStatus = nonEmptyString(row.status)?.toUpperCase() ?? queriedStatus ?? null
  const quantity = row.current_size === undefined || row.current_size === null
    ? providerStatus === 'CLOSED' ? '0' : null
    : decimalString(row.current_size)
  const averageCostPrice = probabilityPrice(row.avg_price)
  const markPrice = probabilityPrice(row.current_price)
  const invalidProvidedPrice = (row.avg_price !== undefined && row.avg_price !== null && averageCostPrice === null)
    || (row.current_price !== undefined && row.current_price !== null && markPrice === null)
  if (!externalId || !externalMarketId || quantity === null || new Decimal(quantity).lessThan(0) || invalidProvidedPrice) return null
  return {
    kind: 'position',
    externalId,
    externalMarketId,
    externalInstrumentId: externalId,
    observedAt: retrievedAt,
    quantity,
    averageCostPrice,
    markPrice,
    markAt: null,
    settlementAssetCode: null,
    origin: 'provider_reported',
    reconciliationStatus: 'not_started',
    providerStatus,
    redeemable: booleanOrNull(row.redeemable),
    mergeable: booleanOrNull(row.mergeable),
    archived: booleanOrNull(row.archived),
    providerReported: {
      currentValue: decimalString(row.current_value),
      realizedPnl: decimalString(row.realized_pnl),
      unrealizedPnl: decimalString(row.unrealized_pnl),
      totalPnl: decimalString(row.total_pnl),
      entryCost: decimalString(row.entry_cost_usdc),
      entryFees: decimalString(row.entry_fees_usdc),
      totalCost: decimalString(row.total_cost_usdc),
      totalSize: decimalString(row.total_size),
      percentPnl: decimalString(row.percent_pnl),
    },
    rawPayload: { ...minimalPositionPayload(row), queried_status: queriedStatus ?? null },
  }
}

function priceFromPosition(row: Record<string, unknown>, retrievedAt: string): Record<string, unknown> | null {
  const externalInstrumentId = nonEmptyString(row.token_id)
  const externalMarketId = nonEmptyString(row.condition_id)
  const price = probabilityPrice(row.current_price)
  if (!externalInstrumentId || !externalMarketId || price === null) return null
  return {
    kind: 'price',
    externalId: `data-api-mark:${externalInstrumentId}`,
    externalMarketId,
    externalInstrumentId,
    observedAt: retrievedAt,
    price,
    priceKind: 'data_api_current_mark',
    assetCode: 'USDC',
    rawPayload: {
      token_id: externalInstrumentId,
      condition_id: externalMarketId,
      current_price: price,
      timestamp_basis: 'scevia_retrieved_at',
    },
  }
}

function probabilityPrice(value: unknown): string | null {
  const price = decimalString(value)
  if (price === null) return null
  const decimal = new Decimal(price)
  return decimal.greaterThanOrEqualTo(0) && decimal.lessThanOrEqualTo(1) ? price : null
}

/** Rows of one transaction for the same token, side and price are one economic fill: their sizes are summed exactly.
 *  Rows with a provider trade id, or without a transaction hash, pass through unchanged. */
export function aggregateTransactionFills(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  const groups = new Map<string, Record<string, unknown>>()
  for (const row of rows) {
    const hash = nonEmptyString(row.transaction_hash)?.toLowerCase()
    const size = decimalString(row.size)
    const price = decimalString(row.price)
    if (nativeTradeId(row) || !hash || !/^0x[0-9a-f]{64}$/.test(hash) || size === null || price === null) { out.push(row); continue }
    const key = [hash, nonEmptyString(row.token_id), nonEmptyString(row.side)?.toUpperCase(), new Decimal(price).toFixed()].join('|')
    const prior = groups.get(key)
    if (!prior) { const first = { ...row, size, transaction_rows: 1 }; groups.set(key, first); out.push(first); continue }
    prior.size = new Decimal(prior.size as string).plus(size).toFixed()
    prior.transaction_rows = (prior.transaction_rows as number) + 1
  }
  return out
}

export type FillVerification =
  | { status: 'verified'; blockNumber: string; blockHash: string; generation: 'v1' | 'v2'; logIndexes: string[]; grossCollateral: string; fee: string }
  | { status: 'not_finalized' | 'failed'; reason: string }

/**
 * Matches each aggregated fill (one transaction, token, side and price) to the wallet's `OrderFilled` logs in the
 * finalized receipt. A fill is verified only when the logs for its transaction, token and side account for exactly its
 * quantity, at its price, and the fee's asset is known: V2 charges collateral; a V1 fee is taken from the proceeds in a
 * way the event doesn't settle, so only fee-free V1 fills verify. Several prices for one token and side in a
 * transaction can't be told apart on chain, so those fills stay unverified.
 */
export function verifyTransactionFills(rows: Record<string, unknown>[], chain: Record<string, OrderFillEvidence>) {
  const result = new Map<Record<string, unknown>, FillVerification>()
  const groups = new Map<string, Record<string, unknown>[]>()
  for (const row of rows) {
    const hash = nonEmptyString(row.transaction_hash)?.toLowerCase()
    if (!hash || nativeTradeId(row) || !chain[hash]) continue
    const key = [hash, nonEmptyString(row.token_id), nonEmptyString(row.side)?.toUpperCase()].join('|')
    groups.set(key, [...groups.get(key) ?? [], row])
  }
  for (const [key, members] of groups) {
    const [hash, token, side] = key.split('|') as [string, string, string]
    const evidence = chain[hash]!
    const fail = (reason: string) => { for (const row of members) result.set(row, { status: 'failed', reason }) }
    if (evidence.status !== 'verified') { for (const row of members) result.set(row, evidence); continue }
    const logs = evidence.fills.filter((fill) => fill.instrument === token && fill.side === side)
    if (!logs.length) { fail('polygon_wallet_fill_not_found'); continue }
    if (members.length !== 1) { fail('polygon_fill_price_split_unverified'); continue }
    const row = members[0]!
    const quantity = decimalString(row.size)
    const price = decimalString(row.price)
    const onChain = logs.reduce((sum, fill) => sum.plus(fill.quantity), new Decimal(0))
    const gross = logs.reduce((sum, fill) => sum.plus(fill.grossCollateral), new Decimal(0))
    const fee = logs.reduce((sum, fill) => sum.plus(fill.fee), new Decimal(0))
    if (quantity === null || price === null || !onChain.eq(quantity)) { fail('polygon_fill_quantity_mismatch'); continue }
    // The venue's price is rounded; the collateral that changed hands must still agree with it to a hundredth of a cent per share.
    if (gross.minus(onChain.mul(price)).abs().gt(onChain.mul('0.0001'))) { fail('polygon_fill_price_mismatch'); continue }
    const generations = new Set(logs.map((fill) => fill.generation))
    if (generations.size !== 1) { fail('polygon_fill_generation_mixed'); continue }
    const generation = logs[0]!.generation
    if (generation === 'v1' && !fee.isZero()) { fail('polygon_v1_fee_settlement_unverified'); continue }
    result.set(row, { status: 'verified', blockNumber: evidence.blockNumber, blockHash: evidence.blockHash, generation,
      logIndexes: logs.map((fill) => fill.logIndex), grossCollateral: gross.toFixed(), fee: fee.toFixed() })
  }
  return result
}

function nativeTradeId(row: Record<string, unknown>): string | null {
  return nonEmptyString(row.id) ?? nonEmptyString(row.trade_id) ?? nonEmptyString(row.tradeId)
}

function fillFromProviderRow(
  row: Record<string, unknown>,
  token: Record<string, unknown>,
  chain?: FillVerification,
): Record<string, unknown> | null {
  const externalMarketId = nonEmptyString(row.condition_id)
  const externalInstrumentId = nonEmptyString(row.token_id)
  const side = nonEmptyString(row.side)?.toUpperCase()
  const occurredAt = epochSecondsToIso(row.timestamp)
  const quantity = decimalString(row.size)
  const price = decimalString(row.price)
  const transactionHash = nonEmptyString(row.transaction_hash)?.toLowerCase() ?? null
  if (!externalMarketId || !externalInstrumentId || (side !== 'BUY' && side !== 'SELL') || !occurredAt || quantity === null
    || new Decimal(quantity).lessThanOrEqualTo(0) || price === null || new Decimal(price).lessThan(0) || new Decimal(price).greaterThan(1)) return null
  const nativeId = nativeTradeId(row)
  // Without a provider trade id, the on-chain transaction identifies the fill (rows already aggregated per token, side
  // and price within it).
  const derivedId = !nativeId && transactionHash && /^0x[0-9a-f]{64}$/.test(transactionHash)
    ? `tx:${transactionHash}:${externalInstrumentId}:${side}:${new Decimal(price).toFixed()}` : null
  if (!nativeId && !derivedId) return null
  return {
    kind: 'fill',
    externalId: nativeId ? `polymarket-v2:provider:${nativeId}` : `polymarket-v2:${derivedId}`,
    identityKind: 'provider_native',
    externalMarketId,
    externalInstrumentId,
    direction: side.toLowerCase(),
    occurredAt,
    quantity,
    price,
    feeAmount: chain?.status === 'verified' ? chain.fee : null,
    feeStatus: chain?.status === 'verified' ? 'reported' : 'unavailable',
    settlementAssetCode: 'USDC',
    // Final only when the wallet's own fills in a finalized Polygon block account for exactly this quantity.
    finality: chain?.status === 'verified' ? 'final' : 'unknown',
    ...(chain?.status === 'verified' ? { verifiedNotional: chain.grossCollateral } : {}),
    rawPayload: {
      transaction_hash: transactionHash,
      proxy_wallet: nonEmptyString(row.proxy_wallet)?.toLowerCase() ?? null,
      condition_id: externalMarketId,
      token_id: externalInstrumentId,
      side,
      timestamp: Number.isFinite(Number(row.timestamp)) ? Number(row.timestamp) : null,
      size: quantity,
      price,
      transaction_rows: typeof row.transaction_rows === 'number' ? row.transaction_rows : 1,
      ...(chain ? { chain_verification: chain } : {}),
      token_outcome: nonEmptyString(token.outcome),
    },
  }
}

/** The settlement a resolved position's holder is entitled to, at the block its result was stored. */
function resolutionSettlement(resolution: ResolutionEvidence, quantity: string,
  basis: { source: 'redemption_burn' | 'finalized_balance'; block: string; blockHash: string; transactionHash?: string }, externalMarketId: string) {
  return {
    kind: 'settlement',
    externalId: `polymarket-v2:resolution:${resolution.ledger}:${resolution.token}`,
    externalMarketId,
    externalInstrumentId: resolution.token,
    settledAt: resolution.resolvedAt,
    quantity,
    payoutAmount: new Decimal(resolution.rate).mul(quantity).toFixed(),
    assetCode: 'USDC',
    feeAmount: null,
    feeStatus: 'unavailable',
    rawPayload: { chainVerification: { status: 'verified', kind: 'polygon_ledger_resolution', ...resolution,
      ledgerContract: resolution.ledger === 'pm' ? polygonPositionManager : '0x4d97dcd97ec945f40cf65f87097ace5ea0476045',
      quantitySource: basis.source, quantityBlock: basis.block, quantityBlockHash: basis.blockHash, ...(basis.transactionHash ? { quantityTransaction: basis.transactionHash } : {}) } },
  }
}

/** Markets, settlements, redemptions and conversions of one verified transaction; null when a token's market metadata
 *  is missing or names a different condition than the ledger, so the provider rows stay unreconciled. */
function positionRecords(evidence: Extract<PositionTransactionEvidence, { status: 'verified' }>, tokensById: Map<string, Record<string, unknown>>) {
  const records: Record<string, unknown>[] = []
  const markets = new Map<string, Record<string, unknown>>()
  const register = (token: string, condition: string) => {
    const row = tokensById.get(token)
    const oppositeId = row ? nonEmptyString(row.opposite_token_id) : null
    const opposite = oppositeId ? tokensById.get(oppositeId) : undefined
    const market = row && opposite ? marketFromTokenPair(row, opposite, row) : null
    const marketId = market ? nonEmptyString(market.externalMarketId) : null
    if (!market || !marketId || marketId.toLowerCase() !== condition) return null
    markets.set(marketId, market)
    return marketId
  }
  if (evidence.kind === 'deposit' || evidence.kind === 'withdrawal') {
    return [{
      kind: 'cash_movement',
      externalId: `polymarket-v2:cash:tx:${evidence.transactionHash}`,
      movementKind: evidence.kind,
      occurredAt: evidence.occurredAt,
      signedAmount: evidence.kind === 'deposit' ? evidence.amount : new Decimal(evidence.amount).negated().toFixed(),
      assetCode: 'USDC',
      feeAmount: null,
      feeStatus: 'unavailable',
      rawPayload: { chain_verification: { status: 'verified', blockNumber: evidence.blockNumber, blockHash: evidence.blockHash, collateral: evidence.collateral, amount: evidence.amount } },
    }]
  }
  if (evidence.kind === 'redeem') {
    for (const leg of evidence.legs) {
      const marketId = register(leg.resolution.token, leg.resolution.condition)
      if (!marketId) return null
      const settlement = resolutionSettlement(leg.resolution, leg.quantity,
        { source: 'redemption_burn', block: evidence.blockNumber, blockHash: evidence.blockHash, transactionHash: evidence.transactionHash }, marketId)
      records.push(settlement)
      if (new Decimal(leg.payout).isZero()) continue
      records.push({
        kind: 'activity_fact',
        externalId: `polymarket-v2:redemption:${evidence.transactionHash}:${leg.resolution.ledger}:${leg.resolution.token}`,
        identityKind: 'provider_native', classification: 'unreconciled', resolutionReason: null, sourceEndpoint: 'activity',
        activityType: 'POLYMARKET_REDEMPTION', occurredAt: evidence.occurredAt, transactionHash: evidence.transactionHash,
        externalMarketId: marketId, externalInstrumentId: leg.resolution.token, side: null,
        quantity: leg.quantity, amount: leg.payout, price: leg.resolution.rate, assetCode: 'USDC',
        rawPayload: { settlement_external_id: settlement.externalId, chain_verification: { status: 'verified', blockNumber: evidence.blockNumber,
          blockHash: evidence.blockHash, collateral: evidence.collateral, received: evidence.received } },
      })
    }
  } else if ('primary' in evidence) {
    const marketId = register(evidence.primary, evidence.condition)
    if (!marketId || register(evidence.counter, evidence.condition) !== marketId) return null
    records.push({
      kind: 'activity_fact',
      externalId: `polymarket-v2:${evidence.kind}:${evidence.transactionHash}:${evidence.condition}`,
      identityKind: 'provider_native', classification: 'unreconciled', resolutionReason: null, sourceEndpoint: 'activity',
      activityType: evidence.kind === 'split' ? 'POLYMARKET_SPLIT' : 'POLYMARKET_MERGE', occurredAt: evidence.occurredAt, transactionHash: evidence.transactionHash,
      externalMarketId: marketId, externalInstrumentId: evidence.primary, side: null,
      quantity: evidence.quantity, amount: evidence.quantity, price: null, assetCode: 'USDC',
      rawPayload: { counter_token_id: evidence.counter, chain_verification: { status: 'verified', ledger: evidence.ledger, blockNumber: evidence.blockNumber,
        blockHash: evidence.blockHash, collateral: evidence.collateral } },
    })
  }
  return [...markets.values(), ...records]
}

function marketFromTokenPair(
  token: Record<string, unknown>,
  opposite: Record<string, unknown>,
  trade: Record<string, unknown>,
): Record<string, unknown> | null {
  const marketId = nonEmptyString(token.condition_id)
  const tokenId = nonEmptyString(token.token_id)
  const oppositeId = nonEmptyString(opposite.token_id)
  const title = nonEmptyString(token.title) ?? nonEmptyString(trade.title)
  if (!marketId || !tokenId || !oppositeId || !title) return null
  if (nonEmptyString(opposite.condition_id) !== marketId || nonEmptyString(trade.condition_id) !== marketId) return null
  const eventSlug = nonEmptyString(token.event_slug) ?? nonEmptyString(trade.event_slug)
  const eventIdentity = providerEventIdentity(token.event_id ?? trade.event_id, eventSlug, marketId)
  const lifecycle = token.resolved === true || opposite.resolved === true
    ? 'resolved'
    : token.closed === true || opposite.closed === true ? 'closed' : 'open'
  return {
    kind: 'market',
    externalEventId: eventIdentity.externalId,
    eventIdentityKind: eventIdentity.kind,
    eventName: eventSlug ?? title,
    eventDescription: null,
    resolutionRules: null,
    eventLifecycle: 'unknown',
    eventResolvesAt: null,
    externalMarketId: marketId,
    marketTitle: title,
    marketLifecycle: lifecycle,
    settlementRules: null,
    settlementAssetCode: null,
    eventSourceUpdatedAt: null,
    sourceUpdatedAt: null,
    outcomes: [
      {
        externalId: tokenId,
        name: nonEmptyString(token.outcome) ?? `Outcome ${String(token.outcome_index ?? '0')}`,
        outcomeType: 'provider_outcome',
        payoutAmount: decimalString(token.final_price),
        settlementAssetCode: null,
      },
      {
        externalId: oppositeId,
        name: nonEmptyString(opposite.outcome) ?? `Outcome ${String(opposite.outcome_index ?? '1')}`,
        outcomeType: 'provider_outcome',
        payoutAmount: decimalString(opposite.final_price),
        settlementAssetCode: null,
      },
    ],
    rawPayload: {
      condition_id: marketId,
      event_id: nonEmptyString(token.event_id) ?? nonEmptyString(trade.event_id),
      event_slug: eventSlug,
      event_identity_kind: eventIdentity.kind,
      title,
      version: nonEmptyString(token.module),
      outcomes: [tokenId, oppositeId],
    },
  }
}

function cashMovementFromActivity(row: Record<string, unknown>, nativeId: string): Record<string, unknown> | null {
  const activityType = nonEmptyString(row.type)?.toUpperCase()
  const occurredAt = epochSecondsToIso(row.timestamp)
  const amount = decimalString(row.usdc_size)
  if ((activityType !== 'DEPOSIT' && activityType !== 'WITHDRAWAL') || !occurredAt || amount === null) return null
  const absoluteAmount = new Decimal(amount).abs()
  if (absoluteAmount.isZero()) return null
  const movementKind = activityType === 'DEPOSIT' ? 'deposit' : 'withdrawal'
  const signedAmount = movementKind === 'deposit' ? absoluteAmount.toFixed() : absoluteAmount.negated().toFixed()
  const id = `activity:provider:${activityType}:${nativeId}`
  return {
    kind: 'cash_movement',
    externalId: `polymarket-v2:${id}`,
    movementKind,
    occurredAt,
    signedAmount,
    assetCode: 'USDC',
    feeAmount: null,
    feeStatus: 'unavailable',
    rawPayload: minimalActivityPayload(row),
  }
}

function activityFactFromRow(
  row: Record<string, unknown>,
  classification: 'unreconciled' | 'unresolved' | 'overlap_candidate' = 'unreconciled',
  resolutionReason: string | null = null,
  sourceEndpoint: 'activity' | 'trades' | 'positions' = 'activity',
  activityTypeOverride: string | null = null,
): Record<string, unknown> | null {
  const activityType = activityTypeOverride ?? nonEmptyString(row.type)?.toUpperCase().slice(0, 64)
  const occurredAt = epochSecondsToIso(row.timestamp)
  if (!activityType || !hasRetainableSourceEvidence(row)) return null
  const reportedAmount = decimalString(row.usdc_size ?? row.current_value)
  const amount = reportedAmount === null ? null : activityType === 'WITHDRAWAL'
    ? new Decimal(reportedAmount).abs().negated().toFixed()
    : activityType === 'DEPOSIT' ? new Decimal(reportedAmount).abs().toFixed() : reportedAmount
  const quantity = decimalString(row.size ?? row.current_size)
  const id = sourceObservationIdentity(row, activityType, occurredAt)
  return {
    kind: 'activity_fact',
    externalId: `polymarket-v2:${id.value}`,
    identityKind: id.identityKind,
    classification,
    resolutionReason,
    sourceEndpoint,
    activityType,
    occurredAt,
    transactionHash: nonEmptyString(row.transaction_hash)?.toLowerCase() ?? null,
    externalMarketId: nonEmptyString(row.condition_id),
    externalInstrumentId: nonEmptyString(row.token_id),
    side: nonEmptyString(row.side),
    quantity,
    amount,
    price: decimalString(row.price ?? row.current_price),
    assetCode: amount === null ? null : 'USDC',
    rawPayload: { ...minimalActivityPayload(row), source_endpoint: sourceEndpoint, source_identity_kind: id.identityKind, resolution_reason: resolutionReason },
  }
}

function unresolvedTradeFact(row: Record<string, unknown>, reasonCode: string): Record<string, unknown> | null {
  const fact = activityFactFromRow(row, 'unresolved', reasonCode, 'trades', 'TRADE_UNRESOLVED')
  if (!fact || fact.kind !== 'activity_fact') return null
  return { ...fact, activityType: 'TRADE_UNRESOLVED' }
}

function hasRetainableSourceEvidence(row: Record<string, unknown>): boolean {
  return nonEmptyString(row.transaction_hash) !== null
    || nonEmptyString(row.condition_id) !== null
    || nonEmptyString(row.token_id) !== null
    || nonEmptyString(row.proxy_wallet) !== null
    || decimalString(row.size ?? row.current_size) !== null
    || decimalString(row.usdc_size ?? row.current_value) !== null
    || decimalString(row.price ?? row.current_price) !== null
    || epochSecondsToIso(row.timestamp) !== null
}

function sourceObservationIdentity(
  row: Record<string, unknown>,
  type: string,
  occurredAt: string | null,
): { value: string; identityKind: 'provider_native' | 'source_fingerprint' } {
  const nativeId = nativeActivityId(row) ?? nonEmptyString(row.trade_id)
  if (nativeId) return { value: `provider:${type}:${nativeId}`, identityKind: 'provider_native' }
  return {
    value: fingerprint('source-observation', [
      nonEmptyString(row.proxy_wallet)?.toLowerCase() ?? '',
      nonEmptyString(row.transaction_hash)?.toLowerCase() ?? '',
      type,
      occurredAt,
      nonEmptyString(row.condition_id) ?? '',
      nonEmptyString(row.token_id) ?? '',
      nonEmptyString(row.side)?.toUpperCase() ?? '',
      decimalString(row.size ?? row.current_size),
      decimalString(row.usdc_size),
      decimalString(row.price ?? row.current_price),
    ]),
    identityKind: 'source_fingerprint',
  }
}

function providerEventIdentity(
  eventId: unknown,
  eventSlug: unknown,
  marketId: string,
): { externalId: string; kind: 'provider_native' | 'provider_slug' | 'market_scoped_fallback' } {
  const id = nonEmptyString(eventId)
  if (id) return { externalId: `polymarket:event:id:${id}`, kind: 'provider_native' }
  const slug = nonEmptyString(eventSlug)
  if (slug) return { externalId: `polymarket:event:slug:${slug}`, kind: 'provider_slug' }
  return { externalId: `polymarket:event:market:${marketId}`, kind: 'market_scoped_fallback' }
}

function nativeActivityId(row: Record<string, unknown>): string | null {
  return nonEmptyString(row.id) ?? nonEmptyString(row.activity_id)
}

function minimalActivityPayload(row: Record<string, unknown>): Record<string, unknown> {
  return {
    type: nonEmptyString(row.type)?.toUpperCase() ?? null,
    transaction_hash: nonEmptyString(row.transaction_hash)?.toLowerCase() ?? null,
    proxy_wallet: nonEmptyString(row.proxy_wallet)?.toLowerCase() ?? null,
    timestamp: Number.isFinite(Number(row.timestamp)) ? Number(row.timestamp) : null,
    condition_id: nonEmptyString(row.condition_id),
    token_id: nonEmptyString(row.token_id),
    side: nonEmptyString(row.side),
    size: decimalString(row.size),
    usdc_size: decimalString(row.usdc_size),
    price: decimalString(row.price),
    outcome_index: integerOrNull(row.outcome_index),
    is_combo: booleanOrNull(row.is_combo),
  }
}

function minimalPositionPayload(row: Record<string, unknown>): Record<string, unknown> {
  return {
    proxy_wallet: nonEmptyString(row.proxy_wallet)?.toLowerCase() ?? null,
    token_id: nonEmptyString(row.token_id),
    condition_id: nonEmptyString(row.condition_id),
    status: nonEmptyString(row.status),
    current_size: decimalString(row.current_size),
    avg_price: decimalString(row.avg_price),
    current_price: decimalString(row.current_price),
    current_value: decimalString(row.current_value),
    entry_cost_usdc: decimalString(row.entry_cost_usdc),
    entry_fees_usdc: decimalString(row.entry_fees_usdc),
    total_cost_usdc: decimalString(row.total_cost_usdc),
    total_size: decimalString(row.total_size),
    realized_pnl: decimalString(row.realized_pnl),
    unrealized_pnl: decimalString(row.unrealized_pnl),
    total_pnl: decimalString(row.total_pnl),
    redeemable: booleanOrNull(row.redeemable),
    mergeable: booleanOrNull(row.mergeable),
    archived: booleanOrNull(row.archived),
  }
}

function uniqueTokenIds(values: unknown[]): string[] {
  return Array.from(new Set(values.map(nonEmptyString).filter((value): value is string => value !== null && TOKEN_ID_PATTERN.test(value))))
}

function fingerprint(prefix: string, values: unknown[]): string {
  const digest = createHash('sha256').update(JSON.stringify(values)).digest('hex')
  return `${prefix}:${digest}`
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function booleanOrNull(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function integerOrNull(value: unknown): number | null {
  const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  return Number.isSafeInteger(number) ? number : null
}

function epochSecondsToIso(value: unknown): string | null {
  const seconds = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  if (!Number.isSafeInteger(seconds) || seconds < 0) return null
  const date = new Date(seconds * 1_000)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}
