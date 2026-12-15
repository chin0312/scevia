import { isLiveReferenceSource, liveReferenceExpired } from '../tracking/freshness.js'
import { lifecycleAt } from '../tracking/lifecycle.js'
import { createPaperPortfolio, paperCreation, type PaperOpening } from '../accounting/paper.js'
import { fxReferenceSource, loadFx, reportAmounts, reportingCurrency, selectRate } from '../fx/reference.js'
import { Decimal } from 'decimal.js'
import { randomBytes } from 'node:crypto'
import { evaluationResponse, comparisonResponse } from '../scenarios/contracts.js'
import { publicSelection, selectPublicOutcome } from '../scenarios/public-market.js'
import { and, count, desc, eq, inArray, lte } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { digest } from '../accounting/decisions.js'
import type { Database } from '../db/client.js'
import { portfolioScenarios as scenarios, portfolioScenarioBundles as bundles, instruments, markets, portfolios, sharedMarketObservations, users } from '../db/schema.js'
import { JOINT, type JointSettlementInput } from '../scenarios/engine.js'
import { jointSettlement } from '../analytics/exposure.js'
import { consolidatedPayoffs, unavailablePayoffs } from '../scenarios/payoffs.js'
import { evaluate, validateScenarioOperations, validateInstrumentIdentities, ScenarioError, type ScenarioBaseline, type ScenarioInput, type ScenarioInstrument } from '../scenarios/engine.js'

const id = z.string().trim().min(1).max(200)
const bucketId = z.string().min(1).max(450)
const cashAmount = z.string().regex(/^\d{1,20}(?:\.\d{1,18})?$/)
const fraction = cashAmount.refine((value) => /^(?:0+(?:\.\d+)?|0*1(?:\.0+)?)$/.test(value))
const time = z.iso.datetime({ offset: true })
const sourceCommon = {
  reportingCurrency: reportingCurrency.optional(),
  asset: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/), asOf: time,
  catalog: z.array(z.uuid()).max(250).default([]),
  publicOutcomes: z.array(publicSelection).max(6).default([]),
  local: z.array(z.object({ id: id.refine((value) => value.startsWith('local:') && value.length <= 160), mark: cashAmount.nullable() }).strict()).max(250).default([]),
}
const source = z.discriminatedUnion('mode', [
  z.object({ ...sourceCommon, mode: z.literal('actual'), accounts: z.array(id.refine((value) => !value.includes(','))).min(1).max(100),
    venue: id.optional(), sourcePortfolioId: z.uuid().optional(), useReportedKalshiSnapshot: z.boolean().optional() }).strict(),
  z.object({ ...sourceCommon, mode: z.literal('scratch'), buckets: z.array(z.object({
    id, venue: id, account: id, cash: cashAmount,
  }).strict()).min(1).max(100) }).strict(),
])
export type BaselineSource = z.infer<typeof source>

const fee = z.union([
  z.object({ mode: z.literal('fixed'), value: cashAmount }).strict(),
  z.object({ mode: z.literal('rate'), value: fraction }).strict(),
  z.object({ mode: z.enum(['excluded', 'unavailable']) }).strict(),
  z.object({ mode: z.literal('provider'), role: z.enum(['maker', 'taker']) }).strict(),
])
const input = z.object({
  scope: z.literal('tracked_holdings').optional(),
  weightBasis: z.enum(['complete_account', 'tracked_holdings', 'tracked_with_virtual_cash']).optional(),
  hypotheticalBuckets: z.array(z.object({ id: bucketId.refine((value) => value.startsWith('hypothetical:')),
    venue: id, account: id, asset: sourceCommon.asset, startingCapital: cashAmount }).strict()).max(100).optional(),
  operations: z.array(z.object({ bucket: bucketId, instrument: id,
    kind: z.enum(['buy', 'sell', 'exit', 'target_quantity', 'buy_notional', 'target_weight']),
    amount: cashAmount.optional(), price: cashAmount, fee, abstract: z.boolean().optional(),
  }).strict().superRefine((op, ctx) => {
    if (op.kind === 'exit' ? op.amount !== undefined : op.amount === undefined) ctx.addIssue({ code: 'custom', message: 'invalid_operation_amount' })
    if (op.kind === 'target_weight' && op.amount !== undefined && !fraction.safeParse(op.amount).success) {
      ctx.addIssue({ code: 'custom', message: 'invalid_target_weight' })
    }
  })).max(250).default([]),
  funding: z.array(z.object({ bucket: bucketId, added: cashAmount, withdrawn: cashAmount.optional(), assumedCash: cashAmount.optional() }).strict()).max(100).default([]),
  marks: z.array(z.object({ instrument: id, price: cashAmount }).strict()).max(250).default([]),
  rules: z.array(z.object({ id: id.max(160), yes: id, no: id, asset: sourceCommon.asset.optional(),
    unitPayout: cashAmount.optional() }).strict()).max(100).default([]),
  constraints: z.array(z.object({ left: id, right: id, kind: z.enum(['equivalent', 'exclusive', 'implies']) }).strict()).max(250).default([]),
  outcomes: z.array(z.object({ group: id, winner: z.enum(['yes', 'no']) }).strict()).max(100).default([]),
}).strict()
const name = z.string().trim().min(1).max(120)
const revision = z.number().int().min(1)
const create = z.object({ name, source, input, baselineToken: z.string().length(64).optional() }).strict()
const update = z.object({ name: name.optional(), revision, input: input.optional() }).strict()
const rebase = z.object({ revision, asOf: time, previewToken: z.string().length(64).optional(), copyName: name.optional(), input: input.optional() }).strict()
const revisionOnly = z.object({ revision }).strict()
const instrumentSelection = z.object({ catalog: sourceCommon.catalog, local: sourceCommon.local, publicOutcomes: sourceCommon.publicOutcomes })
const extend = instrumentSelection.extend({ revision, input: input.optional() }).strict()
const previewExtension = instrumentSelection.extend({ baselineToken: z.string().length(64) }).strict()
const evaluation = z.union([z.object({ source, input }).strict(), z.object({ baselineToken: z.string().length(64), input }).strict(), z.object({ scenarioId: z.uuid(), input: input.optional() }).strict()])
const ids = z.object({ scenarioIds: z.array(z.uuid()).min(2).max(8) }).strict()
export type FrozenDenominationScenario = {
  components: Array<{ source: BaselineSource; baseline: ScenarioBaseline; input: ScenarioInput }>
  reportingBasis?: { currency: string; asOf: string; references: Record<string, ReturnType<typeof selectRate>> }
  assumedUsdPerUnit?: Partial<Record<'USDC' | 'PUSD' | 'JUPUSD', string>> | undefined
}

type Scope = { portfolioId: string; scenarioId?: string }
type Read = Pick<Database, 'select' | 'selectDistinctOn' | 'execute'>

const assumptionDigest = ({ operations, ...assumptions }: ScenarioInput) => digest({
  ...assumptions, execution: operations.map(({ bucket, instrument, price, fee }) => ({ bucket, instrument, price, fee }))
    .sort((left, right) => left.bucket.localeCompare(right.bucket) || left.instrument.localeCompare(right.instrument)),
})
function baselineChanges(previous: ScenarioBaseline, candidate: ScenarioBaseline) {
  const changed = <T,>(before: T[], after: T[], identity: (row: T) => string) => {
    const left = new Map(before.map((row) => [identity(row), row]))
    const right = new Map(after.map((row) => [identity(row), row]))
    return [...new Set([...left.keys(), ...right.keys()])].sort().flatMap((id) => {
      const from = left.get(id) ?? null
      const to = right.get(id) ?? null
      return digest(from) === digest(to) ? [] : [{ id, before: from, after: to }]
    })
  }
  return { holdings: changed(previous.holdings, candidate.holdings, (row) => JSON.stringify([row.bucket, row.originalInstrument ?? row.instrument])),
    cash: changed(previous.buckets, candidate.buckets, (row) => row.id), instruments: changed(previous.instruments, candidate.instruments, (row) => row.id),
    rules: changed(previous.rules, candidate.rules, (row) => row.id),
    constraintsChanged: digest(previous.constraints) !== digest(candidate.constraints),
    aliasesChanged: digest(previous.instrumentAliases ?? {}) !== digest(candidate.instrumentAliases ?? {}) }
}

