import { sql } from 'drizzle-orm'
import { Decimal } from 'decimal.js'
import type { Database } from '../db/client.js'
import { catalogInstruments, requiredFxPairs } from './recovery.js'

/**
 * Portfolio readiness, in three separate dimensions:
 *
 * - current: whether the portfolio's current figures are complete. Judged per economically held instrument (each
 *   outcome on its own, never from a market-level timestamp) and per required FX conversion, from the same valuation
 *   the figures use. This is the portfolio's headline state.
 * - history: whether the history behind its period reports is complete, from the recovery work for every instrument
 *   the portfolio ever held (not only today's holdings) and the FX paths its settlement assets need.
 * - operations: the acquisition state of the held markets' quotes (provider and worker health).
 *
 * A current portfolio can be Ready while an older interval is still being recovered; a history that is recovering or
 * limited never makes current figures look incomplete, and complete current figures never make history look complete.
 */
export type ReadinessState = 'ready' | 'updating' | 'initial_sync' | 'temporary_interruption' | 'recovery_required' | 'unsupported' | 'empty'
const severity: ReadinessState[] = ['recovery_required', 'unsupported', 'temporary_interruption', 'initial_sync', 'updating', 'ready', 'empty']
const worst = (states: Iterable<ReadinessState>, fallback: ReadinessState = 'ready') => {
  const set = new Set(states)
  return severity.find((state) => set.has(state)) ?? fallback
}

export interface HeldMarketState {
  provider: string
  lifecycle: string | null
  lastSuccessAt: string | null
  quoteAt: string | null
  quoteFailures: number
  failures: number
  quoteReason: string | null
  lastFailureAt: string | null
}

const persistentMs = 30 * 60_000
const freshMs = (provider: string) => provider === 'hyperliquid' ? 120_000 : 360_000

/** Acquisition state of one held market's quote (operations dimension). */
export function marketReadiness(row: HeldMarketState, now: number): Exclude<ReadinessState, 'empty'> {
  if (row.quoteReason === 'identity_invalid' || row.quoteReason === 'unsupported_source') return 'unsupported'
  if (row.lifecycle === 'closed' || row.lifecycle === 'resolved') return 'ready'
  if (!row.lastSuccessAt && !row.lastFailureAt) return 'initial_sync'
  const failing = row.failures > 0 || row.quoteFailures > 0
  const fresh = row.quoteAt !== null && now - Date.parse(row.quoteAt) <= freshMs(row.provider)
  if (failing && !fresh) {
    // The interruption runs from the last qualified quote (or, without one, from the failure we know of).
    const since = row.quoteAt ? Date.parse(row.quoteAt) : row.lastFailureAt ? Date.parse(row.lastFailureAt) : now
    return now - since >= persistentMs ? 'recovery_required' : 'temporary_interruption'
  }
  return fresh ? 'ready' : 'updating'
}

/** Why one held instrument has no current value. */
export type UnpricedReason = 'no_tracking_demand' | 'not_yet_acquired' | 'quote_due' | 'provider_interruption' | 'provider_failure'
  | 'awaiting_settlement' | 'unsupported_source' | 'unresolved_evidence'

export interface HoldingReadinessInput {
  instrument: string
  quantity: string
  pendingQuantity: string
  marketValue: string | null
  quantityStatus: string
  /** The market's tracking row (null when the market isn't tracked at all). */
  market: HeldMarketState | null
  /** Whether the portfolio has registered automatic tracking demand for this holding's market. */
  demanded: boolean
  /** Whether the instrument belongs to a catalog market that can be tracked (an imported instrument without one can't). */
  trackable: boolean
}

export function unpricedReason(row: HoldingReadinessInput, now: number): UnpricedReason | null {
  const held = new Decimal(row.quantity).gt(0)
  if (!held) return null
  if (row.quantityStatus === 'partial') return 'unresolved_evidence'
  if (row.marketValue !== null) return null
  if (!row.market) return row.trackable ? 'no_tracking_demand' : 'unsupported_source'
  if (row.market.quoteReason === 'identity_invalid' || row.market.quoteReason === 'unsupported_source') return 'unsupported_source'
  // A held outcome of a closed market is valued by its verified terminal evidence, which hasn't been recorded yet.
  if (row.market.lifecycle === 'closed' || row.market.lifecycle === 'resolved') return 'awaiting_settlement'
  if (!row.demanded) return 'no_tracking_demand'
  const state = marketReadiness(row.market, now)
  return state === 'initial_sync' ? 'not_yet_acquired' : state === 'recovery_required' ? 'provider_failure'
    : state === 'temporary_interruption' ? 'provider_interruption' : 'quote_due'
}

