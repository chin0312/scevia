import { sql } from 'drizzle-orm'
import type { Database } from '../db/client.js'

/**
 * Portfolio readiness: one user-facing state for whether the portfolio's current figures are being kept up to date,
 * derived from the actual acquisition state of the markets it holds (not from whether the page refreshed).
 *
 * - ready: every open held market has a quote inside its freshness window and no history recovery is outstanding.
 * - updating: quotes or history are being acquired normally (a quote due for its scheduled refresh, recovery queued).
 * - initial_sync: a held market has never been acquired yet.
 * - temporary_interruption: a provider failed recently for a held market; retries are scheduled automatically.
 * - recovery_required: acquisition has failed persistently (30 minutes or more) or recovery gave up on a range.
 * - unsupported: a held market's provider or identity can't be tracked; its value relies on other evidence.
 *
 * The most severe applicable state wins; counts for every state are returned so the interface can explain it.
 */
export type ReadinessState = 'ready' | 'updating' | 'initial_sync' | 'temporary_interruption' | 'recovery_required' | 'unsupported'
const severity: ReadinessState[] = ['recovery_required', 'unsupported', 'temporary_interruption', 'initial_sync', 'updating', 'ready']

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

export function marketReadiness(row: HeldMarketState, now: number): ReadinessState {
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

export function summarizeReadiness(markets: HeldMarketState[], recovery: { pending: number; failed: number }, now: number) {
  const counts = Object.fromEntries(severity.map((state) => [state, 0])) as Record<ReadinessState, number>
  for (const row of markets) counts[marketReadiness(row, now)] += 1
  const states = new Set<ReadinessState>(markets.map((row) => marketReadiness(row, now)))
  if (recovery.failed) states.add('recovery_required')
  if (recovery.pending) states.add('updating')
  const state = severity.find((candidate) => states.has(candidate)) ?? 'ready'
  return { state, markets: counts, held: markets.length, recovery }
}

export async function portfolioReadiness(db: Pick<Database, 'execute'>, portfolioId: string, now = new Date()) {
  const markets = await db.execute<{ provider: string; lifecycle: string | null; last_success_at: string | null; quote_at: string | null
    quote_failures: number; failures: number; quote_reason: string | null; last_failure_at: string | null }>(sql`
    select m.provider_code as provider, t.lifecycle, to_char(t.last_success_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as last_success_at,
      to_char(t.quote_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as quote_at, t.quote_failures, t.failures, t.quote_reason,
      to_char(t.last_failure_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as last_failure_at
    from scevia.automatic_market_watches w join scevia.market_tracking t on t.market_id = w.market_id
      join scevia.markets m on m.id = w.market_id
    where w.portfolio_id = ${portfolioId}::uuid and t.resolution is null`)
  const recovery = await db.execute<{ pending: number; failed: number }>(sql`
    select count(*) filter (where j.status in ('pending', 'running'))::int as pending, count(*) filter (where j.status = 'failed')::int as failed
    from scevia.history_recovery_jobs j
    where j.kind = 'market_daily' and j.instrument_id in (select i.id from scevia.instruments i
      join scevia.automatic_market_watches w on w.market_id = i.market_id where w.portfolio_id = ${portfolioId}::uuid)`)
  const rows = markets.rows.map((row) => ({ provider: row.provider, lifecycle: row.lifecycle, lastSuccessAt: row.last_success_at, quoteAt: row.quote_at,
    quoteFailures: row.quote_failures, failures: row.failures, quoteReason: row.quote_reason, lastFailureAt: row.last_failure_at }))
  return { asOf: now.toISOString(), ...summarizeReadiness(rows, recovery.rows[0] ?? { pending: 0, failed: 0 }, now.getTime()) }
}
