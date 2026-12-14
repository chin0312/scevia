import { registerInstrumentMappings } from './instrument-mapping.js'
import type { PolymarketCollateralReader } from '../providers/polymarket/collateral.js'
import { conflictingResolution } from './lifecycle.js'
import { lifecycleRank } from './demand.js'
import { liveReferenceWindowMs } from './freshness.js'
import { z } from 'zod'
import { Decimal } from 'decimal.js'
import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, exists, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import type { Database } from '../db/client.js'
import { accountTracking, automaticMarketWatches, events, instruments, marketInstrumentMappings, markets, marketLifecycleEvidence, marketResearch, marketTracking, marketWatches, portfolios, providerAccounts, sharedMarketObservations } from '../db/schema.js'
import { digest } from '../accounting/decisions.js'
import { compactMarketObservations } from '../fx/retention.js'
import type { IngestionService } from '../ingestion/sync.js'
import type { KalshiMarketDataService } from '../providers/kalshi/market-data.js'
import type { PolymarketMarketDataService } from '../providers/polymarket/market-data.js'

export type OutcomeTrackingProvider = 'hyperliquid' | 'manifold' | 'kalshi' | 'polymarket' | 'jupiter'
type OutcomeRefreshResult = { status: string; marketId?: string; metadata?: unknown; quoteAvailability?: string; quoteRetrievedThrough?: Date | undefined }
const outcomeTrackingMetadata = z.object({
  lifecycle: z.enum(['open', 'unknown', 'closed', 'resolved']),
  retrievedAt: z.date(),
  acquisitionProvider: z.enum(['predexon', 'prediction', 'jupiter']).optional(),
  observationSource: z.string().max(80).optional(),
})

type Inputs = {
  outcomes?: { providers: OutcomeTrackingProvider[]; refresh: (provider: OutcomeTrackingProvider, market: string,
    signal: AbortSignal) => Promise<OutcomeRefreshResult> } | undefined
  kalshi?: Pick<KalshiMarketDataService, 'lookup'> | undefined
  polymarket?: (Pick<PolymarketMarketDataService, 'trackingSnapshot'> & Partial<Pick<PolymarketMarketDataService, 'discoverCondition'>>) | undefined
  ctf?: Pick<PolymarketCollateralReader, 'standardCtfResolution'> | undefined
  onMarketFailure?: (details: { provider: string; marketId: string; reason: string; consecutiveFailures: number }) => void
  accountIds: string[]
  marketIntervalMs: number
  accountIntervalMs: number
  ingestion: Pick<IngestionService, 'syncProviderAccount'>
}

const available = (now: Date, row: { nextAttemptAt: typeof marketTracking.nextAttemptAt | typeof accountTracking.nextAttemptAt; leaseUntil: typeof marketTracking.leaseUntil | typeof accountTracking.leaseUntil }) =>
  and(lte(row.nextAttemptAt, now), or(isNull(row.leaseUntil), lte(row.leaseUntil, now)))
const leaseEnd = (now: Date) => new Date(now.getTime() + 180_000)
/**
 * Deadline-aware cadence. A held open market with a qualified quote is polled again at two thirds of its live freshness
 * window (Hyperliquid books expire after 120 s, other live books after 360 s), so latency, queueing and one retry fit
 * before the quote expires. Jitter only shortens the interval.
 */
export const quoteDeadline = (source: string, interval: number, jitter = Math.random()) =>
  Math.floor(Math.min(interval, liveReferenceWindowMs(source) * 2 / 3) * (1 - 0.1 * jitter))