const reasonState: Record<UnpricedReason, Exclude<ReadinessState, 'empty' | 'ready'>> = {
  no_tracking_demand: 'initial_sync', not_yet_acquired: 'initial_sync', quote_due: 'updating',
  provider_interruption: 'temporary_interruption', provider_failure: 'recovery_required', awaiting_settlement: 'updating',
  unsupported_source: 'unsupported', unresolved_evidence: 'recovery_required',
}

export interface CurrentReadinessInput {
  holdings: HoldingReadinessInput[]
  /** Cash buckets in the valuation (an empty portfolio has neither holdings nor cash). */
  cashBuckets: number
  currency: string
  /** Settlement assets whose conversion to the reporting currency has no qualified rate at the valuation instant. */
  fxMissing: string[]
  /** Whether the valuation produced a complete portfolio value in the reporting currency. */
  completeValue: boolean
}

export function currentReadiness(input: CurrentReadinessInput, now: number) {
  const held = input.holdings.filter((row) => new Decimal(row.quantity).gt(0) || new Decimal(row.pendingQuantity).gt(0))
  if (!held.length && !input.cashBuckets) {
    return { state: 'empty' as ReadinessState, held: 0, valued: 0, unpriced: {} as Partial<Record<UnpricedReason, number>>,
      undemanded: 0, currency: input.currency, fxMissing: [] as string[], completeValue: false }
  }
  const unpriced: Partial<Record<UnpricedReason, number>> = {}
  for (const row of held) {
    const reason = unpricedReason(row, now)
    if (reason) unpriced[reason] = (unpriced[reason] ?? 0) + 1
  }
  // Tracking demand must exist for every held open position, even one that still carries a valid value: the absence of
  // tracking rows is not proof that tracking is complete.
  const undemanded = held.filter((row) => new Decimal(row.quantity).gt(0) && row.trackable && !row.demanded
    && !(row.market?.lifecycle === 'closed' || row.market?.lifecycle === 'resolved')).length
  const states: ReadinessState[] = Object.keys(unpriced).map((reason) => reasonState[reason as UnpricedReason])
  if (undemanded) states.push('initial_sync')
  if (input.fxMissing.length) states.push('temporary_interruption')
  // Every holding valued and every rate present, yet no complete value: the evidence itself needs review.
  if (!states.length && !input.completeValue) states.push('recovery_required')
  const valued = held.length - Object.values(unpriced).reduce((sum, count) => sum + (count ?? 0), 0)
  return { state: worst(states), held: held.length, valued, unpriced, undemanded, currency: input.currency,
    fxMissing: input.fxMissing, completeValue: input.completeValue }
}

export type HistoryJobCounts = { pending: number; running: number; failed: number; exhausted: number; unsupported: number }

/** History coverage: complete, recovering (work queued), limited (a provider has no archive) or incomplete (failed). */
export function historyReadiness(jobs: HistoryJobCounts) {
  const state = jobs.failed ? 'incomplete' as const : jobs.pending + jobs.running ? 'recovering' as const
    : jobs.exhausted + jobs.unsupported ? 'limited' as const : 'complete' as const
  return { state, ...jobs }
}

export function summarizeReadiness(markets: HeldMarketState[], now: number) {
  const counts = Object.fromEntries(severity.filter((state) => state !== 'empty').map((state) => [state, 0])) as Record<Exclude<ReadinessState, 'empty'>, number>
  for (const row of markets) counts[marketReadiness(row, now)] += 1
  return { state: worst(markets.map((row) => marketReadiness(row, now))), markets: counts, held: markets.length }
}

type ValuationHolding = { instrument: string; quantity: string; pendingQuantity: string; marketValue: string | null; quantityStatus: string }

/**
 * Readiness for one portfolio from its canonical valuation (holdings, cash, FX) and the shared tracking state.
 * `instruments` lists every instrument the portfolio's ledger ever held, for the history dimension.
 */