function settlementCoverage(result: ReturnType<typeof run>['settlement']['verified']['result']) {
  if (result.status === 'no_open_exposure') return [result.status]
  return [result.status, 'reason' in result ? result.reason : null, 'components' in result ? result.components : null]
}

function comparisonDimensions(rows: Array<{ baseline: ScenarioBaseline; input: ScenarioInput; result: ReturnType<typeof run> }>) {
  const same = (project: (row: typeof rows[number]) => unknown) => rows.every((row) => digest(project(row)) === digest(project(rows[0]!)))
  return {
    sameFinancialBaseline: same(({ baseline }) => [baseline.mode, baseline.asOf, baseline.asset, baseline.buckets,
      baseline.holdings.map(({ mark: _mark, markAt: _markAt, trackedPerformance: _trackedPerformance, ...holding }) => holding)]),
    sameAccountScope: same(({ baseline, input }) => [baseline.buckets.map(({ id, venue, account }) => [id, venue, account]),
      (input.hypotheticalBuckets ?? []).map(({ id, venue, account, asset }) => [id, venue, account, asset])]),
    sameActualValuationReferences: same(({ baseline }) => baseline.holdings.map((row) => {
      const fallback = row.mark === undefined ? baseline.instruments.find((item) => item.id === row.instrument) : undefined
      return [row.bucket, row.instrument, row.mark ?? fallback?.mark ?? null, row.markAt ?? fallback?.markAt ?? null]
    })),
    sameValuationAssumptions: same(({ baseline, input }) => [baseline.asOf,
      baseline.instruments.flatMap(({ id, mark, markAt, markSource }) => mark === null ? [] : [[id, mark, markAt, markSource]]),
      input.marks.map((row) => ({ ...row, instrument: baseline.instrumentAliases?.[row.instrument] ?? row.instrument }))
        .sort((a, b) => a.instrument.localeCompare(b.instrument))]),
    sameFeeAssumptions: same(({ baseline, input }) => input.operations.map(({ bucket, instrument, fee }) => {
      const id = baseline.instrumentAliases?.[instrument] ?? instrument
      const schedule = fee.mode === 'provider' ? baseline.instruments.find((row) => row.id === id)?.feeSchedule : undefined
      return { bucket, id, fee: 'value' in fee ? { ...fee, value: new Decimal(fee.value).toFixed() } : fee,
        schedule: schedule ? { version: schedule.version, rate: new Decimal(schedule.rate).toFixed(), denomination: schedule.denomination, source: schedule.source, ...('makerRate' in schedule ? { makerRate: schedule.makerRate } : {}) } : null }
    }).sort((a, b) => a.bucket.localeCompare(b.bucket) || a.id.localeCompare(b.id))),
    sameCapitalBudget: rows.every((row) => row.result.weightBudget !== null && row.result.weightBudget === rows[0]!.result.weightBudget)
      && same(({ baseline, result }) => [baseline.asset, result.bridge.addedCapital, result.bridge.withdrawnCapital]),
    sameFundingAssumptions: same(({ input }) => [input.funding, input.hypotheticalBuckets ?? []]),
    sameFeeMethodology: same(({ baseline, input }) => [...new Set(input.operations.map(({ instrument, fee }) => {
      const id = baseline.instrumentAliases?.[instrument] ?? instrument
      const schedule = baseline.instruments.find((row) => row.id === id)?.feeSchedule
      return fee.mode === 'provider' ? digest([fee.mode, fee.role, schedule?.version ?? 'unavailable', schedule?.denomination]) : fee.mode
    }))].sort()),
    sameSettlementScope: same(({ baseline, input, result }) => [baseline.asset, baseline.rules, baseline.constraints, input.rules, input.constraints, input.outcomes,
      result.settlement.verified.coverage, result.settlement.verified.unsupported, settlementCoverage(result.settlement.verified.result), result.settlement.conditional.coverage,
      result.settlement.conditional.unsupported, settlementCoverage(result.settlement.conditional.result)]),
  }
}
const unique = (values: string[]) => new Set(values).size === values.length
function validateSource(value: BaselineSource) {
  if (!unique(value.catalog) || !unique(value.local.map((entry) => entry.id)) || value.catalog.length + value.local.length + value.publicOutcomes.length > 250
    || !unique(value.publicOutcomes.map((row) => row.assetIdType + row.assetId))
    || (value.mode === 'scratch' && (!unique(value.buckets.map((entry) => entry.id))
      || !unique(value.buckets.map((entry) => JSON.stringify([entry.venue, entry.account])))))) throw new ScenarioError('duplicate_baseline_input')
}

function run(baseline: ScenarioBaseline, changes: ScenarioInput) {
  const result = evaluate(baseline, changes)
  const conditional = result.settlement.conditional.result
  if (conditional.status === 'unavailable' && ['invalid_group_identity', 'invalid_group_outcomes', 'conflicting_instrument_assignment',
    'invalid_constraint', 'invalid_quantity', 'invalid_payout_unit', 'invalid_payoff_identity', 'incompatible_settlement_assets'].includes(conditional.reason)) {
    throw new ScenarioError(conditional.reason)
  }
  const basis = baseline.reportingBasis
  if (!basis) return result
  const convert = (value: string | null) => value === null || basis.reference.rate === null
    ? null : new Decimal(value).mul(basis.reference.rate).toFixed()
  return { ...result, reporting: { ...basis, startingValue: convert(result.bridge.startingValue), endingValue: convert(result.bridge.endingValue), trackedScope: result.trackedScope
    ? Object.fromEntries(Object.entries(result.trackedScope).map(([key, value]) => [key, convert(value)])) : null } }
}