/** Retry after an attempt that produced no qualified quote, by cause. */
export function retryAfter(reason: string, failures: number, held: boolean, jitter = Math.random()) {
  const step = 2 ** Math.min(Math.max(failures, 1) - 1, 6)
  const base = reason === 'rate_limited' ? 60_000 : reason === 'identity_invalid' || reason === 'unsupported_source' ? 3_600_000
    : reason === 'missing_orderbook' || reason === 'no_recent_trading' ? 60_000 : 30_000
  const cap = reason === 'identity_invalid' || reason === 'unsupported_source' ? 6 * 3_600_000
    : reason === 'rate_limited' ? 15 * 60_000 : held ? 10 * 60_000 : 3_600_000
  return Math.floor(Math.min(cap, base * step) * (1 + 0.15 * jitter))
}
/** Cause of a failed acquisition, for retry policy and operator diagnostics. */
export function failureCause(reason: string) {
  if (['jupiter_rate_limited', 'provider_budget_exceeded'].includes(reason) || /rate_limit|_429$/.test(reason)) return 'rate_limited'
  if (['tracking_market_scope', 'tracking_resolution_identity', 'jupiter_market_identity', 'tracking_conflicting_observation'].includes(reason)) return 'identity_invalid'
  if (['tracking_provider_unavailable', 'tracking_acquisition_source_missing'].includes(reason)) return 'unsupported_source'
  if (reason === 'worker_deadline_exceeded') return 'timeout'
  return 'provider_error'
}
export const nextTime = (now: Date, interval: number, failures: number, jitter = Math.random()) => {
  const qualified = failures === 0 ? interval * (1 + 0.15 * jitter)
    : Math.min(3_600_000, interval * (1 + 0.15 * jitter) * 2 ** Math.min(failures, 5))
  return new Date(now.getTime() + Math.floor(qualified))
}

export class TrackingWorker {
  constructor(private readonly db: Database, private readonly input: Inputs) {}

