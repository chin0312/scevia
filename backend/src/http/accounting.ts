import { csvNumber, csvText } from '../analytics/csv.js'
import { allocationBases, allocationDimensions, classifyMarket as classifyMarketRaw, eventRegions } from '../tracking/classification.js'
import { readEventRelationships } from '../tracking/event-relationships.js'
import { calibrateBinaryReferences } from '../analytics/calibration.js'
import { corroboratePaperSettlement, latestPaperReview, paperResolutionEvidence } from '../accounting/paper-resolution.js'
import { prepareHistoricalProjection as prepareHistoricalProjectionRaw } from '../accounting/historical-projection.js'
import { weightedOverlap } from '../analytics/overlap.js'
import { paperBucketIdentity } from '../accounting/paper.js'
import { consolidatePerformance as consolidatePerformanceRaw } from '../fx/consolidated.js'
import { reportingPerformance as reportingPerformanceRaw } from '../fx/performance.js'
import { fxAnchors, fxEvidenceMode, loadFx as loadFxRaw, reportingCurrency, reportAmounts, selectRate, convertAmount } from '../fx/reference.js'
import { lifecycleAt, verifiedBinaryResolution } from '../tracking/lifecycle.js'
import { nativeDemoMarkets, reconcileHoldingDemand, trackedDemoCapture } from '../tracking/demand.js'
import { sharedTrackingEvidence as sharedTrackingEvidenceRaw } from '../tracking/evidence.js'
import { demoMarketAt } from '../demo/dataset.js'
import { demoResolutionEvidence } from '../demo/resolutions.js'
import { kalshiCsvMapping, parseMappedKalshiCsv } from '../accounting/kalshi-csv.js'
import { registerScenarioRoutes, type RefreshPaperMarket } from './scenarios.js'
import { methodology, scopedReference, ScenarioError, type ScenarioBaseline, type ScenarioHolding, type FundingBucket } from '../scenarios/engine.js'
import { detectFxGaps, detectHourlyGaps, detectMarketGaps } from '../tracking/recovery.js'
import { canonicalInstrumentKeys, instrumentKey } from '../analytics/scope.js'
import { nativeToSimulation, simulationNatives } from '../analytics/simulation-identity.js'
import { Decimal } from 'decimal.js'
import { createHash, randomUUID } from 'node:crypto'
import { and, count, desc, eq, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm'
import { lastTradeMethodology } from '../tracking/last-trade.js'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../db/client.js'
import { portfolioReadiness } from '../tracking/readiness.js'
import { financialImportBatches as batches, portfolios, providerAccounts, users, marketTracking, sharedMarketObservations, sourceRecords, fills, instruments, markets, events, reviewedBinaryRules, reviewedSettlementConstraints, portfolioAccountingDecisions as decisions } from '../db/schema.js'
import { normalizeManualEvent, parseFinancialCsv } from '../accounting/csv.js'
import { loadProviderEvidence as loadProviderEvidenceRaw } from '../accounting/provider-evidence.js'
import type { Evidence, PortfolioDecision } from '../accounting/model.js'
import { applyDecisions, compose, digest, potentialOverlaps, recordKey, replacementDecisions } from '../accounting/decisions.js'
import { conditionalSettlementResponse, exposureResponse, performanceResponse } from '../analytics/contracts.js'
import { MAX_ANALYTICS_DAYS, concentration, analyzePerformance as analyzePerformanceRaw } from '../analytics/performance.js'
import { analyzeExposure as analyzeExposureRaw, analyzeReportedExposure, jointSettlement, type ReviewedRule } from '../analytics/exposure.js'
import { settlementRisk } from '../analytics/settlement.js'
import { prepareAccounting, replayAccounting as replayAccountingRaw } from '../accounting/ledger.js'
import { profiled, stage } from '../observability/profile.js'
import { isLiveReferenceSource, liveReferenceExpired, liveReferenceWindowMs } from '../tracking/freshness.js'
import { readUnderlyingAt, readUnderlyingReferences, type CoinGeckoAccess } from '../fx/coingecko.js'
import { determine, positionPayoffs, stressScenario, underlyingAssets } from '../analytics/underlying-stress.js'
import { reviewedEventClassifications, underlyingMarketMappings, underlyingStressRuns } from '../db/schema.js'
import { reviewedEventsByMarket } from '../tracking/reviewed-classification.js'
import { keyOf, markReusable, SingleFlight, snapshotClock } from './read-cache.js'
import { cutoffKey, reusePoint, rowHashes } from '../analytics/replay-memo.js'
import { BENCHMARK_LIMIT, BenchmarkUpstreamError, OBSERVATION_TOLERANCE_MS, benchmarkCurrency, benchmarkId, type BenchmarkData } from '../benchmarks/coingecko.js'
import { compareBenchmarks } from '../benchmarks/compare.js'
import { cumulativeTradingRealized, dailyRealized, directionalEpisodeStatistics, executionAmount, mondayUtc, episodeMembership, episodeStatistics, executionActivity, executionDates, positionEpisodes, postedExecutions, realizedDayStatistics, realizedPostings, realizedTotal, tradingNetCalendar, tradingUnrealized, markQualification, seriesState, type Episode, type Translate, type UnitVerified } from '../analytics/episodes.js'

const prepareHistoricalProjection = profiled('projection_prepare', prepareHistoricalProjectionRaw)
const consolidatePerformance = profiled('fx_consolidate', consolidatePerformanceRaw)
const reportingPerformance = profiled('fx_reporting', reportingPerformanceRaw)
const loadFx = profiled('fx_load', loadFxRaw)
const classifyMarket = profiled('classification', classifyMarketRaw)
const sharedTrackingEvidence = profiled('evidence_tracking', sharedTrackingEvidenceRaw)
const loadProviderEvidence = profiled('evidence_provider', loadProviderEvidenceRaw)
const analyzePerformance = profiled('performance', analyzePerformanceRaw)
const analyzeExposure = profiled('exposure', analyzeExposureRaw)
const replayAccounting = profiled('replay', replayAccountingRaw)
const lifecycleConfirmationWindowMs = liveReferenceWindowMs('lifecycle_confirmation')

const uuid = { type: 'string', format: 'uuid' }
const portfolioParams = { type: 'object', required: ['portfolioId'], properties: { portfolioId: uuid } }
const batchParams = { type: 'object', required: ['portfolioId', 'batchId'], properties: { portfolioId: uuid, batchId: uuid } }
const auth = { security: [{ bearerAuth: [] }] }
const prefix = '/portfolios/:portfolioId'
const maxBatches = 25
const maxRetainedBatches = 250
type AccountingRead = Pick<Database, 'select' | 'selectDistinctOn' | 'execute'>
const operationalCutoff = '9999-12-31T23:59:59.999Z'
const adjustmentItem = z.object({
  key: z.string().min(1).max(120), action: z.enum(['include', 'distinct', 'exclude', 'restore', 'correct', 'duplicate', 'reset_correction', 'reset_identity', 'reset_duplicate', 'reset_all']),
  correction: z.record(z.string(), z.unknown()).optional(), duplicateOf: z.string().min(1).max(120).optional(),
}).strict()
const recordFilter = z.object({
  account: z.string().min(1).max(160).optional(), venue: z.string().min(1).max(160).optional(),
  instrument: z.string().min(1).max(160).optional(), market: z.string().min(1).max(160).optional(), event: z.uuid().optional(),
  type: z.string().min(1).max(40).optional(), batchId: z.uuid().optional(),
  source: z.enum(['provider', 'import', 'manual']).optional(),
  inclusion: z.enum(['included', 'unresolved', 'excluded']).optional(),
  key: z.string().max(120).optional(),
  from: z.iso.datetime({ offset: true }).optional(), through: z.iso.datetime({ offset: true }).optional(),
  duplicates: z.enum(['yes', 'no']).optional(), review: z.enum(['required', 'clear']).optional(),
  search: z.string().max(100).optional(),
}).strict()
const adjustmentRequest = z.object({
  changes: z.array(adjustmentItem).min(1).max(1000).optional(),
  selection: recordFilter.extend({
    action: z.enum(['include', 'exclude', 'restore', 'reset_correction', 'reset_duplicate', 'reset_identity', 'reset_all']),
    except: z.array(z.string().min(1).max(120)).max(1000).optional(),
  }).refine((value) => Object.keys(value).some((key) => key !== 'action' && key !== 'except')).optional(),
  revision: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}).strict().refine((value) => !!value.changes !== !!value.selection)
const missing = { error: { code: 'not_found' } }
function concurrentWrite(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const pg = ('cause' in error && error.cause ? error.cause : error) as { code?: string; constraint?: string }
  return pg.code === '40001' || pg.code === '40P01'
    || (pg.code === '23505' && ['accounting_decision_revision_unique', 'accounting_decision_operation_unique'].includes(pg.constraint ?? ''))
}


export function registerAccountingRoutes(app: FastifyInstance, database: Database, resolvePublic?: (url: string, type: import('../scenarios/public-market.js').PublicSelection['assetIdType'], assetId?: string) => Promise<unknown>,
  stress?: { coingecko: CoinGeckoAccess; budget?: { reserve(provider: string, units?: number): Promise<void> } }, refreshPaperMarket?: RefreshPaperMarket, publicDemoCapturedValuation = false,
  benchmarks?: BenchmarkData,
  /** Background tracking's writable store (demand reconciliation, paper postings). Defaults to the request pool. */
  acquisitionDatabase: Database = database,
  /** Whether this runtime's tracking worker is running (keeps held quotes current without a client-triggered sweep). */
  trackerRunning: () => boolean = () => false) {
  const allocationProjections = new Map<string, { expires: number; project: ReturnType<typeof prepareHistoricalProjection> }>()
  async function owned(portfolioId: string, ownerId: string) {
    const [row] = await database.select({ id: portfolios.id }).from(portfolios)
      .where(and(eq(portfolios.id, portfolioId), eq(portfolios.ownerId, ownerId), eq(portfolios.simulationOnly, false))).limit(1)
    return row !== undefined
  }
  async function archived(portfolioId: string) {
    const [row] = await database.select({ archivedAt: portfolios.archivedAt }).from(portfolios).where(eq(portfolios.id, portfolioId)).limit(1)
    return row?.archivedAt != null
  }
  async function paperMode(portfolioId: string, read: AccountingRead = database) {
    const [row] = await read.select({ paper: portfolios.paper }).from(portfolios).where(eq(portfolios.id, portfolioId)).limit(1)
    return row?.paper ?? null
  }
  app.post<{ Params: { portfolioId: string }; Body: { csv: string; kalshiMapping?: unknown; providerAccountId?: string; sourceLinks?: Record<string, string>; replaces?: string; acceptUnlinked?: boolean } }>(prefix + '/imports/preview', {
    bodyLimit: 512 * 1024,
    schema: {
      ...auth, tags: ['accounting'], summary: 'Validate a canonical CSV and create an expiring preview',
      params: portfolioParams,
      body: { type: 'object', required: ['csv'], additionalProperties: false, properties: { csv: { type: 'string', maxLength: 500000 }, kalshiMapping: { type: 'object', additionalProperties: true }, providerAccountId: uuid, replaces: uuid, acceptUnlinked: { type: 'boolean' }, sourceLinks: { type: 'object', maxProperties: 2000, additionalProperties: uuid } } },
    },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    if (await archived(portfolioId)) return reply.code(409).send({ error: { code: 'portfolio_archived' } })
    if (await paperMode(portfolioId)) return reply.code(422).send({ error: { code: 'paper_workflow_requires_virtual_records' } })
    const replaces = request.body.replaces
    if (replaces) {
      const previous = await getBatch(portfolioId, replaces)
      if (!previous?.confirmedAt || previous.supersededAt) return reply.code(409).send({ error: { code: 'import_replacement_conflict' } })
    }
    const association = request.body.providerAccountId ?? null
    const sourceLinks = request.body.sourceLinks ?? {}
    const acceptUnlinked = request.body.acceptUnlinked === true
    const [account] = association ? await database.select({ id: providerAccounts.id, venue: providerAccounts.providerCode, externalId: providerAccounts.externalAccountId })
      .from(providerAccounts).where(and(eq(providerAccounts.id, association), eq(providerAccounts.portfolioId, portfolioId))) : []
    if (association && !account) return reply.code(404).send(missing)
    if (!association && (acceptUnlinked || Object.keys(sourceLinks).length)) return reply.code(422).send({ error: { code: 'source_links_require_account' } })
    let parsed: ReturnType<typeof parseFinancialCsv>
    try {
      if (request.body.kalshiMapping === undefined) parsed = parseFinancialCsv(request.body.csv)
      else {
        const mapping = kalshiCsvMapping.safeParse(request.body.kalshiMapping)
        if (!mapping.success) throw new Error('kalshi_csv_mapping_invalid')
        parsed = parseMappedKalshiCsv(request.body.csv, mapping.data)
      }
    }
    catch (error) { return reply.code(422).send({ error: { code: (error as Error).message } }) }
    if (request.body.kalshiMapping !== undefined && !parsed.issues.length) {
      const namespace = account?.externalId.startsWith('kalshi:demo:') ? 'demo:' : ''
      const nativeIds = [...new Set(parsed.rows.flatMap((row) => row.instrument ? [namespace + row.instrument] : []))]
      if (nativeIds.length > 2000) return reply.code(422).send({ error: { code: 'kalshi_mapping_scope_limit' } })
      const matched = nativeIds.length ? await database.select({ id: instruments.id, native: instruments.externalId, ticker: markets.externalId })
        .from(instruments).innerJoin(markets, eq(instruments.marketId, markets.id))
        .where(and(eq(markets.providerCode, 'kalshi'), inArray(instruments.externalId, nativeIds))) : []
      const canonical = new Map(matched.filter((row) => row.native === row.ticker + ':yes' || row.native === row.ticker + ':no')
        .map((row) => [row.native, row.id]))
      parsed.rows = parsed.rows.map((row) => {
        const id = row.instrument ? canonical.get(namespace + row.instrument) : undefined
        return id ? { ...row, instrument: id, canonicalInstrumentId: id } : row
      })
    }
    const mappedKalshiIds = [...new Set(parsed.rows.flatMap((row) => row.venue === 'kalshi' && row.canonicalInstrumentId ? [row.canonicalInstrumentId] : []))]
    if (mappedKalshiIds.length > 2000) return reply.code(422).send({ error: { code: 'kalshi_mapping_scope_limit' } })
    if (mappedKalshiIds.length) {
      const matches = await database.select({ nativeMarket: markets.externalId }).from(instruments)
        .innerJoin(markets, eq(instruments.marketId, markets.id))
        .where(and(eq(markets.providerCode, 'kalshi'), inArray(instruments.id, mappedKalshiIds)))
      const demo = account?.externalId.startsWith('kalshi:demo:') === true
      if (matches.length !== mappedKalshiIds.length || matches.some((row) => row.nativeMarket.startsWith('demo:') !== demo)) {
        return reply.code(422).send({ error: { code: 'kalshi_import_environment_mismatch' } })
      }
    }
    const explicitIds = [...new Set(parsed.rows.flatMap((row) => row.canonicalInstrumentId ? [row.canonicalInstrumentId] : []))]
    if (explicitIds.length > 2000) return reply.code(422).send({ error: { code: 'import_mapping_scope_limit' } })
    if (explicitIds.length) {
      const [portfolio] = await database.select({ revision: sql<string | null>`coalesce(${portfolios.demo}->>'catalogRevision', ${portfolios.demo}->>'revision')` }).from(portfolios)
        .where(eq(portfolios.id, portfolioId))
      const catalog = await database.select({ native: markets.externalId }).from(instruments)
        .innerJoin(markets, eq(instruments.marketId, markets.id)).where(inArray(instruments.id, explicitIds))
      if (catalog.some((row) => row.native.startsWith('simulation:') && !row.native.startsWith('simulation:' + portfolio?.revision + ':'))) {
        return reply.code(422).send({ error: { code: 'demo_instrument_scope_mismatch' } })
      }
    }
    const unresolvedRows = parsed.rows.filter((row) => !row.id || ((row.type === 'split' || row.type === 'merge') && !row.completeSet)).length
    if (parsed.issues.length) return reply.code(422).send({ ...parsed, unresolvedRows, batchId: null })
    if (account && parsed.rows.some((row) => row.venue !== account.venue)) {
      return reply.code(422).send({ error: { code: 'associated_venue_mismatch' } })
    }
    const ids = new Set(parsed.rows.map((row) => row.id))
    if (Object.keys(sourceLinks).some((id) => !ids.has(id))) return reply.code(422).send({ error: { code: 'source_link_row_missing' } })
    const linkedIds = [...new Set(Object.values(sourceLinks))]
    if (association && linkedIds.length) {
      const linked = await database.select({ id: sourceRecords.id }).from(sourceRecords)
        .where(and(inArray(sourceRecords.id, linkedIds), eq(sourceRecords.providerAccountId, association)))
      if (linked.length !== linkedIds.length) return reply.code(422).send({ error: { code: 'source_link_outside_account' } })
    }
    const normalizedRows = parsed.rows.map((row) => JSON.stringify(row)).sort()
    const hashInput = association ? [association, Object.entries(sourceLinks).sort(), normalizedRows, ...(acceptUnlinked ? [true] : [])] : normalizedRows
    const contentHash = createHash('sha256').update(JSON.stringify(hashInput)).digest('hex')
    const now = new Date()
    const preview = await database.transaction(async (tx) => {
      await tx.select({ id: portfolios.id }).from(portfolios).where(eq(portfolios.id, portfolioId)).for('update')
      await tx.delete(batches).where(and(eq(batches.portfolioId, portfolioId), isNull(batches.confirmedAt), lte(batches.expiresAt, now)))
      const existing = await tx.select({ id: batches.id, contentHash: batches.contentHash, expiresAt: batches.expiresAt, confirmedAt: batches.confirmedAt, supersededAt: batches.supersededAt })
        .from(batches).where(and(eq(batches.portfolioId, portfolioId), eq(batches.manual, false))).limit(maxRetainedBatches)
      const repeat = existing.find((row) => row.contentHash === contentHash)
      if (repeat) return repeat
      if (existing.length >= maxRetainedBatches || existing.filter((row) => !row.supersededAt).length >= maxBatches) return null
      const [created] = await tx.insert(batches).values({
        portfolioId, contentHash, associatedAccountId: association, sourceLinks, acceptUnlinked, observations: parsed.rows, expiresAt: new Date(now.getTime() + 30 * 60 * 1000),
      }).returning({ id: batches.id, expiresAt: batches.expiresAt, confirmedAt: batches.confirmedAt, supersededAt: batches.supersededAt })
      return created
    })
    if (!preview) return reply.code(409).send({ error: { code: 'import_batch_limit' } })
    const candidate = await getBatch(portfolioId, preview.id)
    if (!candidate) return reply.code(404).send(missing)
    const state = await loadEvidence(portfolioId, operationalCutoff, preview.confirmedAt ? undefined : candidate, undefined, replaces)
    if (state.truncated) return reply.code(422).send({ error: { code: 'provider_evidence_limit' } })
    const reviewRevision = importRevision(state, preview.id, replaces)
    if (!preview.confirmedAt) await database.update(batches).set({ reviewDigest: reviewRevision, reviewReplaces: replaces ?? null })
      .where(and(eq(batches.id, preview.id), eq(batches.portfolioId, portfolioId), isNull(batches.confirmedAt)))
    const proposed = state.truncated ? null : replay(state, now.toISOString())
    const previewSummary = proposed ? {
      status: proposed.status,
      discrepancies: proposed.discrepancies.filter((issue) => issue.sources.some((source) => 'batchId' in source && source.batchId === preview.id)),
      matchedEvents: proposed.events.filter((event) => event.sources.some((source) => 'batchId' in source && source.batchId === preview.id)).length,
    } : null
    return { batchId: preview.id, reviewRevision, replacementDecisions: state.replacement.report, previewSummary, associatedAccountId: association, expiresAt: preview.expiresAt, confirmedAt: preview.confirmedAt, supersededAt: preview.supersededAt, unresolvedRows, ...parsed, rows: candidate.observations }
  })

  app.get<{ Params: { portfolioId: string }; Querystring: { offset?: number } }>(prefix + '/imports', {
    schema: { ...auth, tags: ['accounting'], summary: 'List owned import batches', params: portfolioParams,
      querystring: { type: 'object', properties: { offset: { type: 'integer', minimum: 0, maximum: 250 } } } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const offset = request.query.offset ?? 0
    const rows = await database.select({ batchId: batches.id, createdAt: batches.createdAt, expiresAt: batches.expiresAt,
      confirmedAt: batches.confirmedAt, supersededAt: batches.supersededAt, supersededBy: batches.supersededBy,
      associatedAccountId: batches.associatedAccountId,
    }).from(batches).where(and(eq(batches.portfolioId, portfolioId), eq(batches.manual, false))).orderBy(desc(batches.createdAt), desc(batches.id)).limit(25).offset(offset)
    const now = new Date()
    return { items: rows.map((row) => ({ ...row, status: row.supersededAt ? 'superseded' : row.confirmedAt ? 'active'
      : row.expiresAt <= now ? 'expired' : 'preview' })), offset }
  })

  const getBatch = async (portfolioId: string, batchId: string) => {
    const [batch] = await database.select().from(batches)
      .where(and(eq(batches.id, batchId), eq(batches.portfolioId, portfolioId))).limit(1)
    return batch
  }
  app.get<{ Params: { portfolioId: string; batchId: string } }>(prefix + '/imports/:batchId', {
    schema: { ...auth, tags: ['accounting'], summary: 'Read an owned import batch', params: batchParams },
  }, async (request, reply) => {
    const { portfolioId, batchId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const batch = await getBatch(portfolioId, batchId)
    if (!batch || (!batch.confirmedAt && batch.expiresAt <= new Date())) return reply.code(404).send(missing)
    return { batchId, associatedAccountId: batch.associatedAccountId, sourceLinks: batch.sourceLinks, acceptUnlinked: batch.acceptUnlinked, expiresAt: batch.expiresAt, confirmedAt: batch.confirmedAt, supersededAt: batch.supersededAt, supersededBy: batch.supersededBy, rowCount: batch.observations.length, observations: batch.observations }
  })

  app.post<{ Params: { portfolioId: string; batchId: string }; Querystring: { replaces?: string; reviewRevision?: string } }>(prefix + '/imports/:batchId/confirm', {
    schema: { ...auth, tags: ['accounting'], summary: 'Confirm an owned CSV preview and optionally replace a prior batch',
      params: batchParams, querystring: { type: 'object', properties: { replaces: uuid, reviewRevision: { type: 'string', pattern: '^[0-9a-f]{64}$' } } } },
  }, async (request, reply) => {
    const { portfolioId, batchId } = request.params
    const { replaces } = request.query
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    if (await archived(portfolioId)) return reply.code(409).send({ error: { code: 'portfolio_archived' } })
    if (await paperMode(portfolioId)) return reply.code(422).send({ error: { code: 'paper_workflow_requires_virtual_records' } })
    const result = await database.transaction(async (tx) => {
      await tx.select({ id: portfolios.id }).from(portfolios).where(eq(portfolios.id, portfolioId)).for('update')
      const [batch] = await tx.select().from(batches).where(and(eq(batches.id, batchId), eq(batches.portfolioId, portfolioId)))
      const now = new Date()
      if (!batch || (!batch.confirmedAt && batch.expiresAt <= now)) return { status: 'missing' } as const
      if (batch.supersededAt) return { status: 'conflict' } as const
      if (batch.confirmedAt && !replaces) return { status: 'confirmed', confirmedAt: batch.confirmedAt } as const
      let carried: Map<string, PortfolioDecision> = new Map()
      let latestDecision = 0
      if (!batch.confirmedAt) {
        const evidence = await loadEvidence(portfolioId, operationalCutoff, batch, tx, replaces)
        const revision = importRevision(evidence, batchId, replaces)
        if (evidence.truncated || !batch.reviewDigest || batch.reviewReplaces !== (replaces ?? null)
          || batch.reviewDigest !== revision || request.query.reviewRevision !== revision) {
          return { status: 'stale' } as const
        }
        carried = evidence.replacement.changes
        latestDecision = evidence.decisionRevision
      }
      if (replaces) {
        const [previous] = await tx.select().from(batches).where(and(eq(batches.id, replaces), eq(batches.portfolioId, portfolioId)))
        if (previous?.supersededBy === batchId && batch.confirmedAt) return { status: 'confirmed', confirmedAt: batch.confirmedAt } as const
        if (!previous?.confirmedAt || previous.supersededAt || replaces === batchId || batch.confirmedAt) return { status: 'conflict' } as const
        await tx.update(batches).set({ supersededAt: now, supersededBy: batchId }).where(eq(batches.id, replaces))
      }
      const inherited = [...carried.entries()]
      for (let offset = 0; offset < inherited.length; offset += 250) {
        await tx.insert(decisions).values(inherited.slice(offset, offset + 250).map(([key, decision], index) => ({
          portfolioId, recordKey: key, decision, revision: latestDecision + offset + index + 1,
        })))
      }
      await tx.update(batches).set({ confirmedAt: now }).where(eq(batches.id, batchId))
      return { status: 'confirmed', confirmedAt: now } as const
    }, { isolationLevel: 'serializable' }).catch((error: unknown) => {
      if (concurrentWrite(error)) return { status: 'stale' } as const
      throw error
    })
    if (result.status === 'missing') return reply.code(404).send(missing)
    if (result.status === 'stale') return reply.code(409).send({ error: { code: 'import_preview_stale' } })
    if (result.status === 'conflict') return reply.code(409).send({ error: { code: 'import_replacement_conflict' } })
    return { batchId, confirmedAt: result.confirmedAt }
  })

  /* Prepared evidence is shared between requests that observe the same database snapshot (read-cache.ts): the same
     portfolio, cutoff, account scope, tracking window and evidence mode give the same evidence, so changing a view's
     grouping, currency or sampling never reloads it. A transaction that has written anything, an import preview and a
     non-snapshot isolation level always read their own evidence. */
  const sharedEvidence = new SingleFlight<Awaited<ReturnType<typeof readEvidence>>>(16, 16, 10 * 60_000)
  function loadEvidence(portfolioId: string, cutoff: string, preview?: Parameters<typeof readEvidence>[3], read?: AccountingRead, replaces?: string, accountScope?: string[], trackingFrom?: string, retrospective = false) {
    return stage('evidence', () => {
      const own = (tx: AccountingRead) => readEvidence(tx, portfolioId, cutoff, preview, replaces, accountScope, trackingFrom, retrospective)
      const shared = async (tx: AccountingRead) => {
        const clock = preview || replaces ? null : await snapshotClock(tx, true)
        if (!clock) return own(tx)
        const key = keyOf([portfolioId, cutoff, accountScope ? [...accountScope].sort() : null, trackingFrom ?? null, retrospective, clock])
        return sharedEvidence.run(key, () => own(tx))
      }
      return read ? shared(read) : database.transaction(shared, { isolationLevel: 'repeatable read', accessMode: 'read only' })
    })
  }

  async function readEvidence(read: AccountingRead, portfolioId: string, cutoff: string, preview?: Pick<typeof batches.$inferSelect,
    'id' | 'observations' | 'associatedAccountId' | 'sourceLinks' | 'contentHash'> & { manual?: boolean; acceptUnlinked?: boolean }, replaces?: string, accountScope?: string[], trackingFrom?: string, retrospective = false) {
    const readAll = async (tx: AccountingRead) => {
      const confirmed = await tx.select().from(batches).where(and(eq(batches.portfolioId, portfolioId),
        isNotNull(batches.confirmedAt), isNull(batches.supersededAt))).orderBy(batches.id)
      const provider = await loadProviderEvidence(tx, portfolioId, new Date(cutoff),
        accountScope?.filter((account) => z.uuid().safeParse(account).success))
      const latest = await tx.selectDistinctOn([decisions.recordKey], {
        key: decisions.recordKey, decision: decisions.decision, revision: decisions.revision,
      }).from(decisions).where(eq(decisions.portfolioId, portfolioId)).orderBy(decisions.recordKey, desc(decisions.revision)).limit(10001)
      const [last] = await tx.select({ revision: decisions.revision }).from(decisions)
        .where(eq(decisions.portfolioId, portfolioId)).orderBy(desc(decisions.revision)).limit(1)
      const [workspace] = await tx.select({ demo: portfolios.demo, paper: portfolios.paper }).from(portfolios).where(eq(portfolios.id, portfolioId))
      const demo = workspace?.demo ? await trackedDemoCapture(tx, workspace.demo, cutoff, retrospective) : null
      const resolutions = demo ? await demoResolutionEvidence(tx, portfolioId, demo, provider.accounts) : []
      return [confirmed, provider, latest, last?.revision ?? 0, resolutions, demo, workspace?.paper ?? null] as const
    }
    const [confirmed, provider, latest, decisionRevision, demoResolutions, demoCapture, paper] = await readAll(read)
    const sources = new Map(provider.evidence.flatMap((item) =>
      'sourceRecordId' in item && !item.unresolvedReason ? [[item.sourceRecordId, item] as const] : []))
    const connected = new Set(provider.accounts.filter((account) => account.kind !== 'file_import').map((account) => account.account))
    const supplementCandidates = new Set<string>()
    const imported: Evidence[] = (preview ? [...confirmed, preview] : confirmed).flatMap((batch) => batch.observations.map((row, index): Evidence | null => {
      if (batch.contentHash.startsWith('simulation:') && row.id?.startsWith('simulation:settlement:')) return null
      const ref = { batchId: batch.id, row: index + 2 }
      const observation = { ...row, account: batch.associatedAccountId ?? row.account }
      const supportOnly = row.type === 'history_complete' || row.type === 'opening_cash' || row.type === 'opening_inventory' || row.type === 'opening_position' || row.type === 'mark'
      if (batch.contentHash.startsWith('simulation:')) {
        if (demoCapture && row.id === 'simulation:coverage' && observation.type === 'history_complete') {
          observation.coveredThrough = demoCapture.dataset.capturedAt
        }
        return { ...ref, observation, acquisition: 'demo' }
      }
      if (batch.manual) return { ...ref, observation, authority: 'user_accepted', acquisition: paper ? 'paper' : 'manual' }
      if (supportOnly) return { ...ref, observation }
      const requested = row.id && Object.hasOwn(batch.sourceLinks, row.id) ? batch.sourceLinks[row.id] : null
      const providerEvidence = requested ? sources.get(requested) : undefined
      if (providerEvidence && providerEvidence.observation.account === batch.associatedAccountId) {
        const canonical = providerEvidence.observation
        const candidate = { ...observation, id: canonical.id }
        return Object.entries(candidate).every(([key, value]) => key === 'canonicalInstrumentId' || canonical[key as keyof typeof canonical] === value)
          ? { ...ref, observation: canonical, originalObservation: observation, linkedSourceRecordId: requested!,
            ...(providerEvidence.instrumentMetadata ? { instrumentMetadata: providerEvidence.instrumentMetadata } : {}) }
          : { ...ref, observation: candidate, originalObservation: observation, linkedSourceRecordId: requested!, unresolvedReason: 'linked_source_financial_conflict' }
      }
      if (batch.associatedAccountId && connected.has(batch.associatedAccountId)) {
        if (!requested && batch.acceptUnlinked) supplementCandidates.add(recordKey({ ...ref, observation }))
        return { ...ref, observation, unresolvedReason: requested ? 'linked_source_unavailable' : 'cross_source_overlap_unresolved' }
      }
      return { ...ref, observation }
    }).filter((row): row is Evidence => row !== null))
    const prior = imported.filter((item) => 'batchId' in item && item.batchId === replaces)
    const allEvidence = [...provider.evidence, ...imported.filter((item) => !('batchId' in item) || item.batchId !== replaces)]
    const candidateOverlaps = supplementCandidates.size ? potentialOverlaps(allEvidence) : new Map()
    const rawEvidence = allEvidence.map((item): Evidence => {
      const key = recordKey(item)
      if (!supplementCandidates.has(key) || candidateOverlaps.has(key)) return item
      const { unresolvedReason: _reason, ...resolved } = item
      return { ...resolved, originalObservation: item.observation, observation: { ...item.observation, id: item.observation.id ?? 'local:' + key }, authority: 'user_accepted' }
    })
    const decisionMap = new Map(latest.map(({ key, decision }) => [key, decision]))
    const incoming = rawEvidence.filter((item) => 'batchId' in item && item.batchId === preview?.id)
    const replacement = replaces ? replacementDecisions(prior, incoming,
      rawEvidence.filter((item) => !('batchId' in item) || item.batchId !== preview?.id), decisionMap)
      : { changes: new Map<string, PortfolioDecision>(), report: [] }
    const applied = applyDecisions(rawEvidence, new Map([...decisionMap, ...replacement.changes]))
    const resolutions = paper ? await paperResolutionEvidence(read, applied.evidence, cutoff, paper.settlementDelaySeconds) : demoResolutions
    if (demoCapture && demoCapture.trackingCoverage.some((market) => market.lifecycleThrough > demoCapture.dataset.capturedAt)) {
      const portfolioState = replayAccounting([...applied.evidence.filter((row) => row.observation.type !== 'mark'), ...resolutions], cutoff)
      const holdings = portfolioState.holdings.filter((row) => new Decimal(row.quantity).gt(0))
      const ids = [...new Set(holdings.map((row) => row.instrument))]
      const canonical = ids.length ? await read.select({ instrument: instruments.id, market: markets.externalId }).from(instruments)
        .innerJoin(markets, eq(markets.id, instruments.marketId)).where(inArray(instruments.id, ids)) : []
      const namespace = 'simulation:' + (demoCapture.catalogRevision ?? demoCapture.revision) + ':'
      for (const item of applied.evidence) {
        if (item.acquisition !== 'demo' || item.observation.type !== 'history_complete') continue
        const row = item.observation
        const relevant = holdings.filter((holding) => holding.account === row.account && holding.asset === row.asset)
        const coverage = demoCapture.trackingCoverage.filter((entry) => entry.provider === row.venue && entry.asset === row.asset)
        const held = relevant.map((holding) => {
          const market = canonical.find((entry) => entry.instrument === holding.instrument)?.market
          return coverage.find((entry) => namespace + entry.nativeMarket === market)?.lifecycleThrough ?? demoCapture.dataset.capturedAt
        })
        const confirmed = held.length ? held.sort()[0] : coverage.map((entry) => entry.lifecycleThrough).sort().at(-1)
        // A lifecycle confirmation stays current for the same window as a live market reference (tracking/freshness.ts),
        // never past the requested cutoff, so "now" is covered while the tracker keeps confirming every market.
        const observed = confirmed && new Date(Math.min(Date.parse(confirmed) + lifecycleConfirmationWindowMs, Date.parse(cutoff))).toISOString()
        if (observed && row.coveredThrough && observed > row.coveredThrough) item.observation = { ...row, coveredThrough: observed }
      }
    }
    const tracking = await sharedTrackingEvidence(read, applied.evidence, cutoff, trackingFrom, demoCapture, trackingFrom ? [] : provider.positions, retrospective)
    return { ...provider, ...applied, paper,
      records: paper ? [...applied.records, ...applyDecisions(resolutions.filter((item) => item.observation.type !== 'mark'), new Map()).records] : applied.records,
      evidence: [...applied.evidence, ...resolutions, ...tracking.evidence], tracking, resolutions, demoCapture, rawEvidence, decisionMap, decisionRevision, replacement,
      recordDecisionRevisions: new Map(latest.map(({ key, revision }) => [key, revision])),
      truncated: provider.truncated || latest.length > 10000,
      selected: applied.records.some((record) => record.decision !== null) }

  }

  function importRevision(input: Awaited<ReturnType<typeof loadEvidence>>, batchId: string, replaces?: string) {
    const scopes = new Set(input.records.filter((record) => record.source.kind === 'import' && record.source.batchId === batchId)
      .map(({ original }) => JSON.stringify([original.venue, original.account])))
    return digest([batchId, replaces ?? null, input.replacement.report, [...input.replacement.changes], input.records.filter(({ original }) =>
      scopes.has(JSON.stringify([original.venue, original.account])))
      .map(({ key, revision, decision }) => [key, revision, decision, input.recordDecisionRevisions.get(key) ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))])
  }

  async function persistPaperPostings(tx: Parameters<Parameters<Database['transaction']>[0]>[0],
    portfolioId: string, evidence: Evidence[], projection: ReturnType<typeof replayAccounting>, asOf: string) {
    const candidates = new Map(evidence.flatMap((row) => 'batchId' in row && row.batchId.startsWith('paper-resolution:')
      && row.observation.id && row.observation.simulatedResolution && row.observation.type !== 'mark'
      ? [[JSON.stringify([row.observation.venue, row.observation.account, row.observation.id]), row.batchId] as const] : []))
    const posted = new Set(projection.ledger.map((row) => row.eventId))
    const groups = new Map<string, typeof projection.events>()
    for (const event of projection.events) {
      const group = candidates.get(event.economicId)
      if (!group || !posted.has(event.economicId) || event.quantity === null || event.amount === null) continue
      const rows = groups.get(group) ?? []
      rows.push(event)
      groups.set(group, rows)
    }
    const entries = [...groups].filter(([, rows]) => rows.length === 2 || rows.length === 1 &&
      rows[0]?.simulatedResolution?.timing === 'declared_simulated_time').map(([key, rows]) => ({
      portfolioId, contentHash: 'paper-settlement:' + key + (rows.length === 1 ? ':' + rows[0]!.type : ''), associatedAccountId: rows[0]!.account,
      observations: rows.map(({ economicId: _id, authority: _authority, managedHistory: _managed, sources: _sources,
        marketReference: _reference, ...event }) => ({ ...event, ...(event.instrument ? { canonicalInstrumentId: event.instrument } : {}) })),
      confirmedAt: new Date(asOf), expiresAt: new Date(asOf), manual: true,
    }))
    if (!entries.length) return 0
    return (await tx.insert(batches).values(entries).onConflictDoNothing().returning({ id: batches.id })).length
  }

  app.post<{ Params: { portfolioId: string } }>(prefix + '/accounting/paper-settlements', {
    schema: { ...auth, tags: ['accounting'], params: portfolioParams },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const result = await database.transaction(async (tx) => {
      const [workspace] = await tx.select({ paper: portfolios.paper, archivedAt: portfolios.archivedAt }).from(portfolios)
        .where(eq(portfolios.id, portfolioId)).for('update')
      if (!workspace?.paper || workspace.archivedAt) return null
      const asOf = new Date().toISOString()
      const input = await loadEvidence(portfolioId, asOf, undefined, tx)
      if (input.truncated || input.tracking.truncated) return null
      return { posted: await persistPaperPostings(tx, portfolioId, input.evidence, replayAccounting(input.evidence, asOf), asOf) }
    })
    return result ?? reply.code(409).send({ error: { code: 'paper_posting_scope_unavailable' } })
  })

  const settlementReviews = prefix + '/accounting/paper-settlement-reviews'
  app.get<{ Params: { portfolioId: string } }>(settlementReviews, {
    config: { rateLimit: { max: 8, timeWindow: '1 minute' } },
    schema: { ...auth, tags: ['accounting'], params: portfolioParams },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const input = await loadEvidence(portfolioId, new Date().toISOString())
    if (!input.paper || input.truncated || input.tracking.truncated) return reply.code(409).send({ error: { code: 'paper_review_scope_unavailable' } })
    const pending = input.resolutions.filter((row) => row.unresolvedReason === 'paper_posted_resolution_requires_review')
    const settled = new Map(input.evidence.flatMap(({ observation }) => observation.type === 'settlement'
      ? [[observation.id, observation] as const] : []))
    const asOf = new Date().toISOString()
    return { pendingCount: pending.length, pending: await Promise.all(pending.slice(0, 50).map(async ({ observation }) => {
      const settlement = settled.get(observation.relatedEventId ?? null)
      const effectiveRate = settlement ? latestPaperReview(input.evidence, settlement, asOf, true)?.paperResolutionReview?.correctedRate ?? settlement.price : null
      const [same, different] = settlement ? await Promise.all([
        corroboratePaperSettlement(database, settlement, observation.timestamp, asOf, 'keep', effectiveRate),
        corroboratePaperSettlement(database, settlement, observation.timestamp, asOf, 'correct', effectiveRate),
      ]) : [null, null]
      return { settlementId: observation.relatedEventId, conflictRevision: observation.resolutionEvidenceRevision,
        corroboratingRevision: same?.revision ?? null, correctedRevision: different?.revision ?? null,
        instrument: observation.instrument, account: observation.account, asset: observation.asset, observedAt: observation.timestamp }
    })),
    decisions: input.evidence.filter(({ observation }) => observation.type === 'paper_resolution_review').map(({ observation }) => ({
      settlementId: observation.relatedEventId, account: observation.account, recordedAt: observation.timestamp, ...observation.paperResolutionReview,
    })) }
  })

  app.post<{ Params: { portfolioId: string }; Body: unknown }>(settlementReviews, {
    bodyLimit: 4096, schema: { ...auth, tags: ['accounting'], params: portfolioParams },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const body = z.object({ settlementId: z.string().regex(/^paper-resolution:[0-9a-f]{64}$/),
      conflictRevision: z.string().min(1).max(256), corroboratingRevision: z.string().min(1).max(256),
      operation: z.enum(['keep', 'correct']).default('keep'), preview: z.boolean().default(false),
      virtualFunding: z.string().regex(/^\d{1,18}(?:\.\d{1,18})?$/).optional(),
      revision: z.string().length(64).optional(), note: z.string().trim().min(10).max(2000) }).strict().safeParse(request.body)
    if (!body.success || (body.data.operation === 'keep' && (body.data.virtualFunding !== undefined || body.data.preview))) return reply.code(422).send({ error: { code: 'invalid_paper_settlement_review' } })
    const { settlementId, conflictRevision, corroboratingRevision, note, operation, preview, revision, virtualFunding } = body.data
    const result = await database.transaction(async (tx) => {
      const [workspace] = await tx.select({ paper: portfolios.paper, archivedAt: portfolios.archivedAt }).from(portfolios)
        .where(eq(portfolios.id, portfolioId)).for('update')
      if (!workspace?.paper || workspace.archivedAt) return null
      const asOf = new Date().toISOString()
      const input = await loadEvidence(portfolioId, asOf, undefined, tx)
      if (input.truncated || input.tracking.truncated) return null
      const id = 'paper-review:' + digest(operation === 'keep' ? [settlementId, conflictRevision, corroboratingRevision, note]
        : [settlementId, conflictRevision, corroboratingRevision, note, operation, virtualFunding ?? null])
      const repeat = input.evidence.find(({ observation }) => observation.type === 'paper_resolution_review' && observation.id === id)
      if (repeat) return { id, recordedAt: repeat.observation.timestamp }
      const pending = input.resolutions.find(({ observation, unresolvedReason }) =>
        unresolvedReason === 'paper_posted_resolution_requires_review' && observation.relatedEventId === settlementId
        && observation.resolutionEvidenceRevision === conflictRevision)
      const settlement = input.evidence.find(({ observation }) => observation.type === 'settlement' && observation.id === settlementId)?.observation
      if (!pending || !settlement?.instrument) return null
      const previousRate = latestPaperReview(input.evidence, settlement, asOf, true)?.paperResolutionReview?.correctedRate ?? settlement.price
      const proof = await corroboratePaperSettlement(tx, settlement, pending.observation.timestamp, asOf, operation, previousRate)
      if (proof?.revision !== corroboratingRevision || !previousRate || (operation === 'correct' && !settlement.quantity)) return null
      const adjustment = operation === 'correct' ? new Decimal(settlement.quantity!).mul(new Decimal(proof.rate).minus(previousRate)) : null
      const observation = { venue: settlement.venue, account: settlement.account, asset: settlement.asset, instrument: settlement.instrument,
        canonicalInstrumentId: settlement.instrument, id, type: 'paper_resolution_review' as const, timestamp: asOf, sequence: null,
        amount: adjustment?.toFixed() ?? null, price: null, quantity: null, fee: null, feeAsset: null, resolutionEvidenceRevision: corroboratingRevision,
        relatedEventId: settlementId, paperResolutionReview: { conflictRevision, corroboratingRevision, note,
          ...(adjustment ? { correctedRate: proof.rate, previousRate } : {}) } }
      const funding = virtualFunding && new Decimal(virtualFunding).gt(0) ? {
        id: id + ':funding', venue: settlement.venue, account: settlement.account, asset: settlement.asset, timestamp: asOf,
        type: 'deposit' as const, instrument: null, amount: virtualFunding, price: null, quantity: null, fee: null, feeAsset: null, sequence: -1,
      } : null
      if (adjustment) {
        const otherConflicts = input.resolutions.filter((row) => row !== pending
          && row.unresolvedReason === 'paper_posted_resolution_requires_review' && row.observation.account === settlement.account)
        const financial = input.evidence.filter((row) => row.unresolvedReason !== 'paper_posted_resolution_requires_review' && row.observation.venue === settlement.venue
          && row.observation.account === settlement.account && row.observation.type !== 'mark')
        const revisionNow = digest([id, settlement, otherConflicts.map((row) => row.observation), financial.map(({ observation, unresolvedReason }) => [observation, unresolvedReason])])
        const before = replayAccounting(financial, asOf)
        const proposed = funding ? [{ batchId: id, row: 0, observation: funding }, { batchId: id, row: 1, observation }]
          : [{ batchId: id, row: 1, observation }]
        const after = replayAccounting([...financial, ...proposed], asOf)
        const cash = after.cash.find((row) => row.asset === settlement.asset)
        const expected = after.ledger.find((row) => row.eventId === JSON.stringify([settlement.venue, settlement.account, id]))
        const fundingShortfall = cash?.balance != null && new Decimal(cash.balance).lt(0) ? new Decimal(cash.balance).neg().toFixed() : null
        const sameHoldings = digest(before.holdings.map((row) => [row.instrument, row.quantity, row.basis, row.pendingQuantity]))
          === digest(after.holdings.map((row) => [row.instrument, row.quantity, row.basis, row.pendingQuantity]))
        const eligible = !!expected && cash?.balance != null && !fundingShortfall && sameHoldings && after.discrepancies.length === 0
        if (preview) return { revision: revisionNow, eligible, adjustment: adjustment.toFixed(), correctedRate: proof.rate,
          otherUnresolvedConflicts: otherConflicts.length,
          projectedCashBasis: otherConflicts.length ? 'reviewed_postings_excluding_other_unresolved_claims' : 'selected_virtual_ledger',
          virtualFunding: funding?.amount ?? null, projectedCash: cash?.balance ?? null, projectedRealized: cash?.realized ?? null, pendingAdjustment: expected?.entitlementDelta ?? null, fundingShortfall,
          remediation: fundingShortfall ? 'reviewed_virtual_funding_required' : null }
        if (!eligible || revision !== revisionNow) return null
      }
      await tx.insert(batches).values({ portfolioId, contentHash: id, associatedAccountId: settlement.account, observations: funding ? [funding, observation] : [observation],
        expiresAt: new Date(asOf), confirmedAt: new Date(asOf), manual: true })
      return { id, recordedAt: asOf }
    })
    return result ?? reply.code(409).send({ error: { code: 'paper_settlement_not_corroborated_or_review_stale' } })
  })

  // The catalog market of several held or traded instruments at once (what a position detail's `catalog` gives for one),
  // so lists can describe the Sample's captured instruments without a position read per row.
  app.get<{ Params: { portfolioId: string } }>(prefix + '/accounting/instrument-catalog', {
    schema: { ...auth, tags: ['accounting'], params: portfolioParams },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const query = z.object({ instruments: z.string().max(2000).transform((value) => [...new Set(value.split(','))]).pipe(z.array(z.uuid()).min(1).max(50)),
      asOf: z.iso.datetime({ offset: true }).optional() }).strict().safeParse(request.query)
    if (!query.success || (query.data.asOf && Date.parse(query.data.asOf) > Date.now())) {
      return reply.code(422).send({ error: { code: 'invalid_instrument_catalog_scope' } })
    }
    const asOf = new Date(query.data.asOf ?? Date.now()).toISOString()
    if (query.data.asOf) markReusable(request)
    return database.transaction(async (tx) => {
      const input = await loadEvidence(portfolioId, asOf, undefined, tx)
      if (input.truncated || input.tracking.truncated) return reply.code(422).send({ error: { code: 'position_detail_work_limit' } })
      const state = replayAccounting(input.evidence, asOf)
      const keys = canonicalInstrumentKeys(input.evidence, asOf)
      const records = input.records.filter(({ adjusted }) => adjusted.timestamp <= asOf && adjusted.type !== 'mark')
      const verified = query.data.instruments.filter((instrumentId) =>
        [...state.holdings.filter((row) => row.instrument === instrumentId), ...records.filter(({ adjusted }) => adjusted.instrument === instrumentId).map((row) => row.adjusted)]
          .some((row) => keys.has(instrumentKey(row, instrumentId))))
      const rows = verified.length ? await tx.select({ instrumentId: instruments.id, marketId: markets.id, eventId: markets.eventId }).from(instruments)
        .innerJoin(markets, eq(markets.id, instruments.marketId)).where(inArray(instruments.id, verified)) : []
      return { asOf, items: rows.sort((a, b) => a.instrumentId.localeCompare(b.instrumentId)) }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  app.get<{ Params: { portfolioId: string } }>(prefix + '/accounting/position-detail', {
    schema: { ...auth, tags: ['accounting'], params: portfolioParams },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const query = z.object({ instrumentId: z.uuid(), account: z.uuid().optional(),
      asset: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/).optional(), venue: z.string().min(1).max(160).optional(),
      currency: reportingCurrency.optional(), asOf: z.iso.datetime({ offset: true }).optional(), episode: z.string().regex(/^[0-9a-f]{32}$/).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(30),
      offset: z.coerce.number().int().min(0).max(10000).default(0) }).strict().safeParse(request.query)
    if (!query.success || (query.data.asOf && Date.parse(query.data.asOf) > Date.now())) {
      return reply.code(422).send({ error: { code: 'invalid_position_detail_scope' } })
    }
    const { instrumentId, account, asset, venue, limit, offset, episode: episodeId } = query.data
    const asOf = new Date(query.data.asOf ?? Date.now()).toISOString()
    if (query.data.asOf) markReusable(request)
    return database.transaction(async (tx) => {
      const input = await loadEvidence(portfolioId, asOf, undefined, tx, undefined, account ? [account] : undefined)
      if (input.truncated || input.tracking.truncated) return reply.code(422).send({ error: { code: 'position_detail_work_limit' } })
      const state = replayAccounting(input.evidence, asOf)
      const matches = (row: { instrument: string | null; account: string; asset: string; venue: string }) =>
        row.instrument === instrumentId && (!account || row.account === account) && (!asset || row.asset === asset) && (!venue || row.venue === venue)
      const holdings = state.holdings.filter(matches)
      // The position's lifecycle: every episode of this instrument in the selected account(s), from the same ledger.
      const identity = await instrumentIdentity(tx, input.evidence, asOf, [instrumentId])
      const unit = await executionUnits(tx, identity, input.demoCapture, asOf)
      const episodes = positionEpisodes(state, input.evidence, unit)
        .filter(matches)
      const selectedEpisode = episodeId ? episodes.find((row) => row.id === episodeId) : undefined
      if (episodeId && !selectedEpisode) return reply.code(404).send(missing)
      // Membership comes from the ledger's economic events and their source records, never from a time range: a
      // reopening at the same time, or a redemption after the next episode began, stays with its own episode.
      const membership = episodeMembership(state, episodes)
      const associate = (row: { key: string; inclusion: string; adjusted: { venue: string; account: string; id: string | null }; original: { id: string | null } }) => {
        const direct = membership.byRecord.get(row.key)
        if (direct) return { episodes: direct, association: 'posted_event' as const }
        const ids = [row.adjusted.id, row.original.id].filter((id): id is string => !!id)
        const related = [...new Set(ids.flatMap((id) => membership.byEvent.get(JSON.stringify([row.adjusted.venue, row.adjusted.account, id])) ?? []))]
        return related.length ? { episodes: related, association: 'same_event_not_in_results' as const } : { episodes: [] as string[], association: 'no_posted_event' as const }
      }
      const positionRecords = input.records.filter(({ adjusted }) => matches(adjusted) && adjusted.timestamp <= asOf && adjusted.type !== 'mark')
        .map((row) => ({ ...row, link: associate(row) }))
      const records = positionRecords.filter((row) => !selectedEpisode || row.link.episodes.includes(selectedEpisode.id))
        .sort((left, right) => right.adjusted.timestamp.localeCompare(left.adjusted.timestamp) || left.key.localeCompare(right.key))
      const unassociated = positionRecords.filter((row) => row.link.association === 'no_posted_event')
      if (!holdings.length && !records.length && !episodes.length) return reply.code(404).send(missing)
      const keys = canonicalInstrumentKeys(input.evidence, asOf)
      const verified = [...holdings, ...records.map((row) => row.adjusted)]
        .some((row) => keys.has(instrumentKey(row, instrumentId)))
      const [catalog] = verified ? await tx.select({ marketId: markets.id, eventId: markets.eventId,
        venue: markets.providerCode, eventNativeId: events.externalId, marketExternalId: markets.externalId, title: markets.title, category: markets.category, eventTitle: events.name,
        expectedResolutionAt: events.resolvesAt, eventUpdatedAt: events.updatedAt, asset: instruments.settlementAssetCode, outcome: instruments.outcomeType })
        .from(instruments).innerJoin(markets, eq(markets.id, instruments.marketId)).innerJoin(events, eq(events.id, markets.eventId))
        .where(eq(instruments.id, instrumentId)) : []
      let classification = null
      if (catalog) {
        const aliases = await simulationNatives(tx, [catalog.marketId])
        const nativeMarket = aliases.get(catalog.marketId)?.native ?? catalog.marketId
        const cutoff = new Date(asOf)
        const [underlying] = await tx.select().from(underlyingMarketMappings).where(and(eq(underlyingMarketMappings.marketId, nativeMarket),
          eq(underlyingMarketMappings.review, 'maintainer_reviewed'), lte(underlyingMarketMappings.reviewedAt, cutoff)))
        const [binary] = await tx.select().from(reviewedBinaryRules)
          .where(and(eq(reviewedBinaryRules.marketId, nativeMarket), lte(reviewedBinaryRules.reviewedAt, cutoff)))
        const journal = (await lifecycleAt(tx, [nativeMarket], asOf, 501)).get(nativeMarket) ?? []
        const schedule = journal.length <= 500 ? journal.at(-1)?.expectedResolutionAt : undefined
        const capturedCategory = input.demoCapture ? demoMarketAt(input.demoCapture, catalog.venue, catalog.marketExternalId, asOf)?.asOf?.category : null
        const reviewedClass = (await reviewedEventsByMarket(tx, [nativeMarket], asOf)).get(nativeMarket) ?? null
        classification = { ...classifyMarket(catalog.venue, catalog.eventNativeId, catalog.category ?? capturedCategory ?? null,
          schedule ?? (catalog.eventUpdatedAt <= cutoff ? catalog.expectedResolutionAt : null), asOf,
          underlying, binary?.assetCode === catalog.asset, catalog.title, reviewedClass,
          [catalog.title, catalog.eventUpdatedAt <= cutoff ? catalog.eventTitle : null].filter(Boolean).join(' ')),
        venue: catalog.venue, settlementAsset: catalog.asset, outcome: catalog.outcome }
      }
      const show = records.slice(offset, offset + limit)
      const assets = holdings.map((row) => row.asset).concat(episodes.map((row) => row.asset),
        show.flatMap(({ adjusted }) => adjusted.feeAsset ? [adjusted.asset, adjusted.feeAsset] : [adjusted.asset]))
      const convert = await translator(tx, request.principalId!, query.data.currency, asOf, asOf, assets, [asOf])
      const amount = (asset: string, value: string | null) => convert?.(asset, asOf, value) ?? null
      const reporting = convert ? {
        currency: query.data.currency!,
        holding: holdings.length === 1 ? (() => {
          const row = holdings[0]!
          const p = row.trackedPerformance
          return {
            basis: amount(row.asset, row.basis),
            marketValue: amount(row.asset, row.marketValue),
            grossUnrealized: amount(row.asset, p.grossUnrealized),
            netUnrealized: amount(row.asset, p.netUnrealized),
            grossRealized: amount(row.asset, p.grossRealized),
            netRealized: amount(row.asset, p.netRealized),
            acquisitionFees: amount(row.asset, p.acquisitionFees),
          }
        })() : null,
      } : null
      return { reporting, catalog: catalog ? { marketId: catalog.marketId, eventId: catalog.eventId } : null, classification, context: query.data.asOf ? 'historical_reconstruction' : 'current_reconstruction', asOf,
        portfolioId, instrumentId, account: account ?? null,
        mode: input.paper ? 'paper' : input.demoCapture ? 'sample' : 'actual',
        holdings, episodes: convert ? episodes.map((row) => ({ ...row, events: row.events.map((event) => ({ ...event, reportingRealized: amount(row.asset, event.realized) })), reporting: {
          netRealized: amount(row.asset, row.netRealized),
          grossRealized: amount(row.asset, row.grossRealized),
          feeInclusiveAcquisitionCost: amount(row.asset, row.feeInclusiveAcquisitionCost),
          grossAcquisitionCost: amount(row.asset, row.grossAcquisitionCost),
          acquisitionFees: amount(row.asset, row.acquisitionFees),
          exitFees: amount(row.asset, row.exitFees),
          exitProceeds: amount(row.asset, row.exitProceeds),
          payoutDue: amount(row.asset, row.settlement.entitled),
          payoutPaid: amount(row.asset, row.settlement.paid),
          payoutPending: amount(row.asset, row.settlement.pending),
        } })) : episodes,
        episode: selectedEpisode?.id ?? null,
        transactions: { total: records.length, limit, offset,
          membership: selectedEpisode ? 'ledger_event_sources' : 'position',
          // Position records that belong to no posted event (excluded, duplicate, unresolved or conflicting evidence).
          unassociated: { total: unassociated.length, inclusion: [...new Set(unassociated.map((row) => row.inclusion))].sort() },
          items: show.map((row) => ({
            key: row.key, inclusion: row.inclusion, observation: row.adjusted,
            reporting: convert ? { amount: amount(row.adjusted.asset, row.adjusted.amount),
              fee: amount(row.adjusted.feeAsset ?? row.adjusted.asset, row.adjusted.fee),
              price: amount(row.adjusted.asset, row.adjusted.price) } : null,
            episodes: row.link.episodes, association: row.link.association,
          })) } }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  function replay(input: Awaited<ReturnType<typeof loadEvidence>>, asOf: string) {
    return { ...replayAccounting(input.evidence, asOf, input.truncated || input.tracking.truncated), portfolioScope: input.selected ? 'user_selected' : 'available_evidence' }
  }

  app.post<{ Params: { portfolioId: string }; Body: { venue: string; label: string; clientId?: string } }>(prefix + '/accounting/accounts', {
    schema: { ...auth, tags: ['accounting'], summary: 'Create an independent imported or manual account',
      params: portfolioParams, body: { type: 'object', additionalProperties: false, required: ['venue', 'label'], properties: {
        venue: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$' },
        label: { type: 'string', minLength: 1, maxLength: 100 }, clientId: uuid,
      } } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    if (await archived(portfolioId)) return reply.code(409).send({ error: { code: 'portfolio_archived' } })
    if (await paperMode(portfolioId)) return reply.code(422).send({ error: { code: 'paper_workflow_requires_virtual_records' } })
    const { venue, label, clientId } = request.body
    const cleanLabel = label.trim()
    if (!cleanLabel) return reply.code(422).send({ error: { code: 'invalid_manual_account_label' } })
    const externalId = 'local:' + (clientId ?? randomUUID())
    const fields = { id: providerAccounts.id, venue: providerAccounts.providerCode, label: providerAccounts.label }
    const [account] = await database.insert(providerAccounts).values({
      portfolioId, providerCode: venue, externalAccountId: externalId,
      label: cleanLabel, kind: 'file_import', disabledAt: new Date(),
    }).onConflictDoNothing().returning(fields)
    if (account) return reply.code(201).send(account)
    const [existing] = await database.select(fields).from(providerAccounts).where(and(eq(providerAccounts.portfolioId, portfolioId),
      eq(providerAccounts.providerCode, venue), eq(providerAccounts.externalAccountId, externalId), eq(providerAccounts.kind, 'file_import'))).limit(1)
    return existing ? reply.code(201).send(existing) : reply.code(409).send({ error: { code: 'manual_account_creation_conflict' } })
  })

  for (const mode of ['direct', 'preview', 'confirm'] as const) app.post<{ Params: { portfolioId: string }; Body: { accountId: string; clientId: string; instrumentId?: string; revision?: string; event: Record<string, unknown> } }>(prefix + '/accounting/manual-records' + (mode === 'direct' ? '' : '/' + mode), {
    bodyLimit: 8192, schema: { ...auth, tags: ['accounting'], summary: 'Add one user-declared record to an imported account',
      params: portfolioParams, body: { type: 'object', additionalProperties: false, required: ['accountId', 'clientId', 'event', ...(mode === 'confirm' ? ['revision'] : [])],
        properties: { accountId: uuid, clientId: uuid, instrumentId: uuid, ...(mode === 'confirm' ? { revision: { type: 'string', pattern: '^[a-f0-9]{64}$' } } : {}), event: { type: 'object' } } } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    if (await archived(portfolioId)) return reply.code(409).send({ error: { code: 'portfolio_archived' } })
    const { accountId, clientId, instrumentId, event, revision } = request.body
    const [account] = await database.select({ venue: providerAccounts.providerCode, externalId: providerAccounts.externalAccountId }).from(providerAccounts)
      .where(and(eq(providerAccounts.portfolioId, portfolioId), eq(providerAccounts.id, accountId), eq(providerAccounts.kind, 'file_import')))
    if (!account) return reply.code(404).send(missing)
    let observation
    let nativeMarketId: string | undefined
    if (instrumentId) {
      const [instrument] = await database.select({ asset: instruments.settlementAssetCode, marketAsset: markets.settlementAssetCode,
        venue: markets.providerCode, nativeMarket: markets.externalId, marketId: markets.id }).from(instruments).innerJoin(markets, eq(instruments.marketId, markets.id))
        .where(eq(instruments.id, instrumentId)).limit(1)
      if (!instrument || instrument.venue !== account.venue || instrument.asset !== event.asset || instrument.asset !== instrument.marketAsset
        || instrument.nativeMarket.startsWith('simulation:') || event.instrument != null && event.instrument !== instrumentId) {
        return reply.code(422).send({ error: { code: 'manual_instrument_scope_mismatch' } })
      }
      nativeMarketId = instrument.marketId
    }
    try {
      observation = normalizeManualEvent({ ...event, ...(instrumentId ? { instrument: instrumentId } : {}),
        venue: account.venue, account: accountId, id: 'manual:' + clientId })
      if (instrumentId) observation.canonicalInstrumentId = instrumentId
    }
    catch { return reply.code(422).send({ error: { code: 'invalid_manual_record' } }) }
    const paper = await paperMode(portfolioId)
    if (paper && (account.externalId !== paperBucketIdentity(observation.asset) || observation.timestamp <= paper.inception
      || observation.timestamp > new Date().toISOString() || !['buy', 'sell', 'deposit', 'withdrawal'].includes(observation.type)
      || (['buy', 'sell'].includes(observation.type) && (!instrumentId || observation.fee === null
        || (observation.feeAsset !== null && observation.feeAsset !== observation.asset))))) {
      return reply.code(422).send({ error: { code: 'invalid_paper_transaction' } })
    }
    const hash = digest(['manual', accountId, clientId])
    const manualPlan = async (read: AccountingRead) => {
      const asOf = new Date().toISOString()
      const input = await loadEvidence(portfolioId, asOf, undefined, read, undefined, [accountId])
      if (input.truncated || input.tracking.truncated || observation.timestamp > asOf) return null
      const evidence = input.evidence.filter(({ observation: row }) => row.account === accountId)
      const proposal = { batchId: 'manual-preview', row: 2, observation }
      const newMarks = instrumentId ? await sharedTrackingEvidence(read, [proposal], asOf, undefined) : null
      if (newMarks?.truncated) return null
      const added = newMarks?.evidence ?? []
      const financial = [...evidence, ...added].filter(({ observation: row }) => row.type !== 'mark' || row.terminalMarketReference || row.simulatedResolution)
      return { asOf, evidence, proposal, added, revision: digest([portfolioId, observation, financial.map(({ observation: row, unresolvedReason }) =>
        [row, unresolvedReason ?? null]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))]) }
    }
    if (mode === 'preview') {
      const plan = await database.transaction(manualPlan, { isolationLevel: 'repeatable read', accessMode: 'read only' })
      if (!plan) return reply.code(422).send({ error: { code: 'manual_preview_unavailable' } })
      const before = replayAccounting(plan.evidence, plan.asOf)
      // The existing opening cash and inventory requirements apply to account totals only.
      const after = replayAccounting([...plan.evidence, plan.proposal, ...plan.added], plan.asOf)
      return { revision: plan.revision, asOf: plan.asOf, observation, before: { cash: before.cash, holdings: before.holdings },
        after: { cash: after.cash, holdings: after.holdings },
        discrepancies: after.discrepancies.filter((row) => row.sources.some((source) => 'batchId' in source && source.batchId === plan.proposal.batchId)) }
    }
    const result = await database.transaction(async (tx) => {
      const [workspace] = await tx.select({ archivedAt: portfolios.archivedAt }).from(portfolios).where(eq(portfolios.id, portfolioId)).for('update')
      if (!workspace || workspace.archivedAt) return 'portfolio_archived' as const
      const [repeat] = await tx.select().from(batches)
        .where(and(eq(batches.portfolioId, portfolioId), eq(batches.contentHash, hash))).limit(1)
      if (repeat) return digest(repeat.observations[0]) === digest(observation) && !repeat.supersededAt ? repeat : null
      const plan = mode === 'confirm' || paper ? await manualPlan(tx) : null
      if (mode === 'confirm' && plan?.revision !== revision) return null
      if (paper) {
        if (nativeMarketId) {
          const evidence = (await lifecycleAt(tx, [nativeMarketId], new Date().toISOString())).get(nativeMarketId) ?? []
          const latest = evidence.at(-1)
          const tradeAt = Date.parse(observation.timestamp)
          if (latest?.conflict || latest?.tradingClosesAt && tradeAt >= latest.tradingClosesAt.getTime()
            || latest?.tradingOpensAt && tradeAt < latest.tradingOpensAt.getTime()
            || latest && ['closed', 'resolved'].includes(latest.lifecycle) && !latest.tradingClosesAt) return 'paper_window' as const
        }
        if (!plan || plan.evidence.some(({ observation: row }) => row.type !== 'mark' && row.timestamp >= observation.timestamp)) return 'paper_order' as const
        const projection = replayAccounting([...plan.evidence, plan.proposal, ...plan.added], plan.asOf)
        if (!projection.ledger.some((row) => row.eventId === JSON.stringify([observation.venue, observation.account, observation.id]))
          || projection.discrepancies.length || projection.cash.some((row) => row.balance === null || new Decimal(row.balance).lt(0))) return 'paper_funding' as const
      }
      const [capacity] = await tx.select({ total: count() }).from(batches)
        .where(and(eq(batches.portfolioId, portfolioId), eq(batches.manual, true)))
      if ((capacity?.total ?? 0) >= 5000) return null
      const now = new Date()
      if (paper && plan) {
        await persistPaperPostings(tx, portfolioId, plan.evidence, replayAccounting(plan.evidence, plan.asOf), plan.asOf)
      }
      const [created] = await tx.insert(batches).values({ portfolioId, contentHash: hash, associatedAccountId: accountId,
        observations: [observation], confirmedAt: now, expiresAt: now, manual: true }).returning()
      return created
    })
    if (result === 'portfolio_archived') return reply.code(409).send({ error: { code: 'portfolio_archived' } })
    if (typeof result === 'string') return reply.code(422).send({ error: { code: result === 'paper_order' ? 'paper_transactions_must_be_chronological' : result === 'paper_window' ? 'paper_trading_window_unavailable' : 'paper_funding_or_inventory_unavailable' } })
    if (!result) return reply.code(409).send({ error: { code: mode === 'confirm' ? 'manual_preview_stale_or_conflicted' : 'manual_record_conflict_or_limit' } })
    if (instrumentId) {
      try { await reconcilePortfolioDemand(portfolioId) }
      catch { request.log.warn('Manual holding tracking demand will be reconciled by the worker') }
    }
    return { key: 'import:' + result.id + ':2', batchId: result.id }
  })

  function filterRecords(input: Awaited<ReturnType<typeof loadEvidence>>, q: z.infer<typeof recordFilter>) {
    const adjusted = new Map(input.records.map((record) => [record.key, record.adjusted]))
    const candidates = potentialOverlaps(input.rawEvidence.map((item) => ({
      ...item, observation: adjusted.get(recordKey(item)) ?? item.observation,
    })))
    return input.records.filter((record) => {
      const row = record.adjusted
      const activity = record.providerActivity
      const metadata = row.instrument === record.original.instrument ? record.instrumentMetadata : null
      const requiresReview = record.inclusion === 'unresolved' || record.revisionChanged
        || (record.duplicateLinkStatus !== null && record.duplicateLinkStatus !== 'selected')
      return (!q.account || row.account === q.account) && (!q.venue || row.venue === q.venue)
        && (!q.instrument || row.instrument === q.instrument || activity?.instrument === q.instrument || metadata?.instrument === q.instrument)
        && (!q.market || activity?.market === q.market || metadata?.market === q.market)
        && (!q.event || metadata?.event === q.event) && (!q.type || (activity?.type ?? row.type).toLowerCase() === q.type.toLowerCase())
        && (!q.batchId || (record.source.kind === 'import' && record.source.batchId === q.batchId))
        && (!q.source || record.acquisition === q.source) && (!q.inclusion || record.inclusion === q.inclusion)
        && (!q.key || record.key === q.key) && (!q.from || Date.parse(row.timestamp) >= Date.parse(q.from))
        && (!q.through || Date.parse(row.timestamp) <= Date.parse(q.through))
        && (!q.duplicates || candidates.has(record.key) === (q.duplicates === 'yes'))
        && (!q.review || requiresReview === (q.review === 'required'))
        && (!q.search || [record.key, row.id, record.original.id, record.effective?.observation.id, row.instrument, activity?.externalId, activity?.market, activity?.transactionHash, metadata?.title]
          .some((value) => value?.toLowerCase().includes(q.search!.toLowerCase())))
    }).map((record) => ({ ...record, potentialOverlap: candidates.get(record.key) ?? null }))
  }

  app.get<{ Params: { portfolioId: string }; Querystring: z.infer<typeof recordFilter> & { offset?: number; limit?: number; currency?: z.infer<typeof reportingCurrency> } }>(prefix + '/accounting/records', {
    schema: { ...auth, tags: ['accounting'], summary: 'List normalized financial source records and portfolio decisions',
      params: portfolioParams, querystring: { type: 'object', additionalProperties: false,
        properties: z.toJSONSchema(recordFilter.extend({
          limit: z.number().int().min(1).max(100).optional(), offset: z.number().int().min(0).max(100000).optional(),
          currency: reportingCurrency.optional(),
        })).properties ?? {} } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const input = await loadEvidence(portfolioId, operationalCutoff)
    if (input.truncated) return reply.code(422).send({ error: { code: 'provider_evidence_limit' } })
    const records = filterRecords(input, request.query)
      .sort((a, b) => b.adjusted.timestamp.localeCompare(a.adjusted.timestamp) || a.key.localeCompare(b.key))
    const { offset = 0, limit = 50 } = request.query
    const paper = await paperMode(portfolioId)
    const items = records.slice(offset, offset + limit)
    const derived = paper && items.some((row) => row.adjusted.resolutionEvidenceRevision)
      ? new Map(replayAccounting(input.evidence, new Date().toISOString()).ledger.map((row) => [row.eventId, row])) : null
    // Optional reporting amounts: each record's amount and fee translated at its own timestamp with the owner's reference
    // sources. A missing reference leaves the amount null; the native values are unchanged.
    const { currency } = request.query
    const times = items.map((row) => row.adjusted.timestamp).sort()
    const convert = currency && items.length ? await database.transaction((tx) => translator(tx, request.principalId!, currency, times[0]!, times.at(-1)!,
      items.flatMap(({ adjusted }) => adjusted.feeAsset ? [adjusted.asset, adjusted.feeAsset] : [adjusted.asset]), times),
    { isolationLevel: 'repeatable read', accessMode: 'read only' }) : undefined
    // A trade recorded without a cash amount reports its exact notional (quantity × price), labelled as such.
    const notional = (row: (typeof items)[number]) => (row.adjusted.type === 'buy' || row.adjusted.type === 'sell') && row.adjusted.quantity && row.adjusted.price
      ? new Decimal(row.adjusted.quantity).abs().mul(row.adjusted.price).toString() : null
    const reporting = (row: (typeof items)[number]) => convert ? { reporting: { currency: currency!,
      amount: convert(row.adjusted.asset, row.adjusted.timestamp, row.adjusted.amount ?? notional(row)),
      amountBasis: row.adjusted.amount != null ? 'recorded' : notional(row) != null ? 'quantity_times_price' : null,
      fee: convert(row.adjusted.feeAsset ?? row.adjusted.asset, row.adjusted.timestamp, row.adjusted.fee ?? null) } } : {}
    return { offset, limit, financialMode: paper ? 'hypothetical_paper' : 'portfolio_evidence', total: records.length,
      items: items.map((row) => ({ ...row, ...reporting(row), ...(derived && row.adjusted.resolutionEvidenceRevision ? {
        postedEffect: derived.get(JSON.stringify([row.adjusted.venue, row.adjusted.account, row.adjusted.id])) ?? null,
      } : {}) })) }
  })

  async function planChanges(portfolioId: string, request: z.infer<typeof adjustmentRequest>, read?: AccountingRead) {
    const input = await loadEvidence(portfolioId, operationalCutoff, undefined, read)
    if (input.truncated || input.decisionRevision > 100_000) throw new Error('accounting_work_limit')
    const records = new Map(input.records.map((record) => [record.key, record]))
    const changes = new Map<string, PortfolioDecision | null>()
    const selection = request.selection
    const except = new Set(selection?.except)
    const expanded = selection ? filterRecords(input, selection).filter(({ key }) => !except.has(key))
      .map(({ key }) => ({ key, action: selection.action })) : []
    const candidates: Array<z.infer<typeof adjustmentItem>> = request.changes ?? expanded
    if (candidates.length === 0 || candidates.length > 2000) throw new Error('adjustment_selection_limit')
    const ordered = [...candidates].sort((a, b) => a.key.localeCompare(b.key))
    for (const change of ordered) {
      const record = records.get(change.key)
      if (!record || changes.has(change.key)) throw new Error('invalid_record_selection')
      if ((change.action !== 'correct' && change.correction !== undefined)
        || (change.action !== 'duplicate' && change.duplicateOf !== undefined)) throw new Error('unexpected_adjustment_fields')
      const { original } = record
      if (input.paper) {
        const virtualAccount = input.accounts.some((account) => account.account === original.account
          && account.venue === original.venue && account.externalId === paperBucketIdentity(original.asset))
        const openingCash = original.type === 'opening_cash' && original.id === 'paper-opening-cash'
        const editable = original.id?.startsWith('manual:') && ['buy', 'sell', 'deposit', 'withdrawal'].includes(original.type)
        const permitted = openingCash ? ['correct', 'reset_correction'] : ['correct', 'reset_correction', 'exclude', 'restore']
        const fields = openingCash || original.type === 'deposit' || original.type === 'withdrawal' ? ['amount'] : ['quantity', 'price', 'fee']
        if (!virtualAccount || record.source.kind !== 'import' || (!editable && !openingCash) || !permitted.includes(change.action)
          || (change.correction && Object.keys(change.correction).some((key) => !fields.includes(key)))) {
          throw new Error('paper_adjustment_scope_unsupported')
        }
      }
      const next = compose(record.decision)
      if (change.action === 'reset_all') { changes.set(change.key, null); continue }
      if (change.action === 'restore') { delete next.membership; delete next.membershipRevision }
      if (change.action === 'reset_correction') delete next.financial
      if (change.action === 'reset_identity') delete next.identity
      if (change.action === 'reset_duplicate') delete next.duplicate
      if (change.action === 'exclude') { next.membership = 'excluded'; next.membershipRevision = record.revision }
      const reviewedKalshiCash = !selection && record.source.kind === 'provider'
        && record.originalReason === 'kalshi_final_cash_requires_account_attribution'
      if (change.action === 'include') {
        next.membership = 'included'
        next.membershipRevision = record.revision
        if (reviewedKalshiCash || (record.source.kind === 'import' && (record.originalReason || !original.id) && !next.identity)) {
          next.identity = { mode: 'include', revision: record.revision }
        }
      }
      if (change.action === 'distinct') next.identity = { mode: 'distinct', revision: record.revision }
      if (record.source.kind === 'provider' && (change.action === 'distinct' || (change.action === 'include' && record.originalReason !== null && !reviewedKalshiCash))) {
        throw new Error('provider_evidence_cannot_be_promoted')
      }

      if (change.action === 'correct') {
        if (record.source.kind !== 'import' || !change.correction || (record.linkedSourceRecordId && record.dimensions.identity?.mode !== 'distinct')) throw new Error('import_correction_required')
        const { coveredThrough, entitlementId, relatedEventId, feeTiming, completeSet, canonicalInstrumentId, ...base } = record.adjusted
        if (coveredThrough || entitlementId || relatedEventId || feeTiming || completeSet) throw new Error('replace_complex_event_via_import')
        const correction = change.correction
        // An amount entered for another quantity or price cannot silently survive its correction.
        const retainedNotional = correction.quantity === undefined && correction.price === undefined ? base.declaredNotional : undefined
        const values = normalizeManualEvent({ ...base, ...correction, declaredNotional: retainedNotional,
          venue: base.venue, account: base.account, id: base.id })
        if (canonicalInstrumentId && values.instrument === canonicalInstrumentId) values.canonicalInstrumentId = canonicalInstrumentId
        next.financial = { revision: record.revision, values }
      }
      if (change.action === 'duplicate') {
        const target = change.duplicateOf ? records.get(change.duplicateOf) : undefined
        if (!target || target.key === record.key || target.inclusion !== 'included' || !target.effectiveRevision || target.dimensions.duplicate
          || ordered.some((item) => item.key === target.key)
          || target.original.account !== original.account || target.original.venue !== original.venue
          || target.original.asset !== original.asset || target.original.type !== original.type) throw new Error('invalid_duplicate_target')
        next.duplicate = { target: target.key, revision: target.effectiveRevision, sourceRevision: record.revision }
      }
      changes.set(change.key, Object.keys(next).length ? next : null)
    }
    const affectedAccounts = new Set(ordered.map(({ key }) => {
      const { venue, account } = records.get(key)!.original
      return JSON.stringify([venue, account])
    }))
    const revision = digest([selection ?? null, ordered, input.resolutions.filter(({ observation }) => affectedAccounts.has(JSON.stringify([observation.venue, observation.account]))).map((row) => row.observation), input.records.filter(({ original }) =>
      affectedAccounts.has(JSON.stringify([original.venue, original.account])))
      .map(({ key, revision, decision }) => [key, revision, decision, input.recordDecisionRevisions.get(key) ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))])
    const next = new Map([...input.decisionMap, ...changes])
    const asOf = new Date().toISOString()
    const adjusted = input.paper ? applyDecisions(input.rawEvidence, next).evidence : null
    const adjustedResolutions = adjusted ? await paperResolutionEvidence(read ?? database, adjusted, asOf, input.paper?.settlementDelaySeconds) : input.resolutions
    if (adjusted) {
      const ledgerBefore = replayAccounting(input.evidence, asOf).ledger
      const projection = replayAccounting([...adjusted, ...adjustedResolutions], asOf)
      const events = new Map(projection.events.map((event) => [event.economicId, event]))
      const cash = new Map<string, Decimal>()
      for (const row of projection.ledger) {
        const event = events.get(row.eventId)!
        const key = JSON.stringify([event.venue, event.account, row.asset])
        const balance = (event.type === 'opening_cash' ? new Decimal(event.amount!) : cash.get(key) ?? new Decimal(0)).plus(row.cashDelta)
        if (balance.lt(0)) throw new Error('paper_adjustment_breaks_funding')
        cash.set(key, balance)
      }
      const priorSettlements = new Map(ledgerBefore.filter((row) => events.get(row.eventId)?.type === 'settlement')
        .map((row) => [row.eventId, row.quantityBeforeExit]))
      if (projection.discrepancies.length || projection.cash.some((row) => row.balance === null || new Decimal(row.balance).lt(0))
        || projection.ledger.some((row) => priorSettlements.has(row.eventId) && priorSettlements.get(row.eventId) !== row.quantityBeforeExit)) {
        throw new Error('paper_adjustment_breaks_ledger')
      }
    }
    return { changes, revision, input, next, adjustedResolutions }
  }

  for (const mode of ['preview', 'confirm'] as const) {
    app.post<{ Params: { portfolioId: string }; Body: unknown }>(prefix + '/accounting/adjustments/' + mode, {
      bodyLimit: 256 * 1024,
      schema: { ...auth, tags: ['accounting'], summary: mode + ' a bounded selection of accounting decisions', params: portfolioParams },
    }, async (request, reply) => {
      const { portfolioId } = request.params
      if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
      if (await archived(portfolioId)) return reply.code(409).send({ error: { code: 'portfolio_archived' } })
      const parsed = adjustmentRequest.safeParse(request.body)
      if (!parsed.success) return reply.code(422).send({ error: { code: 'invalid_adjustments' } })
      try {
        if (mode === 'preview') {
          const plan = await planChanges(portfolioId, parsed.data)
          const proposed = applyDecisions(plan.input.rawEvidence, plan.next)
          const asOf = new Date().toISOString()
          const before = replayAccounting(plan.input.evidence, asOf)
          const marks = await sharedTrackingEvidence(database, proposed.evidence, asOf, undefined, plan.input.demoCapture)
          const after = replayAccounting([...proposed.evidence, ...plan.adjustedResolutions, ...marks.evidence], asOf)
          return { revision: plan.revision, affected: plan.changes.size, before: before.cash, after: after.cash,
            beforeHoldings: before.holdings, afterHoldings: after.holdings,
            beforeDiscrepancyCount: before.discrepancies.length, afterDiscrepancyCount: after.discrepancies.length }
        }
        const committed = await database.transaction(async (tx) => {
          await tx.select({ id: portfolios.id }).from(portfolios).where(eq(portfolios.id, portfolioId)).for('update')
          if (!parsed.data.revision) return null
          const operationDigest = digest(parsed.data)
          const [receipt] = await tx.select({ applied: decisions.operationCount }).from(decisions)
            .where(and(eq(decisions.portfolioId, portfolioId), eq(decisions.operationDigest, operationDigest))).limit(1)
          if (receipt) return receipt
          const plan = await planChanges(portfolioId, parsed.data, tx)
          if (plan.revision !== parsed.data.revision) return null
          const entries = [...plan.changes.entries()]
          for (let offset = 0; offset < entries.length; offset += 250) {
            await tx.insert(decisions).values(entries.slice(offset, offset + 250).map(([recordKey, decision], index) => ({
              portfolioId, recordKey, decision, revision: plan.input.decisionRevision + offset + index + 1,
              ...(offset === 0 && index === 0 ? { operationDigest, operationCount: entries.length } : {}),
            })))
          }
          return { applied: plan.changes.size }
        }, { isolationLevel: 'serializable' })
        if (!committed) return reply.code(409).send({ error: { code: 'adjustment_preview_stale' } })
        return committed
      } catch (error) {
        const code = error instanceof Error ? error.message : ''
        if (/^[a-z_]+$/.test(code)) return reply.code(422).send({ error: { code } })
        if (concurrentWrite(error)) {
          return reply.code(409).send({ error: { code: 'adjustment_preview_stale' } })
        }
        throw error
      }
    })
  }

  function compareSnapshots(input: Awaited<ReturnType<typeof loadEvidence>>, asOf: string) {
    const cached = new Map<string, ReturnType<typeof replayAccounting>>()
    function at(date: Date) {
      const time = date.toISOString()
      const previous = cached.get(time)
      if (previous) return previous
      if ((cached.size + 1) * input.evidence.length > 100_000 || cached.size >= 32) return null
      const state = replay(input, time)
      cached.set(time, state)
      return state
    }
    function compare(observed: string, reconstructed: string | null) {
      return reconstructed === null ? { status: 'not_comparable', difference: null }
        : { status: new Decimal(observed).eq(reconstructed) ? 'observed_components_match' : 'observed_components_differ',
          difference: new Decimal(observed).minus(reconstructed).toFixed() }
    }
    const freshness = (date: Date) => Date.parse(asOf) - date.getTime() > 86_400_000 ? 'historical' : 'recent'
    return { comparisonScope: input.selected ? 'user_selected_vs_provider_account' : 'known_components_vs_provider_account',
      positions: input.positions.map((row) => {
        const holding = at(row.observedAt)?.holdings.find((entry) => entry.account === row.account
          && entry.instrument === row.instrument && entry.asset === row.asset)
        const knownQuantity = holding?.quantity ?? null
        const coverage = input.coverage.find((entry) => entry.account === row.account && entry.entity === 'positions')
        const reconstructedAverageCost = holding?.averageCost ?? null
        const quote = input.tracking.reportedMarks.get(JSON.stringify([row.instrument, row.asset]))
        const eligible = quote && (!row.markAt || quote.effectiveAt > row.markAt)
          && (isLiveReferenceSource(quote.source) ? !liveReferenceExpired(quote, asOf) : Date.parse(asOf) - quote.effectiveAt.getTime() <= 86_400_000)
        return { ...row, knownQuantity, sharedReference: eligible ? {
          price: new Decimal(quote.price).toFixed(), source: quote.source, method: quote.method,
          observedAt: quote.observedAt, retrievedAt: quote.retrievedAt, revision: quote.revision,
        } : null, reconstructedAverageCost,
          averageCostComparison: row.averageCost === null ? { status: 'not_comparable', difference: null }
            : compare(row.averageCost, reconstructedAverageCost),
          membership: freshness(row.observedAt) === 'recent' && coverage?.lastSuccessfulRunId === row.syncRunId && coverage.lastAttemptStatus === 'complete'
            && coverage.lastSuccessfulSyncAt !== null && coverage.lastSuccessfulSyncAt.toISOString() <= asOf
            && coverage.lastAttemptAt !== null && coverage.lastAttemptAt.toISOString() <= asOf
            ? 'seen_in_latest_successful_refresh' : 'uncertain',
          coverageStatus: coverage?.status ?? 'unknown', freshness: freshness(row.observedAt), ...compare(row.quantity, knownQuantity) }
      }),
      cash: input.balances.map((row) => {
        const cash = at(row.observedAt)?.cash.find((entry) => entry.account === row.account && entry.asset === row.asset)
        const reconstructedBalance = cash?.balance ?? null
        return { ...row, reconstructedBalance, freshness: freshness(row.observedAt), ...compare(row.balance, reconstructedBalance) }
      }),
    }
  }

  const AnalyticalDecimal = Decimal.clone({ precision: 70, rounding: Decimal.ROUND_HALF_EVEN })
  const analyticsQuery = z.object({
    asset: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/),
    asOf: z.iso.datetime({ offset: true }),
    accounts: z.string().max(4000).optional(), venue: z.string().min(1).max(160).optional(),
  })
  const performanceQuery = analyticsQuery.extend({ currency: reportingCurrency.optional(), evidenceMode: fxEvidenceMode.default('retrospective'), from: z.iso.datetime({ offset: true }),
    sampling: z.enum(['daily', 'weekly', 'monthly']).optional(),
    compareFrom: z.iso.datetime({ offset: true }).optional(), compareThrough: z.iso.datetime({ offset: true }).optional() })
  function selectAccounts(input: Awaited<ReturnType<typeof loadEvidence>>, requested?: string, venue?: string) {
    const available = new Set([...input.accounts.filter((account) => !venue || account.venue === venue).map((account) => account.account),
      ...input.records.filter((record) => !venue || record.adjusted.venue === venue).map((record) => record.adjusted.account)])
    const accounts = requested === undefined ? [...available].sort() : [...new Set(requested.split(','))].sort()
    if (accounts.length > 100 || accounts.some((account) => !available.has(account))) return null
    return accounts
  }
  function analyticalContext(input: Awaited<ReturnType<typeof loadEvidence>>, accounts: string[], asOf: string, asset: string, venue?: string) {
    const accountSet = new Set(accounts)
    const inScope = (row: { account: string; venue: string }) => accountSet.has(row.account) && (!venue || row.venue === venue)
    const evidence = input.evidence.filter((item) => inScope(item.observation))
    const identities = new Map<string, { venue: string; account: string; assets: Set<string> }>()
    for (const row of [...input.accounts, ...input.records.map((item) => item.adjusted), ...input.positions, ...input.balances]) {
      if (!inScope(row)) continue
      const key = JSON.stringify([row.venue, row.account])
      const identity = identities.get(key) ?? { venue: row.venue, account: row.account, assets: new Set<string>() }
      if ('asset' in row && row.asset && row.asset !== 'UNKNOWN') identity.assets.add(row.asset)
      if ('feeAsset' in row && row.feeAsset) identity.assets.add(row.feeAsset)
      identities.set(key, identity)
    }
    const accountIdentities = [...identities.values()].sort((left, right) => left.venue.localeCompare(right.venue)
      || left.account.localeCompare(right.account)).map(({ venue, account, assets }) => ({ venue, account,
      knownAssets: [...assets].sort(), selectedAssetEvidence: assets.has(asset) ? 'observed' : 'unknown' }))
    return { evidence, context: { asOf, asset, accounts, accountIdentities, venue: venue ?? null,
      evidenceRevision: digest([input.records.filter((record) => inScope(record.adjusted))
        .map((record) => [record.key, record.revision, record.decision]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        [...input.resolutions, ...input.tracking.evidence].filter((row) => inScope(row.observation) && row.observation.timestamp <= asOf).map((row) => row.observation)]),
      coverageRevision: digest(input.coverage.filter(inScope)
        .map((row) => [row.venue, row.account, row.entity, row.status, row.lastSuccessfulRunId, row.lastAttemptStatus,
          row.lastAttemptAt?.toISOString(), row.lastSuccessfulSyncAt?.toISOString()])
        .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))),
      accountingScope: input.records.some((record) => inScope(record.adjusted) && record.decision !== null)
        ? 'user_selected' : 'available_evidence',
      fullAccountCoverage: 'unverified',
    } }
  }

  const researchDimension = z.enum(['market', 'event', 'outcome', 'venue', 'account', 'entryBasisBand', 'positionSizeBand', 'preExitPositionSizeBand', 'exitQuantityBand', 'holdingDurationBand', 'entryExecutionPriceBand', 'category', 'liquidityRole', 'region', 'subcategory', 'contractType'])
  const tradingFxClock = z.iso.datetime({ offset: true }).refine((value) => Date.parse(value) <= Date.now()).optional()
  app.get<{ Params: { portfolioId: string }; Querystring: unknown }>(prefix + '/analytics/trade-research', {
    // Counted after the read cache (preHandler): a reused response computes nothing, so only computations use the budget.
    config: { rateLimit: { max: 12, timeWindow: '1 minute', hook: 'preHandler' } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const parsed = analyticsQuery.extend({ asset: analyticsQuery.shape.asset.optional(), currency: reportingCurrency.optional(), from: z.iso.datetime({ offset: true }),
      translation: z.literal('cutoff').optional(), fxAsOf: tradingFxClock, rateEvidenceMode: fxEvidenceMode.default('knowledge'), category: z.string().trim().min(1).max(100).optional(),
      region: z.enum(eventRegions).optional(),
      liquidityRole: z.enum(['maker', 'taker', 'unknown']).optional(),
      side: z.enum(['yes', 'no', 'up', 'down']).optional(),
      groupBy: researchDimension.default('venue'), secondaryGroupBy: researchDimension.optional(),
      groupId: z.string().max(512).optional(), groupMissing: z.literal('true').optional(), order: z.literal('net_ascending').optional(),
      offset: z.coerce.number().int().min(0).max(5000).default(0),
      limit: z.coerce.number().int().min(1).max(100).default(50) }).strict().safeParse(request.query)
    if (!parsed.success || (!parsed.data.asset && !parsed.data.currency) || parsed.data.secondaryGroupBy === parsed.data.groupBy || (parsed.data.groupId !== undefined && parsed.data.groupMissing)) {
      return reply.code(422).send({ error: { code: 'invalid_trade_research_scope' } })
    }
    const query = parsed.data
    const from = new Date(query.from).toISOString(), asOf = new Date(query.asOf).toISOString()
    const fxAsOf = query.fxAsOf ? new Date(query.fxAsOf).toISOString() : asOf
    if (from >= asOf || (query.currency && Date.parse(asOf) - Date.parse(from) >= MAX_ANALYTICS_DAYS * 86_400_000)) return reply.code(422).send({ error: { code: 'invalid_analytics_range' } })
    return database.transaction(async (tx) => {
      const input = await loadEvidence(portfolioId, asOf, undefined, tx, undefined, query.accounts?.split(','))
      const accounts = selectAccounts(input, query.accounts, query.venue)
      if (!accounts) return reply.code(422).send({ error: { code: 'invalid_analytics_scope' } })
      const selected = analyticalContext(input, accounts, asOf, query.asset ?? '', query.venue)
      const state = replayAccounting(selected.evidence, asOf)
      const exits = state.events.filter((row) => row.type === 'sell' && row.timestamp > from && (!query.asset || row.asset === query.asset))
      if (query.currency && (input.truncated || input.tracking.truncated || exits.length > 2000)) {
        return reply.code(422).send({ error: { code: 'trade_research_reporting_limit' } })
      }
      const [preference] = query.currency ? await tx.select({ fiatSource: users.fiatReferenceSource,
        stablecoinSource: users.stablecoinReferenceSource }).from(users).where(eq(users.id, request.principalId!)).limit(1) : []
      const rates = query.currency && exits.length ? await loadFx(tx, query.translation ? fxAsOf : from, query.translation ? fxAsOf : asOf, {
        assets: [...new Set(exits.flatMap((row) => row.feeAsset ? [row.asset, row.feeAsset] : [row.asset]))], currency: query.currency,
        mode: query.translation ? query.rateEvidenceMode : 'knowledge',
        cutoffs: fxAnchors(query.translation ? [fxAsOf] : exits.map((row) => row.timestamp)),
      }) : []
      const ids = [...new Set(exits.map((row) => row.instrument).filter((id): id is string => z.uuid().safeParse(id).success))]
      const catalog = ids.length ? await tx.select({ id: instruments.id, market: markets.id, event: markets.eventId,
        outcome: instruments.outcomeType, title: markets.title, category: markets.category, marketExternalId: markets.externalId, nativeEvent: events.externalId, venue: markets.providerCode, asset: instruments.settlementAssetCode, instrumentExternalId: instruments.externalId }).from(instruments)
        .innerJoin(markets, eq(markets.id, instruments.marketId)).innerJoin(events, eq(markets.eventId, events.id))
        .where(inArray(instruments.id, ids)) : []
      const metadata = new Map(catalog.map((row) => [row.id, row]))
      const catalogMarketIds = [...new Set(catalog.map((row) => row.market))]
      const aliases = await simulationNatives(tx, catalogMarketIds)
      const nativeMarkets = [...new Set(catalogMarketIds.map((id) => aliases.get(id)?.native ?? id))]
      const reviewedUnderlyings = nativeMarkets.length ? await tx.select().from(underlyingMarketMappings)
        .where(and(inArray(underlyingMarketMappings.marketId, nativeMarkets), eq(underlyingMarketMappings.review, 'maintainer_reviewed'),
          lte(underlyingMarketMappings.reviewedAt, new Date(asOf)))) : []
      const reviewedContracts = nativeMarkets.length ? await tx.select().from(reviewedBinaryRules)
        .where(and(inArray(reviewedBinaryRules.marketId, nativeMarkets), lte(reviewedBinaryRules.reviewedAt, new Date(asOf)))) : []
      const underlyingsByMarket = new Map(reviewedUnderlyings.map((row) => [row.marketId, row]))
      const binaryByMarket = new Map(reviewedContracts.map((row) => [row.marketId, row]))
      const reviewedEvents = await reviewedEventsByMarket(tx, nativeMarkets, asOf)
      const keys = canonicalInstrumentKeys(selected.evidence, asOf)
      const unit = await executionUnits(tx, { keys, byId: metadata }, input.demoCapture, asOf)
      const acquisition = input.demoCapture ? 'demo' : input.paper ? 'paper' : undefined
      const posted = new Map(state.ledger.map((row) => [JSON.stringify([row.eventId, row.asset]), row]))
      const sourceIds = [...new Set(exits.flatMap((event) => event.venue === 'kalshi' ? event.sources.flatMap((source) =>
        'sourceRecordId' in source ? [source.sourceRecordId] : []) : []))]
      const roleRows = sourceIds.length ? await tx.select({ id: sourceRecords.id, account: fills.providerAccountId,
        isTaker: sql<unknown>`${sourceRecords.payload}->'is_taker'` }).from(fills)
        .innerJoin(sourceRecords, eq(sourceRecords.id, fills.sourceRecordId))
        .where(and(inArray(sourceRecords.id, sourceIds), inArray(fills.providerAccountId, accounts))) : []
      const roleBySource = new Map(roleRows.map((row) => [row.id, row]))
      const rows = exits.flatMap((event) => {
        const instrument = event.instrument && keys.has(instrumentKey(event, event.instrument)) ? metadata.get(event.instrument) : undefined
        if (query.side && instrument?.outcome !== query.side) return []
        const capturedCategory = input.demoCapture && instrument
          ? demoMarketAt(input.demoCapture, event.venue, instrument.marketExternalId, asOf)?.asOf?.category : null
        const category = instrument?.category ?? capturedCategory ?? null
        if (query.category && category?.toLowerCase() !== query.category.toLowerCase()) return []
        const marketId = instrument ? aliases.get(instrument.market)?.native ?? instrument.market : ''
        const underlying = underlyingsByMarket.get(marketId)
        const binary = binaryByMarket.get(marketId)
        const classification = classifyMarket(event.venue, instrument?.nativeEvent ?? '', category, null, asOf,
          underlying, binary?.assetCode === event.asset, instrument?.title, reviewedEvents.get(marketId) ?? null)
        if (query.region && classification.region.value !== query.region) return []
        const roles = new Set(event.venue === 'kalshi' ? event.sources.flatMap((source) => {
          if (!('sourceRecordId' in source)) return []
          const role = roleBySource.get(source.sourceRecordId)
          return role?.account === event.account && typeof role.isTaker === 'boolean' ? [role.isTaker ? 'taker' : 'maker'] : []
        }) : [])
        const liquidityRole = roles.size === 1 ? [...roles][0]! : 'unknown'
        if (query.liquidityRole && query.liquidityRole !== liquidityRole) return []
        const leg = posted.get(JSON.stringify([event.economicId, event.asset]))
        const quantity = new AnalyticalDecimal(event.quantity!)
        const basis = leg?.basisDelta == null ? null : new AnalyticalDecimal(leg.basisDelta).abs()
        const amount = leg ? executionAmount(event, acquisition, unit(event)) : null
        const unitBasis = basis?.div(quantity) ?? null
        const priceBand = (price: Decimal | null) => price === null ? null : price.lt('0.25') ? '0_to_0.25'
          : price.lt('0.50') ? '0.25_to_0.50' : price.lt('0.75') ? '0.50_to_0.75' : '0.75_or_more'
        const entryBasisBand = priceBand(unitBasis)
        const sizeBand = (size: Decimal) => size.lt(10) ? 'under_10' : size.lt(100) ? '10_to_100'
          : size.lt(1000) ? '100_to_1000' : '1000_or_more'
        const exitQuantityBand = sizeBand(quantity)
        const positionSize = leg?.quantityBeforeExit == null ? null : new AnalyticalDecimal(leg.quantityBeforeExit)
        const grossBasis = leg?.grossBasisReleased == null ? null : new AnalyticalDecimal(leg.grossBasisReleased)
        const averageEntry = grossBasis?.div(quantity) ?? null
        const duration = leg?.meanAcquisitionAgeMs == null ? null : new AnalyticalDecimal(leg.meanAcquisitionAgeMs)
        const holdingDurationBand = duration === null ? null : duration.lt(86_400_000) ? 'under_1_day'
          : duration.lt(7 * 86_400_000) ? '1_to_7_days' : duration.lt(30 * 86_400_000) ? '7_to_30_days' : '30_days_or_more'
        const fx = query.currency ? selectRate(rates, event.asset, query.currency, query.translation ? fxAsOf : event.timestamp, { ...preference, mode: query.translation ? query.rateEvidenceMode : 'knowledge' }) : null
        const reporting = fx ? {
          currency: query.currency!, reference: fx,
          grossRealized: convertAmount(leg?.grossRealized ?? null, fx.rate),
          netRealized: convertAmount(leg?.realized ?? null, fx.rate),
          executionNotional: convertAmount(amount?.notional ?? null, fx.rate),
          entryPrice: convertAmount(averageEntry?.toFixed() ?? null, fx.rate),
          costBasis: convertAmount(basis?.toFixed() ?? null, fx.rate),
          fee: convertAmount(event.fee, event.feeAsset && event.feeAsset !== event.asset
            ? selectRate(rates, event.feeAsset, query.currency!, query.translation ? fxAsOf : event.timestamp, { ...preference, mode: query.translation ? query.rateEvidenceMode : 'knowledge' }).rate : fx.rate),
        } : null
        return [{ id: event.economicId, at: event.timestamp, venue: event.venue, account: event.account, asset: event.asset, reporting, liquidityRole,
          market: instrument?.market ?? null, event: instrument?.event ?? null, outcome: instrument?.outcome ?? null,
          title: instrument?.title ?? null, category: classification.category, classification, region: classification.region.value,
          subcategory: classification.subcategory, contractType: classification.contractType,
          instrument: event.instrument, quantity: quantity.toFixed(),
          executionNotional: amount?.notional ?? null,
          notionalBasis: amount?.notional == null ? 'unavailable'
            : amount.evidence === 'hypothetical' ? 'hypothetical'
              : event.verifiedNotional ? 'verified' : event.declaredNotional ? 'user_declared' : 'quantity_times_price',
          posted: Boolean(leg), fee: leg?.feeEffect?.amount ?? null, realized: leg?.realized ?? null,
          costBasis: basis?.toFixed() ?? null, basisPerContract: unitBasis?.toFixed() ?? null, entryBasisBand, positionSizeBand: exitQuantityBand, exitQuantityBand,
          positionSizeBeforeExit: positionSize?.toFixed() ?? null, preExitPositionSizeBand: positionSize ? sizeBand(positionSize) : null,
          grossRealized: leg?.grossRealized ?? null, grossCostBasis: grossBasis?.toFixed() ?? null,
          averageEntryExecutionPrice: averageEntry?.toFixed() ?? null, entryExecutionPriceBand: priceBand(averageEntry),
          meanAcquisitionAgeMs: duration?.toFixed() ?? null, holdingDurationBand,
          realizedReturn: basis?.gt(0) && leg?.realized != null ? new AnalyticalDecimal(leg.realized).div(basis).toFixed() : null }]
      }).filter((row) => query.groupMissing ? row[query.groupBy] === null : query.groupId === undefined || row[query.groupBy] === query.groupId).sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
      const groups = new Map<string, { id: string | null; secondaryId: string | null; rows: typeof rows }>()
      for (const row of rows) {
        const id = row[query.groupBy], secondaryId = query.secondaryGroupBy ? row[query.secondaryGroupBy] : null
        const key = JSON.stringify([id, secondaryId])
        const group = groups.get(key) ?? { id, secondaryId, rows: [] }
        group.rows.push(row)
        groups.set(key, group)
      }
      const net = (row: typeof rows[number]) => query.currency ? row.reporting?.netRealized ?? null : row.realized
      if (query.order === 'net_ascending') rows.sort((a, b) => {
        const left = net(a), right = net(b)
        if (left === null || right === null) return Number(left === null) - Number(right === null)
        return new AnalyticalDecimal(left).cmp(right)
      })
      const gross = (row: typeof rows[number]) => query.currency ? row.reporting?.grossRealized ?? null : row.grossRealized
      const ranked = rows.filter((row) => net(row) !== null)
        .sort((left, right) => new AnalyticalDecimal(net(right)!).cmp(net(left)!) || left.id.localeCompare(right.id))
      const gains = ranked.filter((row) => new AnalyticalDecimal(net(row)!).gt(0))
      const losses = ranked.filter((row) => new AnalyticalDecimal(net(row)!).lt(0))
      const activity = new Map<string, number>()
      for (const row of rows) {
        const day = row.at.slice(0, 10)
        activity.set(day, (activity.get(day) ?? 0) + 1)
      }
      return { from, asOf, asset: query.asset ?? null, reportingCurrency: query.currency ?? null,
        reportingMethodology: query.currency ? query.translation ? 'cutoff_translation_of_native_realized_pnl' : 'exit_timestamp_translation_of_native_realized_pnl' : null, methodology: 'posted_weighted_average_exit_fills', groupBy: query.groupBy,
        secondaryGroupBy: query.secondaryGroupBy ?? null,
        holdingDuration: { methodology: 'quantity_weighted_acquisition_age_under_proportional_inventory_release',
          available: rows.filter((row) => row.meanAcquisitionAgeMs !== null).length,
          unavailable: rows.filter((row) => row.meanAcquisitionAgeMs === null).length },
        cohortBoundaries: 'inclusive_lower_exclusive_upper',
        evidenceRevision: selected.context.evidenceRevision, availability: input.truncated ? 'work_limit' : 'available_evidence',
        distribution: { basis: 'net_realized_exit_fills', gains: gains.length, losses: losses.length,
          winRate: ranked.length ? new AnalyticalDecimal(gains.length).div(ranked.length).toFixed() : null,
          breakeven: ranked.length - gains.length - losses.length, unavailable: rows.length - ranked.length },
        largestGains: gains.slice(0, 5), largestLosses: losses.slice(-5).reverse(),
        dailyExitActivity: [...activity].sort(([left], [right]) => left.localeCompare(right)).map(([day, exits]) => ({ day, exits })),
        liquidityRoleCoverage: {
          maker: rows.filter((row) => row.liquidityRole === 'maker').length,
          taker: rows.filter((row) => row.liquidityRole === 'taker').length,
          unknown: rows.filter((row) => row.liquidityRole === 'unknown').length,
        },
        categoryCoverage: { labeled: rows.filter((row) => row.category !== null).length,
          unlabeled: rows.filter((row) => row.category === null).length },
        totalNetRealized: rows.length && !input.truncated && rows.every((row) => net(row) !== null)
          ? rows.reduce((total, row) => total.plus(net(row)!), new AnalyticalDecimal(0)).toFixed() : null,
        sampleCount: rows.length, postedCount: rows.filter((row) => row.posted).length,
        missingBasis: rows.filter((row) => row.costBasis === null).length, missingFee: rows.filter((row) => row.fee === null).length,
        groups: [...groups.values()].map(({ id, secondaryId, rows: group }) => {
          const eligible = group.filter((row) => net(row) !== null)
          const eligibleGross = group.filter((row) => gross(row) !== null)
          const wins = eligible.filter((row) => new AnalyticalDecimal(net(row)!).gt(0)).length
          return { id, secondaryId, title: query.groupBy === 'market' ? group[0]?.title : null, venue: group[0]?.venue, sampleCount: group.length, eligibleCount: eligible.length, winningCount: wins,
            excludedCount: group.length - eligible.length, winRate: eligible.length ? new AnalyticalDecimal(wins).div(eligible.length).toFixed() : null,
            knownGrossRealized: eligibleGross.length ? eligibleGross.reduce((total, row) => total.plus(gross(row)!), new AnalyticalDecimal(0)).toFixed() : null,
            eligibleGrossCount: eligibleGross.length,
            knownNetRealized: eligible.length ? eligible.reduce((total, row) => total.plus(net(row)!), new AnalyticalDecimal(0)).toFixed() : null }
        }),
        pagination: { offset: query.offset, limit: query.limit, total: rows.length },
        items: rows.slice(query.offset, query.offset + query.limit) }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  /** Reporting-currency translation at each posting's own time, with the user's reference preference. */
  async function translator(tx: AccountingRead, principalId: string, currency: string | undefined, from: string, through: string, assets: string[], times: string[], fxCutoff?: string, mode: z.infer<typeof fxEvidenceMode> = 'knowledge'): Promise<Translate | undefined> {
    if (!currency) return undefined
    const [preference] = await tx.select({ fiatSource: users.fiatReferenceSource, stablecoinSource: users.stablecoinReferenceSource })
      .from(users).where(eq(users.id, principalId)).limit(1)
    const rates = times.length ? await loadFx(tx, fxCutoff ?? from, fxCutoff ?? through, { assets: [...new Set(assets)], currency, mode, cutoffs: fxAnchors(fxCutoff ? [fxCutoff] : times) }) : []
    return (asset, at, amount) => {
      if (amount === null) return null
      const fx = selectRate(rates, asset, currency, fxCutoff ?? at, { ...preference, mode })
      return convertAmount(amount, fx.rate)
    }
  }
  /** Catalog identity of instruments that belong to the owner's recorded evidence. */
  async function instrumentIdentity(tx: AccountingRead, evidence: Evidence[], asOf: string, ids: string[]) {
    const keys = canonicalInstrumentKeys(evidence, asOf)
    const known = [...new Set(ids)].filter((id) => z.uuid().safeParse(id).success)
    const rows = known.length ? await tx.select({ id: instruments.id, market: markets.id, event: markets.eventId, title: markets.title,
      outcome: instruments.outcomeType, category: markets.category, venue: markets.providerCode, asset: instruments.settlementAssetCode,
      marketExternalId: markets.externalId, instrumentExternalId: instruments.externalId })
      .from(instruments).innerJoin(markets, eq(markets.id, instruments.marketId)).where(inArray(instruments.id, known)) : []
    return { keys, byId: new Map(rows.map((row) => [row.id, row])) }
  }

  async function executionUnits(tx: AccountingRead, identity: Awaited<ReturnType<typeof instrumentIdentity>>,
    capture: Awaited<ReturnType<typeof loadEvidence>>['demoCapture'], asOf: string): Promise<UnitVerified> {
    const ids = [...new Set([...identity.byId.values()].map((row) => row.market))]
    const reviews = ids.length ? await tx.select().from(reviewedBinaryRules)
      .where(and(inArray(reviewedBinaryRules.marketId, ids), lte(reviewedBinaryRules.reviewedAt, new Date(asOf)))) : []
    const qualifies = new Set(reviews.flatMap((rule) => [rule.yesInstrumentId, rule.noInstrumentId].map((id) => JSON.stringify([id, rule.assetCode]))))
    if (capture) {
      // Sample trades use the capture's synthetic one-unit binary contract, including for markets still open.
      const prefix = 'simulation:' + (capture.catalogRevision ?? capture.revision) + ':'
      const manifest = new Map(capture.dataset.markets.map((row) => [JSON.stringify([row.provider, prefix + row.nativeMarket]), row]))
      for (const row of identity.byId.values()) {
        const market = manifest.get(JSON.stringify([row.venue, row.marketExternalId]))
        if (market && market.asset === row.asset && market.outcomes.some((leg) =>
          prefix + leg.instrument === row.instrumentExternalId && leg.name.toLowerCase() === row.outcome)) {
          qualifies.add(JSON.stringify([row.id, row.asset]))
        }
      }
    }
    return (row) => {
      if (!row.instrument || !identity.keys.has(instrumentKey(row, row.instrument))) return false
      const entry = identity.byId.get(row.instrument)
      return entry?.venue === row.venue && qualifies.has(JSON.stringify([row.instrument, row.asset]))
    }
  }

  /** One replay and episode analysis per shared evidence snapshot and scope: paging, sorting, searching, the calendar
   *  and day drill-down reuse it instead of replaying the ledger again. Keyed on the shared evidence object, so it is
   *  dropped as soon as the evidence changes. */
  const episodeAnalyses = new WeakMap<object, Map<string, Promise<EpisodeAnalysis>>>()
  type TradingProjection = { project: ReturnType<typeof prepareHistoricalProjection>; evidence: Evidence[]; hashes?: string[] | undefined }
  const tradingProjections = new WeakMap<object, Map<string, TradingProjection>>()
  type EpisodeAnalysis = Awaited<ReturnType<typeof analyzeEpisodes>>
  async function analyzeEpisodes(tx: AccountingRead, input: Awaited<ReturnType<typeof loadEvidence>>, accounts: NonNullable<ReturnType<typeof selectAccounts>>,
    asOf: string, asset: string | undefined, venue: string | undefined) {
    const selected = analyticalContext(input, accounts, asOf, asset ?? '', venue)
    const state = replayAccounting(selected.evidence, asOf)
    const identity = await instrumentIdentity(tx, selected.evidence, asOf, [...new Set(state.events.flatMap((row) => row.instrument ? [row.instrument] : []))])
    const unit = await executionUnits(tx, identity, input.demoCapture, asOf)
    const episodes = positionEpisodes(state, selected.evidence, unit).filter((row) => !asset || row.asset === asset)
    const describe = (row: { venue: string; account: string; asset: string; instrument: string | null }) => {
      if (!row.instrument || !identity.keys.has(instrumentKey(row, row.instrument))) return null
      const known = identity.byId.get(row.instrument)
      return known?.venue === row.venue && known.asset === row.asset ? known : null
    }
    return { selected, state, unit, episodes, identity, describe, membership: episodeMembership(state, episodes) }
  }
  async function episodeScope(tx: AccountingRead, portfolioId: string, asOf: string, query: { accounts?: string | undefined; venue?: string | undefined; asset?: string | undefined }, retrospective = false) {
    const input = await loadEvidence(portfolioId, asOf, undefined, tx, undefined, query.accounts?.split(','), undefined, retrospective)
    const accounts = selectAccounts(input, query.accounts, query.venue)
    if (!accounts) return { error: 'invalid_analytics_scope' as const }
    if (input.truncated || input.tracking.truncated) return { error: 'analytics_replay_limit' as const }
    const scopeKey = keyOf([asOf, accounts, query.venue ?? null, query.asset ?? null])
    const byScope = episodeAnalyses.get(input) ?? new Map<string, Promise<EpisodeAnalysis>>()
    episodeAnalyses.set(input, byScope)
    let analysis = byScope.get(scopeKey)
    if (!analysis) {
      analysis = analyzeEpisodes(tx, input, accounts, asOf, query.asset, query.venue)
      analysis.catch(() => byScope.delete(scopeKey))
      if (byScope.size > 32) byScope.delete(byScope.keys().next().value!)
      byScope.set(scopeKey, analysis)
    }
    return { analysis: await analysis }
  }

  const episodeSort = z.enum(['closedAt', 'openedAt', 'netRealized', 'returnOnCost', 'duration'])
  const episodeQuery = analyticsQuery.extend({ netSeries: z.literal('daily').optional(), reconcile: z.literal('instrument').optional(), valuationEvidenceMode: fxEvidenceMode.default('knowledge'), translation: z.literal('cutoff').optional(), fxAsOf: tradingFxClock, rateEvidenceMode: fxEvidenceMode.default('knowledge'), asset: analyticsQuery.shape.asset.optional(), currency: reportingCurrency.optional(), from: z.iso.datetime({ offset: true }),
    status: z.enum(['closed', 'open', 'all']).default('closed'), settlement: z.enum(['exit', 'settlement', 'pending_payout']).optional(),
    result: z.enum(['profitable', 'losing', 'breakeven', 'excluded']).optional(),
    search: z.string().trim().min(1).max(120).optional(), instrument: z.uuid().optional(), account: z.string().min(1).max(160).optional(),
    sort: episodeSort.default('closedAt'), direction: z.enum(['asc', 'desc']).default('desc'),
    view: z.enum(['all', 'summary', 'items']).default('all'),
    offset: z.coerce.number().int().min(0).max(10000).default(0), limit: z.coerce.number().int().min(1).max(100).default(25) }).strict()
  type EpisodeQuery = z.infer<typeof episodeQuery>

  /** The filtered, sorted episode population of one request. Monetary sorts compare exact decimals in one
   *  denomination: the selected settlement asset, or the reporting currency at each close for the whole portfolio. A
   *  value that can't be stated in that denomination sorts last. */
  function episodeList(analysis: EpisodeAnalysis, query: EpisodeQuery, from: string, asOf: string, translate: Translate | undefined) {
    const closed = analysis.episodes.filter((row) => row.status === 'closed' && row.closedAt! > from && row.closedAt! <= asOf)
    const open = analysis.episodes.filter((row) => row.status === 'open')
    const result = (row: Episode) => row.eligibility !== 'eligible' || row.netRealized === null ? 'excluded' : new AnalyticalDecimal(row.netRealized).gt(0) ? 'profitable' : new AnalyticalDecimal(row.netRealized).lt(0) ? 'losing' : 'breakeven'
    const needle = query.search?.toLowerCase()
    const population = (query.status === 'closed' ? closed : query.status === 'open' ? open : [...closed, ...open]).filter((row) =>
      (!query.instrument || row.instrument === query.instrument) && (!query.account || row.account === query.account)
      && (!query.settlement || (query.settlement === 'pending_payout' ? row.settlement.status === 'pending_payout' : row.closing === query.settlement))
      && (!query.result || (row.status === 'closed' && result(row) === query.result))
      && (!needle || (analysis.describe(row)?.title ?? '').toLowerCase().includes(needle)))
    const whole = !query.asset
    const money = (row: Episode, value: string | null) => value === null ? null : whole ? (translate && row.closedAt ? translate(row.asset, row.closedAt, value) : null) : value
    const key = (row: Episode): string | null => query.sort === 'closedAt' ? (row.closedAt ? String(Date.parse(row.closedAt)) : null) : query.sort === 'openedAt' ? String(Date.parse(row.openedAt))
      : query.sort === 'netRealized' ? money(row, row.netRealized) : query.sort === 'returnOnCost' ? row.returnOnCost : row.durationMs
    const sign = query.direction === 'asc' ? 1 : -1
    const keyed = population.map((row) => ({ row, key: key(row) }))
    keyed.sort((left, right) => {
      if (left.key === null || right.key === null) return left.key === right.key ? left.row.id.localeCompare(right.row.id) : left.key === null ? 1 : -1
      return new AnalyticalDecimal(left.key).cmp(right.key) * sign || left.row.id.localeCompare(right.row.id)
    })
    return { closed, open, sorted: keyed.map((entry) => entry.row), monetarySort: query.sort === 'netRealized' ? (whole ? (translate ? query.translation ? 'reporting_currency_at_cutoff' : 'reporting_currency_at_close' : 'unavailable_without_one_denomination') : 'settlement_asset') : null }
  }

  app.get<{ Params: { portfolioId: string }; Querystring: unknown }>(prefix + '/analytics/position-episodes', {
    schema: { ...auth, tags: ['analytics'], summary: 'Read execution activity, position episodes and closed-episode statistics', params: portfolioParams },
    config: { rateLimit: { max: 30, timeWindow: '1 minute', hook: 'preHandler' } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const parsed = episodeQuery.safeParse(request.query)
    if (!parsed.success || Date.parse(parsed.data.from) >= Date.parse(parsed.data.asOf) || Date.parse(parsed.data.asOf) > Date.now()) {
      return reply.code(422).send({ error: { code: 'invalid_episode_scope' } })
    }
    const query = parsed.data
    const from = new Date(query.from).toISOString(), asOf = new Date(query.asOf).toISOString()
    const fxAsOf = query.fxAsOf ? new Date(query.fxAsOf).toISOString() : asOf
    return database.transaction(async (tx) => {
      const retrospective = !!query.translation && query.view !== 'items' && query.valuationEvidenceMode === 'retrospective'
      const scoped = await episodeScope(tx, portfolioId, asOf, query, retrospective)
      if ('error' in scoped) return reply.code(422).send({ error: { code: scoped.error } })
      const { analysis } = scoped
      const { state, describe } = analysis
      const fills = postedExecutions(state, { from, asOf, asset: query.asset })
      const closedAll = analysis.episodes.filter((row) => row.status === 'closed' && row.closedAt! > from && row.closedAt! <= asOf)
      const window = state.events.filter((row) => row.timestamp > from && row.timestamp <= asOf)
      const tradingAssets = [...new Set(state.events.map((row) => row.asset).concat(state.ledger.map((leg) => leg.asset)))]
      const translate = await translator(tx, request.principalId!, query.currency, from, asOf,
        query.translation ? tradingAssets : [...closedAll.map((row) => row.asset), ...window.map((row) => row.asset)], query.translation ? [fxAsOf] : [...closedAll.map((row) => row.closedAt!), ...window.map((row) => row.timestamp)], query.translation ? fxAsOf : undefined, query.translation ? query.rateEvidenceMode : 'knowledge')
      const list = episodeList(analysis, query, from, asOf, translate)
      const base = { context: analysis.selected.context, from, asOf, fxAsOf: query.translation ? fxAsOf : null, asset: query.asset ?? null, reportingCurrency: query.currency ?? null }
      const items = query.view === 'summary' ? null : {
        sort: { key: query.sort, direction: query.direction, monetary: list.monetarySort },
        pagination: { total: list.sorted.length, offset: query.offset, limit: query.limit },
        items: list.sorted.slice(query.offset, query.offset + query.limit).map(({ events: legs, ...row }) => {
          const known = describe(row)
          return { ...row, eventCount: legs.length, market: known?.market ?? null, event: known?.event ?? null, title: known?.title ?? null,
            outcome: known?.outcome ?? null, category: known?.category ?? null,
            reporting: translate && (query.translation || row.status === 'closed') ? { feeInclusiveAcquisitionCost: query.translation ? translate(row.asset, asOf, row.feeInclusiveAcquisitionCost) : null, netRealized: translate(row.asset, row.closedAt ?? asOf, row.netRealized), methodology: query.translation ? 'native_result_translated_at_cutoff' : 'native_result_translated_at_close' } : null }
        }) }
      if (query.view === 'items') return { ...base, ...items }
      const { closed, open } = list
      const latestTranslation = query.translation ? translate : undefined
      const tradingAmounts = latestTranslation ? cumulativeTradingRealized(state, { from, asOf, asset: query.asset, translate: latestTranslation }) : null
      const unrealized = latestTranslation ? tradingUnrealized(state, query.asset, asOf, latestTranslation) : null
      let openingUnrealized: string | null = null
      let openingState: ReturnType<typeof replayAccounting> | null = null
      if (latestTranslation) {
        // The closing snapshot only includes the latest shared marks. Openings need
        // the separate cutoff in the same evidence mode as the closing valuation.
        const opening = await loadEvidence(portfolioId, from, undefined, tx, undefined, query.accounts?.split(','), undefined, retrospective)
        if (!opening.truncated && !opening.tracking.truncated) {
          const openingScope = analyticalContext(opening, analysis.selected.context.accounts, from, query.asset ?? '', query.venue)
          // The opening is a historical valuation: the documented carry-forward policy (METHODOLOGY "Missing
          // observations"), the same one the daily points and the Value and Return charts use.
          openingState = replayAccounting(openingScope.evidence, from, false, { carryForward: true })
          openingUnrealized = tradingUnrealized(openingState, query.asset, asOf, latestTranslation)
        }
      }
      const unrealizedChange = unrealized !== null && openingUnrealized !== null ? new AnalyticalDecimal(unrealized).minus(openingUnrealized) : null
      const net = tradingAmounts?.amount != null && tradingAmounts.missing === 0 && unrealizedChange !== null
        ? unrealizedChange.plus(tradingAmounts.amount).toFixed() : null
      const netPoints: Array<{ at: string; amount: string | null; carried?: number; lastObserved?: number }> = []
      const dayMs = 86_400_000
      if (query.netSeries && latestTranslation && tradingAmounts?.points.length && openingUnrealized !== null
        && Date.parse(asOf) - Date.parse(from) <= MAX_ANALYTICS_DAYS * dayMs) {
        const history = await loadEvidence(portfolioId, asOf, undefined, tx, undefined, query.accounts?.split(','), from, retrospective)
        if (!history.truncated && !history.tracking.truncated) {
          const accounts = analysis.selected.context.accounts
          const projectionKey = keyOf([accounts, query.venue ?? null])
          const projections = tradingProjections.get(history) ?? new Map<string, TradingProjection>()
          tradingProjections.set(history, projections)
          let prepared = projections.get(projectionKey)
          if (!prepared) {
            const scope = analyticalContext(history, accounts, asOf, '', query.venue)
            prepared = { project: prepareHistoricalProjection(scope.evidence, { carryForward: true }), evidence: scope.evidence }
            if (projections.size >= 4) projections.delete(projections.keys().next().value!)
            projections.set(projectionKey, prepared)
          }
          const { project, evidence: projected } = prepared
          // A daily state depends only on the evidence at or before its close (analytics/replay-memo.ts), so the
          // closes of earlier days are reused across requests until a row at or before them changes.
          const hashes = prepared.hashes ??= rowHashes(projected)
          const stateAt = (at: string) => reusePoint(cutoffKey(keyOf([portfolioId, projectionKey]), { carryForward: true }, projected, hashes, at),
            () => seriesState(project(at)))
          let realizedIndex = 1
          let realized = '0'
          let missing = 0
          netPoints.push({ at: from, amount: '0' })
          // Daily closes; a period of up to two days (1D is the trailing 24 hours) uses hourly closes instead, with
          // realized postings recognized at their own timestamps rather than at the end of their UTC day.
          const stepMs = Date.parse(asOf) - Date.parse(from) <= 2 * dayMs ? 3_600_000 : dayMs
          const realizedPoints = stepMs < dayMs ? tradingAmounts.intraday : tradingAmounts.points
          for (let close = (Math.floor(Date.parse(from) / stepMs) + 1) * stepMs - 1; close < Date.parse(asOf); close += stepMs) {
            const at = new Date(close).toISOString()
            if (at <= from) continue
            while (realizedPoints[realizedIndex] && realizedPoints[realizedIndex]!.at <= at) {
              const point = realizedPoints[realizedIndex++]!
              realized = point.amount ?? realized
              missing = point.missing
            }
            const daily = stateAt(at)
            const mark = missing ? null : tradingUnrealized(daily, query.asset, asOf, latestTranslation)
            const valuation = markQualification(daily, query.asset)
            netPoints.push({ at, amount: mark === null ? null : new AnalyticalDecimal(mark).minus(openingUnrealized).plus(realized).toFixed(),
              ...(valuation.carried || valuation.lastObserved ? { carried: valuation.carried, lastObserved: valuation.lastObserved } : {}) })
          }
          netPoints.push({ at: asOf, amount: net })
        }
      }
      // Opt-in reconciliation of the period Net P&L (realized + ending unrealized − opening unrealized), per instrument
      // and per realized posting, from the same states and translation the totals use.
      const holdingRows = (snapshot: ReturnType<typeof replayAccounting> | null) => latestTranslation && snapshot ? snapshot.holdings
        .filter((row) => (!query.asset || row.asset === query.asset) && new Decimal(row.quantity).gt(0)).map((row) => ({
          instrument: row.instrument, account: row.account, asset: row.asset, quantity: row.quantity, basis: row.basis, mark: row.mark,
          markAt: row.markAt, reference: row.marketReference ? { source: row.marketReference.source, method: row.marketReference.method } : null,
          qualification: row.valuationQualification, netUnrealized: row.trackedPerformance.netUnrealized,
          reporting: latestTranslation(row.asset, asOf, row.trackedPerformance.netUnrealized) })) : null
      const reconciliation = query.reconcile && latestTranslation ? {
        formula: 'net = realized + ending_unrealized - opening_unrealized',
        opening: holdingRows(openingState), ending: holdingRows(state),
        realized: realizedPostings(state, { from: new Date(Date.parse(from) + 1).toISOString(), through: asOf, asset: query.asset, tradingOnly: true })
          .filter((posting) => posting.kind !== 'execution').map((posting) => ({ at: posting.event.timestamp, type: posting.event.type,
            instrument: posting.leg.instrument ?? null, asset: posting.leg.asset, realized: posting.realized,
            reporting: latestTranslation(posting.leg.asset, asOf, posting.realized) })),
      } : null
      const omitIntraday = ({ intraday: _intraday, ...rest }: NonNullable<typeof tradingAmounts>) => rest
      const tradingRealized = tradingAmounts && {
        ...(reconciliation ? { reconciliation } : {}),
        ...omitIntraday(tradingAmounts), valuationEvidenceMode: retrospective ? 'retrospective' : 'knowledge',
        unrealized, unrealizedChange: unrealizedChange?.toFixed() ?? null, net, netPoints, netCalendar: tradingNetCalendar(netPoints),
      }
      const direction = directionalEpisodeStatistics(closed)
      const activity = executionActivity(state, analysis.selected.evidence, { from, asOf, asset: query.asset, translate, unit: analysis.unit })
      const reportingAmount = (key: 'total' | 'buy' | 'sell') => {
        const measured = activity.flatMap((row) => row.reporting?.[key] ?? [])
        return measured.length ? measured.reduce((sum, amount) => sum.plus(amount), new AnalyticalDecimal(0)).toFixed() : null
      }
      const reportingVolume = translate ? {
        total: reportingAmount('total'),
        complete: activity.every((row) => !row.executions || row.reporting?.completeness === 'complete'),
        sides: Object.fromEntries((['buy', 'sell'] as const).map((key) => {
          const counts = activity.flatMap((row) => row.reporting?.sides[key] ?? [])
          const measured = counts.reduce((sum, row) => sum + row.measuredExecutions, 0)
          const missing = counts.reduce((sum, row) => sum + row.unavailableExecutions, 0)
          return [key, { amount: !measured && missing ? null : reportingAmount(key), complete: missing === 0 }]
        })),
      } : null
      const dates = executionDates(state, { from, asOf, asset: query.asset })
      const completeHistory = (asset?: string) => {
        const cash = state.cash.filter((row) => !asset || row.asset === asset)
        return cash.length > 0 && cash.every((row) => ['user_declared_complete', 'simulated_ledger_complete'].includes(row.historyCoverage))
      }
      const statistics = [...new Set(closed.map((row) => row.asset))].sort().map((asset) => ({ asset, ...episodeStatistics(closed.filter((row) => row.asset === asset)
        .map((episode) => ({ episode, net: episode.netRealized, gross: episode.grossRealized, cost: episode.feeInclusiveAcquisitionCost, fees: episode.fees })), completeHistory(asset)) }))
      const converted = translate ? closed.map((episode) => {
        const at = episode.closedAt!
        const net = translate(episode.asset, at, episode.netRealized)
        return { episode, net, gross: translate(episode.asset, at, episode.grossRealized),
          cost: translate(episode.asset, at, episode.feeInclusiveAcquisitionCost), fees: translate(episode.asset, at, episode.fees), missing: episode.netRealized !== null && net === null }
      }) : null
      const missingReference = converted?.filter((row) => row.missing).length ?? 0
      const reporting = converted ? { currency: query.currency!,
        // Native episode results stated in the reporting currency at the close: not a reporting-currency return including FX moves.
        methodology: query.translation ? 'native_episode_results_translated_at_cutoff' : 'native_episode_results_translated_at_close', missingReference, completeness: missingReference ? 'known_subtotal' : 'complete',
        statistics: episodeStatistics(converted.map((row) => row.missing ? { ...row, net: null, episode: { ...row.episode, eligibility: 'reporting_reference_missing' as const } } : row), completeHistory(query.asset)) } : null
      // Day statistics over the same period and scope, from complete realized days.
      const days = dailyRealized(state, { from: new Date(Date.parse(from) + 1).toISOString(), through: asOf, asset: query.asset, translate, tradingOnly: !!query.translation })
      const dayStatistics = {
        byAsset: [...new Set(days.flatMap((row) => row.assets.map((entry) => entry.asset)))].sort().map((asset) => ({ asset,
          ...realizedDayStatistics(days.flatMap(({ day, assets }) => assets.filter((entry) => entry.asset === asset)
            .map((entry) => ({ day, value: entry.netRealized, state: entry.status }))),
          executionDates(state, { from, asOf, asset }), from, asOf) })),
        reporting: translate ? { currency: query.currency!, methodology: query.translation ? 'postings_translated_at_cutoff' : 'postings_translated_at_their_own_time',
          ...realizedDayStatistics(days.flatMap(({ day, reporting }) => reporting ? [{ day, value: reporting.netRealized,
            state: !reporting.postings ? 'executions_without_realization' : reporting.missing ? 'incomplete' : 'complete' }] : []), dates, from, asOf) } : null,
      }
      const markets = new Set<string>(), events = new Set<string>()
      for (const row of fills) {
        const known = describe(row)
        if (known) { markets.add(known.market); events.add(known.event) }
      }
      return { ...base,
        definitions: { episode: 'zero_to_positive_inventory_until_zero_per_venue_account_settlement_asset_instrument', period: 'episodes_closed_after_from_through_as_of',
          result: 'net_realized_after_fees', winRate: 'profitable_over_eligible_including_breakeven', profitFactor: 'sum_of_gains_over_absolute_sum_of_losses',
          expectancy: 'net_result_per_eligible_episode', duration: 'recorded_opening_to_closing', dayWinRate: 'profitable_over_financially_complete_observed_day_results_including_partial_days_and_breakeven',
          activeTradingDays: 'distinct_utc_dates_with_a_posted_buy_or_sell_across_settlement_assets' },
        activity: { executions: activity, reportingVolume, activeTradingDays: dates.length, distinctMarkets: markets.size, distinctEvents: events.size, eventIdentity: 'venue_catalog_event',
          distinctInstruments: new Set(fills.flatMap((row) => row.instrument ? [JSON.stringify([row.venue, row.instrument])] : [])).size },
        statistics, reporting, direction, tradingRealized, days: dayStatistics,
        openEpisodes: open.length,
        historyCoverage: { declaredComplete: closed.filter((row) => row.history === 'declared_complete').length, notDeclared: closed.filter((row) => row.history === 'not_declared').length },
        ...(items ?? { pagination: null, items: [] }) }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  /** The whole filtered episode population as CSV (bounded), in the request's scope and filters. */
  app.get<{ Params: { portfolioId: string }; Querystring: unknown }>(prefix + '/analytics/position-episodes/export', {
    schema: { ...auth, tags: ['analytics'], summary: 'Export the filtered position episodes as CSV', params: portfolioParams },
    config: { rateLimit: { max: 6, timeWindow: '1 minute', hook: 'preHandler' } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const parsed = episodeQuery.omit({ offset: true, limit: true, view: true }).safeParse(request.query)
    if (!parsed.success || Date.parse(parsed.data.from) >= Date.parse(parsed.data.asOf) || Date.parse(parsed.data.asOf) > Date.now()) {
      return reply.code(422).send({ error: { code: 'invalid_episode_scope' } })
    }
    const query = { ...parsed.data, offset: 0, limit: 100, view: 'items' as const }
    const from = new Date(query.from).toISOString(), asOf = new Date(query.asOf).toISOString()
    const fxAsOf = query.fxAsOf ? new Date(query.fxAsOf).toISOString() : asOf
    return database.transaction(async (tx) => {
      const scoped = await episodeScope(tx, portfolioId, asOf, query)
      if ('error' in scoped) return reply.code(422).send({ error: { code: scoped.error } })
      const { analysis } = scoped
      const [metadata] = await tx.select({ paper: portfolios.paper, sample: sql<boolean>`${portfolios.demo} is not null` })
        .from(portfolios).where(eq(portfolios.id, portfolioId)).limit(1)
      const mode = metadata?.paper ? 'paper' : metadata?.sample ? 'sample' : 'actual'
      const closedAll = analysis.episodes.filter((row) => row.status === 'closed' && row.closedAt! > from && row.closedAt! <= asOf)
      const translate = await translator(tx, request.principalId!, query.currency, from, asOf, closedAll.map((row) => row.asset), closedAll.map((row) => row.closedAt!), query.translation ? fxAsOf : undefined, query.translation ? query.rateEvidenceMode : 'knowledge')
      const { sorted } = episodeList(analysis, query, from, asOf, translate)
      if (sorted.length > 5000) return reply.code(422).send({ error: { code: 'episode_export_limit', limit: 5000, total: sorted.length } })
      const columns = ['episode_id', 'platform', 'account', 'market', 'outcome', 'event_id', 'market_id', 'instrument_id', 'settlement_asset', 'status', 'opening', 'opened_at', 'closed_at', 'closing',
        'acquired_quantity', 'released_quantity', 'acquisition_cost_before_fees', 'acquisition_fees', 'acquisition_cost_with_fees', 'exit_fees', 'exit_proceeds',
        'gross_realized', 'net_realized', 'return_on_cost', 'holding_period_hours', 'settlement_status', 'payout_due', 'payout_paid', 'eligibility', 'history_coverage', 'amount_evidence',
        ...(translate && !query.translation ? [`net_realized_${query.currency}_at_close`] : [])]
      if (query.translation && query.currency) columns[8] = 'reporting_currency'
      const rows = sorted.map((row) => {
        const known = analysis.describe(row)
        const amount = (value: string | null) => query.translation && query.currency ? translate?.(row.asset, asOf, value) ?? null : value
        return [csvText(row.id), csvText(row.venue), csvText(row.account), csvText(known?.title), csvText(known?.outcome),
          csvText(known?.event), csvText(known?.market), csvText(row.instrument), csvText(query.translation && query.currency ? query.currency : row.asset), csvText(row.status),
          csvText(row.opening), csvText(row.openedAt), csvText(row.closedAt), csvText(row.closing),
          ...[row.acquiredQuantity, row.releasedQuantity, ...[row.grossAcquisitionCost, row.acquisitionFees, row.feeInclusiveAcquisitionCost,
            row.exitFees, row.exitProceeds, row.grossRealized, row.netRealized].map(amount), row.returnOnCost,
            row.durationMs === null ? null : new AnalyticalDecimal(row.durationMs).div(3_600_000).toDecimalPlaces(2).toFixed()].map(csvNumber),
          csvText(row.settlement.status), csvNumber(amount(row.settlement.entitled)), csvNumber(amount(row.settlement.paid)), csvText(row.eligibility),
          csvText(row.history), csvText(row.amountEvidence.join(' ')),
          ...(translate && !query.translation ? [csvNumber(row.closedAt ? translate(row.asset, row.closedAt, row.netRealized) : null)] : [])].join(',')
      })
      const disclosure = mode === 'sample' ? '# Sample portfolio: hypothetical executions' : mode === 'paper' ? '# Paper portfolio: hypothetical executions' : null
      return { filename: `scevia-closed-positions-${new Date(Date.parse(from) + 1).toISOString().slice(0, 10)}-to-${asOf.slice(0, 10)}.csv`,
        rows: sorted.length, mode, hypothetical: mode !== 'actual',
        csv: [...(disclosure ? [disclosure] : []), columns.join(','), ...rows].join('\n') + '\n' }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  const calendarQuery = analyticsQuery.extend({ translation: z.literal('cutoff').optional(), fxAsOf: tradingFxClock, rateEvidenceMode: fxEvidenceMode.default('knowledge'), asset: analyticsQuery.shape.asset.optional(), currency: reportingCurrency.optional(),
    from: z.iso.datetime({ offset: true }).optional(), through: z.iso.datetime({ offset: true }).optional() })
  app.get<{ Params: { portfolioId: string }; Querystring: unknown }>(prefix + '/analytics/realized-periods', {
    schema: { ...auth, tags: ['analytics'], summary: 'Read bounded UTC monthly or annual realized results', params: portfolioParams },
    config: { rateLimit: { max: 30, timeWindow: '1 minute', hook: 'preHandler' } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const parsed = calendarQuery.extend({ from: z.iso.datetime({ offset: true }), group: z.enum(['week', 'month', 'year']) }).strict().safeParse(request.query)
    if (!parsed.success) return reply.code(422).send({ error: { code: 'invalid_calendar_scope' } })
    const query = parsed.data
    const asOf = new Date(query.asOf).toISOString()
    const fxAsOf = query.fxAsOf ? new Date(query.fxAsOf).toISOString() : asOf
    const through = query.through ? new Date(query.through).toISOString() : asOf
    const from = new Date(query.from).toISOString()
    const start = new Date(Date.parse(from) + 1).toISOString()
    const span = Date.parse(through) - Date.parse(from)
    if (through > asOf || span <= 0 || span > MAX_ANALYTICS_DAYS * 86_400_000 || Date.parse(asOf) > Date.now()) {
      return reply.code(422).send({ error: { code: 'invalid_calendar_scope' } })
    }
    return database.transaction(async (tx) => {
      const scoped = await episodeScope(tx, portfolioId, asOf, query)
      if ('error' in scoped) return reply.code(422).send({ error: { code: scoped.error } })
      const { state } = scoped.analysis
      const byMonth = new Map<string, typeof state.events>()
      for (const row of state.events) {
        if (row.timestamp < start || row.timestamp > through) continue
        const month = row.timestamp.slice(0, 7)
        const entries = byMonth.get(month)
        if (entries) entries.push(row)
        else byMonth.set(month, [row])
      }
      const translations = new Map<string, Translate>()
      // The FX read itself is bounded to a year. Use the same month-sized windows as the calendar,
      // while sharing a single ledger replay and evidence snapshot across the response.
      if (query.currency && !query.translation) for (const [month, entries] of byMonth) {
        const [y, m] = month.split('-').map(Number) as [number, number]
        const floor = `${month}-01T00:00:00.000Z`
        const ceiling = new Date(Date.UTC(y, m, 1) - 1).toISOString()
        const convert = await translator(tx, request.principalId!, query.currency, floor < start ? start : floor,
          ceiling > through ? through : ceiling, entries.map((row) => row.asset), entries.map((row) => row.timestamp))
        if (convert) translations.set(month, convert)
      }
      const translate: Translate | undefined = query.translation
        ? await translator(tx, request.principalId!, query.currency, fxAsOf, fxAsOf, state.ledger.map((row) => row.asset), [fxAsOf], fxAsOf, query.rateEvidenceMode)
        : query.currency ? (asset, at, amount) =>
        translations.get(at.slice(0, 7))?.(asset, at, amount) ?? null : undefined
      const days = dailyRealized(state, { from: start, through, asset: query.asset, translate, tradingOnly: !!query.translation })
      type Total = ReturnType<typeof realizedTotal>
      type CalendarAmounts = { period: string; totals: ({ asset: string } & Pick<Total, 'postings' | 'missing' | 'knownSubtotal'>)[]; reporting: Total | null }
      const group = (rows: readonly CalendarAmounts[], key: (period: string) => string) => {
        type Bucket = { totals: Map<string, CalendarAmounts['totals']>; reporting: Total[] }
        const periods = new Map<string, Bucket>()
        for (const row of rows) {
          const period = key(row.period)
          const bucket: Bucket = periods.get(period) ?? { totals: new Map(), reporting: [] }
          periods.set(period, bucket)
          if (row.reporting) bucket.reporting.push(row.reporting)
          for (const total of row.totals) {
            const entries = bucket.totals.get(total.asset)
            if (entries) entries.push(total)
            else bucket.totals.set(total.asset, [total])
          }
        }
        return [...periods].map(([period, bucket]) => ({ period,
          totals: [...bucket.totals].sort(([a], [b]) => a.localeCompare(b)).map(([asset, entries]) => ({ asset, ...realizedTotal(entries) })),
          reporting: translate ? realizedTotal(bucket.reporting) : null }))
      }
      const daily = days.map((row) => ({
        period: row.day, totals: row.assets.map((entry) => ({ ...entry, missing: entry.unknownPostings })), reporting: row.reporting,
      }))
      const months = query.group === 'week' ? [] : group(daily, (day) => day.slice(0, 7))
      const items = query.group === 'week' ? group(daily, mondayUtc)
        : query.group === 'month' ? months : group(months, (month) => month.slice(0, 4))
      return { items, from, through, asOf }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  app.get<{ Params: { portfolioId: string }; Querystring: unknown }>(prefix + '/analytics/realized-calendar', {
    schema: { ...auth, tags: ['analytics'], summary: 'Read daily realized results for one UTC month within the analysis period', params: portfolioParams },
    config: { rateLimit: { max: 30, timeWindow: '1 minute', hook: 'preHandler' } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const parsed = calendarQuery.extend({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).strict().safeParse(request.query)
    if (!parsed.success || Date.parse(parsed.data.asOf) > Date.now()) return reply.code(422).send({ error: { code: 'invalid_calendar_scope' } })
    const query = parsed.data
    const asOf = new Date(query.asOf).toISOString()
    const fxAsOf = query.fxAsOf ? new Date(query.fxAsOf).toISOString() : asOf
    const cutoff = query.through ? new Date(query.through).toISOString() : asOf
    const periodFrom = query.from ? new Date(query.from).toISOString() : null
    const [year, month] = query.month.split('-').map(Number) as [number, number]
    const monthStart = new Date(Date.UTC(year, month - 1, 1)).toISOString()
    const end = new Date(Date.UTC(year, month, 1) - 1).toISOString()
    // The analysis period bounds the calendar: (from, asOf], on UTC days.
    const start = periodFrom && periodFrom >= monthStart ? new Date(Date.parse(periodFrom) + 1).toISOString() : monthStart
    if (cutoff > asOf || start > cutoff || (periodFrom && end <= periodFrom)) return reply.code(422).send({ error: { code: 'invalid_calendar_scope' } })
    const through = end < cutoff ? end : cutoff
    return database.transaction(async (tx) => {
      const scoped = await episodeScope(tx, portfolioId, asOf, query)
      if ('error' in scoped) return reply.code(422).send({ error: { code: scoped.error } })
      const { state, selected } = scoped.analysis
      const window = state.events.filter((row) => row.timestamp >= start && row.timestamp <= through)
      const translate = await translator(tx, request.principalId!, query.currency, start, through, query.translation ? state.ledger.map((row) => row.asset) : window.map((row) => row.asset), query.translation ? [fxAsOf] : window.map((row) => row.timestamp), query.translation ? fxAsOf : undefined, query.translation ? query.rateEvidenceMode : 'knowledge')
      const days = dailyRealized(state, { from: start, through, asset: query.asset, translate, tradingOnly: !!query.translation })
      const assets = [...new Set(days.flatMap((row) => row.assets.map((entry) => entry.asset)))].sort()
      const totals = assets.map((asset) => {
        const rows = days.flatMap((row) => row.assets.filter((entry) => entry.asset === asset))
        const realized = rows.filter((entry) => entry.status !== 'executions_without_realization')
        const incomplete = realized.filter((entry) => entry.status === 'incomplete').length
        return { asset, ...realizedTotal(realized.map((entry) => ({ ...entry, missing: entry.unknownPostings }))),
          realizedDays: realized.length - incomplete, incompleteDays: incomplete,
          unknownPostings: rows.reduce((total, entry) => total + entry.unknownPostings, 0) }
      })
      const reportingTotal = realizedTotal(days.flatMap((row) => row.reporting ?? []))
      const missingReference = days.flatMap((row) => row.assets)
        .reduce((total, entry) => total + (entry.reporting?.missingReference ?? 0), 0)
      const coverage = state.cash.filter((row) => !query.asset || row.asset === query.asset)
      return { context: selected.context, month: query.month, from: start, through, period: { from: periodFrom, asOf }, timezone: 'UTC', asset: query.asset ?? null,
        measure: 'daily_net_realized_after_fees', recognition: 'settlement_recognized_when_entitlement_posts_redemption_adds_nothing',
        days, totals,
        reporting: translate ? { currency: query.currency!, methodology: query.translation ? 'postings_translated_at_cutoff' : 'postings_translated_at_their_own_time',
          missingReference, ...reportingTotal } : null,
        historyCoverage: { declaredComplete: coverage.filter((row) => row.historyCoverage === 'user_declared_complete' || row.historyCoverage === 'simulated_ledger_complete').length,
          total: coverage.length },
        firstActivityAt: state.events.find((row) => row.type === 'buy' || row.type === 'sell' || row.type === 'opening_position')?.timestamp ?? null,
      }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  /** The postings that make up one UTC day's realized result, paged, with their episode. */
  app.get<{ Params: { portfolioId: string }; Querystring: unknown }>(prefix + '/analytics/realized-day', {
    schema: { ...auth, tags: ['analytics'], summary: 'Read the realized postings and executions of one UTC day', params: portfolioParams },
    config: { rateLimit: { max: 30, timeWindow: '1 minute', hook: 'preHandler' } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const parsed = calendarQuery.extend({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), offset: z.coerce.number().int().min(0).max(10000).default(0),
      limit: z.coerce.number().int().min(1).max(100).default(25) }).strict().safeParse(request.query)
    if (!parsed.success || Date.parse(parsed.data.asOf) > Date.now() || Number.isNaN(Date.parse(parsed.data.day + 'T00:00:00Z'))) return reply.code(422).send({ error: { code: 'invalid_calendar_scope' } })
    const query = parsed.data
    const asOf = new Date(query.asOf).toISOString()
    const fxAsOf = query.fxAsOf ? new Date(query.fxAsOf).toISOString() : asOf
    const cutoff = query.through ? new Date(query.through).toISOString() : asOf
    const dayStart = query.day + 'T00:00:00.000Z', dayEnd = query.day + 'T23:59:59.999Z'
    const periodFrom = query.from ? new Date(query.from).toISOString() : null
    const start = periodFrom && periodFrom >= dayStart ? new Date(Date.parse(periodFrom) + 1).toISOString() : dayStart
    const through = dayEnd < cutoff ? dayEnd : cutoff
    if (cutoff > asOf || start > through) return reply.code(422).send({ error: { code: 'invalid_calendar_scope' } })
    return database.transaction(async (tx) => {
      const scoped = await episodeScope(tx, portfolioId, asOf, query)
      if ('error' in scoped) return reply.code(422).send({ error: { code: scoped.error } })
      const { state, describe, membership, selected } = scoped.analysis
      const postings = realizedPostings(state, { from: start, through, asset: query.asset, tradingOnly: !!query.translation })
      const translate = await translator(tx, request.principalId!, query.currency, start, through, postings.map((row) => row.leg.asset), postings.map((row) => row.event.timestamp), query.translation ? fxAsOf : undefined, query.translation ? query.rateEvidenceMode : 'knowledge')
      const summary = dailyRealized(state, { from: start, through, asset: query.asset, translate, tradingOnly: !!query.translation })[0] ?? { day: query.day, assets: [] }
      return { context: selected.context, day: query.day, from: start, through, timezone: 'UTC', asset: query.asset ?? null, summary,
        pagination: { total: postings.length, offset: query.offset, limit: query.limit },
        items: postings.slice(query.offset, query.offset + query.limit).map((row) => {
          const known = describe({ venue: row.event.venue, account: row.event.account, asset: row.leg.asset, instrument: row.leg.instrument ?? row.event.instrument })
          const realized = row.kind === 'execution' ? null : row.realized
          return { eventId: row.leg.eventId, kind: row.kind, type: row.event.type, at: row.event.timestamp, venue: row.event.venue, account: row.event.account, asset: row.leg.asset,
            instrument: row.leg.instrument ?? row.event.instrument, quantityDelta: row.leg.quantityDelta, price: row.event.type === 'buy' || row.event.type === 'sell' || row.event.type === 'settlement' ? row.event.price : null,
            fee: row.event.fee, feeAsset: row.event.feeAsset, realized, resultKnown: row.kind === 'execution' ? null : row.known,
            reporting: translate && realized !== null ? { realized: translate(row.leg.asset, row.event.timestamp, realized) } : null,
            episodes: membership.byEvent.get(row.leg.eventId) ?? [], market: known?.market ?? null, title: known?.title ?? null, outcome: known?.outcome ?? null }
        }) }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  /** Stored reference history of one episode's catalog instrument, read-only: no provider acquisition and no writes
   *  (safe for the public read-only demo). The window is the episode's own (a day either side, never after the cutoff),
   *  pages are bounded, and an instrument without a verified catalog identity returns no observations. */
  app.get<{ Params: { portfolioId: string }; Querystring: unknown }>(prefix + '/analytics/episode-reference-history', {
    schema: { ...auth, tags: ['analytics'], summary: 'Read the stored reference history of one position episode (read-only)', params: portfolioParams },
    config: { rateLimit: { max: 60, timeWindow: '1 minute', hook: 'preHandler' } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const parsed = z.object({ episode: z.string().regex(/^[0-9a-f]{32}$/).optional(), instrument: z.string().min(1).max(200).optional(), account: z.string().min(1).max(160).optional(),
      asOf: z.iso.datetime({ offset: true }), accounts: z.string().max(4000).optional(),
      venue: z.string().max(40).optional(), asset: analyticsQuery.shape.asset.optional(), cursor: z.string().max(600).optional() }).strict().safeParse(request.query)
    // One episode, or one held position (account + instrument) over the 30 days before the cutoff.
    if (!parsed.success || Date.parse(parsed.data.asOf) > Date.now() || !parsed.data.episode === !(parsed.data.instrument && parsed.data.account)
      || (parsed.data.instrument === undefined) !== (parsed.data.account === undefined)) return reply.code(422).send({ error: { code: 'invalid_reference_history_scope' } })
    const asOf = new Date(parsed.data.asOf).toISOString()
    const cursorShape = z.object({ effectiveAt: z.iso.datetime(), retrievedAt: z.iso.datetime(), revision: z.string().min(1).max(256) }).strict()
    let cursor: z.infer<typeof cursorShape> | null = null
    if (parsed.data.cursor) {
      try { cursor = cursorShape.parse(JSON.parse(Buffer.from(parsed.data.cursor, 'base64url').toString('utf8'))) } catch { return reply.code(422).send({ error: { code: 'invalid_reference_history_cursor' } }) }
    }
    return database.transaction(async (tx) => {
      const scoped = await episodeScope(tx, portfolioId, asOf, parsed.data)
      if ('error' in scoped) return reply.code(422).send({ error: { code: scoped.error } })
      const candidates = parsed.data.episode ? scoped.analysis.episodes.filter((row) => row.id === parsed.data.episode)
        : scoped.analysis.episodes.filter((row) => row.instrument === parsed.data.instrument && row.account === parsed.data.account)
      if (new Set(candidates.map((row) => JSON.stringify([row.venue, row.account, row.asset, row.instrument]))).size > 1) {
        return reply.code(422).send({ error: { code: 'ambiguous_reference_history_position' } })
      }
      const episode = candidates.sort((a, b) => b.openedAt.localeCompare(a.openedAt) || a.id.localeCompare(b.id))[0]
      if (!episode) return reply.code(404).send({ error: { code: parsed.data.episode ? 'episode_not_found' : 'position_not_found' } })
      const from = parsed.data.episode ? new Date(Date.parse(episode.openedAt) - 86_400_000).toISOString() : new Date(Date.parse(asOf) - 30 * 86_400_000).toISOString()
      const through = parsed.data.episode ? new Date(Math.min(Date.parse(asOf), Date.parse(episode.lastActivityAt) + 86_400_000)).toISOString() : asOf
      // A canonical ledger instrument is the catalog instrument itself. A Sample capture's alias instrument
      // (`simulation:<revision>:<native id>`, from this portfolio's own capture revision) reads its catalog instrument's
      // history: same provider, native market and outcome, same settlement asset. Anything else has no verified identity.
      const resolved = scoped.analysis.describe(episode) && z.uuid().safeParse(episode.instrument).success ? await (async () => {
        const [leg] = await tx.select({ leg: instruments, market: markets }).from(instruments).innerJoin(markets, eq(markets.id, instruments.marketId))
          .where(eq(instruments.id, episode.instrument)).limit(1)
        if (!leg || leg.leg.settlementAssetCode !== episode.asset) return null
        if (!leg.market.externalId.startsWith('simulation:')) return { id: leg.leg.id, identity: 'catalog_verified' as const }
        const alias = /^simulation:([a-f0-9]{64}):(.+)$/.exec(leg.market.externalId)
        const [owner] = await tx.select({ demo: portfolios.demo }).from(portfolios).where(eq(portfolios.id, portfolioId)).limit(1)
        const capture = owner?.demo as { catalogRevision?: string; revision?: string } | null | undefined
        const revision = capture?.catalogRevision ?? capture?.revision
        const prefix = alias ? 'simulation:' + alias[1] + ':' : null
        if (!alias || !prefix || alias[1] !== revision || !leg.leg.externalId.startsWith(prefix)) return null
        const canonical = await tx.select({ id: instruments.id }).from(instruments).innerJoin(markets, eq(markets.id, instruments.marketId))
          .where(and(eq(markets.providerCode, leg.market.providerCode), eq(markets.externalId, alias[2]!), eq(instruments.externalId, leg.leg.externalId.slice(prefix.length)),
            eq(instruments.settlementAssetCode, episode.asset), sql`${instruments.outcomeType} is not distinct from ${leg.leg.outcomeType}`)).limit(2)
        return canonical.length === 1 ? { id: canonical[0]!.id, identity: 'sample_capture_catalog' as const } : null
      })() : null
      const instrumentId = resolved?.id ?? null
      const base = { context: scoped.analysis.selected.context, episode: parsed.data.episode ? episode.id : null, instrumentId, asset: episode.asset, window: { from, through },
        acquisition: 'none_stored_observations_only' as const, evidenceMode: 'retrospective_reference_history' as const }
      if (!resolved) return { ...base, identity: 'unverified' as const, observations: [], nextCursor: null, truncated: false }
      const q = sharedMarketObservations
      const historical = and(eq(q.instrumentId, resolved.id), eq(q.asset, episode.asset), or(
        inArray(q.method, ['historical_close', 'historical_sample']),
        and(eq(q.method, lastTradeMethodology.method), inArray(q.source, [...lastTradeMethodology.sources]))))
      const exactTime = (column: typeof q.effectiveAt | typeof q.retrievedAt) =>
        sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
      const rows = await tx.select({ effectiveAt: exactTime(q.effectiveAt), observedAt: q.observedAt, retrievedAt: exactTime(q.retrievedAt),
        availableAtCutoff: sql<boolean>`${q.retrievedAt} <= ${asOf}::timestamptz`, price: q.price, method: q.method, source: q.source, revision: q.revision })
        .from(q).where(and(historical, sql`${q.effectiveAt} >= ${from}::timestamptz`, lte(q.effectiveAt, new Date(through)),
          cursor ? sql`(${q.effectiveAt}, ${q.retrievedAt}, ${q.revision}) > (${cursor.effectiveAt}::timestamptz, ${cursor.retrievedAt}::timestamptz, ${cursor.revision})` : undefined))
        .orderBy(q.effectiveAt, q.retrievedAt, q.revision).limit(501)
      const page = rows.slice(0, 500), last = page.at(-1)
      const nextCursor = rows.length > 500 && last ? Buffer.from(JSON.stringify({ effectiveAt: last.effectiveAt, retrievedAt: last.retrievedAt, revision: last.revision })).toString('base64url') : null
      return { ...base, identity: resolved.identity, nextCursor, truncated: nextCursor !== null,
        observations: page.map((row) => ({ effectiveAt: row.effectiveAt, observedAt: row.observedAt?.toISOString() ?? null,
          retrievedAt: row.retrievedAt, revision: row.revision, availableAtCutoff: row.availableAtCutoff,
          price: row.price, method: row.method, source: row.source })) }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  app.get<{ Params: { portfolioId: string }; Querystring: unknown }>(prefix + '/analytics/performance', {
    schema: { ...auth, tags: ['analytics'], summary: 'Read selected-asset historical portfolio performance',
      params: portfolioParams, response: { 200: performanceResponse }, querystring: { type: 'object', required: ['asset', 'asOf', 'from'],
        properties: z.toJSONSchema(performanceQuery).properties ?? {} } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const query = performanceQuery.safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_analytics_scope' } })
    const asOf = new Date(query.data.asOf).toISOString()
    const from = new Date(query.data.from).toISOString()
    if (from >= asOf) return reply.code(422).send({ error: { code: 'invalid_analytics_range' } })
    const { compareFrom, compareThrough } = query.data
    const comparison = compareFrom && compareThrough ? {
      from: new Date(compareFrom).toISOString(), through: new Date(compareThrough).toISOString(),
    } : null
    if (Boolean(compareFrom) !== Boolean(compareThrough) || comparison
      && (comparison.from >= comparison.through || comparison.through > asOf || Date.parse(asOf) - Date.parse(comparison.from) > MAX_ANALYTICS_DAYS * 86_400_000)) {
      return reply.code(422).send({ error: { code: 'invalid_comparison_period' } })
    }
    const firstCutoff = comparison && comparison.from < from ? comparison.from : from
    return database.transaction(async (tx) => {
      const input = await loadEvidence(portfolioId, asOf, undefined, tx, undefined, query.data.accounts?.split(','), firstCutoff, query.data.evidenceMode === 'retrospective')
      if (input.tracking.truncated) return reply.code(422).send({ error: { code: 'analytics_replay_limit' } })
      if (input.truncated) return reply.code(422).send({ error: { code: 'provider_evidence_limit' } })
      const accounts = selectAccounts(input, query.data.accounts, query.data.venue)
      if (!accounts) return reply.code(422).send({ error: { code: 'invalid_analytics_accounts' } })
      const { context, evidence } = analyticalContext(input, accounts, asOf, query.data.asset, query.data.venue)
      if (query.data.evidenceMode === 'knowledge') {
        const relevant = input.rawEvidence.filter(({ observation }) => accounts.includes(observation.account)
          && (!query.data.venue || observation.venue === query.data.venue)
          && (observation.asset === query.data.asset || observation.feeAsset === query.data.asset))
        const knowledge = await financialKnowledge(tx, portfolioId, relevant, firstCutoff)
        if (knowledge.some(({ effective, known }) => effective <= asOf && known > (effective > firstCutoff ? effective : firstCutoff))) {
          return reply.code(422).send({ error: { code: 'financial_knowledge_time_unavailable',
            reason: 'current_evidence_or_revisions_unavailable_at_historical_cutoff' } })
        }
      }
      try {
        const data = analyzePerformance(evidence, accounts, query.data.asset, from, asOf, context.accountIdentities, [], undefined, { carryForward: true }, { scope: portfolioId })
        const prior = comparison ? analyzePerformance(evidence, accounts, query.data.asset, comparison.from, comparison.through, context.accountIdentities, [], undefined, { carryForward: true }, { scope: portfolioId }) : null
        const duration = (start: string, end: string) => Date.parse(end) - Date.parse(start)
        const comparable = Boolean(prior && comparison && duration(from, asOf) === duration(comparison.from, comparison.through)
          && prior.returns.twr.value !== null && data.returns.twr.value !== null)
        const periodComparison = prior && comparison ? { scope: 'selected_native_flow_adjusted_periods', asset: query.data.asset,
          current: { from, through: asOf, twr: data.returns.twr, netInvestmentGain: data.bridge.netInvestmentGain },
          comparison: { ...comparison, twr: prior.returns.twr, netInvestmentGain: prior.bridge.netInvestmentGain },
          comparable, twrDifference: comparable ? new AnalyticalDecimal(data.returns.twr.value!).minus(prior.returns.twr.value!).toFixed() : null,
          reason: comparable ? null : 'unequal_duration_or_return_unavailable' } : null
        const [preference] = query.data.currency ? await tx.select({ fiatSource: users.fiatReferenceSource, stablecoinSource: users.stablecoinReferenceSource })
          .from(users).where(eq(users.id, request.principalId!)).limit(1) : []
        const currency = query.data.currency
        const reporting = currency ? reportingPerformance(await loadFx(tx, from, asOf, { assets: [query.data.asset], currency, mode: query.data.evidenceMode,
          cutoffs: fxAnchors(data.cashFlowBoundaries.map((row) => row.timestamp)) }), data,
          query.data.asset, currency, query.data.evidenceMode, preference) : null
        const canonicalKeys = canonicalInstrumentKeys(evidence, asOf)
        const identified = [...new Set([...data.attribution.instruments, ...data.trackedAttribution.instruments]
          .filter((row) => canonicalKeys.has(instrumentKey(row, row.instrument)) && z.uuid().safeParse(row.instrument).success)
          .map((row) => row.instrument))]
        const metadata = identified.length ? await tx.select({ instrument: instruments.id, market: markets.id, event: markets.eventId, category: markets.category })
          .from(instruments).innerJoin(markets, eq(instruments.marketId, markets.id)).where(inArray(instruments.id, identified)) : []
        const identities = new Map(metadata.map((row) => [row.instrument, row]))
        const instrumentAttribution = data.attribution.instruments.map((row) => {
          const identity = canonicalKeys.has(instrumentKey(row, row.instrument)) ? identities.get(row.instrument) : undefined
          return { ...row, market: identity?.market ?? null, event: identity?.event ?? null }
        })
        type AttributionRow = typeof instrumentAttribution[number]
        function groupAttribution(keyOf: (row: AttributionRow) => string) {
          const groups = new Map<string, AttributionRow[]>()
          for (const row of instrumentAttribution) {
            const key = keyOf(row)
            const group = groups.get(key)
            if (group) group.push(row)
            else groups.set(key, [row])
          }
          return [...groups].map(([id, rows]) => {
            const total = (key: 'knownRealized' | 'knownUnrealizedChange') => {
              const known = rows.flatMap((row) => row[key] === null ? [] : [row[key]])
              return { subtotal: known.length ? known.reduce((value, amount) => value.plus(amount), new AnalyticalDecimal(0)).toFixed() : null,
                known: known.length, unavailable: rows.length - known.length }
            }
            const realized = total('knownRealized')
            const unrealized = total('knownUnrealizedChange')
            return { id, knownRealized: realized.subtotal, knownUnrealizedChange: unrealized.subtotal,
              realizedComponents: realized.known, unavailableRealizedComponents: realized.unavailable,
              unrealizedComponents: unrealized.known, unavailableUnrealizedComponents: unrealized.unavailable }
          })
        }
        const attribution = { ...data.attribution, instruments: instrumentAttribution,
          byEvent: groupAttribution((row) => row.event ?? row.identity).map((row) => ({ ...row, event: row.id })),
          byMarket: groupAttribution((row) => row.market ?? row.identity),
          byInstrument: groupAttribution((row) => row.market ? row.instrument : row.identity),
          byAccount: groupAttribution((row) => JSON.stringify([row.venue, row.account])),
          byVenue: groupAttribution((row) => row.venue),
        }
        const trackedRows = data.trackedAttribution.instruments.map((row) => {
          const identity = canonicalKeys.has(instrumentKey(row, row.instrument)) ? identities.get(row.instrument) : undefined
          return { ...row, event: identity?.event ?? null, market: identity?.market ?? null, category: identity?.category ?? null }
        })
        function groupTracked(keyOf: (row: typeof trackedRows[number]) => string | null) {
          const groups = new Map<string | null, typeof trackedRows>()
          for (const row of trackedRows) {
            const key = keyOf(row)
            const group = groups.get(key) ?? []
            group.push(row)
            groups.set(key, group)
          }
          return [...groups].map(([id, rows]) => ({ id, changes: Object.fromEntries(
            ['grossUnrealized', 'netUnrealized', 'grossRealized', 'netRealized'].map((metric) => {
              const known = rows.flatMap((row) => row.changes[metric] == null ? [] : [row.changes[metric]!])
              return [metric, { knownSubtotal: known.length ? known.reduce((total, value) => total.plus(value), new AnalyticalDecimal(0)).toFixed() : null,
                eligiblePositions: known.length, unavailablePositions: rows.length - known.length }]
            })) }))
        }
        const trackedAttribution = { ...data.trackedAttribution, instruments: trackedRows,
          byEvent: groupTracked((row) => row.event), byMarket: groupTracked((row) => row.market),
          byCategory: groupTracked((row) => row.category), byVenue: groupTracked((row) => row.venue),
          byAccount: groupTracked((row) => JSON.stringify([row.venue, row.account])) }
        const catalogRevision = digest(metadata.sort((left, right) => left.instrument.localeCompare(right.instrument)))
        const sampling = query.data.sampling ?? 'daily'
        if (sampling === 'daily') return { context, catalogRevision, from, sampling, ...data, ...(reporting ? { reporting } : {}), attribution, trackedAttribution, ...(periodComparison ? { periodComparison } : {}) }
        const history = data.history.filter((point, index, points) => {
          if (index === 0 || index === points.length - 1) return true
          const date = new Date(point.asOf)
          return sampling === 'weekly' ? date.getUTCDay() === 0 : new Date(date.getTime() + 1).getUTCDate() === 1
        })
        return { context, catalogRevision, from, sampling, ...data, ...(reporting ? { reporting } : {}), attribution, trackedAttribution, ...(periodComparison ? { periodComparison } : {}), history }
      }
      catch (error) {
        if (error instanceof Error && ['analytics_range_limit', 'analytics_replay_limit'].includes(error.message)) {
          return reply.code(422).send({ error: { code: error.message } })
        }
        throw error
      }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  // Use clocks for the currently selected evidence. Earlier record versions are not reconstructed.
  async function financialKnowledge(tx: AccountingRead, portfolioId: string, evidence: Evidence[], from: string) {
    const knowledge: Array<{ effective: string; known: string }> = []
    const sourceIds = [...new Set(evidence.flatMap((row) =>
      'sourceRecordId' in row ? [row.sourceRecordId] : row.linkedSourceRecordId ? [row.linkedSourceRecordId] : []))]
    const batchIds = [...new Set(evidence.flatMap((row) => 'batchId' in row ? [row.batchId] : []))]
    const sources = sourceIds.length ? await tx.select({ id: sourceRecords.id, retrievedAt: sourceRecords.retrievedAt, ingestedAt: sourceRecords.ingestedAt })
      .from(sourceRecords).where(inArray(sourceRecords.id, sourceIds)) : []
    const imports = batchIds.length ? await tx.select({ id: batches.id, confirmedAt: batches.confirmedAt }).from(batches)
      .where(and(eq(batches.portfolioId, portfolioId), inArray(batches.id, batchIds))) : []
    const clocks = new Map([...sources.map((row) => [row.id, new Date(Math.max(row.retrievedAt.getTime(), row.ingestedAt.getTime())).toISOString()] as const),
      ...imports.map((row) => [row.id, row.confirmedAt?.toISOString()] as const)])
    for (const item of evidence) {
      const known = clocks.get('sourceRecordId' in item ? item.sourceRecordId : item.batchId) ?? '~'
      const linked = item.linkedSourceRecordId ? clocks.get(item.linkedSourceRecordId) ?? '~' : known
      knowledge.push({ effective: item.observation.timestamp, known: linked > known ? linked : known })
    }
    const [lastEdit] = await tx.select({ createdAt: decisions.createdAt }).from(decisions)
      .where(eq(decisions.portfolioId, portfolioId)).orderBy(desc(decisions.createdAt)).limit(1)
    const [lastReplacement] = await tx.select({ supersededAt: batches.supersededAt }).from(batches)
      .where(and(eq(batches.portfolioId, portfolioId), isNotNull(batches.supersededAt))).orderBy(desc(batches.supersededAt)).limit(1)
    for (const known of [lastEdit?.createdAt, lastReplacement?.supersededAt]) {
      if (known) knowledge.push({ effective: from, known: known.toISOString() })
    }
    return knowledge
  }

  function hasUnrepresentedAccounts(input: Awaited<ReturnType<typeof loadEvidence>>, asOf: string) {
    const represented = new Set(input.evidence.filter(({ observation }) => observation.timestamp <= asOf
      && observation.type !== 'mark' && observation.type !== 'history_complete')
      .map(({ observation }) => JSON.stringify([observation.venue, observation.account])))
    return input.accounts.some((account) => ['public_wallet', 'authenticated_account'].includes(account.kind)
      && !represented.has(JSON.stringify([account.venue, account.account])))
  }

  async function loadExposureCatalog(tx: AccountingRead, asOf: string, asset: string, ids: string[], held: string[],
    recentSnapshotIds: string[], selected: string[] = []) {
    const relevant = ids.length ? await tx.select({ instrument: instruments.id, market: instruments.marketId }).from(instruments)
      .where(inArray(instruments.id, ids)) : []
    if (selected.some((id) => !relevant.some((row) => row.instrument === id))) throw new ScenarioError('catalog_instrument_not_found')
    const marketIds = [...new Set(relevant.map((item) => item.market))]
    // Reviewed facts are keyed by native markets; simulation copies (Demo, scenarios) resolve to them exactly.
    const simulations = await simulationNatives(tx, marketIds)
    const copiesOf = nativeToSimulation(simulations)
    const toNative = (market: string) => simulations.get(market)?.native ?? market
    const heldMarkets = new Set(marketIds)
    const toCopies = (market: string) => [...(copiesOf.get(market) ?? []), ...(!copiesOf.has(market) || heldMarkets.has(market) ? [market] : [])]
    const loadGraph = async (seedInstruments: Set<string>) => {
      const seedMarkets = [...new Set(relevant.filter((row) => seedInstruments.has(row.instrument)).map((row) => toNative(row.market)))]
      const graph = new Set((seedMarkets.length ? await tx.select({ market: reviewedBinaryRules.marketId })
        .from(reviewedBinaryRules).where(and(inArray(reviewedBinaryRules.marketId, seedMarkets),
          lte(reviewedBinaryRules.reviewedAt, new Date(asOf)), eq(reviewedBinaryRules.assetCode, asset))) : [])
        .map((rule) => rule.market))
      let graphLimit = graph.size > 256
      let edges: Array<{ left: string; right: string; kind: 'equivalent' | 'exclusive' | 'implies'; evidence: string; reviewedAt: Date }> = []
      let graphRounds = 0
      while (graph.size && !graphLimit) {
        if (++graphRounds > 256) { graphLimit = true; break }
        const nodes = [...graph]
        edges = await tx.select({ left: reviewedSettlementConstraints.leftMarketId, right: reviewedSettlementConstraints.rightMarketId,
          kind: reviewedSettlementConstraints.kind, evidence: reviewedSettlementConstraints.evidence, reviewedAt: reviewedSettlementConstraints.reviewedAt,
        }).from(reviewedSettlementConstraints).where(and(
          or(inArray(reviewedSettlementConstraints.leftMarketId, nodes), inArray(reviewedSettlementConstraints.rightMarketId, nodes)),
          lte(reviewedSettlementConstraints.reviewedAt, new Date(asOf)))).limit(1001)
        if (edges.length > 1000) { graphLimit = true; break }
        for (const edge of edges) { graph.add(edge.left); graph.add(edge.right) }
        graphLimit = graph.size > 256
        if (nodes.length === graph.size) break
      }
      return { graph: new Set([...graph].flatMap(toCopies)), graphLimit,
        edges: graphLimit ? [] : edges.flatMap((edge) => toCopies(edge.left).flatMap((left) => toCopies(edge.right).map((right) => ({ ...edge, left, right })))) }
    }
    const effective = await loadGraph(new Set([...held, ...selected]))
    const reported = await loadGraph(new Set(recentSnapshotIds))
    const includedMarkets = [...new Set([...marketIds,
      ...(effective.graphLimit ? [] : effective.graph), ...(reported.graphLimit ? [] : reported.graph)])]

    const metadata = includedMarkets.length ? await tx.select({
      instrument: instruments.id, market: markets.id, event: events.id, outcome: instruments.outcomeName,
      resolvesAt: events.resolvesAt, title: markets.title, lifecycle: markets.lifecycle, providerMarket: markets.externalId, provider: markets.providerCode, nativeInstrument: instruments.externalId,
      settlementAsset: instruments.settlementAssetCode, marketAsset: markets.settlementAssetCode,
    }).from(instruments).innerJoin(markets, eq(instruments.marketId, markets.id))
      .innerJoin(events, eq(markets.eventId, events.id)).where(inArray(markets.id, includedMarkets)) : []
    const nativeRules = includedMarkets.length ? await tx.select({
      market: reviewedBinaryRules.marketId, event: markets.eventId, yes: reviewedBinaryRules.yesInstrumentId,
      no: reviewedBinaryRules.noInstrumentId, asset: reviewedBinaryRules.assetCode, evidence: reviewedBinaryRules.evidence,
      reviewedAt: reviewedBinaryRules.reviewedAt,
    }).from(reviewedBinaryRules).innerJoin(markets, eq(reviewedBinaryRules.marketId, markets.id))
      .where(inArray(reviewedBinaryRules.marketId, [...new Set(includedMarkets.map(toNative))])) : []
    const included = new Set(includedMarkets)
    const rules = nativeRules.flatMap((rule) => [...(included.has(rule.market) ? [rule] : []),
      ...(copiesOf.get(rule.market) ?? []).flatMap((copy) => {
        const outcomes = simulations.get(copy)!.outcomes
        const yes = outcomes.get(rule.yes)
        const no = outcomes.get(rule.no)
        const event = metadata.find((row) => row.market === copy)?.event
        return included.has(copy) && yes && no && event ? [{ ...rule, market: copy, event, yes, no }] : []
      })])
    return { metadata, rules, effective, reported }
  }

  /** The consolidated reporting-currency performance used by the Performance report and its benchmark comparison. One
   *  computation serves both: results are kept per owner, portfolio, period, currency, evidence mode and the database
   *  snapshot of the reading transaction, so a different snapshot (any commit in between) is computed afresh. */
  const reportingMemo = new Map<string, Promise<ReturnType<typeof consolidatePerformance>>>()
  type ReportingScope = { venue?: string | undefined; accounts?: string | undefined; asset?: string | undefined }
  type ReportingPreference = { currency: string | null; fiatSource: string | null; stablecoinSource: string | null } | undefined
  async function evaluateReporting(tx: Parameters<Parameters<Database['transaction']>[0]>[0], portfolioId: string, from: string, asOf: string,
    currency: string, evidenceMode: z.infer<typeof fxEvidenceMode>, preference: ReportingPreference, scope?: ReportingScope) {
    const clock = await snapshotClock(tx, true)
    const key = clock ? JSON.stringify([portfolioId, from, asOf, currency, evidenceMode, preference, scope, clock]) : null
    const memo = key ? reportingMemo.get(key) : undefined
    if (memo) { reportingMemo.delete(key!); reportingMemo.set(key!, memo); return memo }
    const run = (async () => {
      const all = await loadEvidence(portfolioId, asOf, undefined, tx, undefined, scope?.accounts?.split(','), from, evidenceMode === 'retrospective')
      const accounts = selectAccounts(all, scope?.accounts, scope?.venue)
      if (scope && (!accounts || !accounts.length)) throw new Error('invalid_reporting_scope')
      const inScope = (row: { venue: string; account: string; asset?: string | null }) =>
        accounts!.includes(row.account) && (!scope?.venue || row.venue === scope.venue) && (!scope?.asset || row.asset === scope.asset)
      const input = scope ? { ...all, accounts: all.accounts.filter((row) => accounts!.includes(row.account) && (!scope.venue || row.venue === scope.venue)),
        evidence: all.evidence.filter(({ observation }) => inScope(observation)), rawEvidence: all.rawEvidence.filter(({ observation }) => inScope(observation)),
        positions: all.positions.filter(inScope), balances: all.balances.filter(inScope) } : all
      if (input.truncated || input.tracking.truncated) throw new Error('analytics_replay_limit')
      const assetScope = (row: { venue: string; account: string; asset: string | null }) => JSON.stringify([row.venue, row.account, row.asset])
      const reconstructed = new Set(input.evidence.filter(({ observation }) =>
        ['opening_cash', 'opening_inventory', 'opening_position'].includes(observation.type)).map(({ observation }) => assetScope(observation)))
      const assets = [...new Set(input.evidence.map(({ observation }) => observation.asset))].sort()
      const supported = ['USD', 'USDC', 'PUSD', 'JUPUSD']
      const observedOnly = [...input.positions, ...input.balances].some((row) => !reconstructed.has(assetScope(row)))
      const unsupported = observedOnly || hasUnrepresentedAccounts(input, asOf) || assets.some((asset) => !supported.includes(asset))
      const knowledge = evidenceMode === 'knowledge'
        ? await financialKnowledge(tx, portfolioId, input.rawEvidence, from) : []
      const financialKnown = (point: string) => !knowledge.some((row) => row.effective <= point && row.known > point)
      const financialPeriodKnown = (point: string) => !knowledge.some(({ effective, known }) =>
        effective <= point && known > (effective > from ? effective : from))
      return consolidatePerformance(input.evidence, await loadFx(tx, from, asOf, { assets, currency, mode: evidenceMode,
        cutoffs: fxAnchors(input.evidence.map(({ observation }) => observation)
          .filter((row) => ['deposit', 'withdrawal'].includes(row.type) && row.timestamp > from && row.timestamp <= asOf)
          .map((row) => row.timestamp)) }),
        assets.filter((asset) => supported.includes(asset)), currency, from, asOf, evidenceMode, unsupported, financialKnown, preference, financialPeriodKnown, undefined, { scope: portfolioId })
    })()
    if (key) {
      reportingMemo.set(key, run)
      run.catch(() => reportingMemo.delete(key))
      while (reportingMemo.size > 8) reportingMemo.delete(reportingMemo.keys().next().value!)
    }
    return run
  }

  app.get<{ Params: { portfolioId: string } }>(prefix + '/analytics/reporting-performance',
    { schema: { ...auth, params: portfolioParams } }, async (request, reply) => {
      const { portfolioId } = request.params
      if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
      const query = z.object({ from: z.iso.datetime({ offset: true }), asOf: z.iso.datetime({ offset: true }),
        compareFrom: z.iso.datetime({ offset: true }).optional(), compareThrough: z.iso.datetime({ offset: true }).optional(),
        currency: reportingCurrency.optional(), venue: analyticsQuery.shape.venue, accounts: analyticsQuery.shape.accounts, asset: analyticsQuery.shape.asset.optional(), evidenceMode: fxEvidenceMode.default('retrospective') }).strict().safeParse(request.query)
      if (!query.success) return reply.code(422).send({ error: { code: 'invalid_reporting_scope' } })
      const from = new Date(query.data.from).toISOString()
      const asOf = new Date(query.data.asOf).toISOString()
      if (from >= asOf || Date.parse(asOf) - Date.parse(from) >= MAX_ANALYTICS_DAYS * 86_400_000) {
        return reply.code(422).send({ error: { code: 'invalid_analytics_range' } })
      }
      const comparison = query.data.compareFrom && query.data.compareThrough ? {
        from: new Date(query.data.compareFrom).toISOString(), through: new Date(query.data.compareThrough).toISOString(),
      } : null
      if (Boolean(query.data.compareFrom) !== Boolean(query.data.compareThrough) || comparison &&
        (comparison.from >= comparison.through || comparison.through > asOf ||
          Date.parse(asOf) - Date.parse(comparison.from) >= MAX_ANALYTICS_DAYS * 86_400_000)) {
        return reply.code(422).send({ error: { code: 'invalid_comparison_period' } })
      }
      return database.transaction(async (tx) => {
        const [preference] = await tx.select({ currency: users.reportingCurrency, fiatSource: users.fiatReferenceSource, stablecoinSource: users.stablecoinReferenceSource }).from(users)
          .where(eq(users.id, request.principalId!)).limit(1)
        const currency = query.data.currency ?? preference?.currency ?? 'USD'
        const evaluate = (from: string, asOf: string) => evaluateReporting(tx, portfolioId, from, asOf, currency, query.data.evidenceMode, preference,
          query.data.venue || query.data.accounts || query.data.asset ? { venue: query.data.venue, accounts: query.data.accounts, asset: query.data.asset } : undefined)
        try {
          const current = await evaluate(from, asOf)
          if (!comparison) return current
          const previous = await evaluate(comparison.from, comparison.through)
          const comparable = current.twr !== null && previous.twr !== null
            && Date.parse(asOf) - Date.parse(from) === Date.parse(comparison.through) - Date.parse(comparison.from)
          return { ...current, periodComparison: { scope: 'consolidated_reporting_currency_flow_adjusted_periods', currency,
            current: { from, through: asOf, twr: current.twr, unavailableReason: current.twrUnavailableReason },
            comparison: { ...comparison, twr: previous.twr, unavailableReason: previous.twrUnavailableReason },
            comparable, twrDifference: comparable ? new AnalyticalDecimal(current.twr!).minus(previous.twr!).toFixed() : null,
            reason: comparable ? null : 'unequal_duration_or_return_unavailable' } }
        } catch (error) {
          if (error instanceof Error && ['analytics_replay_limit', 'invalid_reporting_scope'].includes(error.message)) {
            return reply.code(422).send({ error: { code: error.message } })
          }
          throw error
        }
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
    })

  const benchmarkReportingCurrency = benchmarkCurrency.or(z.literal('USDC'))
  // Benchmark comparison: the same consolidated performance as the report, against CoinGecko price returns on the
  // report's own observation schedule (see benchmarks/compare.ts). Not in the read cache: the provider series of a
  // window still in progress can change without a database commit.
  app.get<{ Params: { portfolioId: string } }>(prefix + '/analytics/benchmark-comparison',
    { schema: { ...auth, params: portfolioParams }, config: { rateLimit: { max: 30, timeWindow: '1 minute', hook: 'preHandler' } } }, async (request, reply) => {
      if (!benchmarks) return reply.code(404).send({ error: { code: 'benchmarks_disabled' } })
      const { portfolioId } = request.params
      if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
      const query = z.object({ from: z.iso.datetime({ offset: true }), asOf: z.iso.datetime({ offset: true }),
        currency: benchmarkReportingCurrency.optional(), ids: z.string().max(4 * 101),
        // A platform (or account) scope compares that scope's own time-weighted return with the benchmarks.
        venue: analyticsQuery.shape.venue, accounts: analyticsQuery.shape.accounts }).strict().safeParse(request.query)
      const ids = query.success ? query.data.ids.split(',') : []
      if (!query.success || !ids.length || ids.length > BENCHMARK_LIMIT || new Set(ids).size !== ids.length || ids.some((id) => !benchmarkId.safeParse(id).success)) {
        return reply.code(422).send({ error: { code: 'invalid_benchmark_request' } })
      }
      const from = new Date(query.data.from).toISOString()
      const asOf = new Date(query.data.asOf).toISOString()
      if (from >= asOf || Date.parse(asOf) - Date.parse(from) >= 366 * 86_400_000 || Date.parse(asOf) > Date.now()) {
        return reply.code(422).send({ error: { code: 'invalid_analytics_range' } })
      }
      let portfolio: Awaited<ReturnType<typeof evaluateReporting>>
      let currency: z.infer<typeof benchmarkReportingCurrency>
      let convertBenchmark: ((price: number, at: string) => string | null) | undefined
      try {
        ({ portfolio, currency, convertBenchmark } = await database.transaction(async (tx) => {
          const [preference] = await tx.select({ currency: users.reportingCurrency, fiatSource: users.fiatReferenceSource, stablecoinSource: users.stablecoinReferenceSource }).from(users)
            .where(eq(users.id, request.principalId!)).limit(1)
          const chosen = benchmarkReportingCurrency.safeParse(query.data.currency ?? preference?.currency ?? 'USD').data ?? 'USD'
          const scope = query.data!.venue || query.data!.accounts ? { venue: query.data!.venue, accounts: query.data!.accounts } : undefined
          const portfolio = await evaluateReporting(tx, portfolioId, from, asOf, chosen, 'retrospective', preference, scope)
          if (chosen !== 'USDC') return { portfolio, currency: chosen, convertBenchmark: undefined }
          const times = portfolio.history.map((point) => point.asOf)
          const fx = await loadFx(tx, from, asOf, { currency: 'USDC', assets: ['USD'], mode: 'retrospective', cutoffs: fxAnchors(times) })
          const rates = new Map(times.map((at) => [at, selectRate(fx, 'USD', 'USDC', at, { ...preference, mode: 'retrospective' }).rate]))
          return { portfolio, currency: chosen,
            convertBenchmark: (price: number, at: string) => convertAmount(String(price), rates.get(at) ?? null) }
        }, { isolationLevel: 'repeatable read', accessMode: 'read only' }))
      } catch (error) {
        if (error instanceof Error && ['analytics_replay_limit', 'invalid_reporting_scope'].includes(error.message)) return reply.code(422).send({ error: { code: error.message } })
        throw error
      }
      // Each asset is read on its own: one asset's provider failure doesn't discard the others.
      const settled = await Promise.all(ids.map(async (id) => {
        try {
          const asset = await benchmarks.asset(id)
          if (!asset) return { id, asset: null, prices: null, error: null }
          return { id, asset, prices: await benchmarks.history(id, currency === 'USDC' ? 'USD' : currency, Date.parse(from), Date.parse(asOf)), error: null }
        } catch (error) {
          if (error instanceof BenchmarkUpstreamError) return { id, asset: null, prices: null, error }
          throw error
        }
      }))
      const failed = settled.filter((x) => x.error)
      if (failed.length === ids.length) {
        // Nothing to show: the whole request is retryable (or not) as its first failure says.
        const error = failed[0]!.error!
        if (error.retryAfterSeconds) reply.header('retry-after', String(Math.ceil(error.retryAfterSeconds)))
        return reply.code(error.retryable ? 503 : 502).send({ error: { code: error.code } })
      }
      const listed = settled.filter((x) => x.prices)
      const comparison = compareBenchmarks(portfolio.history.map((p) => ({ asOf: p.asOf, eligible: p.eligible, index: p.index })),
        listed.map((x) => ({ id: x.id, prices: x.prices! })), OBSERVATION_TOLERANCE_MS, convertBenchmark)
      const retryAfter = Math.max(0, ...failed.map((x) => x.error!.retryAfterSeconds ?? 0))
      return {
        currency, from, asOf,
        provider: { name: 'CoinGecko', attribution: 'Data provided by CoinGecko', series: 'market_chart_range_hourly', observation: 'latest_at_or_before_point',
          toleranceMs: OBSERVATION_TOLERANCE_MS, measure: 'price_return', quoteTranslation: convertBenchmark ? 'usd_to_usdc_at_each_valuation' : null },
        portfolioMethodology: portfolio.methodology, portfolioTwr: portfolio.twr, portfolioMaximumDrawdown: portfolio.maximumDrawdown,
        assets: settled.map((x) => (x.asset ? { ...x.asset, listed: true }
          : x.error ? { id: x.id, listed: null, error: x.error.code, retryable: x.error.retryable } : { id: x.id, listed: false })),
        ...(failed.length ? { retryAfterSeconds: retryAfter || null } : {}),
        comparison,
      }
    })

  async function loadExposureInputs(tx: AccountingRead, portfolioId: string, asOf: string, asset: string,
    scope: Pick<z.infer<typeof analyticsQuery>, 'accounts' | 'venue'>, selected: string[] = [],
    current?: { input: Awaited<ReturnType<typeof loadEvidence>>; state: ReturnType<typeof replayAccounting> }) {
    const input = current?.input ?? await loadEvidence(portfolioId, asOf, undefined, tx, undefined, scope.accounts?.split(','))
    if (input.tracking.truncated) throw new ScenarioError('analytics_replay_limit')
    if (input.truncated) throw new ScenarioError('provider_evidence_limit')
    const accounts = selectAccounts(input, scope.accounts, scope.venue)
    if (!accounts) throw new ScenarioError('invalid_analytics_accounts')
    const { context, evidence } = analyticalContext(input, accounts, asOf, asset, scope.venue)
    const state = current?.state ?? replayAccounting(evidence, asOf)
    const snapshots = input.positions.filter((row) => accounts.includes(row.account) && row.asset === asset && (!scope.venue || row.venue === scope.venue))
      .map((row) => {
        const quote = input.tracking.reportedMarks.get(JSON.stringify([row.instrument, row.asset]))
        return quote && (!row.markAt || quote.effectiveAt > row.markAt)
          ? { ...row, mark: new Decimal(quote.price).toFixed(), markAt: quote.effectiveAt,
            marketReference: { source: quote.source, method: quote.method, revision: quote.revision,
              retrievedAt: quote.retrievedAt.toISOString(), observedAt: quote.observedAt?.toISOString() ?? null } } : row
      })
    const holdings = state.holdings.filter((row) => row.asset === asset && new AnalyticalDecimal(row.quantity).gt(0))
    const canonicalKeys = canonicalInstrumentKeys(evidence, asOf)
    const canonicalHoldings = holdings.filter((row) => canonicalKeys.has(instrumentKey(row, row.instrument)))
    const ids = [...new Set([...canonicalHoldings, ...snapshots]
      .map((row) => row.instrument).concat(selected).filter((id) => z.uuid().safeParse(id).success))]
    if (ids.length > 2000) throw new ScenarioError('analytics_instrument_limit')
    const held = canonicalHoldings.filter((row) => row.quantityStatus !== 'partial').map((row) => row.instrument)
    const recentSnapshotIds = snapshots.filter((row) => new AnalyticalDecimal(row.quantity).gt(0)
      && Date.parse(asOf) - row.observedAt.getTime() <= 86_400_000).map((row) => row.instrument)
    const catalog = await loadExposureCatalog(tx, asOf, asset, ids, held, recentSnapshotIds, selected)
    const { rules, effective, reported } = catalog
    const marketIds = [...new Set(catalog.metadata.map((row) => row.market))]
    const liveRows = marketIds.length ? await tx.select().from(marketTracking).where(inArray(marketTracking.marketId, marketIds)) : []
    const journal = await lifecycleAt(tx, marketIds, asOf)
    const activeLifecycle = new Map(liveRows.flatMap((row) => {
      const history = journal.get(row.marketId)?.filter((item) => !item.conflict) ?? []
      const lifecycle = history.at(-1)?.lifecycle ?? (row.lifecycleAt && row.lifecycleAt.toISOString() <= asOf ? row.lifecycle : null)
      return lifecycle ? [[row.marketId, lifecycle] as const] : []
    }))
    const verified = new Set(liveRows.filter((row) => journal.get(row.marketId)?.some((item) => item.resolution && !item.conflict)
      || row.resolution && row.metadataAt && row.metadataAt.toISOString() <= asOf && !journal.has(row.marketId)).map((row) => row.marketId))
    const marketByInstrument = new Map(catalog.metadata.map((row) => [row.instrument, row.market]))
    const observed = snapshots.map((row) => verified.has(marketByInstrument.get(row.instrument) ?? '')
      ? { ...row, mark: null, markAt: null, marketReference: null } : row)
    const metadata = catalog.metadata.map((row) => {
      const view = input.demoCapture ? demoMarketAt(input.demoCapture, row.provider, row.providerMarket, asOf) : null
      return view ? { ...row, lifecycle: view.lifecycle, title: view.asOf?.title ?? row.title, category: view.asOf?.category ?? null,
        resolvesAt: view.asOf?.resolvesAt ? new Date(view.asOf.resolvesAt) : null }
        : { ...row, lifecycle: activeLifecycle.get(row.market) ?? row.lifecycle }
    })
    const edgeOrder = (left: { left: string; right: string }, right: { left: string; right: string }) =>
      left.left.localeCompare(right.left) || left.right.localeCompare(right.right)
    const response = { context, metadataBasis: 'current_catalog',
      snapshotRevision: digest(snapshots.map((row) => ({ ...row, observedAt: row.observedAt.toISOString(),
        markAt: row.markAt?.toISOString() ?? null })).sort((left, right) => left.venue.localeCompare(right.venue) || left.account.localeCompare(right.account)
          || left.instrument.localeCompare(right.instrument) || left.sourceRecordId.localeCompare(right.sourceRecordId))),
      catalogRevision: digest(metadata.map((row) => ({ ...row, resolvesAt: row.resolvesAt?.toISOString() ?? null }))
        .sort((left, right) => left.instrument.localeCompare(right.instrument))),
      reportedExposure: analyzeReportedExposure(observed, input.coverage, asOf, asset, metadata, rules, reported.edges, reported.graphLimit, input.balances.filter((row) => accounts.includes(row.account) && (!scope.venue || row.venue === scope.venue))),
      settlementEvidenceRevision: digest([
        rules.map((rule) => ({ ...rule, reviewedAt: rule.reviewedAt.toISOString() })).sort((left, right) => left.market.localeCompare(right.market)),
        { effectiveLimit: effective.graphLimit, reportedLimit: reported.graphLimit,
          effective: effective.edges.sort(edgeOrder).map((edge) => ({ ...edge, reviewedAt: edge.reviewedAt.toISOString() })),
          reported: reported.edges.sort(edgeOrder).map((edge) => ({ ...edge, reviewedAt: edge.reviewedAt.toISOString() })) },
      ]),
      ...analyzeExposure(state, asset, accounts, metadata, rules, effective.edges, effective.graph, effective.graphLimit, context.accountIdentities, canonicalKeys) }
    return { response, state, canonicalKeys, metadata, effective, rules, evidence, balances: input.balances, coverage: input.coverage, providerAccounts: input.accounts }
  }

  registerScenarioRoutes(app, database, owned, async (tx, portfolioId, source, publicInstruments): Promise<ScenarioBaseline> => {
    const { mode, asset, local } = source
    const asOf = new Date(source.asOf).toISOString()
    const [demoPortfolio] = await tx.select({ demo: portfolios.demo }).from(portfolios).where(eq(portfolios.id, portfolioId))
    const capture = demoPortfolio?.demo
    const namespace = capture ? 'simulation:' + (capture.catalogRevision ?? capture.revision) + ':' : null
    const tokens = publicInstruments.flatMap((row) => namespace ? [row.nativeInstrument!, namespace + row.nativeInstrument] : [row.nativeInstrument!])
    const publicMatches = tokens.length ? await tx.select({ id: instruments.id, token: instruments.externalId,
      market: markets.externalId, provider: markets.providerCode }).from(instruments).innerJoin(markets, eq(instruments.marketId, markets.id))
      .where(and(inArray(markets.providerCode, ['polymarket', 'kalshi']), inArray(instruments.externalId, tokens))) : []
    const aliases: Record<string, string> = {}
    const normalizedPublic = publicInstruments.map((row) => {
      const matches = (prefix: string) => publicMatches.find((entry) => entry.provider === row.provider
        && entry.market === prefix + row.nativeMarket && entry.token === prefix + row.nativeInstrument)
      const exact = (namespace ? matches(namespace) : undefined) ?? matches('')
      if (exact) aliases[row.id] = exact.id
      return { ...row, id: exact?.id ?? row.id }
    })
    const catalog = [...new Set([...source.catalog, ...Object.values(aliases)])]
    const venueFor = (provider: string) => ['polymarket', 'kalshi', 'jupiter', 'dflow', 'manifold', 'hyperliquid'].includes(provider) ? provider : undefined
    const metadataFor = (entry: Awaited<ReturnType<typeof loadExposureCatalog>>['metadata'][number]) => {
      const venue = venueFor(entry.provider)
      const view = capture ? demoMarketAt(capture, entry.provider, entry.providerMarket, asOf) : null
      const simulated = view?.identity
      const updated = view?.asOf
      const lifecycle = view?.lifecycle ?? entry.lifecycle
      return { ...(updated?.feeSchedule ? { feeSchedule: updated.feeSchedule } : {}), market: entry.market, event: entry.event, outcome: entry.outcome, lifecycle,
        provider: entry.provider, nativeMarket: simulated?.nativeMarket ?? entry.providerMarket,
        nativeInstrument: simulated && namespace ? entry.nativeInstrument.slice(namespace.length) : entry.nativeInstrument,
        providerMarket: entry.providerMarket,
        settlementAsset: entry.settlementAsset ?? entry.marketAsset, resolvesAt: updated?.resolvesAt ?? entry.resolvesAt?.toISOString() ?? null,
        ...(venue ? { venue } : {}) }
    }
    const actual = mode === 'actual' ? await loadExposureInputs(tx, portfolioId, asOf, asset,
      { accounts: source.accounts.join(','), ...(source.venue === undefined ? {} : { venue: source.venue }) }, catalog) : null
    const model = actual ?? await loadExposureCatalog(tx, asOf, asset, catalog, [], [], catalog)
    const listings = new Map(model.metadata.map((row) => [row.instrument, row]))
    if (model.metadata.some((row) => row.providerMarket.startsWith('simulation:'))) {
      if (model.metadata.some((row) => row.providerMarket.startsWith('simulation:')
        && !row.providerMarket.startsWith('simulation:' + (capture?.catalogRevision ?? capture?.revision) + ':'))) throw new ScenarioError('demo_instrument_scope_mismatch')
    }
    const lifecycle = await lifecycleAt(tx, [...new Set(model.metadata.map((row) => row.market))], asOf)
    const quotes = catalog.length ? await tx.selectDistinctOn([sharedMarketObservations.instrumentId], {
      instrument: sharedMarketObservations.instrumentId, price: sharedMarketObservations.price, effectiveAt: sharedMarketObservations.effectiveAt,
      retrievedAt: sharedMarketObservations.retrievedAt, source: sharedMarketObservations.source,
    }).from(sharedMarketObservations).where(and(inArray(sharedMarketObservations.instrumentId, catalog),
      eq(sharedMarketObservations.asset, asset), lte(sharedMarketObservations.retrievedAt, new Date(asOf)),
      lte(sharedMarketObservations.effectiveAt, new Date(asOf)), sql`${sharedMarketObservations.source} <> 'hyperliquid_historical_reference' and ${sharedMarketObservations.method} <> 'historical_execution'`))
      .orderBy(sharedMarketObservations.instrumentId, desc(sharedMarketObservations.effectiveAt), desc(sharedMarketObservations.retrievedAt)) : []
    const baselineInstruments = new Map(normalizedPublic.map((row) => [row.id, row]))
    for (const id of catalog) {
      const entry = listings.get(id)
      if (!entry) throw new ScenarioError('catalog_instrument_unavailable')
      if ((entry.settlementAsset ?? entry.marketAsset) && (entry.settlementAsset ?? entry.marketAsset) !== asset) throw new ScenarioError('catalog_instrument_asset_mismatch')
      const evidence = lifecycle.get(entry.market)?.filter((row) => !row.conflict).at(-1)
      const observedLifecycle = ['jupiter', 'dflow', 'manifold', 'hyperliquid'].includes(entry.provider) && evidence?.tradingClosesAt
        && evidence.tradingClosesAt.getTime() <= Date.parse(asOf) ? 'closed' : evidence?.lifecycle
      const meta = { ...metadataFor(entry), ...(observedLifecycle ? { lifecycle: observedLifecycle } : {}) }
      const quote = quotes.find((item) => item.instrument === id)
      const usable = quote && meta.lifecycle === 'open' && (isLiveReferenceSource(quote.source) ? !liveReferenceExpired(quote, asOf)
        : Date.parse(asOf) - quote.effectiveAt.getTime() <= 86_400_000)
      baselineInstruments.set(id, { id, mark: usable ? new Decimal(quote.price).toFixed() : null,
        ...(usable ? { markAt: quote.retrievedAt.toISOString(), markSource: 'public_retrieval_at_cutoff' as const } : {}),
        ...baselineInstruments.get(id), ...meta })
    }
    for (const row of local) baselineInstruments.set(row.id, { id: row.id, mark: row.mark, markSource: 'declared_local' })
    const bucketKey = (row: { venue: string; account: string }) => JSON.stringify([row.venue, row.account])
    const cashRows = actual?.state.cash.filter((row) => row.asset === asset) ?? []
    const positions = actual?.state.holdings.filter((row) => row.asset === asset) ?? []
    const useObserved = mode === 'actual' && source.useReportedKalshiSnapshot === true
    if (useObserved && asset !== 'USD') throw new ScenarioError('reported_kalshi_baseline_asset_mismatch')
    const connectedKalshi = new Set(actual?.providerAccounts.filter((row) => row.venue === 'kalshi' && row.kind === 'authenticated_account')
      .map((row) => row.account))
    const observedBalances = useObserved ? actual!.response.reportedExposure.cash.filter((row) =>
      row.venue === 'kalshi' && connectedKalshi.has(row.account) && row.availability === 'eligible') : []
    const buckets: FundingBucket[] = mode === 'scratch' ? source.buckets.map((row) => ({ ...row, pending: '0' }))
      : actual!.response.context.accountIdentities.map((scope) => {
        const cash = cashRows.find((row) => row.venue === scope.venue && row.account === scope.account)
        const scoped = positions.filter((row) => row.venue === scope.venue && row.account === scope.account)
        const pendingKnown = cash?.openingInventoryAt != null && scoped.every((row) => row.settlementAvailability === 'selected_entitlements_only')
        const pending = pendingKnown ? scoped.reduce((value, row) => value.plus(row.pending), new AnalyticalDecimal(0)).toFixed() : null
        const providers = [...new Set(scoped.flatMap((row) => {
          const provider = actual!.canonicalKeys.has(instrumentKey(row, row.instrument)) ? listings.get(row.instrument)?.provider : undefined
          return provider && venueFor(provider) ? [provider] : []
        }))]
        const tradingVenue = venueFor(scope.venue) ?? (providers.length === 1 ? providers[0] : undefined)
        const inventoryComplete = pendingKnown && !actual!.state.discrepancies.some(({ scope: issue, reason }) =>
          issue.venue === scope.venue && issue.account === scope.account && (issue.asset === asset || issue.asset === 'UNKNOWN')
          && reason !== 'same_time_marks_conflict' && (issue.instrument !== null || issue.type === 'opening_inventory' || issue.type === 'unresolved_activity'))
        const observed = cash?.balance == null ? observedBalances.find((row) => row.account === scope.account && row.venue === scope.venue) : undefined
        return { id: bucketKey(scope), inventoryComplete, ...(tradingVenue ? { tradingVenue } : {}), venue: scope.venue, account: scope.account,
          cash: cash?.balance ?? (observed ? new AnalyticalDecimal(observed.balance).toFixed() : null), pending,
          ...(observed ? { cashObservation: { sourceRecordId: observed.sourceRecordId, asOf: observed.observedAt } } : {}),
          coverage: cash?.historyCoverage ?? 'unverified', inventoryAt: cash?.openingInventoryAt ?? null,
          pendingEntitlements: scoped.flatMap((row) => row.entitlements.map((entitlement) =>
            ({ instrument: row.instrument, ...entitlement }))) }
      })
    const holdings: ScenarioHolding[] = positions.filter((row) => new AnalyticalDecimal(row.quantity).gt(0)).map((row) => {
      const isCanonical = actual!.canonicalKeys.has(instrumentKey(row, row.instrument))
      const identity = isCanonical ? listings.get(row.instrument) : undefined
      const id = identity ? row.instrument : 'holding:' + digest([row.venue, row.account, row.instrument])
      const candidateMark = row.markStatus === 'estimated' ? row.mark : null
      baselineInstruments.set(id, { id, mark: null, ...baselineInstruments.get(id), ...(identity ? metadataFor(identity) : {}) })
      return { bucket: bucketKey(row), instrument: id, quantity: row.quantity,
        quantityKnown: row.quantityStatus !== 'partial', basis: row.trackedPerformance.feeInclusiveBasis,
        originalInstrument: row.instrument, mark: candidateMark, markAt: row.markAt, trackedPerformance: row.trackedPerformance }
    })
    if (useObserved) {
      for (const row of actual!.response.reportedExposure.rows) {
        if (row.venue !== 'kalshi' || !connectedKalshi.has(row.account) || !row.eligibleQuantity || !new AnalyticalDecimal(row.quantity).gt(0)) continue
        const bucket = buckets.find((entry) => entry.id === bucketKey(row))
        const identity = listings.get(row.instrument)
        if (!bucket || bucket.inventoryComplete || !identity) continue
        const prior = holdings.findIndex((entry) => entry.bucket === bucket.id && entry.originalInstrument === row.instrument)
        if (prior >= 0 && holdings[prior]?.quantityKnown === false) continue
        baselineInstruments.set(row.instrument, { id: row.instrument, mark: null, ...baselineInstruments.get(row.instrument), ...metadataFor(identity) })
        const holding = { bucket: bucket.id, instrument: row.instrument, originalInstrument: row.instrument,
          quantity: new AnalyticalDecimal(row.quantity).toFixed(), quantityKnown: true, basis: null, mark: row.referenceMark,
          markAt: row.referenceMark === null ? null : row.markAt?.toISOString() ?? null,
          quantityObservation: { sourceRecordId: row.sourceRecordId, asOf: row.observedAt.toISOString() } }
        if (prior < 0) holdings.push(holding)
        else holdings[prior] = holding
      }
      if (!buckets.some((bucket) => bucket.cashObservation) && !holdings.some((row) => row.quantityObservation)) {
        throw new ScenarioError('reported_kalshi_baseline_unavailable')
      }
    }
    for (const [id, instrument] of baselineInstruments) {
      if (!listings.has(id) || instrument.mark !== null || !actual || listings.get(id)?.provider === 'hyperliquid') continue
      const observations = new Map(holdings.filter((row) => row.instrument === id && row.quantityKnown && row.mark !== null && row.markAt !== null)
        .map((row) => [row.bucket, { scope: row.bucket, price: row.mark!, asOf: row.markAt! }]))
      const markedScopes = new Map<string, { scope: string; asOf: string; prices: Set<string> }>()
      for (const item of actual.evidence) {
        const row = item.observation
        if (item.unresolvedReason || row.type !== 'mark' || row.instrument !== id || row.asset !== asset || row.price === null
          || row.timestamp > asOf || Date.parse(asOf) - Date.parse(row.timestamp) > 86_400_000
          || (!('providerAccountId' in item) && row.canonicalInstrumentId !== id && !actual.canonicalKeys.has(instrumentKey(row, id)))) continue
        const scope = bucketKey(row)
        const prior = markedScopes.get(scope)
        if (!prior || prior.asOf < row.timestamp) markedScopes.set(scope, { scope, asOf: row.timestamp, prices: new Set([row.price]) })
        else if (prior.asOf === row.timestamp) prior.prices.add(row.price)
      }
      for (const row of markedScopes.values()) {
        if (observations.has(row.scope)) continue
        if (row.prices.size === 1) observations.set(row.scope, { ...row, price: row.prices.values().next().value! })
      }
      const reference = scopedReference([...observations.values()])
      if (reference) baselineInstruments.set(id, { ...instrument, ...reference })
    }
    if (actual) {
      const scoped = actual.providerAccounts.filter((row) => row.venue === 'kalshi' && row.kind === 'authenticated_account'
        && actual.response.context.accountIdentities.some((entry) => entry.account === row.account && entry.venue === row.venue))
      const environments = new Set(scoped.map((row) => row.externalId.startsWith('kalshi:demo:')))
      const selectedKalshi = [...baselineInstruments.values()].filter((row) => row.provider === 'kalshi')
      if (environments.size > 1 || selectedKalshi.some((row) => row.nativeMarket?.startsWith('demo:') && !environments.has(true))
        || (environments.has(true) && selectedKalshi.some((row) => !row.nativeMarket?.startsWith('demo:')))) {
        throw new ScenarioError('kalshi_scenario_environment_mismatch')
      }
    }
    if (!buckets.length || buckets.length > 100 || holdings.length > 250) throw new ScenarioError('baseline_scope_limit')
    // A reviewed rule in another settlement asset still carries outcome logic (an NBA champion is one team whichever
    // venue lists it). No bucket of this scenario can hold it, so it joins the joint enumeration with no payout here.
    const rules = model.rules.filter((rule) => model.effective.graph.has(rule.market) && rule.reviewedAt.toISOString() <= asOf
      && [rule.yes, rule.no].every((id) => listings.get(id)?.market === rule.market)
      && ['open', 'closed'].includes(listings.get(rule.yes)?.lifecycle ?? '')
      && model.metadata.filter((entry) => entry.market === rule.market).length === 2)
      .map((rule) => ({ id: rule.market, yes: rule.yes, no: rule.no, asset, evidence: rule.evidence, reviewedAt: rule.reviewedAt.toISOString() }))
    const constraints = model.effective.edges.map((edge) => ({ ...edge, reviewedAt: edge.reviewedAt.toISOString() }))
    return { methodology, mode, asset, asOf, buckets: buckets.sort((a, b) => a.id.localeCompare(b.id)),
      holdings: holdings.sort((a, b) => a.bucket.localeCompare(b.bucket) || a.instrument.localeCompare(b.instrument)),
      instruments: [...baselineInstruments.values()].sort((a, b) => a.id.localeCompare(b.id)),
      rules: rules.sort((a, b) => a.id.localeCompare(b.id)),
      constraints: constraints.sort((a, b) => a.left.localeCompare(b.left) || a.right.localeCompare(b.right)),
      publicInstruments, instrumentAliases: aliases,
      reservedRules: model.rules.filter((rule) => rule.reviewedAt.toISOString() <= asOf)
        .map((rule) => ({ id: rule.market, yes: rule.yes, no: rule.no })).sort((a, b) => a.id.localeCompare(b.id)),
      settlementGraphLimited: model.effective.graphLimit,
      missingRules: [...model.effective.graph].filter((id) => !rules.some((rule) => rule.id === id)).sort(),
      revisions: actual ? { public: digest(publicInstruments), financial: actual.response.context.evidenceRevision, coverage: actual.response.context.coverageRevision,
        catalog: actual.response.catalogRevision, snapshots: useObserved ? digest([actual.response.snapshotRevision, buckets.map((bucket) => bucket.cashObservation ?? null)]) : actual.response.snapshotRevision,
        settlement: actual.response.settlementEvidenceRevision }
        : { public: digest(publicInstruments), catalog: digest(model.metadata.map((row) => ({ ...row, resolvesAt: row.resolvesAt?.toISOString() ?? null })).sort((a, b) => a.instrument.localeCompare(b.instrument))),
          settlement: digest([rules.sort((a, b) => a.id.localeCompare(b.id)), constraints.sort((a, b) => a.left.localeCompare(b.left) || a.right.localeCompare(b.right))]) } }
  }, resolvePublic, refreshPaperMarket)

  app.get<{ Params: { portfolioId: string }; Querystring: unknown }>(prefix + '/analytics/denominations', {
    schema: { ...auth, tags: ['analytics'], params: portfolioParams, summary: 'Report native denominations and optional indicative USD value' },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const conversionRate = z.string().regex(/^\d{1,8}(?:\.\d{1,12})?$/).refine((rate) => new AnalyticalDecimal(rate).gt(0))
    const query = z.object({ asOf: z.iso.datetime({ offset: true }), assumedUsdPerUsdc: conversionRate.optional(),
      assumedUsdPerPusd: conversionRate.optional() }).strict().safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_denomination_scope' } })
    const asOf = new Date(query.data.asOf).toISOString()
    const input = await loadEvidence(portfolioId, asOf)
    if (input.truncated) return reply.code(422).send({ error: { code: 'provider_evidence_limit' } })
    const state = replayAccounting(input.evidence, asOf)
    const assets = [...new Set([...state.cash, ...input.balances, ...input.positions].flatMap((row) => row.asset ? [row.asset] : []))].sort()
    const accounts = new Map([...input.accounts, ...input.evidence.map((row) => row.observation)]
      .map((row) => [JSON.stringify([row.venue, row.account]), { venue: row.venue, account: row.account }]))
    const groups = assets.map((asset) => {
      const scopeKey = (row: { account: string; venue: string }) => JSON.stringify([row.venue, row.account])
      const rows = state.cash.filter((row) => row.asset === asset)
      const observed = input.balances.filter((row) => row.asset === asset)
      const knownScopes = new Map([...rows, ...observed, ...input.positions.filter((row) => row.asset === asset)]
        .map((row) => [scopeKey(row), { account: row.account, venue: row.venue }]))
      const ranked = new Map(rows.map((row) => [scopeKey(row), row]))
      const known = rows.filter((row) => row.portfolioValue !== null)
      const sum = known.reduce((value, row) => value.plus(row.portfolioValue!), new AnalyticalDecimal(0)).toFixed()
      const complete = known.length > 0 && known.length === knownScopes.size
      return { asset, knownValue: known.length ? sum : null, value: complete ? sum : null,
        coverage: complete ? 'selected_asset_buckets' : 'partial',
        observedCash: observed.map(({ venue, account, balance, observedAt, sourceRecordId }) =>
          ({ venue, account, balance, observedAt, sourceRecordId })),
        accounts: [...knownScopes].map(([key, row]) => ({ ...row, balance: ranked.get(key)?.balance ?? null,
          portfolioValue: ranked.get(key)?.portfolioValue ?? null })) }
    })
    const unknownAccounts = [...accounts.values()].filter((scope) => !state.cash.some((row) => row.account === scope.account && row.venue === scope.venue))
    const rate = query.data.assumedUsdPerUsdc
    const pusd = query.data.assumedUsdPerPusd
    const rates: Record<string, string | undefined> = { USD: '1', USDC: rate, PUSD: pusd }
    const supported = groups.length > 0 && !unknownAccounts.length && groups.every((group) =>
      Boolean(rates[group.asset]) && group.value !== null)
    const missingAssumption = groups.some((group) => (group.asset === 'USDC' || group.asset === 'PUSD') && !rates[group.asset])
    return { asOf, scope: 'selected_financial_evidence_only', groups, unknownAccounts,
      indicativeUsd: supported ? { value: groups.reduce((total, group) =>
        total.plus(new AnalyticalDecimal(group.value!).mul(rates[group.asset]!)), new AnalyticalDecimal(0)).toFixed(),
        usdPerUsdc: rate, ...(pusd ? { usdPerPusd: pusd } : {}), methodology: 'user_assumed_rate', asOf, fundsTransferable: false } : null,
      conversionAvailability: supported ? 'indicative' : missingAssumption ? 'assumption_required' : 'incomplete_or_unsupported_evidence' }
  })

  app.get<{ Params: { portfolioId: string }; Querystring: unknown }>(prefix + '/analytics/exposure', {
    schema: { ...auth, tags: ['analytics'], summary: 'Read allocation, resolution timeline and reviewed settlement risk',
      params: portfolioParams, response: { 200: exposureResponse }, querystring: { type: 'object', required: ['asset', 'asOf'],
        properties: z.toJSONSchema(analyticsQuery).properties ?? {} } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const query = analyticsQuery.safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_analytics_scope' } })
    const { asset } = query.data
    const asOf = new Date(query.data.asOf).toISOString()
    try {
      return await database.transaction(async (tx) => {
        const { response } = await loadExposureInputs(tx, portfolioId, asOf, asset, query.data)
        const marketIds = [...new Set(response.exposure.instruments.flatMap((row) => row.market ?? []))]
        const aliases = await simulationNatives(tx, marketIds)
        const nativeIds = [...new Set(marketIds.map((id) => aliases.get(id)?.native ?? id))]
        const canonical = nativeIds.length ? await tx.select({ event: markets.eventId }).from(markets)
          .where(and(inArray(markets.id, nativeIds), sql`${markets.externalId} not like 'simulation:%'`)) : []
        const eventIds = [...new Set(canonical.map((row) => row.event))]
        const reviews = await readEventRelationships(tx, eventIds, new Date(asOf), true, 201)
        const items = reviews.filter((row) => row.review === 'confirmed'
          || (row.review === 'rejected' && row.relationshipClass === 'equivalent'))
        return { ...response, eventRelationshipContext: {
          scope: 'selected_canonical_exposed_event_pairs',
          availability: reviews.length > 200 ? 'work_limit' : items.length ? 'reviewed_evidence' : 'no_reviewed_relationships',
          payoffBasis: 'reviewed_contract_constraints', items: reviews.length > 200 ? [] : items,
        } }
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
    } catch (error) {
      if (error instanceof ScenarioError) return reply.code(422).send({ error: { code: error.message } })
      throw error
    }
  })

  /**
   * Joint settlement of every settlement asset in one reporting currency: worst and best feasible outcome of the
   * reviewed groups of all assets together (cross-venue constraints included), payouts converted by the backend's FX
   * reference at the cutoff. Cash is each asset's selected balance, converted the same way.
   */
  app.get<{ Params: { portfolioId: string }; Querystring: unknown }>(prefix + '/analytics/settlement', {
    schema: { ...auth, tags: ['analytics'], params: portfolioParams },
    config: { rateLimit: { max: 20, timeWindow: '1 minute', hook: 'preHandler' } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const query = analyticsQuery.omit({ asset: true }).extend({ currency: reportingCurrency, evidenceMode: fxEvidenceMode.default('retrospective') }).strict().safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_analytics_scope' } })
    const asOf = new Date(query.data.asOf).toISOString()
    const { currency } = query.data
    try {
      return await database.transaction(async (tx) => {
        const input = await loadEvidence(portfolioId, asOf, undefined, tx, undefined, query.data.accounts?.split(','))
        if (input.tracking.truncated) throw new ScenarioError('analytics_replay_limit')
        if (input.truncated) throw new ScenarioError('provider_evidence_limit')
        const accounts = selectAccounts(input, query.data.accounts, query.data.venue)
        if (!accounts) throw new ScenarioError('invalid_analytics_accounts')
        const state = replayAccounting(analyticalContext(input, accounts, asOf, '', query.data.venue).evidence, asOf)
        const assets = [...new Set(state.holdings.filter((row) => row.asset !== 'UNKNOWN' && new Decimal(row.quantity).gt(0)
          && (!query.data.venue || row.venue === query.data.venue)).map((row) => row.asset))].sort()
        if (!assets.length) throw new ScenarioError('no_open_positions')
        if (assets.length > 6) throw new ScenarioError('settlement_asset_limit')
        const [preference] = await tx.select({ fiatSource: users.fiatReferenceSource, stablecoinSource: users.stablecoinReferenceSource })
          .from(users).where(eq(users.id, request.principalId!)).limit(1)
        const fx = await loadFx(tx, asOf, asOf, { assets, currency, mode: query.data.evidenceMode, cutoffs: fxAnchors([asOf]) })
        const parts = []
        const eventPayoffs = new Map<string, { basis: Decimal; best: Decimal; worst: Decimal; missing: boolean; markets: Set<string> }>()
        for (const asset of assets) {
          const inputs = await loadExposureInputs(tx, portfolioId, asOf, asset, query.data, [], { input, state })
          const reference = selectRate(fx, asset, currency, asOf, { ...preference, mode: query.data.evidenceMode })
          const response = inputs.response as typeof inputs.response & { jointInputs: Parameters<typeof jointSettlement>[0][number]['jointInputs'] }
          const risk = response.settlement.result
          const model = risk.status === 'exact' ? risk : 'supportedSubset' in risk ? risk.supportedSubset : null
          const marketBounds = new Map((model?.events ?? []).map((entry) => [entry.id, entry.outcomes.filter((outcome) => outcome.jointlyFeasible)]))
          for (const row of response.exposure.instruments) {
            const id = row.event ?? `market:${row.venue}|${row.market ?? row.instrument}`
            const group = eventPayoffs.get(id) ?? { basis: new AnalyticalDecimal(0), best: new AnalyticalDecimal(0), worst: new AnalyticalDecimal(0), missing: false, markets: new Set<string>() }
            eventPayoffs.set(id, group)
            const outcomes = row.market ? marketBounds.get(row.market) : null
            const basis = convertAmount(row.quantityStatus === 'partial' ? null : row.trackedPerformance.feeInclusiveBasis, reference.rate)
            if (!row.market || !outcomes?.length || basis === null || !outcomes[0]!.contributions.some((leg) =>
              leg.instrument === row.instrument && leg.account === row.account && leg.venue === row.venue)) {
              group.missing = true
              continue
            }
            group.basis = group.basis.plus(basis)
            const market = keyOf([asset, row.market])
            if (group.markets.has(market)) continue
            group.markets.add(market)
            const payouts = outcomes.map((outcome) => convertAmount(outcome.payout, reference.rate))
            if (payouts.some((value) => value === null)) { group.missing = true; continue }
            group.best = group.best.plus(AnalyticalDecimal.max(...payouts as string[]))
            group.worst = group.worst.plus(AnalyticalDecimal.min(...payouts as string[]))
          }
          const cashRows = state.cash.filter((row) => row.asset === asset && accounts.includes(row.account) && (!query.data.venue || row.venue === query.data.venue))
          const cash = cashRows.every((row) => row.balance !== null) ? cashRows.reduce((sum, row) => sum.plus(row.balance!), new Decimal(0)) : null
          parts.push({ asset, rate: reference.rate, reference: reference.availability, rules: response.settlement.rules as ReviewedRule[], jointInputs: response.jointInputs,
            unsupported: response.settlement.unsupported, instruments: response.exposure.instruments, cash: cash === null ? null : convertAmount(cash.toFixed(), reference.rate) })
        }
        const result = jointSettlement(parts, currency)
        const cash = parts.every((part) => part.cash !== null) ? parts.reduce((sum, part) => sum.plus(part.cash!), new Decimal(0)).toFixed() : null
        return { currency, asOf, methodology: 'joint_reviewed_settlement_in_reporting_currency',
          fx: parts.map((part) => ({ asset: part.asset, rate: part.rate, availability: part.reference })),
          cash, result,
          eventPayoffs: [...eventPayoffs].flatMap(([id, group]) => group.missing ? [] : [{
            id, best: group.best.minus(group.basis).toFixed(), worst: group.worst.minus(group.basis).toFixed(),
          }]),
          positions: parts.flatMap((part) => part.instruments.map((row) => ({ asset: part.asset, venue: row.venue, account: row.account, instrument: row.instrument,
            supported: !part.unsupported.some((u) => u.instrument === row.instrument && u.account === row.account) }))) }
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
    } catch (error) {
      if (error instanceof ScenarioError) return reply.code(422).send({ error: { code: error.message } })
      throw error
    }
  })

  app.get<{ Params: { portfolioId: string }; Querystring: unknown }>(prefix + '/analytics/allocation-history', {
    schema: { ...auth, tags: ['analytics'], params: portfolioParams },
    // One analysis page reads several groupings at one cutoff (Risk: concentration, overlap and its matrix).
    config: { rateLimit: { max: 30, timeWindow: '1 minute', hook: 'preHandler' } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const parsed = analyticsQuery.extend({ asset: analyticsQuery.shape.asset.optional(), currency: reportingCurrency.optional(), from: z.iso.datetime({ offset: true }),
      dimension: z.enum(allocationDimensions),
      basis: z.enum(allocationBases).default('marked_value'),
      classification: z.enum(['known_by_cutoff', 'retrospective_current_catalog']).default('known_by_cutoff'),
      sampling: z.enum(['daily', 'weekly', 'monthly']).default('weekly'),
      evidenceMode: fxEvidenceMode.default('retrospective'),
      offset: z.coerce.number().int().min(0).max(365).default(0), limit: z.coerce.number().int().min(1).max(31).default(16),
    }).strict().safeParse(request.query)
    if (!parsed.success) return reply.code(422).send({ error: { code: 'invalid_allocation_history_scope' } })
    const scope = parsed.data
    if (scope.basis === 'position_count' ? scope.currency : !scope.asset && !scope.currency) return reply.code(422).send({ error: { code: 'invalid_allocation_currency_scope' } })
    if (scope.evidenceMode === 'knowledge' && scope.classification !== 'known_by_cutoff') return reply.code(422).send({ error: { code: 'incompatible_classification_clock' } })
    const start = Date.parse(scope.from)
    const end = Date.parse(scope.asOf)
    const day = 86_400_000
    if (start > end || end > Date.now() || end - start > MAX_ANALYTICS_DAYS * day) return reply.code(422).send({ error: { code: 'invalid_allocation_history_range' } })
    const from = new Date(start).toISOString()
    const asOf = new Date(end).toISOString()
    const cutoffs = [from]
    for (let date = Math.floor(start / day) * day + day - 1; date < end; date += day) {
      if (date <= start) continue
      const sample = new Date(date)
      if (scope.sampling === 'daily' || (scope.sampling === 'weekly' ? sample.getUTCDay() === 0 : new Date(date + 1).getUTCDate() === 1)) {
        cutoffs.push(sample.toISOString())
      }
    }
    if (asOf !== from) cutoffs.push(asOf)
    return database.transaction(async (tx) => {
      const input = await loadEvidence(portfolioId, asOf, undefined, tx, undefined, scope.accounts?.split(','), from, scope.evidenceMode === 'retrospective')
      const accounts = selectAccounts(input, scope.accounts, scope.venue)
      if (!accounts) return reply.code(422).send({ error: { code: 'invalid_analytics_accounts' } })
      const { evidence } = analyticalContext(input, accounts, asOf, scope.asset ?? '', scope.venue)
      if (input.truncated || input.tracking.truncated || Math.min(scope.limit, cutoffs.length) * evidence.length > 100_000) {
        return reply.code(422).send({ error: { code: 'allocation_history_work_limit' } })
      }
      if (scope.evidenceMode === 'knowledge') {
        const known = await financialKnowledge(tx, portfolioId, input.rawEvidence.filter(({ observation }) =>
          accounts.includes(observation.account) && (!scope.venue || observation.venue === scope.venue)
          && (!scope.asset || observation.asset === scope.asset || observation.feeAsset === scope.asset)), from)
        if (known.some(({ effective, known }) => effective <= asOf && known > (effective > from ? effective : from))) {
          return reply.code(422).send({ error: { code: 'financial_knowledge_time_unavailable' } })
        }
      }
      const instrumentsInScope = [...new Set(evidence.flatMap(({ observation }) =>
        observation.instrument && z.uuid().safeParse(observation.instrument).success ? [observation.instrument] : []))]
      const catalog = instrumentsInScope.length ? await tx.select({ id: instruments.id, createdAt: instruments.createdAt,
        market: markets.id, event: markets.eventId, title: markets.title, marketExternalId: markets.externalId, category: markets.category, categoryAsOf: markets.updatedAt, outcome: instruments.outcomeType, nativeEvent: events.externalId, eventTitle: events.name,
        expectedResolutionAt: events.resolvesAt, eventAsOf: events.updatedAt })
        .from(instruments).innerJoin(markets, eq(instruments.marketId, markets.id)).innerJoin(events, eq(markets.eventId, events.id))
        .where(inArray(instruments.id, instrumentsInScope)) : []
      const catalogById = new Map(catalog.map((row) => [row.id, row]))
      const ids = [...new Set(catalog.map((row) => row.market))]
      const usesReviews = ['byUnderlying', 'byUnderlyingSubject', 'byRegion', 'bySubcategory', 'byContractType'].includes(scope.dimension)
      const aliases = usesReviews || scope.dimension === 'byResolutionHorizon' ? await simulationNatives(tx, ids) : new Map<string, { native: string }>()
      const reviewIds = [...new Set(ids.map((id) => aliases.get(id)?.native ?? id))]
      const reviewed = usesReviews && reviewIds.length ? await tx.select().from(underlyingMarketMappings)
        .where(and(inArray(underlyingMarketMappings.marketId, reviewIds), eq(underlyingMarketMappings.review, 'maintainer_reviewed'),
          lte(underlyingMarketMappings.reviewedAt, new Date(asOf)))) : []
      const reviewedEventRows = ['byRegion', 'bySubcategory', 'byUnderlying', 'byUnderlyingSubject'].includes(scope.dimension) && reviewIds.length ? await tx.select({
        market: markets.id, region: reviewedEventClassifications.region, subcategory: reviewedEventClassifications.subcategory,
        underlying: reviewedEventClassifications.underlying, underlyingReviewedAt: reviewedEventClassifications.underlyingReviewedAt,
        reviewedAt: reviewedEventClassifications.reviewedAt }).from(markets)
        .innerJoin(reviewedEventClassifications, eq(reviewedEventClassifications.eventId, markets.eventId))
        .where(and(inArray(markets.id, reviewIds), lte(reviewedEventClassifications.reviewedAt, new Date(asOf)))) : []
      const binaryRules = scope.dimension === 'byContractType' && reviewIds.length ? await tx.select().from(reviewedBinaryRules)
        .where(and(inArray(reviewedBinaryRules.marketId, reviewIds), lte(reviewedBinaryRules.reviewedAt, new Date(asOf)))) : []
      const schedules = scope.dimension === 'byResolutionHorizon' ? await lifecycleAt(tx, reviewIds, asOf, 5001) : undefined
      if (schedules && [...schedules.values()].reduce((total, entries) => total + entries.length, 0) > 5000) {
        return reply.code(422).send({ error: { code: 'allocation_history_schedule_limit' } })
      }
      const selectedCutoffs = cutoffs.slice(scope.offset, scope.offset + scope.limit)
      const nativeAssets = [...new Set(evidence.map(({ observation }) => observation.asset)
        .filter((asset) => !scope.asset || asset === scope.asset))]
      if (scope.basis !== 'position_count' && nativeAssets.length > 8) return reply.code(422).send({ error: { code: 'allocation_history_denomination_limit' } })
      const monetary = scope.basis !== 'position_count'
      const [preference] = scope.currency && monetary ? await tx.select({ fiatSource: users.fiatReferenceSource, stablecoinSource: users.stablecoinReferenceSource })
        .from(users).where(eq(users.id, request.principalId!)).limit(1) : []
      const rates = scope.currency && monetary ? await loadFx(tx, selectedCutoffs[0] ?? from, selectedCutoffs.at(-1) ?? asOf,
        { assets: nativeAssets, currency: scope.currency, mode: scope.evidenceMode, cutoffs: fxAnchors(selectedCutoffs) }) : []
      const projectionKey = from !== asOf && evidence.length <= 6000
        ? digest([request.principalId, portfolioId, from, asOf, selectedCutoffs, scope.evidenceMode, evidence])
        : null
      const previous = projectionKey ? allocationProjections.get(projectionKey) : undefined
      const project = from === asOf ? (cutoff: string) => replayAccounting(evidence, cutoff)
        : previous && previous.expires > Date.now() ? previous.project : prepareHistoricalProjection(evidence)
      if (projectionKey && (!previous || previous.project !== project)) {
        allocationProjections.delete(projectionKey)
        allocationProjections.set(projectionKey, { expires: Date.now() + 30_000, project })
        if (allocationProjections.size > 4) allocationProjections.delete(allocationProjections.keys().next().value!)
      }
      const markedBasis = scope.basis === 'marked_value' || scope.basis === 'cash_inclusive'
      const items = selectedCutoffs.map((at) => {
        const state = project(at)
        const keys = canonicalInstrumentKeys(evidence, at)
        const rows = new Map<string, Decimal>()
        const members = from === asOf ? new Map<string, string[]>() : null
        let carriedReferenceCount = 0, lastObservationCount = 0
        let unmarkedPositions = 0, unavailablePositions = 0, unmappedPositions = 0, missingConversions = 0
        const references = new Map(nativeAssets.map((asset) => [asset,
          scope.currency && monetary ? selectRate(rates, asset, scope.currency, at, { ...preference, mode: scope.evidenceMode }) : null]))
        const add = (id: string, value: string, asset: string) => {
          const amount = scope.currency && monetary ? convertAmount(value, references.get(asset)?.rate ?? null) : value
          if (amount === null) { missingConversions++; return }
          rows.set(id, (rows.get(id) ?? new AnalyticalDecimal(0)).plus(amount))
        }
        const balances = state.cash.filter((row) => !scope.asset || row.asset === scope.asset)
        const cashComplete = balances.length > 0 && accounts.every((account) => balances.some((row) => row.account === account))
          && balances.every((row) => row.portfolioValue !== null && row.balance !== null && new Decimal(row.balance).gte(0))
        if (scope.basis === 'cash_inclusive' && !cashComplete) {
          return { asOf: at, availability: 'unavailable', reason: 'complete_cash_and_inventory_unavailable', unmarkedPositions,
            unavailablePositions, unmappedPositions, missingConversions, denominator: null, concentration: null, rows: [] }
        }
        for (const holding of state.holdings) {
          if (scope.asset && holding.asset !== scope.asset || !new Decimal(holding.quantity).gt(0)) continue
          if (holding.marketValue === null) unmarkedPositions++
          const value = holding.quantityStatus === 'partial' ? null : ['marked_value', 'cash_inclusive'].includes(scope.basis) ? holding.marketValue
            : scope.basis === 'gross_acquisition_notional' ? holding.trackedPerformance.acquisitionNotional
              : scope.basis === 'fee_inclusive_basis' ? holding.trackedPerformance.feeInclusiveBasis : '1'
          if (markedBasis && holding.valuationQualification === 'provisional_reference') carriedReferenceCount++
          if (markedBasis && holding.valuationQualification === 'last_observation') lastObservationCount++
          const metadata = keys.has(instrumentKey(holding, holding.instrument)) ? catalogById.get(holding.instrument) : undefined
          const stable = metadata && (scope.evidenceMode === 'retrospective' || metadata.createdAt.toISOString() <= at) ? metadata : undefined
          const categoryCutoff = scope.classification === 'retrospective_current_catalog' ? asOf : at
          const historicalCategory = stable && stable.categoryAsOf.toISOString() <= categoryCutoff ? stable.category : null
          const capturedCategory = stable && input.demoCapture
            ? demoMarketAt(input.demoCapture, holding.venue, stable.marketExternalId, categoryCutoff)?.asOf?.category : null
          const category = historicalCategory ?? capturedCategory ?? null
          const reviewedMarket = stable ? aliases.get(stable.market)?.native ?? stable.market : undefined
          const underlying = reviewed.find((row) => row.marketId === reviewedMarket && row.reviewedAt.toISOString() <= categoryCutoff)
          const binary = binaryRules.some((row) => row.marketId === reviewedMarket && row.assetCode === holding.asset && row.reviewedAt.toISOString() <= categoryCutoff)
          const expected = reviewedMarket ? schedules?.get(reviewedMarket)?.findLast((row) =>
            row.retrievedAt.toISOString() <= at)?.expectedResolutionAt : null
          const reviewedRow = reviewedMarket ? reviewedEventRows.find((row) => row.market === reviewedMarket && row.reviewedAt.toISOString() <= categoryCutoff) ?? null : null
          // An event's reviewed underlying is known only from its own review time at each cutoff (or, retrospectively, as
          // reviewed by the request's cutoff).
          const reviewedClass = reviewedRow && { region: reviewedRow.region, subcategory: reviewedRow.subcategory,
            underlying: reviewedRow.underlyingReviewedAt && reviewedRow.underlyingReviewedAt.toISOString() <= categoryCutoff ? reviewedRow.underlying : null }
          const classification = classifyMarket(holding.venue, stable?.nativeEvent ?? '', category,
            expected ?? (stable && (scope.classification === 'retrospective_current_catalog' || stable.eventAsOf.toISOString() <= at)
              ? stable.expectedResolutionAt : null), at, underlying, binary, stable?.title, reviewedClass,
            [stable && stable.categoryAsOf.toISOString() <= categoryCutoff ? stable.title : null,
              stable && stable.eventAsOf.toISOString() <= categoryCutoff ? stable.eventTitle : null].filter(Boolean).join(' '))
          const group = {
            byPosition: JSON.stringify([holding.venue, holding.account, holding.asset, holding.instrument]), byInstrument: stable?.id,
            byMarket: stable?.market, byEvent: stable?.event, byCategory: category, byOutcome: stable?.outcome,
            byVenue: holding.venue, byAccount: JSON.stringify([holding.venue, holding.account]),
            bySettlementAsset: holding.asset, byUnderlying: classification.underlying,
            byUnderlyingSubject: classification.underlyingSubject,
            byRegion: classification.region.value, byResolutionHorizon: classification.resolutionHorizon,
            bySubcategory: classification.subcategory, byContractType: classification.contractType,
          }[scope.dimension]
          if (!group) unmappedPositions++
          if (!group && scope.dimension === 'byUnderlyingSubject') continue
          const id = group ?? 'unmapped'
          if (members) {
            const keys = members.get(id) ?? []
            keys.push(JSON.stringify([holding.venue, holding.account, holding.asset, holding.instrument]))
            members.set(id, keys)
          }
          if (value === null) { unavailablePositions++; continue }
          add(id, value, holding.asset)
        }
        if (scope.basis === 'cash_inclusive') {
          const fundingGroup = (row: { venue: string; account: string; asset: string }, fallback: string) =>
            ({ byVenue: row.venue, byAccount: JSON.stringify([row.venue, row.account]), bySettlementAsset: row.asset } as Record<string, string>)[scope.dimension] ?? fallback
          for (const row of balances) add(fundingGroup(row, 'cash'), row.balance!, row.asset)
          for (const row of state.holdings) if ((!scope.asset || row.asset === scope.asset) && new Decimal(row.pending).gt(0)) {
            add(fundingGroup(row, 'pending_entitlements'), row.pending, row.asset)
          }
        }
        const groups = [...rows].map(([id, value]) => ({ id, knownValue: value.toFixed() }))
        const weights = concentration(groups.map((row) => row.knownValue))
        return { asOf: at, carriedReferenceCount, lastObservationCount, unmarkedPositions, unavailablePositions, unmappedPositions, missingConversions, fxReferences: scope.currency && monetary ? [...references].map(([asset, reference]) => ({ asset, reference })) : [], denominator: weights?.denominator ?? null, concentration: weights,
          availability: weights === null ? 'unavailable' : unavailablePositions || unmappedPositions || missingConversions ? 'known_subset' : 'known_marked_scope',
          rows: groups.map((row, index) => ({ ...row, weight: weights?.weights[index] ?? null, ...(members ? { positionKeys: members.get(row.id) ?? [] } : {}) })) }
      })
      return { from, asOf, asset: scope.asset ?? null, currency: monetary ? scope.currency ?? null : null, unit: monetary ? 'amount' : 'position_count', dimension: scope.dimension, sampling: scope.sampling,
        evidenceMode: scope.evidenceMode, classification: scope.classification, basis: scope.basis, scope: scope.basis === 'cash_inclusive' ? 'selected_reconstructed_portfolio_scope' : 'selected_tracked_open_positions',
        total: cutoffs.length, offset: scope.offset, limit: scope.limit, items }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  app.get<{ Params: { portfolioId: string }; Querystring: unknown }>(prefix + '/analytics/resolved-positions', {
    schema: { ...auth, tags: ['analytics'], params: portfolioParams }, config: { rateLimit: { max: 8, timeWindow: '1 minute', hook: 'preHandler' } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const parsed = analyticsQuery.extend({ asset: analyticsQuery.shape.asset.optional(), from: z.iso.datetime({ offset: true }), side: z.enum(['yes', 'no']).optional(),
      category: z.string().trim().min(1).max(128).optional(),
      offset: z.coerce.number().int().min(0).max(5000).default(0), limit: z.coerce.number().int().min(1).max(100).default(50),
    }).strict().safeParse(request.query)
    if (!parsed.success || Date.parse(parsed.data.from) >= Date.parse(parsed.data.asOf) || Date.parse(parsed.data.asOf) > Date.now()) {
      return reply.code(422).send({ error: { code: 'invalid_resolution_research_scope' } })
    }
    const scope = parsed.data
    const asOf = new Date(scope.asOf).toISOString(), from = new Date(scope.from).toISOString()
    return database.transaction(async (tx) => {
      const input = await loadEvidence(portfolioId, asOf, undefined, tx, undefined, scope.accounts?.split(','))
      const accounts = selectAccounts(input, scope.accounts, scope.venue)
      if (!accounts) return reply.code(422).send({ error: { code: 'invalid_analytics_accounts' } })
      if (input.truncated || input.tracking.truncated) return reply.code(422).send({ error: { code: 'analytics_replay_limit' } })
      const { context, evidence } = analyticalContext(input, accounts, asOf, scope.asset ?? '', scope.venue)
      const state = replayAccounting(evidence, asOf)
      const candidates = state.events.filter((row) => row.type === 'settlement' && (!scope.asset || row.asset === scope.asset) && row.timestamp >= from)
      const keys = canonicalInstrumentKeys(evidence, asOf)
      const ids = [...new Set(candidates.flatMap((row) => row.instrument && z.uuid().safeParse(row.instrument).success
        && keys.has(instrumentKey(row, row.instrument)) ? [row.instrument] : []))]
      const catalog = ids.length ? await tx.select({ instrument: instruments.id, native: instruments.externalId,
        side: instruments.outcomeType, asset: instruments.settlementAssetCode, venue: markets.providerCode,
        market: markets.id, nativeMarket: markets.externalId, category: markets.category, event: markets.eventId }).from(instruments)
        .innerJoin(markets, eq(markets.id, instruments.marketId)).where(inArray(instruments.id, ids)) : []
      const demo = input.demoCapture
      const namespace = demo ? 'simulation:' + (demo.catalogRevision ?? demo.revision) + ':' : null
      const liveMarkets = demo ? await nativeDemoMarkets(tx, demo) : []
      const proofIdentity = new Map(catalog.flatMap((row) => {
        if (!row.nativeMarket.startsWith('simulation:')) return [[row.instrument, { market: row.market, native: row.native }] as const]
        if (!namespace || !row.native.startsWith(namespace)) return []
        const native = row.native.slice(namespace.length)
        const exact = liveMarkets.find(({ source }) => source.provider === row.venue && source.asset === row.asset
          && namespace + source.nativeMarket === row.nativeMarket && source.outcomes.some((leg) => leg.instrument === native))
        return exact ? [[row.instrument, { market: exact.id, native }] as const] : []
      }))
      const marketsInScope = [...new Set([...proofIdentity.values()].map((row) => row.market))]
      const journal = await lifecycleAt(tx, marketsInScope, asOf)
      const counterparts = marketsInScope.length ? await tx.select({ market: instruments.marketId, native: instruments.externalId,
        asset: instruments.settlementAssetCode }).from(instruments).where(inArray(instruments.marketId, marketsInScope)) : []
      const postings = new Map(state.ledger.map((row) => [JSON.stringify([row.eventId, row.asset]), row]))
      const reviews = new Map(state.events.flatMap((row) => row.type === 'paper_resolution_review'
        && row.relatedEventId && row.paperResolutionReview?.correctedRate !== undefined
        && postings.has(JSON.stringify([row.economicId, row.asset]))
        ? [[JSON.stringify([row.venue, row.account, row.relatedEventId]), row] as const] : []))
      const population = candidates.flatMap((entry) => {
        const identity = catalog.find((row) => row.instrument === entry.instrument && row.venue === entry.venue && row.asset === entry.asset)
        if (scope.side && identity?.side !== scope.side || scope.category && identity?.category !== scope.category) return []
        const proofKey = identity ? proofIdentity.get(identity.instrument) : undefined
        const journalRow = identity && proofKey ? verifiedBinaryResolution(journal.get(proofKey.market) ?? [], identity.venue, asOf) : null
        const winner = journalRow?.resolution?.winningInstrument
        const posted = postings.get(JSON.stringify([entry.economicId, entry.asset]))
        const quantity = posted ? new AnalyticalDecimal(posted.quantityDelta).abs() : null
        const valid = identity && proofKey && ['yes', 'no'].includes(identity.side) && winner && counterparts.some((row) =>
          row.market === proofKey.market && row.native === winner && row.asset === entry.asset) && quantity?.gt(0)
          && entry.price !== null && new AnalyticalDecimal(entry.price).eq(proofKey.native === winner ? 1 : 0)
        const review = reviews.get(entry.economicId)
        const reviewedFinancialPosting = review && quantity && entry.price !== null && review.amount !== null ? {
          originalPayout: quantity.mul(entry.price).toFixed(),
          adjustment: quantity.mul(new AnalyticalDecimal(review.paperResolutionReview!.correctedRate!).minus(entry.price)).toFixed(),
          adjustedPayout: quantity.mul(review.paperResolutionReview!.correctedRate!).toFixed(),
          correctedAt: review.timestamp, proofRevision: review.resolutionEvidenceRevision,
        } : null
        const grossBasis = valid ? posted?.grossBasisReleased ?? null : null
        const payout = valid ? quantity!.mul(entry.price!) : null
        const weightedAcquisitionPrice = grossBasis !== null ? new AnalyticalDecimal(grossBasis).abs().div(quantity!) : null
        const calibrationReference = weightedAcquisitionPrice?.gte(0) && weightedAcquisitionPrice.lte(1)
          ? weightedAcquisitionPrice.toFixed() : null
        return [{ eventId: entry.economicId, venue: entry.venue, account: entry.account, instrument: entry.instrument, asset: entry.asset, canonicalMarket: proofKey?.market ?? null,
          market: identity?.market ?? null, event: identity?.event ?? null, category: identity?.category ?? null, side: identity?.side ?? null,
          settlementAt: entry.timestamp, quantity: quantity?.toFixed() ?? null,
          providerSettlementAt: valid ? journalRow?.resolution?.settlementTime ?? null : null,
          resolutionKnownAt: valid ? journalRow?.resolution?.knownAt ?? null : null,
          meanAcquisitionAgeMs: valid ? posted?.meanAcquisitionAgeMs ?? null : null,
          status: valid ? 'eligible_verified_settlement' : 'unverified_or_unposted_settlement',
          selectedOutcomeOccurred: valid ? proofKey.native === winner : null, verifiedResolutionRevision: valid ? journalRow!.revision : null,
          grossPayout: payout?.toFixed() ?? null, reviewedFinancialPosting,
          releasedAcquisitionNotional: grossBasis, weightedAcquisitionPrice: weightedAcquisitionPrice?.toFixed() ?? null,
          calibrationReference, calibrationExclusion: calibrationReference !== null ? null : !valid ? 'unverified_outcome'
            : grossBasis === null ? 'acquisition_notional_unavailable' : 'acquisition_reference_outside_binary_range',
          grossRealized: valid ? posted?.grossRealized ?? null : null,
          releasedFeeInclusiveBasis: valid ? posted?.basisDelta == null ? null : new AnalyticalDecimal(posted.basisDelta).abs().toFixed() : null,
          netRealized: valid ? posted?.realized ?? null : null }]
      }).sort((a, b) => b.settlementAt.localeCompare(a.settlementAt) || a.eventId.localeCompare(b.eventId))
      const eligible = population.filter((row) => row.selectedOutcomeOccurred !== null)
      const wins = eligible.filter((row) => row.selectedOutcomeOccurred).length
      const samples = eligible.flatMap((row) => row.calibrationReference === null ? [] : [{
        referencePrice: row.calibrationReference, selectedOutcomeOccurred: row.selectedOutcomeOccurred!,
        side: row.side, market: row.canonicalMarket, quantity: row.quantity!,
      }])
      const yes = samples.filter((row) => row.side === 'yes')
      const no = samples.filter((row) => row.side === 'no')
      const yesMarkets = new Set(yes.map((row) => row.market)), noMarkets = new Set(no.map((row) => row.market))
      const forecasts = new Map<string, { quantity: Decimal; notional: Decimal; selectedOutcomeOccurred: boolean }>()
      for (const row of samples) {
        const key = JSON.stringify([row.market, row.side])
        const total = forecasts.get(key) ?? {
          quantity: new AnalyticalDecimal(0), notional: new AnalyticalDecimal(0), selectedOutcomeOccurred: row.selectedOutcomeOccurred,
        }
        total.quantity = total.quantity.plus(row.quantity)
        total.notional = total.notional.plus(new AnalyticalDecimal(row.referencePrice).mul(row.quantity))
        forecasts.set(key, total)
      }
      const distinct = [...forecasts.values()].map((row) => ({
        referencePrice: row.notional.div(row.quantity).toFixed(), selectedOutcomeOccurred: row.selectedOutcomeOccurred,
      }))
      return { context, from, denominationScope: scope.asset ?? null, calibration: {
        population: 'verified_settlements_with_known_released_gross_acquisition_basis',
        referenceMethod: 'weighted_gross_acquisition_price', weighting: 'one_sample_per_settlement_record',
        distinctForecasts: { weighting: 'one_sample_per_canonical_market_outcome_quantity_weighted_within_sample',
          repeatedPostingCount: samples.length - distinct.length, ...calibrateBinaryReferences(distinct) },
        selection: 'positions_held_to_verified_settlement_in_selected_scope',
        excludedCount: population.length - samples.length, ...calibrateBinaryReferences(samples),
        yes: calibrateBinaryReferences(yes), no: calibrateBinaryReferences(no),
        matchedMarkets: { methodology: 'both_sides_represented_within_selected_portfolio_scope',
          yes: calibrateBinaryReferences(yes.filter((row) => noMarkets.has(row.market))),
          no: calibrateBinaryReferences(no.filter((row) => yesMarkets.has(row.market))) },
      }, population: 'posted_settlement_records_with_verified_binary_outcomes',
        sampleCount: population.length, eligibleCount: eligible.length, excludedCount: population.length - eligible.length, wins,
        resolutionWinRate: eligible.length ? new AnalyticalDecimal(wins).div(eligible.length).toFixed() : null,
        pagination: { total: population.length, offset: scope.offset, limit: scope.limit },
        items: population.slice(scope.offset, scope.offset + scope.limit) }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  app.post<{ Params: { portfolioId: string }; Body: unknown }>(prefix + '/analytics/overlap', {
    bodyLimit: 8192, config: { rateLimit: { max: 8, timeWindow: '1 minute' } },
    schema: { ...auth, tags: ['analytics'], params: portfolioParams, body: { type: 'object' } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    const ownerId = request.principalId!
    const selection = analyticsQuery.pick({ accounts: true, venue: true }).extend({ portfolioId: z.uuid().optional() }).strict()
    const body = z.object({ asset: analyticsQuery.shape.asset.optional(), currency: reportingCurrency.optional(),
      basis: z.enum(['marked_value', 'gross_acquisition_notional', 'fee_inclusive_basis']).default('marked_value'), asOf: z.iso.datetime({ offset: true }),
      dimension: z.enum(['byInstrument', 'byMarket', 'byEvent', 'byCategory', 'byVenue', 'byAccount', 'byUnderlying', 'byUnderlyingSubject', 'byDirectionalExposure', 'byReviewedEvent', 'byEquivalentContract']),
      left: selection, right: selection }).strict().safeParse(request.body)
    if (!body.success || !body.data.asset && !body.data.currency || Date.parse(body.data.asOf) > Date.now()) return reply.code(422).send({ error: { code: 'invalid_overlap_scope' } })
    const { asset, currency, basis, dimension, left, right } = body.data
    const asOf = new Date(body.data.asOf).toISOString()
    const workspaceIds = [...new Set([portfolioId, left.portfolioId ?? portfolioId, right.portfolioId ?? portfolioId])]
    for (const id of workspaceIds) if (!await owned(id, ownerId)) return reply.code(404).send(missing)
    try {
      return await database.transaction(async (tx) => {
        const underlyingDimension = dimension === 'byUnderlying' || dimension === 'byUnderlyingSubject' || dimension === 'byDirectionalExposure'
        const relationshipDimension = dimension === 'byReviewedEvent' || dimension === 'byEquivalentContract'
        if (asset && !currency && basis === 'marked_value' && !underlyingDimension && !relationshipDimension) {
          const a = (await loadExposureInputs(tx, left.portfolioId ?? portfolioId, asOf, asset, left)).response.allocation
          const b = (await loadExposureInputs(tx, right.portfolioId ?? portfolioId, asOf, asset, right)).response.allocation
          return { asOf, asset, dimension, basis: 'selected_tracked_open_positions_native_marked_value_excluding_cash',
            ...weightedOverlap(a[dimension], b[dimension], a.unmarkedPositions, b.unmarkedPositions) }
        }
        const gather = async (selected: typeof left) => {
          const id = selected.portfolioId ?? portfolioId
          const input = await loadEvidence(id, asOf, undefined, tx, undefined, selected.accounts?.split(','))
          if (input.truncated || input.tracking.truncated) throw new ScenarioError('analytics_replay_limit')
          const accounts = selectAccounts(input, selected.accounts, selected.venue)
          if (!accounts) throw new ScenarioError('invalid_analytics_accounts')
          const all = analyticalContext(input, accounts, asOf, '', selected.venue).evidence
          const assets = asset ? [asset] : [...new Set(all.map((row) => row.observation.asset))]
          if (assets.length > 8) throw new ScenarioError('overlap_denomination_limit')
          const rows = []
          for (const denomination of assets) {
            const evidence = analyticalContext(input, accounts, asOf, denomination, selected.venue).evidence
            const state = replayAccounting(evidence, asOf)
            const exposure = await loadExposureInputs(tx, id, asOf, denomination, selected, [], { input, state })
            rows.push(...exposure.response.exposure.instruments.map((row) => ({ ...row, asset: denomination })))
          }
          return rows
        }
        const leftRows = await gather(left), rightRows = await gather(right)
        const marketIds = underlyingDimension || relationshipDimension ? [...new Set([...leftRows, ...rightRows].flatMap((row) => row.market ?? []))] : []
        const copies = await simulationNatives(tx, marketIds)
        const nativeMarkets = [...new Set(marketIds.map((market) => copies.get(market)?.native ?? market))]
        const mappings = underlyingDimension && nativeMarkets.length ? await tx.select().from(underlyingMarketMappings).where(and(
          inArray(underlyingMarketMappings.marketId, nativeMarkets), eq(underlyingMarketMappings.review, 'maintainer_reviewed'),
          lte(underlyingMarketMappings.reviewedAt, new Date(asOf)))) : []
        const mappingByMarket = new Map(mappings.map((mapping) => [mapping.marketId, mapping]))
        const subjectMarkets = dimension === 'byUnderlyingSubject' && marketIds.length
          ? await tx.select({ id: markets.id, venue: markets.providerCode, category: markets.category, title: markets.title,
            event: events.externalId, name: events.name }).from(markets).innerJoin(events, eq(markets.eventId, events.id))
            .where(inArray(markets.id, marketIds)) : []
        const subjectReviews = dimension === 'byUnderlyingSubject' ? await reviewedEventsByMarket(tx, nativeMarkets, asOf) : new Map()
        const subjects = new Map(subjectMarkets.map((market) => {
          const native = copies.get(market.id)?.native ?? market.id
          return [market.id, classifyMarket(market.venue, market.event, market.category, undefined, asOf,
            mappingByMarket.get(native), false, market.title, subjectReviews.get(native), market.title + ' ' + market.name).underlyingSubject]
        }))
        const canonicalEvents = dimension === 'byReviewedEvent' && nativeMarkets.length
          ? await tx.select({ id: markets.id, event: markets.eventId }).from(markets).where(inArray(markets.id, nativeMarkets)) : []
        const eventByMarket = new Map(canonicalEvents.map((row) => [row.id, row.event]))
        const eventIds = [...new Set(eventByMarket.values())]
        const eventReviews = dimension === 'byReviewedEvent' ? await readEventRelationships(tx, eventIds, new Date(asOf), true, 2001) : []
        if (eventReviews.length > 2000) throw new ScenarioError('overlap_relationship_limit')
        const edges = dimension === 'byReviewedEvent'
          ? eventReviews.filter((row) => row.review === 'confirmed' && row.relationshipClass === 'equivalent')
            .map((row) => ({ left: row.eventAId, right: row.eventBId }))
          : dimension === 'byEquivalentContract' && nativeMarkets.length
            ? await tx.select({ left: reviewedSettlementConstraints.leftMarketId, right: reviewedSettlementConstraints.rightMarketId })
              .from(reviewedSettlementConstraints).where(and(inArray(reviewedSettlementConstraints.leftMarketId, nativeMarkets),
                inArray(reviewedSettlementConstraints.rightMarketId, nativeMarkets), eq(reviewedSettlementConstraints.kind, 'equivalent'),
                lte(reviewedSettlementConstraints.reviewedAt, new Date(asOf)))).limit(2001) : []
        if (edges.length > 2000) throw new ScenarioError('overlap_relationship_limit')
        const parent = new Map<string, string>()
        const rootOf = (id: string) => {
          let root = id
          while (parent.has(root)) root = parent.get(root)!
          return root
        }
        for (const edge of edges) {
          const [first, second] = [rootOf(edge.left), rootOf(edge.right)].sort()
          if (first !== second) parent.set(second!, first!)
        }
        const exclusions = dimension === 'byEquivalentContract' && edges.length
          ? await tx.select({ left: reviewedSettlementConstraints.leftMarketId, right: reviewedSettlementConstraints.rightMarketId })
            .from(reviewedSettlementConstraints).where(and(inArray(reviewedSettlementConstraints.leftMarketId, nativeMarkets),
              inArray(reviewedSettlementConstraints.rightMarketId, nativeMarkets), eq(reviewedSettlementConstraints.kind, 'exclusive'),
              lte(reviewedSettlementConstraints.reviewedAt, new Date(asOf)))).limit(2001)
          : dimension === 'byReviewedEvent' && edges.length
            ? eventReviews.filter((row) => row.review === 'confirmed' && row.relationshipClass === 'mutually_exclusive'
              || row.review === 'rejected' && row.relationshipClass === 'equivalent')
              .map((row) => ({ left: row.eventAId, right: row.eventBId })) : []
        if (exclusions.length > 2000) throw new ScenarioError('overlap_relationship_limit')
        const ambiguousRoots = new Set(exclusions.flatMap(({ left, right }) => rootOf(left) === rootOf(right) ? [rootOf(left)] : []))
        const reviewedGroup = (id: string) => ambiguousRoots.has(rootOf(id)) ? id : rootOf(id)
        const assets = [...new Set([...leftRows, ...rightRows].map((row) => row.asset))]
        const [preference] = currency ? await tx.select({ fiatSource: users.fiatReferenceSource, stablecoinSource: users.stablecoinReferenceSource })
          .from(users).where(eq(users.id, ownerId)).limit(1) : []
        const rates = currency ? await loadFx(tx, asOf, asOf, { assets, currency }) : []
        const fx = new Map(assets.map((denomination) => [denomination,
          currency ? selectRate(rates, denomination, currency, asOf, preference) : null]))
        const accumulate = (rows: typeof leftRows) => {
          const groups = new Map<string, Decimal>()
          let unmapped = new AnalyticalDecimal(0), unpriced = 0, missingFx = 0, unknownMapping = 0
          for (const row of rows) {
            const value = basis === 'marked_value' ? row.knownMarketValue : basis === 'gross_acquisition_notional'
              ? row.trackedPerformance.acquisitionNotional : row.trackedPerformance.feeInclusiveBasis
            if (value === null) { unpriced++; continue }
            const converted = currency ? convertAmount(value, fx.get(row.asset)?.rate ?? null) : value
            if (converted === null) { missingFx++; continue }
            const nativeMarket = row.market ? copies.get(row.market)?.native ?? row.market : null
            const nativeEvent = nativeMarket ? eventByMarket.get(nativeMarket) : undefined
            const mapping = nativeMarket ? mappingByMarket.get(nativeMarket) : undefined
            const applies = row.outcome === 'yes' || row.outcome === 'no'
              ? (row.outcome === 'yes') === (mapping?.yesOutcome === 'condition_true') : null
            const group = dimension === 'byUnderlying' ? mapping?.underlying ?? null
              : dimension === 'byUnderlyingSubject' ? subjects.get(row.market ?? '') ?? null
              : dimension === 'byDirectionalExposure' ? mapping && applies !== null ? JSON.stringify([
                mapping.underlying, mapping.condition, applies ? 'condition_true' : 'condition_false',
              ]) : null
              : dimension === 'byReviewedEvent' ? nativeEvent ? reviewedGroup(nativeEvent) : null
              : dimension === 'byEquivalentContract' ? nativeMarket && (row.outcome === 'yes' || row.outcome === 'no')
                ? JSON.stringify([reviewedGroup(nativeMarket), row.outcome]) : null
              : dimension === 'byInstrument' ? row.market ? row.instrument : null : dimension === 'byMarket' ? row.market
              : dimension === 'byEvent' ? row.event : dimension === 'byCategory' ? row.category : dimension === 'byVenue' ? row.venue
                : JSON.stringify([row.venue, row.account])
            if (group === null) { unknownMapping++; unmapped = unmapped.plus(converted); continue }
            groups.set(group, (groups.get(group) ?? new AnalyticalDecimal(0)).plus(converted))
          }
          return { rows: [...groups].map(([id, amount]) => ({ id, knownValue: amount.toFixed() })),
            mappingCoverage: { unmappedKnownValue: unmapped.toFixed(), unmappedHoldings: unknownMapping },
            unpriced, missingFx, fxReferences: [...new Set(rows.map((row) => row.asset))].map((asset) => ({ asset, reference: fx.get(asset) })) }
        }
        const a = accumulate(leftRows), b = accumulate(rightRows)
        const overlap = weightedOverlap(a, b, a.unpriced + a.missingFx, b.unpriced + b.missingFx)
        return { asOf, asset: asset ?? null, currency: currency ?? null, dimension, basis,
          ...overlap, left: { ...overlap.left, unpricedPositions: a.unpriced, unavailableConversions: a.missingFx, fxReferences: a.fxReferences },
          right: { ...overlap.right, unpricedPositions: b.unpriced, unavailableConversions: b.missingFx, fxReferences: b.fxReferences } }
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
    } catch (error) {
      if (error instanceof ScenarioError) return reply.code(422).send({ error: { code: error.message } })
      throw error
    }
  })

  app.get<{ Params: { portfolioId: string } }>(prefix + '/analytics/scope', {
    schema: { ...auth, tags: ['analytics'], summary: 'Discover accounts and denominations in selected financial evidence', params: portfolioParams },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const asOf = new Date().toISOString()
    const input = await loadEvidence(portfolioId, asOf)
    const accountKey = (venue: string, id: string) => JSON.stringify([venue, id])
    const accounts = new Map<string, { id: string; venue: string; assets: Map<string, Set<string>> }>()
    const register = (venue: string, id: string, asset?: string | null, evidence?: string) => {
      const key = accountKey(venue, id)
      let row = accounts.get(key)
      if (!row) {
        row = { id, venue, assets: new Map() }
        accounts.set(key, row)
      }
      if (asset && evidence && asset !== 'UNKNOWN') {
        const sources = row.assets.get(asset) ?? new Set<string>()
        sources.add(evidence)
        row.assets.set(asset, sources)
      }
    }
    for (const row of input.accounts) register(row.venue, row.account)
    for (const { adjusted } of input.records) register(adjusted.venue, adjusted.account)
    for (const { observation } of input.evidence) {
      register(observation.venue, observation.account, observation.asset, observation.type === 'mark'
        ? 'reference_mark' : observation.type === 'opening_inventory' ? 'inventory_declaration'
          : observation.instrument ? 'selected_position_activity' : 'selected_cash_activity')
      register(observation.venue, observation.account, observation.feeAsset, 'fee_denomination')
    }
    for (const row of input.positions) register(row.venue, row.account, row.asset, 'provider_position_snapshot')
    for (const row of input.balances) register(row.venue, row.account, row.asset, 'provider_balance_snapshot')
    return { asOf, status: input.truncated ? 'partial' : 'available',
      accounts: [...accounts.values()].sort((left, right) => left.venue.localeCompare(right.venue) || left.id.localeCompare(right.id))
        .map(({ id, venue, assets }) => ({ id, venue, assets: [...assets.keys()].sort(),
          assetEvidence: [...assets.keys()].sort().map((asset) => ({ asset, sources: [...assets.get(asset)!].sort() })) })) }
  })

  const conditionalQuery = z.object({
    account: z.string().min(1).max(160), venue: z.string().min(1).max(160),
    asOf: z.iso.datetime({ offset: true }), asset: z.string().min(1).max(80),
    yes: z.string().min(1).max(160), no: z.string().min(1).max(160),
    unitPayout: z.string().regex(/^\d{1,20}(?:\.\d{1,18})?$/),
  }).strict()
  app.post<{ Params: { portfolioId: string }; Body: unknown }>(prefix + '/analytics/conditional-settlement', {
    bodyLimit: 4096,
    schema: { ...auth, tags: ['analytics'], summary: 'Calculate an isolated user-declared binary payout',
      params: portfolioParams, body: { type: 'object' }, response: { 200: conditionalSettlementResponse } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const parsed = conditionalQuery.safeParse(request.body)
    if (!parsed.success || parsed.data.yes === parsed.data.no || new AnalyticalDecimal(parsed.data.unitPayout).lte(0)) {
      return reply.code(422).send({ error: { code: 'invalid_payout_declaration' } })
    }
    const { account, venue, asset, yes, no, unitPayout } = parsed.data
    const asOf = new Date(parsed.data.asOf).toISOString()
    const input = await loadEvidence(portfolioId, asOf, undefined, undefined, undefined, [account])
    if (input.truncated) return reply.code(422).send({ error: { code: 'provider_evidence_limit' } })
    if (!selectAccounts(input, account, venue)) return reply.code(422).send({ error: { code: 'invalid_analytics_accounts' } })
    const { evidence, context } = analyticalContext(input, [account], asOf, asset, venue)
    const rows = replayAccounting(evidence, asOf).holdings.filter((row) => row.venue === venue && row.asset === asset
      && (row.instrument === yes || row.instrument === no) && new AnalyticalDecimal(row.quantity).gt(0))
    return { context, scope: 'user_declared_contract_known_selected_quantities',
      quantityCoverage: !rows.length ? 'unavailable' : rows.every((row) => row.quantityStatus === 'reconstructed_from_declaration')
        ? 'reconstructed_from_declaration' : 'known_partial_quantities',
      declaration: { venue, yes, no, unitPayout },
      holdings: rows.map(({ instrument, quantity, quantityStatus }) => ({ instrument, quantity, quantityStatus })),
      result: rows.length ? settlementRisk([{ id: 'declared', yes, no, unitPayout, asset, legs: rows.map((row) => ({
        account, venue, instrument: row.instrument, quantity: row.quantity, mark: row.markStatus === 'estimated' ? row.mark : null,
      })) }], []) : { status: 'unavailable', reason: 'no_matching_selected_positions' } }
  })

  const stressBody = z.object({ asset: z.string().min(1).max(80).optional(), currency: reportingCurrency.optional(), accounts: z.string().max(4000).optional(),
    venue: z.string().min(1).max(160).optional(), underlying: z.enum(underlyingAssets),
    scenarios: z.array(stressScenario).min(1).max(6) }).strict()
  app.post<{ Params: { portfolioId: string }; Body: unknown }>(prefix + '/analytics/underlying-stress', {
    bodyLimit: 8192, config: { rateLimit: { max: 6, timeWindow: '1 minute' } },
    schema: { ...auth, tags: ['analytics'], summary: 'Contractual payoff of reviewed underlying-mapped markets under hypothetical underlying prices',
      params: portfolioParams, body: { type: 'object' } },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    if (!stress) return reply.code(503).send({ error: { code: 'underlying_context_disabled' } })
    const body = stressBody.safeParse(request.body)
    if (!body.success) return reply.code(422).send({ error: { code: 'invalid_stress_scenario' } })
    const asOf = new Date().toISOString()
    const mappings = await database.select().from(underlyingMarketMappings).where(and(eq(underlyingMarketMappings.underlying, body.data.underlying),
      lte(underlyingMarketMappings.reviewedAt, new Date(asOf)))).limit(201)
    if (mappings.length > 200) return reply.code(422).send({ error: { code: 'underlying_mapping_limit' } })
    let spot: { rate: string; observedAt: string } | undefined
    const openings = new Map<string, { rate: string; observedAt: string } | null>()
    try {
      await stress.budget?.reserve('coingecko')
      spot = (await readUnderlyingReferences(stress.coingecko, AbortSignal.timeout(8000))).find((row) => row.asset === body.data.underlying)
      const starts = [...new Set(mappings.filter((row) => ['close_up', 'close_down'].includes(row.condition) && row.observationStartsAt
        && row.observationStartsAt.toISOString() <= asOf && (!row.observationEndsAt || row.observationEndsAt.toISOString() > asOf))
        .map((row) => row.observationStartsAt!.toISOString()))].slice(0, 5)
      for (const start of starts) {
        await stress.budget?.reserve('coingecko')
        const point = await readUnderlyingAt(stress.coingecko, body.data.underlying, new Date(start), AbortSignal.timeout(8000))
        for (const row of mappings) if (row.observationStartsAt?.toISOString() === start) openings.set(row.marketId, point)
      }
    } catch (error) {
      return reply.code(error instanceof Error && error.message === 'provider_budget_exceeded' ? 429 : 502)
        .send({ error: { code: error instanceof Error && error.message === 'provider_budget_exceeded' ? 'provider_budget_exceeded' : 'underlying_reference_unavailable' } })
    }
    if (!spot || Date.now() - Date.parse(spot.observedAt) > 3_600_000) return reply.code(422).send({ error: { code: 'underlying_spot_unavailable' } })
    const current = spot
    let computed
    try {
      computed = await database.transaction(async (tx) => {
        const input = await loadEvidence(portfolioId, asOf, undefined, tx, undefined, body.data.accounts?.split(','))
        if (input.tracking.truncated) throw new ScenarioError('analytics_replay_limit')
        if (input.truncated) throw new ScenarioError('provider_evidence_limit')
        const accounts = selectAccounts(input, body.data.accounts, body.data.venue)
        if (!accounts) throw new ScenarioError('invalid_analytics_accounts')
        const state = replayAccounting(analyticalContext(input, accounts, asOf, body.data.asset ?? '', body.data.venue).evidence, asOf)
        // Every native settlement asset with an open position is its own payoff bucket; nothing is netted across assets natively.
        const assets = body.data.asset ? [body.data.asset] : [...new Set(state.holdings
          .filter((row) => row.asset !== 'UNKNOWN' && new Decimal(row.quantity).gt(0)).map((row) => row.asset))].sort()
        if (!assets.length) throw new ScenarioError('no_open_positions')
        if (assets.length > 6) throw new ScenarioError('settlement_asset_limit')
        const bucketFor = async (asset: string) => {
          const inputs = await loadExposureInputs(tx, portfolioId, asOf, asset, body.data, [], { input, state })
          const instrumentRows = inputs.response.exposure.instruments
          // Reviewed mappings are recorded on native markets; a Demo or Scenario copy inherits its exact native mapping.
          const copies = nativeToSimulation(await simulationNatives(tx, [...new Set(instrumentRows.flatMap((row) => row.market ? [row.market] : []))]))
          const effective = mappings.flatMap((row) => [{ row, market: row.marketId }, ...(copies.get(row.marketId) ?? []).map((market) => ({ row, market }))])
          const mapped = new Set(effective.map((entry) => entry.market))
          const exposed = instrumentRows.filter((row) => row.market !== null && mapped.has(row.market))
          const basis = new Map(inputs.state.holdings.filter((row) => row.asset === asset)
            .map((row) => [JSON.stringify([row.venue, row.account, row.instrument]), row.basis] as const))
          const baseline = inputs.response.settlement.result
          const runs = body.data.scenarios.map((scenario) => {
            const determinations = effective.map(({ row, market }) => {
              const assumption = scenario.contractAssumptions?.[market] ?? scenario.contractAssumptions?.[row.marketId]
              return { ...determine({ market, underlying: row.underlying as typeof underlyingAssets[number],
                condition: row.condition as Parameters<typeof determine>[0]['condition'], threshold: row.threshold, observationStartsAt: row.observationStartsAt,
                observationEndsAt: row.observationEndsAt, requiredTouchSeconds: row.requiredTouchSeconds, yesOutcome: row.yesOutcome as 'condition_true' | 'condition_false' },
              { ...scenario, contractAssumptions: assumption ? { [market]: assumption } : {} }, current.rate, new Date(asOf), openings.get(row.marketId)?.rate ?? null),
              ...(market === row.marketId ? {} : { nativeMarket: row.marketId }) }
            })
            const overrides = new Map(determinations.flatMap((item) => item.outcome ? [[item.market, item.outcome] as const] : []))
            const analysis = analyzeExposure(inputs.state, asset, inputs.response.context.accounts, inputs.metadata, inputs.rules, inputs.effective.edges,
              inputs.effective.graph, inputs.effective.graphLimit, inputs.response.context.accountIdentities, inputs.canonicalKeys, overrides)
            const result = analysis.settlement.result
            const exact = result.status === 'exact' ? result : null
            const worst = exact ? positionPayoffs(exact.worst.contributions, basis) : null
            const best = exact ? positionPayoffs(exact.best.contributions, basis) : null
            const net = (rows: typeof worst) => rows && rows.every((row) => row.net !== null)
              ? rows.reduce((sum, row) => sum.plus(row.net!), new Decimal(0)).toFixed() : null
            return { label: scenario.label, scenario, determinations, settlement: result,
              positions: worst && best ? { worst, best } : null,
              netOfBasis: { worst: net(worst), best: net(best), basis: 'payout_minus_open_position_cost_basis' },
              comparison: { baselineWorst: baseline.status === 'exact' ? baseline.worst.payout : null, scenarioWorst: exact?.worst.payout ?? null,
                baselineBest: baseline.status === 'exact' ? baseline.best.payout : null, scenarioBest: exact?.best.payout ?? null,
                worstChange: baseline.status === 'exact' && exact ? new Decimal(exact.worst.payout).minus(baseline.worst.payout).toFixed() : null,
                referenceChange: exact?.worst.changeFromReference ?? null } }
          })
          return { asset, context: inputs.response.context, baseline, scenarios: runs,
            exposureByUnderlying: { underlying: body.data.underlying, positions: exposed.length,
              knownMarkedValue: exposed.reduce((sum, row) => sum.plus(row.knownMarketValue ?? 0), new Decimal(0)).toFixed(),
              unmarkedPositions: exposed.filter((row) => row.knownMarketValue === null).length,
              unmappedPositions: instrumentRows.length - exposed.length },
            evidence: { settlement: inputs.response.settlementEvidenceRevision, snapshot: inputs.response.snapshotRevision, catalog: inputs.response.catalogRevision } }
        }
        const buckets: Array<Awaited<ReturnType<typeof bucketFor>>> = []
        for (const asset of assets) buckets.push(await bucketFor(asset))
        const common = { asOf, underlying: body.data.underlying, basis: 'contractual_payoff_under_stated_conditions',
          probability: 'not_a_forecast',
          spot: { ...current, source: 'coingecko', methodology: 'indicative_market_reference' },
          openingReferences: [...openings].map(([market, point]) => ({ market, reference: point })),
          mappings: mappings.map((row) => ({ market: row.marketId, condition: row.condition, threshold: row.threshold,
            observationStartsAt: row.observationStartsAt?.toISOString() ?? null, observationEndsAt: row.observationEndsAt?.toISOString() ?? null,
            requiredTouchSeconds: row.requiredTouchSeconds, yesOutcome: row.yesOutcome, settlementSource: row.settlementSource, review: row.review,
            reviewedAt: row.reviewedAt.toISOString() })) }
        let payload
        if (body.data.asset) {
          const [only] = buckets
          payload = { ...common, asset: only!.asset, context: only!.context, exposureByUnderlying: only!.exposureByUnderlying,
            baseline: only!.baseline, scenarios: only!.scenarios, evidence: only!.evidence }
        } else {
          const currency = body.data.currency ?? 'USD'
          const rates = await loadFx(tx, asOf, asOf, { assets, currency, mode: 'knowledge' })
          const consolidated = body.data.scenarios.map((scenario, index) => {
            const at = (pick: (run: typeof buckets[number]['scenarios'][number]) => string | null) =>
              reportAmounts(rates, buckets.map((bucket) => ({ asset: bucket.asset, value: pick(bucket.scenarios[index]!) })), currency, asOf)
            const worst = at((run) => run.comparison.scenarioWorst)
            const best = at((run) => run.comparison.scenarioBest)
            const worstNet = at((run) => run.netOfBasis.worst)
            const bestNet = at((run) => run.netOfBasis.best)
            const unavailable = buckets.filter((bucket) => bucket.scenarios[index]!.comparison.scenarioWorst === null).map((bucket) => bucket.asset)
            const fxMissing = worst.components.filter((row) => row.value !== null && row.reportingValue === null).map((row) => row.asset)
            return { label: scenario.label, currency,
              worst: worst.completeValue, best: best.completeValue, worstNetOfBasis: worstNet.completeValue, bestNetOfBasis: bestNet.completeValue,
              financialIncomplete: unavailable, fxIncomplete: fxMissing,
              // Buckets are solved separately: reviewed relationships between undetermined markets in different
              // settlement assets are not joined, so the sum of bucket extremes bounds the joint extreme.
              methodology: 'sum_of_settlement_asset_bucket_extremes_at_point_in_time_reference',
              jointness: 'worst_is_lower_bound_best_is_upper_bound_across_buckets',
              references: worst.components.map((row) => ({ asset: row.asset, availability: row.reference.availability, rate: row.reference.rate })) }
          })
          payload = { ...common, asset: null, assets, buckets, consolidated,
            evidence: { buckets: buckets.map((bucket) => ({ asset: bucket.asset, ...bucket.evidence })), fx: digest(rates.map((row) => row.revision).sort()) } }
        }
        const revision = digest({ request: body.data, spot: current, openings: [...openings], evidence: payload.evidence, mappings: payload.mappings, asOf })
        return { revision, payload }
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
    } catch (error) {
      if (error instanceof ScenarioError) return reply.code(422).send({ error: { code: error.message } })
      throw error
    }
    // The run is frozen after the read-only snapshot commits; an identical revision reads back the existing run.
    const { revision, payload } = computed
    const [stored] = await database.insert(underlyingStressRuns).values({ portfolioId, revision, request: body.data, result: { ...payload, revision } })
      .onConflictDoNothing().returning({ id: underlyingStressRuns.id })
    const id = stored?.id ?? (await database.select({ id: underlyingStressRuns.id }).from(underlyingStressRuns)
      .where(and(eq(underlyingStressRuns.portfolioId, portfolioId), eq(underlyingStressRuns.revision, revision))).limit(1))[0]?.id ?? null
    return { id, revision, ...payload }
  })

  app.get<{ Params: { portfolioId: string; runId: string } }>(prefix + '/analytics/underlying-stress/:runId', {
    schema: { ...auth, tags: ['analytics'], summary: 'Read back a frozen underlying stress run unchanged' },
  }, async (request, reply) => {
    const { portfolioId, runId } = request.params
    if (!await owned(portfolioId, request.principalId!) || !z.uuid().safeParse(runId).success) return reply.code(404).send(missing)
    const [run] = await database.select().from(underlyingStressRuns).where(and(eq(underlyingStressRuns.id, runId),
      eq(underlyingStressRuns.portfolioId, portfolioId))).limit(1)
    if (!run) return reply.code(404).send(missing)
    return { id: run.id, frozen: true, createdAt: run.createdAt.toISOString(), request: run.request, ...run.result }
  })

  app.get<{ Params: { portfolioId: string }; Querystring: { asOf?: string; view?: 'summary' | 'detail' } }>(prefix + '/accounting', {
    schema: {
      ...auth, tags: ['accounting'], summary: 'Replay confirmed financial evidence through an optional event-time cutoff',
      params: portfolioParams,
      querystring: { type: 'object', properties: { asOf: { type: 'string', format: 'date-time' }, view: { enum: ['summary', 'detail'] } } },
    },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const requested = request.query.asOf
    if (requested && !z.iso.datetime({ offset: true }).safeParse(requested).success) return reply.code(422).send({ error: { code: 'invalid_valuation_cutoff' } })
    const asOf = requested ? new Date(requested).toISOString() : new Date().toISOString()
    if (requested && Date.parse(asOf) <= Date.now()) markReusable(request)
    const input = await loadEvidence(portfolioId, asOf)
    if (input.truncated) return reply.code(422).send({ error: { code: 'provider_evidence_limit' } })
    const result = replay(input, asOf)
    const accountCoverage = input.accounts.map(({ account, venue, kind }) => ({
      account, venue, kind, externalAccountCompleteness: 'unverified',
      historyAvailability: kind === 'file_import' ? 'user_evidence' :
        input.coverage.some((scope) => scope.account === account && scope.status === 'partial') ? 'provider_partial' : 'provider_unverified',
      observedState: input.positions.some((position) => position.account === account)
        || input.balances.some((balance) => balance.account === account) ? 'reported_snapshot_available' : 'unavailable',
      replayEvidence: result.events.some((event) => event.account === account) ? 'available' : 'unavailable',
    }))
    const { events, ledger, discrepancies, ...summary } = result
    const coverage = { providerEvidencePresent: input.rawEvidence.some((item) => 'providerAccountId' in item),
      providerCoverage: input.coverage, accountCoverage, discrepancyCount: discrepancies.length }
    if (request.query.view === 'summary') return { ...summary, ...coverage }
    return { ...summary, ...coverage, events, ledger, discrepancies,
      activityEvidence: input.activityEvidence, snapshots: compareSnapshots(input, asOf) }

  })

  app.get<{ Params: { portfolioId: string }; Querystring: { from: string; through: string; currency?: string } }>(prefix + '/accounting/history', {
    schema: {
      ...auth, tags: ['accounting'], summary: 'Replay daily portfolio valuations over an inclusive UTC range',
      params: portfolioParams,
      querystring: { type: 'object', required: ['from', 'through'], properties: {
        currency: { type: 'string' }, from: { type: 'string', format: 'date' }, through: { type: 'string', format: 'date' },
      } },
    },
  }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    const day = 86_400_000
    const start = Date.parse(request.query.from + 'T00:00:00.000Z')
    const end = Date.parse(request.query.through + 'T00:00:00.000Z')
    const days = (end - start) / day + 1
    if (!Number.isInteger(days) || days < 1 || days > 31) {
      return reply.code(422).send({ error: { code: 'valuation_range_limit' } })
    }
    const input = await loadEvidence(portfolioId, new Date(end + day - 1).toISOString(), undefined, undefined, undefined, undefined, new Date(start).toISOString(), true)
    if (input.truncated || input.tracking.truncated || input.evidence.length * days > 100_000) return reply.code(422).send({ error: { code: 'valuation_work_limit' } })
    const selectedCurrency = reportingCurrency.optional().safeParse(request.query.currency)
    if (!selectedCurrency.success) return reply.code(422).send({ error: { code: 'invalid_reporting_currency' } })
    const [preference] = selectedCurrency.data ? await database.select({ fiatSource: users.fiatReferenceSource, stablecoinSource: users.stablecoinReferenceSource })
      .from(users).where(eq(users.id, request.principalId!)).limit(1) : []
    const rates = selectedCurrency.data ? await loadFx(database, new Date(start).toISOString(), new Date(end + day - 1).toISOString(),
      { assets: [...new Set(input.evidence.map(({ observation }) => observation.asset))], currency: selectedCurrency.data, mode: 'retrospective' }) : []
    const points = Array.from({ length: days }, (_, index) => {
      const asOf = new Date(start + (index + 1) * day - 1).toISOString()
      const state = replay(input, asOf)
      return { asOf, status: state.status, portfolioScope: state.portfolioScope, discrepancyCount: state.discrepancies.length, balances: state.cash,
        ...(selectedCurrency.data ? { reporting: reportAmounts(rates,
          state.cash.map((row) => ({ asset: row.asset, value: row.referencePortfolioValue })), selectedCurrency.data, asOf, { ...preference, mode: 'retrospective' }) } : {}) }
    })
    return { method: 'weighted_average', points }

  })
  const valuationCache = new Map<string, { revision: string; prepared: ReturnType<typeof prepareAccounting> }>()
  /**
   * The canonical valuation of one portfolio at a request instant (or its authorized capture). Shared by the valuation
   * read and readiness, so readiness judges exactly the marks and FX the figures use.
   */
  const buildValuation = async (tx: Parameters<Parameters<Database['transaction']>[0]>[0], portfolioId: string, principalId: string,
    query: { asset?: string | undefined; currency?: string | undefined }, requested: number | null) => {
      const now = requested !== null ? new Date(requested).toISOString() : new Date().toISOString()
      const [sample] = publicDemoCapturedValuation ? await tx.select({ demo: portfolios.demo }).from(portfolios)
        .where(and(eq(portfolios.id, portfolioId), eq(portfolios.ownerId, principalId))).limit(1) : []
      const approved = sample?.demo?.dataset
      const capturedAt = approved?.evidenceKind === 'authorized_capture' && approved.capturedAt <= now ? approved.capturedAt : null
      const asOf = capturedAt ?? now
      const input = await loadEvidence(portfolioId, asOf, undefined, tx)
      if (input.truncated || input.tracking.truncated) return null
      const financial = input.evidence.filter((row) => (!row.marketReference || row.observation.terminalMarketReference || row.marketReference.method === 'catalog_presence_unverified') && row.observation.timestamp <= asOf)
      const financialRevision = digest([financial.filter((row) => row.observation.type !== 'mark' || row.observation.simulatedResolution),
        input.positions.map(({ mark: _mark, markAt: _time, ...row }) => ({ ...row, observedAt: row.observedAt.toISOString() })),
        input.balances.map((row) => ({ ...row, observedAt: row.observedAt.toISOString() }))])
      const preparedRevision = digest(financial)
      const overlays = input.tracking.evidence.filter((row) => row.marketReference && !row.observation.terminalMarketReference && row.marketReference.method !== 'catalog_presence_unverified')
      const marketRevision = digest([financial.filter((row) => row.observation.type === 'mark' && !row.observation.simulatedResolution),
        input.positions.map((row) => [row.instrument, row.mark, row.markAt?.toISOString()]),
        input.tracking.evidence, [...input.tracking.reportedMarks.values()].map((row) => row.revision).sort()])
      const cached = valuationCache.get(portfolioId)
      const prepared = cached?.revision === preparedRevision ? cached.prepared : prepareAccounting(financial, asOf)
      valuationCache.delete(portfolioId)
      valuationCache.set(portfolioId, { revision: preparedRevision, prepared })
      if (valuationCache.size > 10) valuationCache.delete(valuationCache.keys().next().value!)
      const catalogAvailabilityChanged = financial.some((row) => row.marketReference?.method === 'catalog_presence_unverified')
      const state = (catalogAvailabilityChanged ? null : prepared(asOf, overlays)) ?? replayAccounting(input.evidence, asOf)
      const exposure = query.asset ? (await loadExposureInputs(tx, portfolioId, asOf, query.asset, {}, [], { input, state })).response : null
      const [preference] = await tx.select({ currency: users.reportingCurrency, fiatSource: users.fiatReferenceSource, stablecoinSource: users.stablecoinReferenceSource }).from(users)
        .where(eq(users.id, principalId)).limit(1)
      const currency = query.currency ?? preference?.currency ?? 'USD'
      const mode = capturedAt ? 'retrospective' as const : 'knowledge' as const
      const fxPreference = { ...preference, mode }
      const assets = [...new Set([...state.cash.map((row) => row.asset), ...state.holdings.map((row) => row.asset), ...(query.asset ? [query.asset] : [])])]
      const rates = await loadFx(tx, asOf, asOf, { assets, currency, mode })
      const ratesByAsset = new Map(assets.map((asset) => [asset, selectRate(rates, asset, currency, asOf, fxPreference).rate]))
      const convert = (asset: string, amount: string | null) => convertAmount(amount, ratesByAsset.get(asset) ?? null)
      const scope = (row: { account: string; venue: string; asset: string }) => JSON.stringify([row.venue, row.account, row.asset])
      const selected = new Set(state.cash.map(scope))
      const missingObserved = hasUnrepresentedAccounts(input, asOf) || [...input.positions, ...input.balances].some((row) => !row.asset
        || !selected.has(scope({ ...row, asset: row.asset })))
      const reporting = reportAmounts(rates, state.cash.map((row) => ({ asset: row.asset, value: row.portfolioValue })), currency, asOf, fxPreference)
      const qualified = { ...reporting, completeValue: missingObserved ? null : reporting.completeValue,
        coverage: missingObserved || reporting.completeValue === null ? 'partial_or_unavailable' : 'selected_reconstructed_buckets' }
      const known = reportAmounts(rates, state.cash.map((row) => ({ asset: row.asset, value: row.balance }))
        .concat(state.holdings.filter((row) => new Decimal(row.quantity).gt(0)).map((row) => ({ asset: row.asset, value: row.marketValue }))),
        currency, asOf, fxPreference)
      const trackedHoldings = state.holdings.filter((row) => new Decimal(row.quantity).gt(0))
      const trackedHoldingsReporting = trackedHoldings.length ? reportAmounts(rates,
        trackedHoldings.map((row) => ({ asset: row.asset, value: row.quantityStatus === 'partial' ? null : row.marketValue })), currency, asOf, fxPreference) : null
      const trackedGains = Object.fromEntries((['grossUnrealized', 'netUnrealized', 'grossRealized', 'netRealized'] as const)
        .map((metric) => [metric, state.holdings.length ? reportAmounts(rates,
          state.holdings.map((row) => ({ asset: row.asset, value: row.trackedPerformance[metric] })), currency, asOf, fxPreference) : null]))
      const independentlyObserved = exposure && query.asset ? reportAmounts(rates,
        [{ asset: query.asset, value: exposure.reportedExposure.knownCombinedSubtotal }], currency, asOf, fxPreference) : null
      const cash = state.cash.map((row) => ({ ...row, reporting: {
        balance: convert(row.asset, row.balance), portfolioValue: convert(row.asset, row.portfolioValue),
      } }))
      const holdings = state.holdings.map((row) => ({ ...row, reporting: {
        basis: convert(row.asset, row.trackedPerformance.feeInclusiveBasis),
        value: convert(row.asset, row.quantityStatus === 'partial' ? null : row.marketValue),
        unrealized: convert(row.asset, row.trackedPerformance.netUnrealized),
      } }))
      const result = { status: state.status, cash, holdings,
        reporting: { ...qualified, reconstructedKnownSubtotal: known.knownSubtotal,
          observedSelectedAssetSubtotal: independentlyObserved?.knownSubtotal ?? null,
          trackedHoldings: trackedHoldingsReporting, trackedGains },
        fxRevision: reporting.revision,
        ...(exposure ? { exposure, accountFreshness: input.coverage, demoMarketCoverage: input.demoCapture?.trackingCoverage ?? [] } : {}) }
      const exposureDigest = exposure ? { ...exposure, context: { ...exposure.context, asOf: null } } : null
      const revision = digest([financialRevision, marketRevision, state.status, cash, holdings,
        qualified, known.revision, known.knownSubtotal, trackedHoldingsReporting, trackedGains, independentlyObserved, exposureDigest, exposure ? input.coverage : null, exposure ? input.demoCapture?.trackingCoverage : null])
      return { capturedAt, state, input, currency, ratesByAsset, assets, revision,
        response: { asOf, valuationClock: capturedAt ? 'authorized_capture' : 'request_time', financialRevision, marketRevision, revision, ...result } }
  }
  app.get<{ Params: { portfolioId: string }; Querystring: unknown }>(prefix + '/tracking/valuation', { schema: { ...auth, params: portfolioParams } }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    // `asOf` pins a request-time valuation to an earlier instant (at most a day back), so the same valuation can be read in
    // another reporting currency while tracking keeps moving. Evidence is selected as known at that instant.
    const query = z.object({ asset: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/).optional(), currency: reportingCurrency.optional(),
      asOf: z.iso.datetime({ offset: true }).optional() }).strict().safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_tracking_scope' } })
    const requested = query.data.asOf ? Date.parse(query.data.asOf) : null
    if (requested !== null && (requested > Date.now() || requested < Date.now() - 86_400_000)) return reply.code(422).send({ error: { code: 'invalid_tracking_scope' } })
    return database.transaction(async (tx) => {
      const built = await buildValuation(tx, portfolioId, request.principalId!, query.data, requested)
      if (!built) return reply.code(422).send({ error: { code: 'valuation_work_limit' } })
      // A Sample valued at its authorized capture depends only on stored evidence, so it is reusable under its snapshot.
      if (built.capturedAt) markReusable(request)
      reply.header('etag', '"' + built.revision + '"').header('cache-control', 'private, no-cache')
      if (request.headers['if-none-match'] === '"' + built.revision + '"') return reply.code(304).send()
      return built.response
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  // Readiness of the portfolio's current figures, from the acquisition state of the markets it holds. Shared tracking
  // state only (no other owner's records); a captured Sample is valued at its fixed capture and is always ready.
  app.get<{ Params: { portfolioId: string }; Querystring: unknown }>(prefix + '/tracking/readiness', { schema: { ...auth, params: portfolioParams } }, async (request, reply) => {
    const { portfolioId } = request.params
    if (!await owned(portfolioId, request.principalId!)) return reply.code(404).send(missing)
    if (publicDemoCapturedValuation) {
      const [sample] = await database.select({ demo: portfolios.demo }).from(portfolios).where(eq(portfolios.id, portfolioId)).limit(1)
      if (sample?.demo?.dataset?.evidenceKind === 'authorized_capture') {
        return { asOf: sample.demo.dataset.capturedAt, state: 'ready', clock: 'authorized_capture', markets: null, held: null, recovery: null }
      }
    }
    const query = z.object({ currency: reportingCurrency.optional() }).strict().safeParse(request.query ?? {})
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_tracking_scope' } })
    reply.header('cache-control', 'no-store')
    return database.transaction(async (tx) => {
      const built = await buildValuation(tx, portfolioId, request.principalId!, { currency: query.data.currency }, null)
      if (!built) return reply.code(422).send({ error: { code: 'valuation_work_limit' } })
      const { state, input, currency, ratesByAsset, assets } = built
      const instrumentsEverHeld = [...new Set(input.evidence.flatMap(({ observation }) => observation.instrument
        && observation.type !== 'mark' ? [observation.instrument] : []))]
      return { ...await portfolioReadiness(tx, portfolioId, { holdings: state.holdings, cashBuckets: state.cash.length, currency,
        fxMissing: assets.filter((asset) => ratesByAsset.get(asset) == null),
        completeValue: built.response.reporting.completeValue != null, instruments: instrumentsEverHeld,
        assets: [...new Set(input.evidence.map(({ observation }) => observation.asset))] }, new Date(built.response.asOf)),
      clock: 'request_time', valuationRevision: built.revision, tracker: { running: trackerRunning() } }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  })

  const reconcilePortfolioDemand = async (portfolioId: string, asOf = new Date().toISOString()) => reconcileHoldingDemand(acquisitionDatabase, portfolioId, async (tx) => {
    const input = await loadEvidence(portfolioId, asOf, undefined, tx)
    const state = replayAccounting(input.evidence.filter((row) => row.observation.type !== 'mark'), asOf)
    if (!input.truncated && !input.tracking.truncated && input.resolutions.some((row) => row.acquisition === 'paper')) {
      const [workspace] = await tx.select({ archivedAt: portfolios.archivedAt }).from(portfolios).where(eq(portfolios.id, portfolioId)).limit(1)
      if (workspace && !workspace.archivedAt) await persistPaperPostings(tx, portfolioId, input.evidence, state, asOf)
    }
    const canonical = canonicalInstrumentKeys(input.evidence, asOf)
    const disabled = new Set(input.accounts.filter((row) => row.disabledAt && row.kind !== 'file_import' && !row.externalId.startsWith('simulation:')).map((row) => row.account))
    const holdings = state.holdings.filter((row) => !disabled.has(row.account)
      && (new Decimal(row.quantity).gt(0) || new Decimal(row.pendingQuantity).gt(0))
      && canonical.has(instrumentKey(row, row.instrument))).map((row) => row.instrument)
    const eligibleRuns = new Map(input.coverage.filter((row) => row.entity === 'positions' && row.lastSuccessfulSyncAt
      && row.lastSuccessfulSyncAt.toISOString() <= asOf && (row.lastAttemptStatus === 'complete' || row.venue === 'kalshi'))
      .map((row) => [row.account, row.lastSuccessfulRunId]))
    const reported = input.positions.filter((row) => !disabled.has(row.account) && row.asset && new Decimal(row.quantity).gt(0)
      && eligibleRuns.get(row.account) === row.syncRunId
      && Date.parse(asOf) - row.observedAt.getTime() <= 86_400_000).map((row) => row.instrument)
    return { instrumentIds: [...new Set([...holdings, ...reported])], demo: input.demoCapture, complete: !input.truncated }
  })

  // History-gap detection for one portfolio: held days without a qualified market observation, and missing daily FX.
  // It only enqueues durable recovery work; acquisition happens in the background runner.
  const detectHistoryGaps = async (portfolioId: string, asOf = new Date().toISOString()) => {
    const input = await acquisitionDatabase.transaction((tx) => loadEvidence(portfolioId, asOf, undefined, tx),
      { isolationLevel: 'repeatable read', accessMode: 'read only' })
    if (input.truncated || input.tracking.truncated) return null
    const executions = input.evidence.filter((row) => row.observation.type !== 'mark' || row.observation.terminalMarketReference)
    const inception = executions.map((row) => row.observation.timestamp).sort()[0]
    if (!inception) return null
    const market = await detectMarketGaps(acquisitionDatabase, executions, asOf)
    const hourly = await detectHourlyGaps(acquisitionDatabase, executions, asOf)
    const fx = await detectFxGaps(acquisitionDatabase, [...new Set(executions.map((row) => row.observation.asset))], inception, asOf)
    return { market, hourly, fx }
  }

  return Object.assign(reconcilePortfolioDemand, { detectHistoryGaps })

}
