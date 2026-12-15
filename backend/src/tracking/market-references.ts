import { convertAmount, fxAnchors, loadFx, reportingCurrency, selectRate } from '../fx/reference.js'
import { calibrateBinaryReferences } from '../analytics/calibration.js'
import { lifecycleAt, verifiedBinaryResolution } from './lifecycle.js'
import { Decimal } from 'decimal.js'
import { alignedCorrelation } from '../analytics/correlation.js'
import { lastTradeDescription, lastTradeMethodology } from './last-trade.js'
import type { MarketRouter } from '../providers/market-router.js'
import type { HyperliquidOutcomes } from '../providers/hyperliquid/outcomes.js'
import { manifoldPrice, type ManifoldMarketData } from '../providers/manifold/market-data.js'
import { and, desc, eq, gte, inArray, lt, lte, notLike, or, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../db/client.js'
import { instruments, marketLifecycleEvidence, marketHistoryWindows, marketInstrumentMappings, markets, marketTracking, reviewedBinaryRules, sharedMarketObservations } from '../db/schema.js'
import type { PolymarketMarketDataService } from '../providers/polymarket/market-data.js'
import type { KalshiMarketDataService } from '../providers/kalshi/market-data.js'
import { digest } from '../accounting/decisions.js'
import { liveReferenceExpired } from './freshness.js'

const quotes = sharedMarketObservations
const iso = z.iso.datetime({ offset: true }).transform((value) => new Date(value).toISOString())

export class HistoryRefusal extends Error {
  constructor(readonly status: number, readonly code: string) { super(code) }
}
const refuse = (status: number, code: string): never => { throw new HistoryRefusal(status, code) }
export const historyInput = z.object({ instrumentId: z.uuid(), from: iso, through: iso, cursor: z.string().max(6000).optional(),
  source: z.enum(['native', 'auto', 'predexon', 'prediction']).optional(),
  /** Archive resolution: daily closes (default) or hourly closes for the trailing-48-hour hourly analysis. */
  granularity: z.enum(['day', 'hour']).optional() }).strict()
export type HistoryInput = z.infer<typeof historyInput>
export type AcquireHistory = (input: HistoryInput) => Promise<{ nextCursor: string | null; observations: unknown[]; coverage: string; truncated: boolean; archiveAnswersEmptyHours?: boolean }>

export function registerMarketReferences(app: FastifyInstance, db: Database,
  kalshi?: Pick<KalshiMarketDataService, 'historicalPrices'>, polymarket?: Pick<PolymarketMarketDataService, 'priceHistory'>, manifold?: ManifoldMarketData, hyperliquid?: HyperliquidOutcomes, router?: MarketRouter,
  /** Background acquisition's writable store (history-gap recovery). Defaults to the request pool. */
  acquisitionDb: Database = db) {
  app.post('/market-references/calibration', { bodyLimit: 8192, config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (request, reply) => {
    const input = z.object({ instruments: z.array(z.uuid()).min(1).max(30), forecastAt: iso, resolvedThrough: iso,
      method: z.enum(['historical_close', 'historical_sample']), evidenceMode: z.enum(['retrospective', 'knowledge']).default('retrospective'),
      venue: z.enum(['kalshi', 'polymarket']).optional(), side: z.enum(['yes', 'no']).optional() }).strict().safeParse(request.body)
    if (!input.success || input.data.forecastAt >= input.data.resolvedThrough || Date.parse(input.data.resolvedThrough) > Date.now()
      || new Set(input.data.instruments).size !== input.data.instruments.length) {
      return reply.code(422).send({ error: { code: 'invalid_calibration_scope' } })
    }
    const scope = input.data
    return db.transaction(async (tx) => {
      const catalog = await tx.select({ id: instruments.id, native: instruments.externalId, side: instruments.outcomeType,
        asset: instruments.settlementAssetCode, market: markets.id, event: markets.eventId, venue: markets.providerCode })
        .from(instruments).innerJoin(markets, eq(markets.id, instruments.marketId))
        .where(and(inArray(instruments.id, scope.instruments), notLike(markets.externalId, 'simulation:%')))
      const ids = [...new Set(catalog.map((row) => row.market))]
      const history = await lifecycleAt(tx, ids, scope.resolvedThrough)
      const counterparts = ids.length ? await tx.select().from(instruments).where(inArray(instruments.marketId, ids)) : []
      const references = await tx.selectDistinctOn([quotes.instrumentId], { row: quotes }).from(quotes)
        .innerJoin(instruments, and(eq(instruments.id, quotes.instrumentId), eq(instruments.settlementAssetCode, quotes.asset)))
        .where(and(inArray(quotes.instrumentId, scope.instruments), eq(quotes.method, scope.method),
          gte(quotes.effectiveAt, new Date(Date.parse(scope.forecastAt) - 86_400_000)), lte(quotes.effectiveAt, new Date(scope.forecastAt)),
          scope.evidenceMode === 'knowledge' ? lte(quotes.retrievedAt, new Date(scope.forecastAt)) : undefined))
        .orderBy(quotes.instrumentId, desc(quotes.effectiveAt), desc(quotes.retrievedAt), quotes.id)
      const samples = []
      const excluded = []
      for (const id of scope.instruments) {
        const row = catalog.find((entry) => entry.id === id)
        const lifecycle = row ? history.get(row.market) ?? [] : []
        const proof = row ? verifiedBinaryResolution(lifecycle, row.venue, scope.resolvedThrough) : null
        const window = lifecycle.find((entry) => entry.tradingClosesAt && entry.tradingClosesAt.toISOString() <= scope.resolvedThrough)
        const legs = counterparts.filter((entry) => entry.marketId === row?.market)
        const reference = references.find((entry) => entry.row.instrumentId === id)?.row
        const reason = !row || !['yes', 'no'].includes(row.side) || legs.length !== 2 || !legs.some((leg) => leg.outcomeType === 'yes')
          || !legs.some((leg) => leg.outcomeType === 'no') ? 'unsupported_binary_instrument'
          : scope.venue && scope.venue !== row.venue || scope.side && scope.side !== row.side ? 'outside_requested_scope'
            : !proof?.resolution || !legs.some((leg) => leg.externalId === proof.resolution?.winningInstrument && leg.settlementAssetCode === row.asset)
              ? 'verified_resolution_unavailable' : !window?.tradingClosesAt || scope.forecastAt >= window.tradingClosesAt.toISOString() || scope.forecastAt >= proof.resolution.knownAt
                ? 'pre_resolution_trading_window_unverified' : !reference || new Decimal(reference.price).lt(0) || new Decimal(reference.price).gt(1)
                  ? 'eligible_reference_unavailable' : null
        if (reason) { excluded.push({ instrumentId: id, reason }); continue }
        samples.push({ instrumentId: id, market: row!.market, event: row!.event, venue: row!.venue, side: row!.side,
          referencePrice: new Decimal(reference!.price).toFixed(), selectedOutcomeOccurred: row!.native === proof!.resolution!.winningInstrument,
          observedAt: reference!.observedAt, effectiveAt: reference!.effectiveAt, retrievedAt: reference!.retrievedAt, source: reference!.source,
          referenceRevision: reference!.revision, resolutionRevision: proof!.revision })
      }
      return { ...calibrateBinaryReferences(samples), samples, excluded, forecastAt: scope.forecastAt, resolvedThrough: scope.resolvedThrough,
        population: 'explicitly_selected_market_references_not_market_universe', referenceInterpretation: 'indicative_contract_price',
        binning: 'lower_inclusive_upper_exclusive_final_includes_one', evidenceMode: scope.evidenceMode, method: scope.method }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  app.post('/market-references/aligned', { bodyLimit: 8192, config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (request, reply) => {
    const query = z.object({ instruments: z.array(z.uuid()).min(2).max(8), from: iso, through: iso,
      frequency: z.enum(['hourly', 'daily']), evidenceMode: z.enum(['retrospective', 'knowledge']).default('retrospective'),
      // historical_archive: either archived kind (a venue's closes or its sampled history), whichever the venue publishes;
      // each observation keeps its own method.
      method: z.enum(['historical_close', 'historical_sample', 'historical_archive']), source: z.string().regex(/^[a-z0-9_]{1,80}$/).optional(),
      comparisonBasis: z.enum(['native', 'normalized_binary', 'reporting_currency']).default('native'), currency: reportingCurrency.optional(),
      transformation: z.enum(['price_change', 'percentage_return']).default('price_change'),
      offset: z.number().int().min(0).max(366).default(0), limit: z.number().int().min(1).max(60).default(30),
    }).strict().safeParse(request.body)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_aligned_history_scope' } })
    const scope = query.data
    const ids = [...new Set(scope.instruments)]
    const period = scope.frequency === 'hourly' ? 3_600_000 : 86_400_000
    const from = Date.parse(scope.from), through = Date.parse(scope.through)
    if ((scope.comparisonBasis === 'reporting_currency') !== Boolean(scope.currency) || ids.length !== scope.instruments.length || from >= through || through > Date.now() ||
      from % period || through % period || (through - from) / period > 366) {
      return reply.code(422).send({ error: { code: 'invalid_aligned_history_grid' } })
    }
    return db.transaction(async (tx) => {
      const catalog = await tx.select({ id: instruments.id, asset: instruments.settlementAssetCode, market: markets.id }).from(instruments)
        .innerJoin(markets, eq(markets.id, instruments.marketId))
        .where(and(inArray(instruments.id, ids), notLike(markets.externalId, 'simulation:%')))
      if (catalog.length !== ids.length) return reply.code(404).send({ error: { code: 'aligned_history_instrument_unavailable' } })
      // A sample belongs to the period ending at its grid cutoff. Exact boundary candles stay in their completed period.
      const step = sql.raw(String(period))
      const end = sql<string>`(ceil(extract(epoch from ${quotes.effectiveAt}) * 1000 / ${step}::numeric) * ${step}::numeric)::text`
      const observations = await tx.selectDistinctOn([quotes.instrumentId, end], {
        instrumentId: quotes.instrumentId, cutoffMs: end, price: quotes.price, asset: quotes.asset, source: quotes.source, method: quotes.method,
        observedAt: quotes.observedAt, retrievedAt: quotes.retrievedAt, effectiveAt: quotes.effectiveAt, revision: quotes.revision,
      }).from(quotes).innerJoin(instruments, eq(instruments.id, quotes.instrumentId))
        .where(and(inArray(quotes.instrumentId, ids), eq(quotes.asset, instruments.settlementAssetCode),
          scope.method === 'historical_archive' ? inArray(quotes.method, ['historical_close', 'historical_sample']) : eq(quotes.method, scope.method),
          scope.source ? eq(quotes.source, scope.source) : undefined,
          sql`${quotes.effectiveAt} > ${scope.from}::timestamptz`, lte(quotes.effectiveAt, new Date(through)),
          scope.evidenceMode === 'knowledge' ? sql`extract(epoch from ${quotes.retrievedAt}) * 1000 <= (${end})::numeric` : undefined))
        .orderBy(quotes.instrumentId, end, desc(quotes.effectiveAt), desc(quotes.retrievedAt), quotes.id)
        .limit(ids.length * 366)
      const clocks = Array.from({ length: (through - from) / period }, (_, i) => from + (i + 1) * period)
      const index = new Map(observations.map((row) => [row.instrumentId + ':' + Number(row.cutoffMs), row]))
      const grid = clocks.map((clock) => ({ asOf: new Date(clock).toISOString(),
        references: ids.map((id) => ({ instrumentId: id, observation: index.get(id + ':' + clock) ?? null })) }))
      const rules = scope.comparisonBasis === 'normalized_binary' ? await tx.select().from(reviewedBinaryRules)
        .where(and(inArray(reviewedBinaryRules.marketId, [...new Set(catalog.map((row) => row.market))]),
          lte(reviewedBinaryRules.reviewedAt, new Date(through)))) : []
      const assets = [...new Set(catalog.flatMap((row) => row.asset ? [row.asset] : []))]
      const rates = scope.currency ? await loadFx(tx, scope.from, scope.through, { assets, currency: scope.currency,
        mode: scope.evidenceMode, cutoffs: fxAnchors(grid.map((point) => point.asOf)) }) : []
      const valued = ids.map((id, index) => {
        const identity = catalog.find((row) => row.id === id)!
        const rule = rules.find((row) => row.marketId === identity.market && row.assetCode === identity.asset
          && [row.yesInstrumentId, row.noInstrumentId].includes(id))
        return grid.map((sample) => {
          const observation = sample.references[index]!.observation
          if (!observation) return { price: null, fx: null }
          if (scope.comparisonBasis === 'normalized_binary') {
            const eligible = rule && (scope.evidenceMode === 'retrospective' || rule.reviewedAt.toISOString() <= sample.asOf)
              && new Decimal(observation.price).gte(0) && new Decimal(observation.price).lte(1)
            return { price: eligible ? observation.price : null, fx: null }
          }
          if (!scope.currency || !identity.asset) return { price: observation.price, fx: null }
          const fx = selectRate(rates, identity.asset, scope.currency, sample.asOf, { mode: scope.evidenceMode })
          return { price: convertAmount(observation.price, fx.rate), fx }
        })
      })
      const pairs = ids.flatMap((left, position) => ids.slice(position + 1).map((right, j) => {
        const rightIndex = position + j + 1
        const assets = [left, right].map((id) => catalog.find((row) => row.id === id)?.asset ?? null)
        const values = (i: number) => valued[i]!.map((sample) => sample.price)
        const comparable = scope.comparisonBasis !== 'native' || assets[0] !== null && assets[0] === assets[1]
        const result = comparable ? alignedCorrelation(values(position), values(rightIndex), scope.transformation)
          : { coefficient: null, eligible: 0, reason: 'incompatible_settlement_assets', firstIndex: null, lastIndex: null }
        const pairedObservationTimes = { pairedSamples: 0, missingObservationClock: 0, maximumSkewMs: null as number | null }
        if (comparable) grid.forEach((sample, index) => {
          if (valued[position]![index]!.price === null || valued[rightIndex]![index]!.price === null) return
          pairedObservationTimes.pairedSamples++
          const a = sample.references[position]!.observation?.observedAt
          const b = sample.references[rightIndex]!.observation?.observedAt
          if (!a || !b) { pairedObservationTimes.missingObservationClock++; return }
          pairedObservationTimes.maximumSkewMs = Math.max(pairedObservationTimes.maximumSkewMs ?? 0, Math.abs(a.getTime() - b.getTime()))
        })
        return { left, right, pairedObservationTimes, coefficient: result.coefficient, pairedChanges: result.eligible, reason: result.reason,
          coverage: result.eligible === clocks.length - 1 && result.eligible > 0 ? 'complete_grid' : 'missing_changes',
          firstPairedAt: result.firstIndex === null ? null : grid[result.firstIndex]!.asOf,
          lastPairedAt: result.lastIndex === null ? null : grid[result.lastIndex]!.asOf }
      }))
      return { from: scope.from, through: scope.through, frequency: scope.frequency, method: scope.method,
        evidenceMode: scope.evidenceMode, transformation: scope.transformation, alignment: 'last_actual_observation_within_period',
        comparisonBasis: scope.comparisonBasis, reportingCurrency: scope.currency ?? null,
        payoutUnit: scope.comparisonBasis === 'normalized_binary' ? 'reviewed_binary_one_native_unit' : null,
        source: scope.source ?? null, total: grid.length, offset: scope.offset, limit: scope.limit,
        items: grid.slice(scope.offset, scope.offset + scope.limit).map((sample, j) => ({ ...sample,
          references: sample.references.map((row, i) => ({ ...row, comparison: valued[i]![scope.offset + j] })) })), pairs }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })
  app.get('/market-references', async (request, reply) => {
    const query = z.object({ instruments: z.string().max(1900) }).strict().safeParse(request.query)
    const ids = query.success ? [...new Set(query.data.instruments.split(','))].sort() : []
    if (!ids.length || ids.length > 50 || ids.some((id) => !z.uuid().safeParse(id).success)) {
      return reply.code(422).send({ error: { code: 'invalid_market_reference_scope' } })
    }
    const now = new Date()
    const rows = await db.select({ id: instruments.id, marketId: markets.id, nativeMarket: markets.externalId,
      nativeInstrument: instruments.externalId, provider: markets.providerCode, asset: instruments.settlementAssetCode,
      lifecycle: markets.lifecycle, tracked: marketTracking }).from(instruments).innerJoin(markets, eq(markets.id, instruments.marketId))
      .leftJoin(marketTracking, eq(marketTracking.marketId, markets.id)).where(and(inArray(instruments.id, ids), notLike(markets.externalId, 'simulation:%')))
    const prices = await db.selectDistinctOn([quotes.instrumentId, quotes.asset]).from(quotes)
      .where(and(inArray(quotes.instrumentId, ids), lte(quotes.effectiveAt, now), lte(quotes.retrievedAt, now),
        sql`${quotes.method} not in ('historical_close', 'historical_sample', 'historical_execution')`))
      .orderBy(quotes.instrumentId, quotes.asset, desc(quotes.effectiveAt), desc(quotes.retrievedAt), desc(quotes.revision))
    const forecastIds = rows.filter((row) => ['jupiter', 'dflow', 'manifold', 'hyperliquid'].includes(row.provider)).map((row) => row.marketId)
    const forecastWindows = forecastIds.length ? await db.selectDistinctOn([marketLifecycleEvidence.marketId], {
      marketId: marketLifecycleEvidence.marketId, close: marketLifecycleEvidence.tradingClosesAt, lifecycle: marketLifecycleEvidence.lifecycle,
    }).from(marketLifecycleEvidence).where(and(inArray(marketLifecycleEvidence.marketId, forecastIds),
      lte(marketLifecycleEvidence.retrievedAt, now)))
      .orderBy(marketLifecycleEvidence.marketId, desc(marketLifecycleEvidence.retrievedAt)) : []
    const references = ids.map((id) => {
      const row = rows.find((entry) => entry.id === id)
      if (!row) return { instrumentId: id, availability: 'unavailable' }
      const { tracked, ...meta } = row
      const window = forecastWindows.find((item) => item.marketId === row.marketId)
      const close = window?.close
      const expired = ['jupiter', 'dflow', 'manifold', 'hyperliquid'].includes(row.provider) && (!close || close <= now)
      const terminal = Boolean(tracked?.resolution) || row.lifecycle === 'resolved' || window?.lifecycle === 'resolved'
      const lifecycle = terminal ? 'resolved' : close && close <= now ? 'closed' : window?.lifecycle ?? tracked?.lifecycle ?? row.lifecycle
      const mark = expired || lifecycle === 'closed' || row.provider === 'hyperliquid' && lifecycle !== 'open'
        ? undefined : prices.find((price) => price.instrumentId === id && price.asset === row.asset
          && (row.provider !== 'hyperliquid' || price.source === 'hyperliquid_outcome_book'))
      const stale = Boolean(mark && liveReferenceExpired(mark, now))
      return { ...meta, lifecycle, availability: terminal ? 'terminal' : !mark ? 'unavailable'
        : stale ? 'stale_reference' : 'recent_reference',
      acquisition: mark?.source === 'polymarket_clob_ws' ? 'stream' : mark?.method.startsWith('historical_') ? 'archive' : mark ? 'poll' : null,
      // An expired live reference is never presented as a current quote. It stays visible as last known.
      price: terminal || stale ? null : mark?.price ?? null,
      source: mark?.source ?? null, lastKnownPrice: stale && !terminal ? mark?.price ?? null : null, liquidity: terminal ? null : mark?.liquidity ?? null, method: terminal ? null : mark?.method ?? null,
      observedAt: terminal ? null : mark?.observedAt?.toISOString() ?? null,
      retrievedAt: terminal ? null : mark?.retrievedAt.toISOString() ?? null, marketRevision: mark?.revision ?? null }
    })
    const revision = digest(references)
    reply.header('etag', '"' + revision + '"').header('cache-control', 'private, no-cache')
    if (request.headers['if-none-match'] === '"' + revision + '"') return reply.code(304).send()
    return { asOf: now.toISOString(), revision, references }
  })

  async function acquireHistory(store: Database, input: HistoryInput) {
    const { instrumentId, from, through, cursor: requestedCursor, source } = input
    const hourly = input.granularity === 'hour'
    if (hourly && Date.parse(through) - Date.parse(from) > 49 * 3_600_000) return refuse(422, 'invalid_market_history_scope')
    if (from >= through || Date.parse(through) > Date.now() || Date.parse(through) - Date.parse(from) > 366 * 86_400_000) {
      return refuse(422, 'invalid_market_history_scope')
    }
    const [selected] = await store.select({ leg: instruments, market: markets, mapping: marketInstrumentMappings }).from(instruments)
      .innerJoin(markets, eq(markets.id, instruments.marketId))
      .leftJoin(marketInstrumentMappings, eq(marketInstrumentMappings.instrumentId, instruments.id))
      .where(eq(instruments.id, instrumentId)).limit(1)
    const asset = selected?.leg.settlementAssetCode
    if (!selected || !asset || selected.market.settlementAssetCode !== asset || selected.market.externalId.startsWith('simulation:')) {
      return refuse(422, 'market_history_identity_unverified')
    }
    const venue = selected.market.providerCode
    const aggregate = (venue === 'polymarket' || venue === 'kalshi') && source !== 'native'
      && (source !== undefined || !(venue === 'kalshi' ? kalshi : polymarket))
    if (aggregate && (!router || !router.enabled(venue, source ?? 'auto'))) {
      return refuse(503, 'market_history_provider_unavailable')
    }
    const cursorScope = digest([instrumentId, from, through, source ?? 'default'])
    const storedCursor = z.object({ scope: z.literal(cursorScope), upstream: z.string().max(4096).nullable(),
      effectiveAt: iso, retrievedAt: iso, revision: z.string().min(1).max(256) }).strict()
    let stored: z.infer<typeof storedCursor> | undefined
    if (requestedCursor?.startsWith('stored:')) {
      try {
        stored = storedCursor.parse(JSON.parse(Buffer.from(requestedCursor.slice(7), 'base64url').toString('utf8')))
      } catch { return refuse(422, 'invalid_market_history_cursor') }
    }
    const cursor = stored ? stored.upstream ?? undefined : requestedCursor
    const revision = digest([instrumentId, from, through, cursor ?? null, source ?? 'default', ...(aggregate ? ['paged-v2'] : []), ...(hourly ? ['hour'] : [])])
    const [cached] = await store.select().from(marketHistoryWindows).where(eq(marketHistoryWindows.revision, revision)).limit(1)
    const openingFloor = new Date(Date.parse(from) - 7 * 86_400_000)
    const hyperliquidWindow = selected.market.providerCode === 'hyperliquid'
    const pageCursor = z.object({ scope: z.string(), through: z.number().int(),
      source: z.enum(['predexon', 'prediction']), page: z.string().min(1).max(2048) }).strict()
    let continuation: z.infer<typeof pageCursor> | null = null
    if (aggregate && cursor?.startsWith('page:')) {
      try {
        continuation = pageCursor.parse(JSON.parse(Buffer.from(cursor.slice(5), 'base64url').toString('utf8')))
      } catch { return refuse(422, 'invalid_market_history_cursor') }
      if (continuation.scope !== cursorScope || source && source !== 'auto' && source !== continuation.source
        || !router?.enabled(venue, continuation.source)) {
        return refuse(422, 'invalid_market_history_cursor')
      }
    }
    const cursorTime = continuation?.through ?? (cursor && (hyperliquidWindow || aggregate) && /^\d{13}$/.test(cursor) ? Number(cursor) : null)
    if ((hyperliquidWindow || aggregate) && cursor && (cursorTime === null || cursorTime <= Date.parse(from)
      || cursorTime > Date.parse(through) || !continuation && cursorTime === Date.parse(through))) {
      return refuse(422, 'invalid_market_history_cursor')
    }
    const queryThrough = cursorTime ?? Date.parse(through)
    const archiveFrom = Math.max(openingFloor.getTime(), queryThrough - (aggregate ? 7 * 24 : 48) * 3_600_000)
    const queryFrom = Math.max(Date.parse(from), archiveFrom)
    const hour = 3_600_000
    const lastHourlyClose = Math.floor((queryThrough + 1) / hour) * hour - 1
    const expectedCloses = Math.max(0, Math.floor((lastHourlyClose - queryFrom) / hour) + 1)
    let nextCursor = cached?.nextCursor ?? null
    if (stored && !cached) return refuse(422, 'invalid_market_history_cursor')
    if (!stored && (!cached || Date.now() - cached.retrievedAt.getTime() > 3_600_000)) {
      let points: Array<{ at: string; price: string; methodology?: string }>
      let evidenceSource = selected.market.providerCode + '_historical_reference'
      const signal = AbortSignal.timeout(12_000)
      try {
        if (aggregate && router && (selected.leg.outcomeType === 'yes' || selected.leg.outcomeType === 'no')
          && (venue === 'kalshi' && asset === 'USD' || venue === 'polymarket' && selected.mapping?.asset === asset)) {
          const outcome = { side: selected.leg.outcomeType as 'yes' | 'no', nativeInstrument: selected.mapping?.subscriptionToken ?? selected.leg.externalId }
          const data = await router.read(venue, continuation?.source ?? source ?? 'auto', signal, async (candidate) => {
            if (candidate.historyPage) return candidate.historyPage(venue, selected.market.externalId, outcome,
              archiveFrom, queryThrough, continuation?.page ?? null, signal)
            if (continuation) throw new Error('market_history_cursor_unsupported')
            return { points: await candidate.history(venue, selected.market.externalId, outcome, archiveFrom, queryThrough, signal), nextCursor: null }
          }, {
            rank: (page) => page.nextCursor || page.points.some((point) => {
              const at = Date.parse(point.at)
              return at >= archiveFrom && at <= queryThrough
            }) ? 1 : 0,
            sufficient: 1,
          })
          evidenceSource = data.source + '_' + venue + '_history'
          points = data.data.points
          if (data.data.nextCursor && data.data.nextCursor === continuation?.page) throw new Error('market_history_cursor_stalled')
          nextCursor = data.data.nextCursor
            ? 'page:' + Buffer.from(JSON.stringify({ scope: cursorScope, through: queryThrough, source: data.source,
              page: data.data.nextCursor })).toString('base64url')
            : queryFrom > Date.parse(from) ? String(queryFrom - 1) : null
        } else if (selected.market.providerCode === 'hyperliquid' && hyperliquid && asset === 'USDC'
          && selected.leg.externalId === '#' + selected.market.externalId + (selected.leg.outcomeType === 'yes' ? '0' : '1')) {
          points = await hyperliquid.history(selected.leg.externalId, archiveFrom, queryThrough, signal)
          nextCursor = queryFrom > Date.parse(from) ? String(queryFrom - 1) : null
        } else if (selected.market.providerCode === 'manifold' && manifold && asset === 'MANA'
          && (selected.leg.outcomeType === 'yes' || selected.leg.outcomeType === 'no')) {
          const side = selected.leg.outcomeType
          const result = await manifold.history(selected.market.externalId, openingFloor.getTime(), Date.parse(through), cursor ?? null, signal)
          points = result.points.map((row) => ({ at: row.at, price: manifoldPrice(row.probability, side) }))
          nextCursor = result.nextCursor
        } else if (selected.market.providerCode === 'kalshi' && kalshi && asset === 'USD' && !cursor
          && (selected.leg.outcomeType === 'yes' || selected.leg.outcomeType === 'no')) {
          const side = selected.leg.outcomeType
          // Hourly: 60-minute candles from a day before the range (Kalshi returns at most 500 candles per request).
          const start = hourly ? Math.max(openingFloor.getTime(), Date.parse(from) - 86_400_000) : openingFloor.getTime()
          const result = await kalshi.historicalPrices({ marketTicker: selected.market.externalId, side, minutes: hourly ? 60 : 1440,
            from: Math.floor(start / 1000), through: Math.floor(Date.parse(through) / 1000) }, signal)
          points = result.items.flatMap((row) => row.price === null ? [] : [{ at: row.timestamp, price: row.price }])
        } else if (selected.market.providerCode === 'polymarket' && polymarket && selected.mapping?.asset === asset) {
          const response = await polymarket.priceHistory({ tokenId: selected.leg.externalId, interval: hourly ? '1w' : 'max',
            bucketSeconds: hourly ? 3600 : 86400, ...(cursor ? { cursor } : {}) }, signal)
          const result = z.object({ tokenId: z.literal(selected.leg.externalId), items: z.array(z.object({
            observedAt: iso, price: z.string().regex(/^(?:0|1)(?:\.\d{1,18})?$/).refine((value) => Number(value) <= 1),
          })).max(500), nextCursor: z.string().max(4096).nullable() }).parse(response)
          points = result.items.map((row) => ({ at: row.observedAt, price: row.price }))
          nextCursor = result.nextCursor
        } else if (selected.market.providerCode === 'jupiter' && asset === 'JUPUSD' && !cursor) {
          // Jupiter publishes no market price archive. Its history is the stored executions: the exchange trade feed
          // and chain-verified fills. Upstream Polymarket or Kalshi prices are a different instrument and are not used.
          points = []
        } else return refuse(503, 'market_history_provider_unavailable')
      } catch (error) {
        if (error instanceof HistoryRefusal) throw error
        return refuse(502, 'market_history_acquisition_failed')
      }
      const method = ['kalshi', 'hyperliquid'].includes(selected.market.providerCode) ? 'historical_close' : 'historical_sample'
      const retrievedAt = new Date()
      await store.transaction(async (tx) => {
        const rows = points.filter((row) => Date.parse(row.at) >= openingFloor.getTime() && row.at <= through)
          .map((row) => ({ instrumentId, asset, price: row.price, observedAt: new Date(row.at), effectiveAt: new Date(row.at),
            retrievedAt, method: row.methodology ?? method, source: evidenceSource,
            revision: digest([instrumentId, evidenceSource, row.methodology ?? method, row.at, row.price]) }))
        if (rows.length) await tx.insert(quotes).values(rows).onConflictDoNothing()
        await tx.insert(marketHistoryWindows).values({ instrumentId, revision, retrievedAt, nextCursor })
          .onConflictDoUpdate({ target: marketHistoryWindows.revision, set: { retrievedAt, nextCursor } })
      })
    }
    // Executions are returned only from the qualified last-trade sources the Replay loader also reads.
    const historical = and(eq(quotes.instrumentId, instrumentId), eq(quotes.asset, asset), or(
      inArray(quotes.method, ['historical_close', 'historical_sample']),
      and(eq(quotes.method, lastTradeMethodology.method), inArray(quotes.source, [...lastTradeMethodology.sources]))))
    const observations = await store.select().from(quotes).where(and(historical, gte(quotes.effectiveAt, new Date((hyperliquidWindow || aggregate) ? queryFrom : from)), lte(quotes.effectiveAt, new Date((hyperliquidWindow || aggregate) ? queryThrough : through)),
      stored ? sql`(${quotes.effectiveAt}, ${quotes.retrievedAt}, ${quotes.revision}) < (${stored.effectiveAt}::timestamptz, ${stored.retrievedAt}::timestamptz, ${stored.revision})` : undefined))
        .orderBy(desc(quotes.effectiveAt), desc(quotes.retrievedAt), desc(quotes.revision)).limit(501)
    const opening = await store.select().from(quotes).where(and(historical, gte(quotes.effectiveAt, openingFloor), lt(quotes.effectiveAt, new Date(from))))
        .orderBy(desc(quotes.effectiveAt), desc(quotes.retrievedAt), desc(quotes.revision)).limit(1)
    const page = observations.slice(0, 500)
    if (observations.length > 500) {
      const last = page.at(-1)!
      nextCursor = 'stored:' + Buffer.from(JSON.stringify({
        scope: cursorScope, upstream: cursor ?? null, effectiveAt: last.effectiveAt.toISOString(),
        retrievedAt: last.retrievedAt.toISOString(), revision: last.revision,
      })).toString('base64url')
    }
    // Only archives that publish a close for every traded hour (Kalshi native candlesticks, Hyperliquid candles) answer
    // for an hour without one. An aggregator page or a sampled price history can be empty because of a coverage gap.
    const archiveAnswersEmptyHours = !aggregate && (venue === 'kalshi' || venue === 'hyperliquid')
    const missingHourlyCloses = hyperliquidWindow ? Array.from({ length: expectedCloses },
      (_, index) => new Date(lastHourlyClose - index * hour).toISOString())
      .filter((at) => !page.some((point) => point.effectiveAt.toISOString() === at)) : []
    return { instrumentId, coverage: observations.length || opening.length ? 'observations_only' : 'unavailable',
      openingReference: page.find((row) => row.effectiveAt.toISOString() === from) ?? opening[0] ?? null,
      observationRange: { earliestReturned: page.at(-1)?.effectiveAt ?? null, latestReturned: page[0]?.effectiveAt ?? null,
        continuityEstablished: false },
      ...(hyperliquidWindow || aggregate ? { requestedRange: { from, through },
        queriedRange: { from: new Date(archiveFrom), through: new Date(queryThrough) },
        partialCoverage: aggregate || nextCursor !== null || missingHourlyCloses.length > 0, missingHourlyCloses } : {}),
      ...(venue === 'jupiter' ? { valuation: lastTradeDescription } : {}),
      archiveAnswersEmptyHours,
      cached: Boolean(cached && Date.now() - cached.retrievedAt.getTime() <= 3_600_000), nextCursor, observations: page,
      truncated: observations.length > 500 || nextCursor !== null }
  }
  app.post('/market-references/history', { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }, async (request, reply) => {
    const body = historyInput.safeParse(request.body)
    if (!body.success) return reply.code(422).send({ error: { code: 'invalid_market_history_scope' } })
    try { return await acquireHistory(db, body.data) }
    catch (error) {
      if (error instanceof HistoryRefusal) return reply.code(error.status).send({ error: { code: error.code } })
      throw error
    }
  })
  // Automatic history-gap recovery reuses the same acquisition, identity checks and provider adapters.
  return { acquireHistory: (input: HistoryInput) => acquireHistory(acquisitionDb, input) }

}