  async market(signal: AbortSignal, now = new Date()) {
    const providers = [...(this.input.kalshi ? ['kalshi'] : []), ...(this.input.polymarket ? ['polymarket'] : []), ...(this.input.outcomes?.providers ?? [])]
    if (signal.aborted || !providers.length) return false
    const token = randomUUID()
    const job = await this.db.transaction(async (tx) => {
      const held = exists(tx.select({ id: automaticMarketWatches.portfolioId }).from(automaticMarketWatches).innerJoin(portfolios, eq(portfolios.id, automaticMarketWatches.portfolioId)).where(and(eq(automaticMarketWatches.marketId, marketTracking.marketId), isNull(portfolios.archivedAt))))
      // 1 held quotes approaching expiry, 2 held markets missing a qualified quote, 3 held lifecycle (closed, pending
      // resolution), 5 watchlists and research interest.
      const tier = sql<number>`case when ${held} and ${marketTracking.lifecycle} = 'open' and ${marketTracking.quoteStatus} in ('observed', 'partial') and ${marketTracking.quoteFailures} = 0 then 1
        when ${held} and coalesce(${marketTracking.lifecycle}, 'unknown') not in ('closed', 'resolved') then 2 when ${held} then 3 else 5 end`
      const [candidate] = await tx.select({ job: marketTracking, provider: markets.providerCode, native: markets.externalId, event: events.externalId, asset: markets.settlementAssetCode, held: sql<boolean>`${held}` })
        .from(marketTracking).innerJoin(markets, eq(markets.id, marketTracking.marketId))
        .innerJoin(events, eq(events.id, markets.eventId))
        .where(and(available(now, marketTracking), inArray(markets.providerCode, providers), isNull(marketTracking.resolution),
          or(exists(tx.select({ id: marketWatches.portfolioId }).from(marketWatches).innerJoin(portfolios, eq(portfolios.id, marketWatches.portfolioId)).where(and(eq(marketWatches.marketId, marketTracking.marketId), isNull(portfolios.archivedAt)))),
            exists(tx.select({ id: automaticMarketWatches.portfolioId }).from(automaticMarketWatches).innerJoin(portfolios, eq(portfolios.id, automaticMarketWatches.portfolioId)).where(and(eq(automaticMarketWatches.marketId, marketTracking.marketId), isNull(portfolios.archivedAt)))),
            exists(tx.select({ id: marketResearch.ownerId }).from(marketResearch).where(and(eq(marketResearch.marketId, marketTracking.marketId),
              gt(marketResearch.expiresAt, now)))))))
        .orderBy(tier, asc(marketTracking.nextAttemptAt), asc(marketTracking.marketId)).limit(1).for('update', { skipLocked: true })
      if (!candidate) return null
      await tx.update(marketTracking).set({ leaseToken: token, leaseUntil: leaseEnd(now), lastAttemptAt: now })
        .where(eq(marketTracking.marketId, candidate.job.marketId))
      return candidate
    })
    if (!job) return false
    const taskSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
    const key = and(eq(marketTracking.marketId, job.job.marketId), eq(marketTracking.leaseToken, token))
    try {
      const shared = this.input.outcomes?.providers.find((provider) => provider === job.provider)
      if (shared && this.input.outcomes) {
        const coreVenue = shared === 'polymarket' || shared === 'kalshi'
        const multiMarketEvents = coreVenue || shared === 'jupiter'
        const assets = shared === 'polymarket' ? ['USDC', 'PUSD'] : shared === 'jupiter' ? ['JUPUSD', 'USDC']
          : [shared === 'kalshi' ? 'USD' : shared === 'hyperliquid' ? 'USDC' : 'MANA']
        // A Hyperliquid question (`q<id>`) is one event whose named outcomes are its markets; any other single-market
        // venue market is its own event.
        const questionOutcome = shared === 'hyperliquid' && /^q[1-9][0-9]{0,8}$/.test(job.event)
        if ((!multiMarketEvents && !questionOutcome && job.event !== job.native) || !assets.includes(job.asset ?? '')) {
          throw new Error('tracking_market_scope')
        }
        const result = await this.input.outcomes.refresh(shared, job.native, taskSignal)
        taskSignal.throwIfAborted()
        const observed = result.status === 'identified' && result.marketId === job.job.marketId
        if (!observed && !(shared === 'hyperliquid' && result.status === 'lifecycle_unverified')) throw new Error('tracking_market_unavailable')
        const snapshot = observed ? outcomeTrackingMetadata.parse(result.metadata)
          : { lifecycle: 'unknown', retrievedAt: new Date(), acquisitionProvider: undefined, observationSource: undefined }
        if (coreVenue && !snapshot.acquisitionProvider) throw new Error('tracking_acquisition_source_missing')
        const source = snapshot.observationSource ?? (snapshot.acquisitionProvider ? snapshot.acquisitionProvider + '_' + shared + '_book'
          : shared === 'hyperliquid' ? 'hyperliquid_outcome_book' : 'manifold_cpmm')
        await this.db.transaction(async (tx) => {
          const [claimed] = await tx.select().from(marketTracking).where(key).for('update')
          if (!claimed) return
          const monotonic = (!claimed.metadataAt || snapshot.retrievedAt >= claimed.metadataAt)
            && (lifecycleRank(claimed.lifecycle) < 2 || lifecycleRank(snapshot.lifecycle) >= lifecycleRank(claimed.lifecycle))
          const lifecycle = monotonic ? snapshot.lifecycle : claimed.lifecycle
          const quoteStatus = lifecycle === 'closed' || lifecycle === 'resolved' ? 'inactive'
            : snapshot.lifecycle === 'open' && result.quoteAvailability === 'observed' ? 'observed'
              : snapshot.lifecycle === 'open' && result.quoteAvailability === 'partial' ? 'partial' : 'missing'
          const hasQuote = monotonic && (quoteStatus === 'observed' || quoteStatus === 'partial')
          const [latest] = hasQuote ? await tx.select({ at: sharedMarketObservations.effectiveAt })
            .from(sharedMarketObservations).innerJoin(instruments, eq(instruments.id, sharedMarketObservations.instrumentId))
            .where(and(eq(instruments.marketId, claimed.marketId), eq(sharedMarketObservations.source, source),
            lte(sharedMarketObservations.retrievedAt, result.quoteRetrievedThrough ?? snapshot.retrievedAt)))
            .orderBy(desc(sharedMarketObservations.effectiveAt)).limit(1) : []
          const freshQuote = Boolean(latest && (!claimed.quoteAt || latest.at > claimed.quoteAt))
          // Metadata success and quote success are separate: an open market without a new qualified quote stays in recovery.
          const quote = this.quoteOutcome(lifecycle, freshQuote, quoteStatus, claimed.quoteFailures, job.held, source,
            result.quoteAvailability === 'unavailable' || quoteStatus === 'missing' ? 'missing_orderbook' : 'partial_quote')
          await tx.update(marketTracking).set({ failures: 0, lastSuccessAt: new Date(), ...quote.fields,
            ...(monotonic ? { lifecycle, quoteStatus, metadataAt: snapshot.retrievedAt,
              ...(freshQuote ? { quoteAt: latest!.at } : {}),
              closedAt: claimed.closedAt ?? (lifecycle === 'closed' ? snapshot.retrievedAt : null),
              lifecycleAt: claimed.lifecycle !== lifecycle ? snapshot.retrievedAt : claimed.lifecycleAt } : {}),
            leaseUntil: null, leaseToken: null, nextAttemptAt: quote.next }).where(key)
        })
        return true
      }
      let verifiedMapping: Awaited<ReturnType<PolymarketMarketDataService['discoverCondition']>> | undefined
      let lifecycle: string
      let metadataAt = new Date()
      let tradingOpensAt: Date | null = null
      let tradingClosesAt: Date | null = null
      let expectedResolutionAt: Date | null = null
      let resolution: typeof marketTracking.$inferSelect.resolution = null
      let quotes: Array<{ id: string; price: string; retrievedAt: Date; asset: string }>
      if (job.provider === 'kalshi' && this.input.kalshi) {
        const market = await this.input.kalshi.lookup(job.native, taskSignal, false)
        if (market.marketTicker !== job.native || market.eventTicker !== job.event || market.establishedPayoutUnit !== '1') throw new Error('tracking_market_scope')
        lifecycle = market.lifecycle
        metadataAt = new Date(market.retrievedAt)
        resolution = market.resolution ? { ...market.resolution, source: 'kalshi_trade_api', settlementTime: market.resolution.knownAt } : null
        tradingOpensAt = market.tradingOpensAt ? new Date(market.tradingOpensAt) : null
        tradingClosesAt = market.tradingClosesAt ? new Date(market.tradingClosesAt) : null
        expectedResolutionAt = market.expectedResolutionAt ? new Date(market.expectedResolutionAt) : null
        quotes = lifecycle === 'open' ? market.outcomes.flatMap((leg) => leg.quote?.provenance.includes('midpoint')
          ? [{ id: leg.id, price: leg.quote.value, retrievedAt: new Date(leg.quote.retrievedAt), asset: 'USD' }] : []) : []
      } else if (this.input.polymarket) {
        const result = await this.input.polymarket.trackingSnapshot(job.native, taskSignal, job.asset === 'USDC' ? this.input.ctf : undefined)
        lifecycle = result.lifecycle
        tradingOpensAt = result.tradingOpensAt ? new Date(result.tradingOpensAt) : null
        tradingClosesAt = result.tradingClosesAt ? new Date(result.tradingClosesAt) : null
        quotes = result.quotes
        resolution = 'resolution' in result ? result.resolution ?? null : null
        metadataAt = new Date(resolution?.knownAt ?? metadataAt)
        if (job.asset === 'PUSD' && lifecycle === 'open' && this.input.polymarket.discoverCondition) {
          const [existing] = await this.db.select({ id: marketInstrumentMappings.instrumentId }).from(marketInstrumentMappings)
            .innerJoin(instruments, eq(instruments.id, marketInstrumentMappings.instrumentId))
            .where(eq(instruments.marketId, job.job.marketId)).limit(1)
          if (!existing) {
            try {
              const candidate = await this.input.polymarket.discoverCondition(job.native, taskSignal)
              if (candidate.support === 'supported' && candidate.asset === job.asset && candidate.eventId === job.event
                && candidate.conditionId === job.native.toLowerCase() && candidate.generation === 'v2') verifiedMapping = candidate
            } catch { taskSignal.throwIfAborted() }
          }
        }
      } else throw new Error('tracking_provider_unavailable')
      taskSignal.throwIfAborted()
      await this.db.transaction(async (tx) => {
        const [claimed] = await tx.select().from(marketTracking).where(key).for('update')
        if (!claimed) return
        if (verifiedMapping?.asset && verifiedMapping.generation) {
          await registerInstrumentMappings(tx, claimed.marketId, verifiedMapping.asset, verifiedMapping.generation, verifiedMapping.outcomes)
        }
        const monotonic = (!claimed.metadataAt || metadataAt >= claimed.metadataAt)
          && lifecycleRank(lifecycle) >= lifecycleRank(claimed.lifecycle)

        const effectiveLifecycle = monotonic ? lifecycle : claimed.lifecycle
        const native = await tx.select().from(instruments).where(eq(instruments.marketId, claimed.marketId)).limit(100)
        if (resolution && !native.some((row) => row.externalId === resolution!.winningInstrument)) throw new Error('tracking_resolution_identity')
        const conflict = conflictingResolution(claimed.resolution, resolution)
        if (lifecycleRank(lifecycle) > 0 && (monotonic || conflict)) {
          const proof = conflict ? resolution : claimed.resolution ?? resolution
          const revision = digest([claimed.marketId, metadataAt.toISOString().slice(0, 10), lifecycle, tradingOpensAt?.toISOString(),
            tradingClosesAt?.toISOString(), expectedResolutionAt?.toISOString(), proof?.winningInstrument, conflict])
          await tx.insert(marketLifecycleEvidence).values({ marketId: claimed.marketId, revision, retrievedAt: metadataAt,
            lifecycle, tradingOpensAt, tradingClosesAt, expectedResolutionAt, resolution: proof, conflict }).onConflictDoNothing()
        }
        let newest = claimed.quoteAt
        const eligible = new Set<string>()
        for (const quote of effectiveLifecycle === 'open' ? quotes : []) {
          const leg = native.find((item) => item.externalId === quote.id
            && (item.settlementAssetCode ?? job.asset) === quote.asset)
          if (!leg) continue
          eligible.add(leg.id)
          if (!newest || quote.retrievedAt > newest) newest = quote.retrievedAt
          const source = job.provider === 'kalshi' ? 'kalshi_book' : 'polymarket_clob'
          const revision = digest([leg.id, quote.asset, source, quote.retrievedAt.toISOString()])
          const [existing] = await tx.select({ price: sharedMarketObservations.price }).from(sharedMarketObservations)
            .where(eq(sharedMarketObservations.revision, revision)).limit(1)
          if (existing && !new Decimal(existing.price).eq(quote.price)) throw new Error('tracking_conflicting_observation')
          await tx.insert(sharedMarketObservations).values({ instrumentId: leg.id, asset: quote.asset, method: 'book_midpoint',
            price: quote.price, observedAt: null, retrievedAt: quote.retrievedAt, effectiveAt: quote.retrievedAt, source,
            revision }).onConflictDoNothing()
        }
        const source = job.provider === 'kalshi' ? 'kalshi_book' : 'polymarket_clob'
        const status = effectiveLifecycle !== 'open' ? 'inactive' : eligible.size === 0 ? 'missing' : eligible.size < native.length ? 'partial' : 'observed'
        const quote = this.quoteOutcome(effectiveLifecycle, Boolean(newest && (!claimed.quoteAt || newest > claimed.quoteAt)), status,
          claimed.quoteFailures, job.held, source, eligible.size === 0 ? 'missing_orderbook' : 'partial_quote')
        await tx.update(marketTracking).set({ lifecycle: effectiveLifecycle, failures: 0, lastSuccessAt: new Date(), ...quote.fields,
          ...(monotonic && !conflict ? { metadataAt, closedAt: claimed.closedAt ?? (lifecycle === 'closed' ? metadataAt : null), lifecycleAt: claimed.lifecycle !== lifecycle
            ? metadataAt : claimed.lifecycleAt, resolution: claimed.resolution ?? resolution } : {}),
          quoteAt: newest, quoteStatus: status,
          leaseUntil: null, leaseToken: null, nextAttemptAt: quote.next }).where(key)
      })
    } catch (error) {
      if (signal.aborted) {
        await this.db.update(marketTracking).set({ leaseToken: null, leaseUntil: null }).where(key)
        return true
      }
      const consecutiveFailures = job.job.failures + 1
      const knownReasons = new Set(['tracking_market_scope', 'tracking_market_unavailable', 'tracking_acquisition_source_missing',
        'tracking_provider_unavailable', 'tracking_resolution_identity', 'tracking_conflicting_observation', 'jupiter_not_found',
        'jupiter_rate_limited', 'jupiter_response_unavailable', 'jupiter_market_identity', 'provider_budget_exceeded'])
      const reason = taskSignal.aborted ? 'worker_deadline_exceeded'
        : error instanceof z.ZodError ? 'invalid_provider_evidence'
          : error instanceof Error && knownReasons.has(error.message) ? error.message : 'acquisition_failed'
      const cause = failureCause(reason)
      const open = job.job.lifecycle !== 'closed' && job.job.lifecycle !== 'resolved'
      const quoteFailures = open ? job.job.quoteFailures + 1 : job.job.quoteFailures
      await this.db.update(marketTracking).set({ failures: consecutiveFailures, leaseToken: null, leaseUntil: null,
        lastFailure: reason, lastFailureAt: new Date(), ...(open ? { quoteFailures, quoteReason: cause } : {}),
        nextAttemptAt: new Date(Date.now() + retryAfter(cause, consecutiveFailures, job.held)) }).where(key)
      this.input.onMarketFailure?.({ provider: job.provider, marketId: job.job.marketId, reason, consecutiveFailures })
    }
    return true
  }