export async function portfolioReadiness(db: Pick<Database, 'execute' | 'select'>, portfolioId: string, valuation: {
  holdings: ValuationHolding[]; cashBuckets: number; currency: string; fxMissing: string[]; completeValue: boolean
  instruments: string[]; assets: string[]
}, now = new Date()) {
  const catalog = await catalogInstruments(db, [...new Set([...valuation.holdings.map((row) => row.instrument), ...valuation.instruments])])
  const marketIds = [...new Set([...catalog.values()].map((row) => row.market))]
  const tracked = marketIds.length ? await db.execute<{ market_id: string; provider: string; lifecycle: string | null; last_success_at: string | null
    quote_at: string | null; quote_failures: number; failures: number; quote_reason: string | null; last_failure_at: string | null; demanded: boolean }>(sql`
    select t.market_id, m.provider_code as provider, t.lifecycle,
      to_char(t.last_success_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as last_success_at,
      to_char(t.quote_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as quote_at, t.quote_failures, t.failures, t.quote_reason,
      to_char(t.last_failure_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as last_failure_at,
      exists (select 1 from scevia.automatic_market_watches w where w.portfolio_id = ${portfolioId}::uuid and w.market_id = t.market_id) as demanded
    from scevia.market_tracking t join scevia.markets m on m.id = t.market_id
    where t.market_id in (${sql.join(marketIds.map((id) => sql`${id}::uuid`), sql`, `)})`) : { rows: [] }
  const byMarket = new Map(tracked.rows.map((row) => [row.market_id, row]))
  const marketState = (row: (typeof tracked.rows)[number]): HeldMarketState => ({ provider: row.provider, lifecycle: row.lifecycle,
    lastSuccessAt: row.last_success_at, quoteAt: row.quote_at, quoteFailures: row.quote_failures, failures: row.failures,
    quoteReason: row.quote_reason, lastFailureAt: row.last_failure_at })
  const holdings: HoldingReadinessInput[] = valuation.holdings.map((row) => {
    const market = byMarket.get(catalog.get(row.instrument)?.market ?? '')
    return { ...row, market: market ? marketState(market) : null, demanded: Boolean(market?.demanded), trackable: catalog.has(row.instrument) }
  })
  const current = currentReadiness({ holdings, cashBuckets: valuation.cashBuckets, currency: valuation.currency,
    fxMissing: valuation.fxMissing, completeValue: valuation.completeValue }, now.getTime())
  // Operations: the open held markets' quote acquisition.
  const heldMarkets = [...new Set(holdings.filter((row) => new Decimal(row.quantity).gt(0) && row.market).map((row) => catalog.get(row.instrument)!.market))]
  const operations = summarizeReadiness(heldMarkets.map((id) => marketState(byMarket.get(id)!)), now.getTime())
  // History: market recovery for every instrument ever held, and FX recovery for the paths the settlement assets need.
  const series = [...new Set([...catalog.values()].map((row) => row.id))]
  const pairs = requiredFxPairs(valuation.assets).map((pair) => pair.split('/') as [string, string])
  const jobs = await db.execute<HistoryJobCounts>(sql`
    select count(*) filter (where status = 'pending')::int as pending, count(*) filter (where status = 'running')::int as running,
      count(*) filter (where status = 'failed')::int as failed, count(*) filter (where status = 'exhausted')::int as exhausted,
      count(*) filter (where status = 'unsupported')::int as unsupported
    from scevia.history_recovery_jobs
    where (kind = 'market_daily' and ${series.length ? sql`instrument_id in (${sql.join(series.map((id) => sql`${id}::uuid`), sql`, `)})` : sql`false`})
      or (kind = 'fx_daily' and (base, quote) in (${sql.join(pairs.map(([base, quote]) => sql`(${base}, ${quote})`), sql`, `)}))`)
  const history = historyReadiness(jobs.rows[0] ?? { pending: 0, running: 0, failed: 0, exhausted: 0, unsupported: 0 })
  return { asOf: now.toISOString(), state: current.state, current, history, operations,
    // Compatibility fields for older clients: the held-market counts and outstanding history work.
    held: operations.held, markets: operations.markets, recovery: { pending: history.pending + history.running, failed: history.failed } }
}