export type RefreshPaperMarket = (provider: 'hyperliquid' | 'kalshi' | 'polymarket' | 'jupiter', market: string) => Promise<unknown>
export function registerScenarioRoutes(app: FastifyInstance, db: Database,
  owned: (portfolioId: string, ownerId: string) => Promise<boolean>,
  baseline: (tx: Read, portfolioId: string, source: BaselineSource, publicInstruments: ScenarioInstrument[]) => Promise<ScenarioBaseline>,
  resolvePublic?: (url: string, type: import('../scenarios/public-market.js').PublicSelection['assetIdType'], assetId?: string) => Promise<unknown>, refreshPaperMarket?: RefreshPaperMarket) {
  const path = '/portfolios/:portfolioId/scenarios'
  const previews = new Map<string, { portfolioId: string; source: BaselineSource; baseline: ScenarioBaseline; expires: number }>()
  const previewLimit = 64
  const previewLifetime = 15 * 60_000
  const capture = async (portfolioId: string, value: BaselineSource, frozenPublic?: ScenarioInstrument[]) => {
    validateSource(value)
    const [collection] = await db.select({ owner: portfolios.ownerId, independent: portfolios.simulationOnly })
      .from(portfolios).where(eq(portfolios.id, portfolioId)).limit(1)
    if (!collection) throw new ScenarioError('scenario_source_unavailable')
    const sourceId = value.mode === 'actual' ? value.sourcePortfolioId ?? portfolioId : portfolioId
    if (value.mode === 'actual' && (collection.independent || sourceId !== portfolioId)) {
      const [eligible] = await db.select({ id: portfolios.id }).from(portfolios)
        .where(and(eq(portfolios.id, sourceId), eq(portfolios.ownerId, collection.owner), eq(portfolios.simulationOnly, false))).limit(1)
      if (!eligible) throw new ScenarioError('scenario_source_unavailable')
    }
    if (!frozenPublic && value.publicOutcomes.length && !resolvePublic) throw new ScenarioError('provider_live_disabled')
    const pending = new Map<string, Promise<unknown>>()
    const requiresDemoIdentity = !frozenPublic && value.asset === 'PUSD' && value.publicOutcomes.length > 0
    const [demoOwner] = requiresDemoIdentity ? await db.select({ demo: portfolios.demo }).from(portfolios)
      .where(eq(portfolios.id, sourceId)).limit(1) : []
    const resolved = frozenPublic ?? await Promise.all(value.publicOutcomes.map(async (selection) => {
      const key = selection.assetIdType === 'kalshi_outcome' ? 'kalshi:' + selection.url + ':' + selection.assetId : 'polymarket:' + selection.url
      if (!pending.has(key)) pending.set(key, resolvePublic!(selection.url, selection.assetIdType, selection.assetId))
      const market = await pending.get(key)
      const asOf = new Date(value.asOf).toISOString()
      if (requiresDemoIdentity && demoOwner?.demo && selection.assetIdType !== 'kalshi_outcome') {
        if (selection.captureCurrentQuote) throw new ScenarioError('demo_pusd_quote_requires_captured_reference')
        const identified = selectPublicOutcome(market, selection, 'USDC', asOf)
        const exact = demoOwner.demo.dataset.markets.some((row) => row.provider === 'polymarket' && row.asset === 'PUSD'
          && row.nativeMarket === identified.nativeMarket && row.outcomes.some((leg) => leg.instrument === identified.nativeInstrument))
        if (!exact) throw new ScenarioError('public_market_asset_mismatch')
        const { feeSchedule: _fees, markSource: _markSource, ...identity } = identified
        return { ...identity, settlementAsset: 'PUSD', mark: null, markAt: null, latestPrice: null, latestPriceAt: null }
      }
      return selectPublicOutcome(market, selection, value.asset, asOf)
    }))
    return db.transaction(async (tx) => {
      const frozen = await baseline(tx, sourceId, value, resolved)
      validateInstrumentIdentities(frozen.instruments)
      const [preference] = await tx.select({ currency: users.reportingCurrency, fiatSource: users.fiatReferenceSource,
        stablecoinSource: users.stablecoinReferenceSource }).from(users).where(eq(users.id, collection.owner)).limit(1)
      const currency = value.reportingCurrency ?? preference?.currency ?? 'USD'
      const asOf = new Date(value.asOf).toISOString()
      const rates = await loadFx(tx, asOf, asOf, { assets: [value.asset], currency })
      frozen.reportingBasis = { currency, asOf, reference: selectRate(rates, value.asset, currency, asOf, preference) }
      return frozen
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  }
  const find = async (portfolioId: string, scenarioId: string) => (await db.select().from(scenarios)
    .where(and(eq(scenarios.portfolioId, portfolioId), eq(scenarios.id, scenarioId))).limit(1))[0]
  const save = (portfolioId: string, value: { name: string; source: BaselineSource; baseline: ScenarioBaseline; input: ScenarioInput }) =>
    db.transaction(async (tx) => {
      await tx.select({ id: portfolios.id }).from(portfolios).where(eq(portfolios.id, portfolioId)).for('update')
      const [total] = await tx.select({ count: count() }).from(scenarios).where(eq(scenarios.portfolioId, portfolioId))
      if (total!.count >= 50) throw new ScenarioError('scenario_count_limit')
      const [saved] = await tx.insert(scenarios).values({ portfolioId, ...value }).returning()
      return saved
    })
  function route<S extends z.ZodType>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', suffix: string, schema: S,
    handler: (scope: Scope, body: z.infer<S>, reply: FastifyReply, query: unknown) => Promise<unknown>, response?: object) {
    for (const [base, independent] of [[path, false], ['/simulations/:portfolioId/scenarios', true]] as const) {
    app.route<{ Params: Scope; Body: unknown }>({ method, url: base + suffix, bodyLimit: 196_608,
      // Zod validates the original body in the handler so AJV cannot strip fields from alternate union branches.
      validatorCompiler: ({ httpPart }) => (value) => {
        if (httpPart !== 'params') return { value }
        const params = z.object({ portfolioId: z.uuid(), scenarioId: z.uuid().optional() }).safeParse(value)
        return params.success ? { value: params.data } : { error: new Error('invalid_scenario_scope') }
      },
      schema: { tags: ['scenarios'], security: [{ bearerAuth: [] }], params: { type: 'object',
        properties: { portfolioId: { type: 'string', format: 'uuid' }, scenarioId: { type: 'string', format: 'uuid' } } },
      ...(response ? { response: { 200: response } } : {}),
      ...(method === 'GET' || method === 'DELETE' ? {} : { body: z.toJSONSchema(schema, { target: 'draft-7', unrepresentable: 'any', io: 'input', override: ({ jsonSchema }) => { delete jsonSchema.default } }) }) },
      handler: async (request, reply) => {
        const scope = request.params
        if (independent) {
          const [row] = await db.select({ id: portfolios.id }).from(portfolios).where(and(eq(portfolios.id, scope.portfolioId),
            eq(portfolios.ownerId, request.principalId!), eq(portfolios.simulationOnly, true))).limit(1)
          if (!row) return notFound(reply)
        } else if (!await owned(scope.portfolioId, request.principalId!)) return notFound(reply)
        const parsed = schema.safeParse(request.body)
        if (!parsed.success) return reply.code(422).send({ error: { code: 'invalid_scenario_input' } })
        try {
          return await handler(scope, parsed.data, reply, request.query)
        } catch (error) {
          if (error instanceof ScenarioError) return reply.code(422).send({ error: { code: error.message } })
          throw error
        }
      },
    })
    }
  }
  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: { code: 'not_found' } })
  const stale = (reply: FastifyReply) => reply.code(409).send({ error: { code: 'scenario_revision_changed' } })

  route('GET', '', z.undefined(), async ({ portfolioId }) => ({ items: await db.select({
    id: scenarios.id, name: scenarios.name, revision: scenarios.revision, createdAt: scenarios.createdAt, updatedAt: scenarios.updatedAt,
  }).from(scenarios).where(eq(scenarios.portfolioId, portfolioId)).orderBy(desc(scenarios.updatedAt)).limit(50) }))
  route('GET', '/:scenarioId', z.undefined(), async ({ portfolioId, scenarioId }, _, reply) =>
    await find(portfolioId, scenarioId!) ?? notFound(reply))
  const pinPreview = (portfolioId: string, value: BaselineSource, frozen: ScenarioBaseline) => {
    const now = Date.now()
    if (previews.size >= previewLimit) previews.delete(previews.keys().next().value!)
    const baselineToken = randomBytes(32).toString('hex')
    previews.set(baselineToken, { portfolioId, source: value, baseline: frozen, expires: now + previewLifetime })
    return { ...frozen, baselineToken, baselineSource: value }
  }
  const readPreview = (portfolioId: string, token: string) => {
    const preview = previews.get(token)
    if (!preview || preview.portfolioId !== portfolioId) throw new ScenarioError('baseline_preview_unavailable')
    if (preview.expires <= Date.now()) {
      previews.delete(token)
      throw new ScenarioError('baseline_preview_expired')
    }
    return preview
  }
  route('POST', '/baseline', source, async ({ portfolioId }, value) =>
    pinPreview(portfolioId, value, await capture(portfolioId, value)))
  route('POST', '/baseline/instruments', previewExtension, async ({ portfolioId }, value) => {
    const preview = readPreview(portfolioId, value.baselineToken)
    const extended = await extendBaseline(portfolioId, preview, value)
    return pinPreview(portfolioId, extended.source, extended.baseline)
  })
  route('POST', '', create, async ({ portfolioId }, value, reply) => {
    const preview = value.baselineToken ? readPreview(portfolioId, value.baselineToken) : undefined
    if (preview && digest(preview.source) !== digest(value.source)) throw new ScenarioError('baseline_preview_source_changed')
    const frozen = preview?.baseline ?? await capture(portfolioId, value.source)
    run(frozen, value.input)
    return reply.code(201).send(await save(portfolioId, { name: value.name, source: value.source, input: value.input, baseline: frozen }))
  })
  route('PATCH', '/:scenarioId', update, async ({ portfolioId, scenarioId }, changes, reply) => {
    const current = await find(portfolioId, scenarioId!)
    if (!current) return notFound(reply)
    if (current.revision !== changes.revision) return stale(reply)
    const next = changes.input ?? current.input
    run(current.baseline, next)
    const [row] = await db.update(scenarios).set({ name: changes.name ?? current.name, input: next, updatedAt: new Date(), revision: changes.revision + 1 })
      .where(and(eq(scenarios.portfolioId, portfolioId), eq(scenarios.id, current.id), eq(scenarios.revision, changes.revision))).returning()
    return row ?? stale(reply)
  })
  route('POST', '/:scenarioId/delete', revisionOnly, async ({ portfolioId, scenarioId }, changes, reply) => {
    if (!await find(portfolioId, scenarioId!)) return notFound(reply)
    const [row] = await db.delete(scenarios).where(and(eq(scenarios.portfolioId, portfolioId), eq(scenarios.id, scenarioId!),
      eq(scenarios.revision, changes.revision))).returning({ id: scenarios.id })
    return row ? reply.code(204).send() : stale(reply)
  })
  route('POST', '/:scenarioId/duplicate', z.object({ name }).strict(), async ({ portfolioId, scenarioId }, value, reply) => {
    const current = await find(portfolioId, scenarioId!)
    if (!current) return notFound(reply)
    return reply.code(201).send(await save(portfolioId, { name: value.name, source: current.source, baseline: current.baseline, input: current.input }))
  })
  route('POST', '/evaluate', evaluation, async ({ portfolioId }, value, reply) => {
    if ('baselineToken' in value) return run(readPreview(portfolioId, value.baselineToken).baseline, value.input)
    if ('source' in value) return run(await capture(portfolioId, value.source), value.input)
    const current = await find(portfolioId, value.scenarioId)
    if (!current) return notFound(reply)
    return run(current.baseline, value.input ?? current.input)
  }, evaluationResponse)
  const denominationEvaluation = z.object({
    components: z.array(z.object({ baselineToken: z.string().length(64), input }).strict()).min(1).max(4),
    reportingCurrency: reportingCurrency.optional(),
    reportingSource: fxReferenceSource.optional(),
    assumedUsdPerUnit: z.partialRecord(z.enum(['USDC', 'PUSD', 'JUPUSD']), cashAmount.refine((value) => new Decimal(value).gt(0))).optional(),
  }).strict()
  async function freezeDenominations(portfolioId: string, value: z.infer<typeof denominationEvaluation>): Promise<FrozenDenominationScenario> {
    const [preference] = await db.select({ currency: users.reportingCurrency, fiatSource: users.fiatReferenceSource, stablecoinSource: users.stablecoinReferenceSource }).from(portfolios)
      .innerJoin(users, eq(users.id, portfolios.ownerId)).where(eq(portfolios.id, portfolioId)).limit(1)
    const currency = value.reportingCurrency ?? preference?.currency ?? 'USD'
    const frozen: FrozenDenominationScenario = {
      components: value.components.map(({ baselineToken, input: edits }) => {
        const { baseline, source } = readPreview(portfolioId, baselineToken)
        return { source, baseline, input: edits }
      }).sort((left, right) => left.baseline.asset.localeCompare(right.baseline.asset)),
      assumedUsdPerUnit: value.assumedUsdPerUnit,
    }
    frozen.reportingBasis = await reportingBasis(frozen, currency, { ...preference, source: value.reportingSource })
    return frozen
  }
  /** Reference rates for every asset of a frozen scenario into `currency`, at the scenario's own frozen cutoff. */
  async function reportingBasis(frozen: FrozenDenominationScenario, currency: string, options: Parameters<typeof selectRate>[4]) {
    const asOf = frozen.components[0]!.baseline.asOf
    const assets = [...new Set(['USD', ...frozen.components.map((item) => item.baseline.asset)])]
    const references = await loadFx(db, asOf, asOf, { assets, currency })
    return { currency, asOf, references: Object.fromEntries(assets.map((asset) => [asset, selectRate(references, asset, currency, asOf, options)])) }
  }
  function evaluateDenominations(frozen: FrozenDenominationScenario) {
    const components = frozen.components.map(({ baseline, input: edits }) => run(baseline, edits))
    if (!unique(components.map((row) => row.asset))) throw new ScenarioError('duplicate_scenario_denomination')
    if (!components.every((row) => row.baselineAsOf === components[0]!.baselineAsOf)) throw new ScenarioError('scenario_cutoff_mismatch')
    if (!components.every((row) => row.mode === components[0]!.mode)) throw new ScenarioError('scenario_starting_point_mismatch')
    const rates: Record<string, string> = { ...frozen.assumedUsdPerUnit, USD: '1' }
    const comparable = components.every((row) => row.bridge.endingValue !== null && row.additionalCapitalRequired === '0' && rates[row.asset])
    const Report = Decimal.clone({ precision: 70 })
    const basis = frozen.reportingBasis
    const refRate = (asset: string) => {
      const assumed = frozen.assumedUsdPerUnit?.[asset as 'USDC' | 'PUSD' | 'JUPUSD']
      const usd = basis?.references['USD']?.rate
      return assumed ? usd ? new Report(assumed).mul(usd).toFixed() : null : basis?.references[asset]?.rate ?? null
    }
    const converted = (field: (item: typeof components[number]) => string | null) => {
      if (!components.every((item) => refRate(item.asset) !== null && field(item) !== null)) return null
      return components.reduce((sum, item) => sum.plus(new Report(field(item)!).mul(refRate(item.asset)!)), new Report(0)).toFixed()
    }
    const endingValue = components.every((item) => item.additionalCapitalRequired === '0') ? converted((item) => item.bridge.endingValue) : null
    const investmentGain = endingValue === null ? null : converted((item) => {
      const bridge = item.bridge
      return bridge.endingValue === null || bridge.startingValue === null || bridge.addedCapital === null || bridge.withdrawnCapital === null
        ? null : new Report(bridge.endingValue).minus(bridge.startingValue).minus(bridge.addedCapital).plus(bridge.withdrawnCapital).toFixed()
    })
    // One settlement enumeration across every asset of the scenario, in the reporting currency: each asset's groups pay
    // its reference rate per unit, reviewed logic across assets is applied once, and cash is converted at the same rates.
    const jointRange = (view: 'before' | 'verified' | 'conditional') => {
      const parts = components.map((item) => ({ asset: item.asset, rate: refRate(item.asset),
        joint: (item.settlement[view] as unknown as Record<symbol, JointSettlementInput | undefined>)[JOINT] }))
      const blocked = parts.find((part) => !part.joint || part.joint.unavailable)
      if (blocked) return { status: 'unavailable' as const, reason: blocked.joint?.unavailable ?? 'settlement_input_unavailable' }
      if (parts.some((part) => part.rate === null)) return { status: 'unavailable' as const, reason: 'missing_fx_reference' }
      const cash = parts.reduce((sum, part) => sum.plus(new Report(part.joint!.cash!).mul(part.rate!)), new Report(0))
      if (parts.every((part) => part.joint!.groups.every((group) => !group.legs.length))) {
        return { status: 'no_open_exposure' as const, cash: cash.toFixed(), worst: cash.toFixed(), best: cash.toFixed(), payoutWorst: '0', payoutBest: '0' }
      }
      const result = jointSettlement(parts.map((part) => ({ asset: part.asset, rate: part.rate, jointInputs: part.joint! })), basis!.currency)
      if (result.status !== 'exact') return { status: 'unavailable' as const, reason: 'reason' in result ? result.reason : 'joint_settlement_unavailable' }
      return { status: 'exact' as const, cash: cash.toFixed(), feasible: result.feasible, payoutWorst: result.worst.payout, payoutBest: result.best.payout,
        worst: cash.plus(result.worst.payout).toFixed(), best: cash.plus(result.best.payout).toFixed() }
    }
    // Payoffs by market and event for the whole scenario, consolidated across assets in the reporting currency.
    const jointPayoffs = (view: 'before' | 'verified' | 'conditional') => basis
      ? consolidatedPayoffs(components.map((item) => { const joint = (item.settlement[view] as unknown as Record<symbol, JointSettlementInput | undefined>)[JOINT]
        return { asset: item.asset, rate: refRate(item.asset), groups: joint?.groups ?? [], constraints: joint?.constraints ?? [], missing: joint?.missing ?? [],
          graphLimit: joint?.graphLimit ?? false, ...(joint?.payoff ? { payoff: joint.payoff } : {}) } }))
      : unavailablePayoffs('missing_fx_reference')
    const display = components.map((item) => {
      const rate = refRate(item.asset)
      const value = (amount: string | null) => rate === null || amount === null ? null : new Report(amount).mul(rate).toFixed()
      const events = (allocation: typeof item.allocation.before) => ({
        denominator: value(allocation.cashInclusiveEvent.denominator),
        rows: allocation.cashInclusiveEvent.rows.map((row) => ({ ...row, value: value(row.value),
          weight: rate === null ? null : row.weight })),
      })
      return { asset: item.asset, rate, events: { before: events(item.allocation.before), after: events(item.allocation.after) },
        conditionalCashInclusive: item.settlement.conditional.cashInclusive ? {
          best: value(item.settlement.conditional.cashInclusive.best), worst: value(item.settlement.conditional.cashInclusive.worst),
        } : null }
    })
    return {
      ...(basis ? { reporting: { ...basis, components: display, hypotheticalUsdOverrides: frozen.assumedUsdPerUnit ?? null,
        startingValue: converted((item) => item.bridge.startingValue), endingValue, investmentGain,
        trackedScope: components.some((item) => item.trackedScope) ? {
          startingHoldingsValue: converted((item) => item.trackedScope?.startingHoldingsValue ?? null),
          endingHoldingsValue: converted((item) => item.trackedScope?.endingHoldingsValue ?? null),
          hypotheticalStartingValue: converted((item) => item.trackedScope?.hypotheticalStartingValue ?? null),
          hypotheticalEndingValue: converted((item) => item.trackedScope?.hypotheticalEndingValue ?? null),
          grossChange: converted((item) => item.trackedScope?.grossChange ?? null),
          netChange: converted((item) => item.trackedScope?.netChange ?? null),
        } : null, fees: converted((item) => item.bridge.fees), hypotheticalRealized: converted((item) => item.hypotheticalRealized),
        payoffs: { before: jointPayoffs('before'), verified: jointPayoffs('verified'), conditional: jointPayoffs('conditional') } } } : {}),
      components, indicativeUsd: comparable ? { valuationBasis: 'assumed_reporting_conversion', rates,
        value: components.reduce((sum, row) => sum.plus(new Report(row.bridge.endingValue!).mul(rates[row.asset]!)), new Report(0)).toFixed(),
      } : null,
      fundingTransfers: false, jointSettlement: basis ? { currency: basis.currency, before: jointRange('before'), ...jointRange('verified'),
        verified: jointRange('verified'), conditional: jointRange('conditional') }
        : { status: 'unavailable', reason: 'reporting_basis_unavailable' },
    }
  }
  route('POST', '/evaluate-denominations', denominationEvaluation, async ({ portfolioId }, value) => {
    const frozen = await freezeDenominations(portfolioId, value)
    const result = evaluateDenominations(frozen)
    return { ...result, previewDigest: digest(frozen) }
  })

  const bundlePath = '/denomination-scenarios'
  const getBundle = async (portfolioId: string, scenarioId: string) => (await db.select().from(bundles)
    .where(and(eq(bundles.id, scenarioId), eq(bundles.portfolioId, portfolioId))).limit(1))[0]
  const saveBundle = async (portfolioId: string, title: string, frozen: FrozenDenominationScenario) => {
    evaluateDenominations(frozen)
    return db.transaction(async (tx) => {
      await tx.select({ id: portfolios.id }).from(portfolios).where(eq(portfolios.id, portfolioId)).for('update')
      const [total] = await tx.select({ count: count() }).from(bundles).where(eq(bundles.portfolioId, portfolioId))
      if (total!.count >= 50) throw new ScenarioError('scenario_count_limit')
      const [stored] = await tx.insert(bundles).values({ portfolioId, name: title, frozen }).returning()
      return stored
    })
  }
  const bundleUpdate = async (portfolioId: string, scenarioId: string, version: number, frozen: FrozenDenominationScenario) => {
    evaluateDenominations(frozen)
    return (await db.update(bundles).set({ frozen, revision: version + 1, updatedAt: new Date() })
      .where(and(eq(bundles.portfolioId, portfolioId), eq(bundles.id, scenarioId), eq(bundles.revision, version))).returning())[0]
  }
  const paperRequest = z.object({ name, inception: time, clientId: z.uuid(), revision, refreshReferences: z.boolean().optional() }).strict()
  for (const kind of ['single', 'bundle'] as const) for (const phase of ['preview', 'confirm'] as const) {
    const table = kind === 'single' ? scenarios : bundles
    const suffix = (kind === 'single' ? '' : bundlePath) + '/:scenarioId/paper/' + phase
    route('POST', suffix, paperRequest.extend({ previewDigest: z.string().length(64).optional() }).strict(),
      async ({ portfolioId, scenarioId }, value, reply) => {
        const saved = kind === 'single' ? await find(portfolioId, scenarioId!) : await getBundle(portfolioId, scenarioId!)
        if (!saved) return notFound(reply)
        if (value.revision !== saved.revision) return stale(reply)
        let inception = new Date(value.inception).toISOString()
        if (Date.parse(inception) > Date.now()) throw new ScenarioError('invalid_paper_inception')
        const components = 'frozen' in saved ? saved.frozen.components : [saved]
        const outputs = components.map(({ baseline, input }) => ({ baseline, result: run(baseline, input) }))
        const quoteIds = [...new Set(outputs.flatMap(({ result }) => result.positions.filter((row) => new Decimal(row.quantity).gt(0))
          .map((row) => row.instrument)))]
        if (value.refreshReferences && (quoteIds.length > 12 || quoteIds.some((id) => !z.uuid().safeParse(id).success))) {
          throw new ScenarioError('paper_conversion_refresh_scope_unsupported')
        }
        const catalog = value.refreshReferences && quoteIds.length ? await db.select({ instrument: instruments.id, id: markets.id,
          provider: markets.providerCode, native: markets.externalId, lifecycle: markets.lifecycle, asset: instruments.settlementAssetCode })
          .from(instruments).innerJoin(markets, eq(markets.id, instruments.marketId)).where(inArray(instruments.id, quoteIds)) : []
        if (value.refreshReferences && phase === 'preview') {
          if (!refreshPaperMarket) throw new ScenarioError('paper_conversion_refresh_unavailable')
          const venues = z.enum(['hyperliquid', 'kalshi', 'polymarket', 'jupiter'])
          for (const entry of new Map(catalog.map((row) => [row.id, row])).values()) {
            const venue = venues.safeParse(entry.provider)
            if (!venue.success || entry.native.startsWith('simulation:')) throw new ScenarioError('paper_conversion_refresh_scope_unsupported')
            try { await refreshPaperMarket(venue.data, entry.native) } catch { /* Only eligible persisted quotes are accepted below. */ }
          }
          inception = new Date().toISOString()
        }
        const at = new Date(inception)
        const journal = catalog.length ? await lifecycleAt(db, [...new Set(catalog.map((row) => row.id))], inception) : new Map()
        const quotes = sharedMarketObservations
        const current = catalog.length ? await db.selectDistinctOn([quotes.instrumentId]).from(quotes)
          .where(and(inArray(quotes.instrumentId, quoteIds), eq(quotes.method, 'book_midpoint'),
            lte(quotes.retrievedAt, at), lte(quotes.effectiveAt, at)))
          .orderBy(quotes.instrumentId, desc(quotes.effectiveAt), desc(quotes.retrievedAt), quotes.id) : []
        const marks = new Map(current.flatMap((row) => {
          const identity = catalog.find((entry) => entry.instrument === row.instrumentId)
          const latest = identity ? journal.get(identity.id)?.at(-1) : undefined
          const lifecycle = latest?.conflict ? null : latest?.lifecycle ?? identity?.lifecycle
          const observedAt = row.observedAt ?? row.effectiveAt
          return identity?.asset === row.asset && lifecycle === 'open' && isLiveReferenceSource(row.source)
            && !liveReferenceExpired(row, at) && observedAt <= at ? [[row.instrumentId,
              { price: new Decimal(row.price).toFixed(), revision: row.revision, asOf: observedAt.toISOString(), source: row.source }] as const] : []
        }))
        const opening = new Map<string, PaperOpening>()
        const available = new Map<string, { venue: string; asset: string; cash: Decimal }>()
        for (const { baseline, result } of outputs) {
          if (inception < baseline.asOf) throw new ScenarioError('invalid_paper_inception')
          const byBucket = new Map<string, string>()
          for (const row of result.funding) {
            const [bucket] = baseline.buckets.filter((entry) => entry.id === row.bucket)
            const venue = bucket?.tradingVenue ?? row.venue
            if (row.endingCash === null || row.shortfall === null || !new Decimal(row.shortfall).isZero() || new Decimal(row.endingCash).lt(0)) {
              throw new ScenarioError('paper_conversion_funding_unavailable')
            }
            const key = venue + ':' + baseline.asset
            byBucket.set(row.bucket, venue)
            const prior = available.get(key)
            available.set(key, { venue, asset: baseline.asset, cash: new Decimal(row.endingCash).plus(prior?.cash ?? 0) })
          }
          if (result.knownPending !== '0') throw new ScenarioError('paper_conversion_pending_entitlements')
          for (const position of result.positions) {
            if (new Decimal(position.quantity).isZero()) continue
            const identity = baseline.instruments.find((item) => item.id === position.instrument)
            const original = baseline.holdings.find((item) => item.bucket === position.bucket && item.instrument === position.instrument)
            const refreshed = marks.get(position.instrument)
            const reference = value.refreshReferences ? refreshed?.price : original?.mark ?? identity?.mark
            const observed = value.refreshReferences ? refreshed?.asOf : original?.markAt ?? identity?.markAt
            const venue = byBucket.get(position.bucket)
            const age = observed ? Date.parse(inception) - Date.parse(observed) : Infinity
            if (!venue || !identity || !z.uuid().safeParse(identity.id).success || identity.provider !== venue
              || identity.settlementAsset !== baseline.asset || !value.refreshReferences && identity.lifecycle !== 'open' || !reference || age < 0 || age > (venue === 'hyperliquid' ? 120_000 : 360_000)
              || position.quantityKnown === false || !value.refreshReferences && (identity.markSource === 'assumed_current_quote' || position.mark !== reference)) {
              throw new ScenarioError('paper_conversion_inception_reference_unavailable')
            }
            const key = venue + ':' + baseline.asset + ':' + identity.id
            const prior = opening.get(key)
            opening.set(key, { venue, asset: baseline.asset, instrumentId: identity.id,
              quantity: new Decimal(position.quantity).plus(prior?.quantity ?? 0).toFixed(),
              basis: new Decimal(position.quantity).mul(reference).plus(prior?.basis ?? 0).toFixed(), ...(refreshed ? { reference: refreshed } : {}) })
          }
        }
        const funding = [...available.values()].map((row) => ({ ...row, cash: row.cash.toFixed() }))
        const creation = paperCreation.safeParse({ name: value.name, inception, clientId: value.clientId, funding })
        if (!creation.success) throw new ScenarioError('paper_conversion_bucket_unsupported')
        const holdings = [...opening.values()]
        const previewDigest = digest([kind, scenarioId, saved.revision, creation.data, holdings])
        if (phase === 'preview') {
          const [preference] = await db.select({ currency: users.reportingCurrency, fiatSource: users.fiatReferenceSource, stablecoinSource: users.stablecoinReferenceSource })
            .from(users).innerJoin(portfolios, eq(portfolios.ownerId, users.id)).where(eq(portfolios.id, portfolioId)).limit(1)
          const currency = preference?.currency ?? 'USD'
          const assets = [...new Set(funding.map((row) => row.asset))]
          const nativeTotals = assets.map((asset) => {
            const cash = funding.filter((row) => row.asset === asset).reduce((sum, row) => sum.plus(row.cash), new Decimal(0))
            const positions = holdings.filter((row) => row.asset === asset).reduce((sum, row) => sum.plus(row.basis), new Decimal(0))
            return { asset, cash: cash.toFixed(), positions: positions.toFixed(), value: cash.plus(positions).toFixed() }
          })
          const rates = await loadFx(db, inception, inception, { assets, currency })
          return { previewDigest, sourceScenarioId: saved.id, sourceRevision: saved.revision, inception, funding, holdings, nativeTotals,
            reporting: reportAmounts(rates, nativeTotals, currency, inception, preference),
            methodology: value.refreshReferences ? 'fresh_inception_reference' : 'eligible_frozen_reference' }
        }
        if (value.previewDigest !== previewDigest) return stale(reply)
        const [sourcePortfolio] = await db.select({ owner: portfolios.ownerId }).from(portfolios).where(eq(portfolios.id, portfolioId)).limit(1)
        if (!sourcePortfolio) return notFound(reply)
        const created = await createPaperPortfolio(db, sourcePortfolio.owner, creation.data, holdings, {
          revision: previewDigest, identity: { scenarioId: saved.id, scenarioRevision: saved.revision, kind },
          stillCurrent: async (tx) => {
            const [row] = await tx.select({ id: table.id }).from(table).where(and(eq(table.id, scenarioId!),
              eq(table.portfolioId, portfolioId), eq(table.revision, saved.revision))).for('update')
            return !!row
          },
        })
        return created ? reply.code(201).send(created) : stale(reply)
      })
  }

  route('GET', bundlePath, z.undefined(), async ({ portfolioId }) => ({ items: await db.select({
    id: bundles.id, name: bundles.name, revision: bundles.revision, createdAt: bundles.createdAt, updatedAt: bundles.updatedAt,
  }).from(bundles).where(eq(bundles.portfolioId, portfolioId)).orderBy(desc(bundles.updatedAt)).limit(50) }))
  route('POST', bundlePath, denominationEvaluation.extend({ name, previewDigest: z.string().length(64) }),
    async ({ portfolioId }, value, reply) => {
      const frozen = await freezeDenominations(portfolioId, value)
      if (digest(frozen) !== value.previewDigest) return stale(reply)
      return reply.code(201).send(await saveBundle(portfolioId, value.name, frozen))
    })
  route('GET', bundlePath + '/:scenarioId', z.undefined(), async ({ portfolioId, scenarioId }, _, reply, query) => {
    const current = await getBundle(portfolioId, scenarioId!)
    if (!current) return notFound(reply)
    // `?currency=` re-expresses the saved scenario in another reporting currency at its own frozen cutoff. The saved
    // scenario, its frozen basis and its revision are unchanged.
    const requested = z.object({ currency: reportingCurrency.optional() }).strict().safeParse(query ?? {})
    if (!requested.success) return reply.code(422).send({ error: { code: 'invalid_scenario_input' } })
    const currency = requested.data.currency
    if (!currency || currency === current.frozen.reportingBasis?.currency) return { ...current, result: evaluateDenominations(current.frozen) }
    const [preference] = await db.select({ fiatSource: users.fiatReferenceSource, stablecoinSource: users.stablecoinReferenceSource }).from(portfolios)
      .innerJoin(users, eq(users.id, portfolios.ownerId)).where(eq(portfolios.id, portfolioId)).limit(1)
    const basis = await reportingBasis(current.frozen, currency, { ...preference })
    return { ...current, expressedIn: currency, result: evaluateDenominations({ ...current.frozen, reportingBasis: basis }) }
  })
  // Reopen a saved scenario for editing: each component's saved frozen baseline is pinned as a draft baseline (no new
  // capture, no newer prices). Edits are evaluated as drafts and saved back with PATCH at this revision.
  route('POST', bundlePath + '/:scenarioId/draft', z.object({}).strict(), async ({ portfolioId, scenarioId }, _, reply) => {
    const current = await getBundle(portfolioId, scenarioId!)
    if (!current) return notFound(reply)
    return { id: current.id, name: current.name, revision: current.revision,
      components: current.frozen.components.map((row) => ({ asset: row.baseline.asset, input: row.input,
        baseline: pinPreview(portfolioId, row.source, row.baseline) })) }
  })
  route('POST', bundlePath + '/:scenarioId/duplicate', z.object({ name }).strict(), async ({ portfolioId, scenarioId }, value, reply) => {
    const current = await getBundle(portfolioId, scenarioId!)
    return current ? reply.code(201).send(await saveBundle(portfolioId, value.name, current.frozen)) : notFound(reply)
  })
  route('POST', bundlePath + '/:scenarioId/delete', revisionOnly, async ({ portfolioId, scenarioId }, value, reply) => {
    if (!await getBundle(portfolioId, scenarioId!)) return notFound(reply)
    const [deleted] = await db.delete(bundles).where(and(eq(bundles.portfolioId, portfolioId),
      eq(bundles.id, scenarioId!), eq(bundles.revision, value.revision))).returning({ id: bundles.id })
    return deleted ? reply.code(204).send() : stale(reply)
  })
  const componentInputs = z.record(sourceCommon.asset, input).optional()
  function applyComponentInputs(frozen: FrozenDenominationScenario, edits: z.infer<typeof componentInputs>) {
    if (!edits) return frozen
    if (Object.keys(edits).some((asset) => !frozen.components.some((row) => row.baseline.asset === asset))) {
      throw new ScenarioError('unknown_scenario_denomination')
    }
    return { ...frozen, components: frozen.components.map((row) => ({ ...row, input: edits[row.baseline.asset] ?? row.input })) }
  }
  route('PATCH', bundlePath + '/:scenarioId', z.object({ revision, name: name.optional(), inputs: componentInputs, assumedUsdPerUnit: denominationEvaluation.shape.assumedUsdPerUnit.unwrap().nullable().optional() }).strict(),
    async ({ portfolioId, scenarioId }, value, reply) => {
      const current = await getBundle(portfolioId, scenarioId!)
      if (!current) return notFound(reply)
      if (current.revision !== value.revision) return stale(reply)
      if (value.name !== undefined && value.inputs === undefined && value.assumedUsdPerUnit === undefined) {
        // A rename keeps the frozen scenario and its result exactly as saved.
        return (await db.update(bundles).set({ name: value.name, revision: value.revision + 1, updatedAt: new Date() })
          .where(and(eq(bundles.portfolioId, portfolioId), eq(bundles.id, scenarioId!), eq(bundles.revision, value.revision))).returning())[0] ?? stale(reply)
      }
      const edited = applyComponentInputs(current.frozen, value.inputs)
      const frozen = value.assumedUsdPerUnit === undefined ? edited : { ...edited, assumedUsdPerUnit: value.assumedUsdPerUnit ?? undefined }
      const updated = await bundleUpdate(portfolioId, scenarioId!, value.revision, frozen)
      if (!updated || value.name === undefined) return updated ?? stale(reply)
      return (await db.update(bundles).set({ name: value.name }).where(and(eq(bundles.id, updated.id), eq(bundles.revision, updated.revision))).returning())[0] ?? stale(reply)
    })
  route('POST', bundlePath + '/:scenarioId/instruments', extend.extend({ asset: sourceCommon.asset }),
    async ({ portfolioId, scenarioId }, value, reply) => {
      const current = await getBundle(portfolioId, scenarioId!)
      if (!current) return notFound(reply)
      if (current.revision !== value.revision) return stale(reply)
      const target = current.frozen.components.find((row) => row.baseline.asset === value.asset)
      if (!target) throw new ScenarioError('unknown_scenario_denomination')
      const expanded = { ...await extendBaseline(portfolioId, target, value), input: value.input ?? target.input }
      const frozen = { ...current.frozen, components: current.frozen.components.map((row) => row === target ? expanded : row) }
      return await bundleUpdate(portfolioId, scenarioId!, value.revision, frozen) ?? stale(reply)
    })
  route('POST', bundlePath + '/compare', ids, async ({ portfolioId }, value, reply) => {
    if (!unique(value.scenarioIds)) throw new ScenarioError('duplicate_comparison_scenario')
    const rows = await db.select().from(bundles).where(and(eq(bundles.portfolioId, portfolioId), inArray(bundles.id, value.scenarioIds)))
    if (rows.length !== value.scenarioIds.length) return notFound(reply)
    const ordered = value.scenarioIds.map((id) => rows.find((row) => row.id === id)!)
    const compatibleAssets = ordered.every(({ frozen }) => digest(frozen.components.map((row) => row.baseline.asset))
      === digest(ordered[0]!.frozen.components.map((row) => row.baseline.asset)))
    return { compatibleAssets, sameReportingAssumptions: ordered.every(({ frozen }) =>
      digest([frozen.assumedUsdPerUnit ?? null, frozen.reportingBasis ?? null])
        === digest([ordered[0]!.frozen.assumedUsdPerUnit ?? null, ordered[0]!.frozen.reportingBasis ?? null])),
    compatibility: compatibleAssets ? ordered[0]!.frozen.components.map(({ baseline }, index) => ({
      asset: baseline.asset, ...comparisonDimensions(ordered.map(({ frozen }) => {
        const row = frozen.components[index]!
        return { ...row, result: run(row.baseline, row.input) }
      })),
    })) : [],
    items: ordered.map(({ id, name, revision, frozen }) => ({ id, name, revision, result: evaluateDenominations(frozen) })) }
  })
  const bundleRebases = new Map<string, { id: string; portfolioId: string; revision: number; frozen: FrozenDenominationScenario; expires: number }>()
  route('POST', bundlePath + '/:scenarioId/rebase', z.union([
    z.object({ revision, asOf: time, inputs: componentInputs }).strict(),
    z.object({ revision, previewToken: z.string().length(64) }).strict(),
  ]), async ({ portfolioId, scenarioId }, value, reply) => {
    const current = await getBundle(portfolioId, scenarioId!)
    if (!current) return notFound(reply)
    if (current.revision !== value.revision) return stale(reply)
    if ('previewToken' in value) {
      const pending = bundleRebases.get(value.previewToken)
      if (!pending || pending.expires <= Date.now() || pending.id !== scenarioId || pending.portfolioId !== portfolioId
        || pending.revision !== value.revision) return stale(reply)
      const updated = await bundleUpdate(portfolioId, scenarioId!, value.revision, pending.frozen)
      if (updated) bundleRebases.delete(value.previewToken)
      return updated ?? stale(reply)
    }
    if (current.frozen.components.some((row) => row.source.mode !== 'actual')) throw new ScenarioError('rebase_requires_actual_baseline')
    const draft = applyComponentInputs(current.frozen, value.inputs)
    const components = await Promise.all(draft.components.map(async (row) => {
      const source = { ...row.source, asOf: value.asOf }
      return { ...row, source, baseline: await capture(portfolioId, source, row.baseline.publicInstruments) }
    }))
    const candidate = { ...draft, components }
    const changes = components.map((row, index) => ({ asset: row.baseline.asset,
      ...baselineChanges(current.frozen.components[index]!.baseline, row.baseline) }))
    let result: ReturnType<typeof evaluateDenominations>
    try { result = evaluateDenominations(candidate) }
    catch (error) {
      if (!(error instanceof ScenarioError)) throw error
      return { previewToken: null, changes, conflict: error.message }
    }
    if (bundleRebases.size >= previewLimit) bundleRebases.delete(bundleRebases.keys().next().value!)
    const previewToken = randomBytes(32).toString('hex')
    bundleRebases.set(previewToken, { id: scenarioId!, portfolioId, revision: value.revision, frozen: candidate, expires: Date.now() + previewLifetime })
    return { previewToken, changes, result }
  })
  async function extendBaseline(portfolioId: string, current: { source: BaselineSource; baseline: ScenarioBaseline },
    value: z.infer<typeof instrumentSelection>) {
    const { catalog, local, publicOutcomes } = value
    if (!catalog.length && !local.length && !publicOutcomes.length) throw new ScenarioError('empty_instrument_extension')
    const updatedSource = { ...current.source, catalog: [...current.source.catalog, ...catalog],
      local: [...current.source.local, ...local], publicOutcomes: [...current.source.publicOutcomes, ...publicOutcomes] }
    validateSource(updatedSource)
    // Capture only new instrument evidence. Keep every original valuation, balance and rule pinned.
    const added = await capture(portfolioId, { mode: 'scratch', asset: current.baseline.asset, asOf: current.baseline.asOf,
      buckets: [{ id: 'catalog', account: 'catalog', venue: 'catalog', cash: '0' }], catalog, local, publicOutcomes })
    const original = current.baseline
    const instrumentMap = new Map(original.instruments.map((row) => [row.id, row]))
    for (const row of added.instruments) {
      const previous = instrumentMap.get(row.id)
      if (!previous) instrumentMap.set(row.id, row)
      else if (Object.values(added.instrumentAliases ?? {}).includes(row.id)) {
        instrumentMap.set(row.id, { ...row, ...previous, mark: previous.mark ?? row.mark, markAt: previous.mark === null ? row.markAt ?? null : previous.markAt ?? null,
          ...(previous.mark === null && row.markSource ? { markSource: row.markSource } : {}) })
      } else throw new ScenarioError('instrument_extension_conflict')
    }
    const instruments = [...instrumentMap.values()]
    if (instruments.length > 250 || !unique(instruments.map((row) => row.id))) throw new ScenarioError('instrument_extension_conflict')
    validateInstrumentIdentities(instruments)
    const originalIds = new Set([...original.rules.map((rule) => rule.id), ...(original.missingRules ?? [])])
    const newRules = added.rules.filter((rule) => !originalIds.has(rule.id))
    const missingRules = [...new Set([...(original.missingRules ?? []), ...(added.missingRules ?? []).filter((id) => !originalIds.has(id))])]
    const newIds = new Set([...newRules.map((rule) => rule.id), ...missingRules.filter((id) => !originalIds.has(id))])
    const rules = [...original.rules, ...newRules]
    const constraints = [...original.constraints, ...added.constraints.filter((edge) => newIds.has(edge.left) || newIds.has(edge.right))]
    if (rules.length + missingRules.length > 256 || constraints.length > 1000) throw new ScenarioError('instrument_extension_graph_limit')
    const expanded = { ...original, instruments, rules, constraints, missingRules,
      publicInstruments: [...(original.publicInstruments ?? original.instruments.filter((row) => (row.id.startsWith('polymarket:') || row.id.startsWith('kalshi:')))), ...(added.publicInstruments ?? [])],
      instrumentAliases: { ...original.instrumentAliases, ...added.instrumentAliases },
      reservedRules: [...new Map([...(added.reservedRules ?? []), ...(original.reservedRules ?? [])].map((row) => [row.id, row])).values()],
      settlementGraphLimited: original.settlementGraphLimited === true || added.settlementGraphLimited === true,
      revisions: { ...original.revisions, instrumentExtensions: digest([original.revisions, added.revisions, added.instruments]) } }
    return { source: updatedSource, baseline: expanded }
  }
  route('POST', '/:scenarioId/instruments', extend, async ({ portfolioId, scenarioId }, value, reply) => {
    const current = await find(portfolioId, scenarioId!)
    if (!current) return notFound(reply)
    if (current.revision !== value.revision) return stale(reply)
    const { source: updatedSource, baseline: expanded } = await extendBaseline(portfolioId, current, value)
    const changes = value.input ?? current.input
    run(expanded, changes)
    const [row] = await db.update(scenarios).set({ source: updatedSource, baseline: expanded, input: changes,
      revision: value.revision + 1, updatedAt: new Date() }).where(and(eq(scenarios.portfolioId, portfolioId),
      eq(scenarios.id, current.id), eq(scenarios.revision, value.revision))).returning()
    return row ?? stale(reply)
  })
  route('POST', '/:scenarioId/refresh-references', z.object({ revision, asOf: time }).strict(),
    async ({ portfolioId, scenarioId }, value, reply) => {
      const current = await find(portfolioId, scenarioId!)
      if (!current) return notFound(reply)
      if (current.revision !== value.revision) return stale(reply)
      if (current.source.mode !== 'scratch') throw new ScenarioError('reference_refresh_requires_scratch_baseline')
      const source = { ...current.source, asOf: value.asOf }
      const baseline = await capture(portfolioId, source)
      run(baseline, current.input)
      const [updated] = await db.update(scenarios).set({ source, baseline, revision: value.revision + 1, updatedAt: new Date() })
        .where(and(eq(scenarios.id, current.id), eq(scenarios.portfolioId, portfolioId), eq(scenarios.revision, value.revision))).returning()
      return updated ?? stale(reply)
    })
  route('POST', '/:scenarioId/rebase', rebase, async ({ portfolioId, scenarioId }, value, reply) => {
    const current = await find(portfolioId, scenarioId!)
    if (!current) return notFound(reply)
    if (current.revision !== value.revision) return stale(reply)
    if (current.source.mode !== 'actual') throw new ScenarioError('rebase_requires_actual_baseline')
    const updatedSource = { ...current.source, asOf: value.asOf,
      catalog: [...new Set([...current.source.catalog, ...current.baseline.instruments.filter((row) => z.uuid().safeParse(row.id).success)
        .map((row) => row.id)])] }
    const candidate = await capture(portfolioId, updatedSource, current.baseline.publicInstruments
      ?? current.baseline.instruments.filter((row) => (row.id.startsWith('polymarket:') || row.id.startsWith('kalshi:'))))
    const currentIds = new Set(candidate.instruments.map((row) => row.id))
    for (const instrument of current.baseline.instruments) {
      if (!currentIds.has(instrument.id) && instrument.id.startsWith('holding:')) {
        candidate.instruments.push({ id: instrument.id, mark: null })
      }
    }
    const changes = value.input ?? current.input
    const identityConflicts = changes.operations.flatMap((operation, operationIndex) => {
      const oldId = current.baseline.instrumentAliases?.[operation.instrument] ?? operation.instrument
      const old = current.baseline.holdings.find((row) => row.bucket === operation.bucket && row.instrument === oldId)
      if (!old) return []
      const replacement = candidate.holdings.find((row) => row.bucket === old.bucket
        && (row.originalInstrument ?? row.instrument) === (old.originalInstrument ?? old.instrument))
      const reason = replacement && replacement.instrument !== old.instrument ? 'instrument_association_changed'
        : !replacement && old.quantityObservation ? 'holding_no_longer_observed'
          : !replacement && operation.kind === 'exit' ? 'holding_already_closed' : null
      return reason ? [{ operationIndex, bucket: operation.bucket, instrument: operation.instrument, reason }] : []
    })
    const token = digest([current.id, current.revision, candidate, changes])
    if (!value.previewToken) {
      let result: ReturnType<typeof run> | null = null
      let limitation: string | null = null
      const conflicts = [...identityConflicts]
      try { if (identityConflicts.length) throw new ScenarioError(identityConflicts[0]!.reason); result = run(candidate, changes) }
      catch (error) {
        if (!(error instanceof ScenarioError)) throw error
        limitation = error.message
        changes.operations.forEach((operation, operationIndex) => {
          try { validateScenarioOperations(candidate, { ...changes, operations: [operation] }) }
          catch (conflict) {
            if (!(conflict instanceof ScenarioError)) throw conflict
            if (conflict.operationIndex !== undefined) conflicts.push({ operationIndex, bucket: operation.bucket,
              instrument: operation.instrument, reason: conflict.message })
          }
        })
      }
      return { previewToken: token, changed: digest(current.baseline) !== digest(candidate),
        previous: current.baseline, candidate, result, limitation, conflicts,
        changes: baselineChanges(current.baseline, candidate), reviewedInput: changes }
    }
    if (token !== value.previewToken) return stale(reply)
    if (identityConflicts.length) throw new ScenarioError(identityConflicts[0]!.reason)
    run(candidate, changes)
    if (value.copyName) return reply.code(201).send(await save(portfolioId, {
      name: value.copyName, source: updatedSource, baseline: candidate, input: changes,
    }))
    const [row] = await db.update(scenarios).set({ baseline: candidate, source: updatedSource, input: changes,
      revision: current.revision + 1, updatedAt: new Date() })
      .where(and(eq(scenarios.portfolioId, portfolioId), eq(scenarios.id, current.id), eq(scenarios.revision, value.revision))).returning()
    return row ?? stale(reply)
  })
  route('POST', '/compare', ids, async ({ portfolioId }, value, reply) => {
    if (!unique(value.scenarioIds)) throw new ScenarioError('duplicate_comparison_scenario')
    const rows = await db.select().from(scenarios).where(and(eq(scenarios.portfolioId, portfolioId), inArray(scenarios.id, value.scenarioIds)))
    if (rows.length !== value.scenarioIds.length) return notFound(reply)
    const ordered = value.scenarioIds.map((scenarioId) => rows.find((row) => row.id === scenarioId)!)
    const evaluations = ordered.map((row) => ({ ...row, result: run(row.baseline, row.input) }))
    return { compatibility: { ...comparisonDimensions(evaluations), sameAsset: rows.every((row) => row.baseline.asset === rows[0]!.baseline.asset),
      sameBaseline: rows.every((row) => digest(row.baseline) === digest(rows[0]!.baseline)),
      sameAssumptions: rows.every((row) => assumptionDigest(row.input) === assumptionDigest(rows[0]!.input)), conversion: 'none' },
    items: evaluations.map(({ id, name, revision, result }) => ({ id, name, revision, result })) }
  }, comparisonResponse)
}