  /** Schedules the next attempt from the quote outcome, independently of whether the metadata request succeeded. */
  private quoteOutcome(lifecycle: string | null, freshQuote: boolean, quoteStatus: string, previousFailures: number, held: boolean,
    source: string, missingReason: 'missing_orderbook' | 'partial_quote') {
    const now = Date.now()
    if (lifecycle === 'closed' || lifecycle === 'resolved') {
      // Closed to trading or awaiting payout: lifecycle and settlement checks continue until the outcome is verified.
      return { fields: { quoteFailures: 0, quoteReason: lifecycle === 'closed' ? 'pending_resolution' : 'resolved' },
        next: new Date(now + (lifecycle === 'closed' ? 15 * 60_000 : 3_600_000)) }
    }
    if (lifecycle === 'open' && freshQuote && quoteStatus === 'observed') {
      return { fields: { quoteFailures: 0, quoteReason: 'observed' }, next: new Date(now + quoteDeadline(source, this.input.marketIntervalMs)) }
    }
    const failures = previousFailures + 1
    const reason = lifecycle === 'open' ? (freshQuote ? 'partial_quote' : missingReason) : 'lifecycle_unverified'
    return { fields: { quoteFailures: failures, quoteReason: reason },
      next: new Date(now + Math.min(retryAfter(reason === 'partial_quote' ? 'provider_error' : reason, failures, held),
        held ? 10 * 60_000 : this.input.marketIntervalMs)) }
  }

  async pruneObservations(retentionDays: number, now = new Date()) {
    const expiredLeases = this.db.select({ owner: marketResearch.ownerId, market: marketResearch.marketId }).from(marketResearch)
      .where(lte(marketResearch.expiresAt, now)).limit(1000)
    const leases = await expiredLeases
    for (const lease of leases) await this.db.delete(marketResearch).where(and(eq(marketResearch.ownerId, lease.owner),
      eq(marketResearch.marketId, lease.market), lte(marketResearch.expiresAt, now)))
    // Layered retention: intraday rows older than the window are compacted to the last original observation per
    // instrument, asset, source and UTC day. Archival daily series are kept. See fx/retention.ts.
    return compactMarketObservations(this.db, retentionDays, now)
  }

  async account(signal: AbortSignal, now = new Date()) {
    if (signal.aborted || !this.input.accountIds.length) return false
    const token = randomUUID()
    const job = await this.db.transaction(async (tx) => {
      const [candidate] = await tx.select({ job: accountTracking }).from(accountTracking)
        .innerJoin(providerAccounts, eq(providerAccounts.id, accountTracking.accountId))
        .innerJoin(portfolios, eq(portfolios.id, providerAccounts.portfolioId))
        .where(and(available(now, accountTracking), inArray(accountTracking.accountId, this.input.accountIds), isNull(providerAccounts.disabledAt), isNull(portfolios.archivedAt)))
        .orderBy(asc(accountTracking.nextAttemptAt), asc(accountTracking.scope), asc(accountTracking.accountId)).limit(1)
        .for('update', { skipLocked: true })
      if (!candidate) return null
      const { accountId, scope } = candidate.job
      await tx.update(accountTracking).set({ leaseToken: token, leaseUntil: leaseEnd(now), lastAttemptAt: now })
        .where(and(eq(accountTracking.accountId, accountId), eq(accountTracking.scope, scope)))
      return candidate.job
    })
    if (!job) return false
    let success = false
    if (job.scope === 'current' || job.scope === 'history') {
      try { success = (await this.input.ingestion.syncProviderAccount(job.accountId, job.scope)).status === 'complete' }
      catch { /* Existing sync runs and checkpoints retain provider details. */ }
    }
    const failures = success ? 0 : job.failures + 1
    const interval = this.input.accountIntervalMs * (job.scope === 'history' ? 4 : 1)
    await this.db.update(accountTracking).set({ failures, leaseToken: null, leaseUntil: null,
      ...(success ? { lastSuccessAt: new Date() } : {}), nextAttemptAt: nextTime(new Date(), interval, failures) })
      .where(and(eq(accountTracking.accountId, job.accountId), eq(accountTracking.scope, job.scope), eq(accountTracking.leaseToken, token)))
    return true
  }
}
