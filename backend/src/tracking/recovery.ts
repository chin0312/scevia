import { randomUUID } from 'node:crypto'
import { Decimal } from 'decimal.js'
import { and, asc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import type { Database } from '../db/client.js'
import { fxReferences, historyRecoveryJobs, instruments, marketLifecycleEvidence, markets, sharedMarketObservations } from '../db/schema.js'
import type { Evidence } from '../accounting/model.js'
import { HistoryRefusal, type AcquireHistory } from './market-references.js'
import { historicalMarkAvailability, qualifiedHistoricalMark } from './evidence.js'

/**
 * Automatic history-gap recovery.
 *
 * Detection reads what valuation needs: for each instrument a portfolio actually held, the UTC days it was held,
 * and for each settlement asset the daily FX path to the supported reporting currencies. A day is covered when a
 * qualified observation exists on it. Missing days become durable, deduplicated jobs; the runner acquires authorized
 * provider history through the same adapters as `POST /market-references/history` (or the FX archive collectors) and
 * records what coverage resulted. Nothing is synthesized: a day the provider cannot supply stays missing, with the
 * reason recorded on the job.
 */
const day = 86_400_000
const hour = 3_600_000
const maxJobDays = 30
const utcDay = (time: number) => Math.floor(time / day) * day
const utcHour = (time: number) => Math.floor(time / hour) * hour
/**
 * Coverage policy version. 1: any stored observation covered a market day. 2: only a valuation-qualified observation
 * (shared with valuation, tracking/evidence.ts) covers a market day or hour, and stablecoin FX closes need a reference
 * inside their freshness window. Jobs evaluated under an older policy are re-evaluated.
 */
export const RECOVERY_POLICY = 2

export type HeldInterval = { instrument: string; asset: string; from: string; through: string }

/** Intervals with positive inventory per instrument and settlement asset, from the ledger's own executions. */
export function heldIntervals(evidence: Evidence[], asOf: string): HeldInterval[] {
  // A settlement, redemption or terminal market reference ends the held interval whatever its quantity: after it the
  // position is valued by verified terminal evidence, not by market prices.
  const terminal = (row: Evidence['observation']) => row.type === 'settlement' || row.type === 'redemption'
    || Boolean(row.terminalMarketReference) || Boolean(row.simulatedResolution)
  const rows = evidence.filter(({ observation: row }) => row.instrument && row.timestamp <= asOf
    && (terminal(row) || row.quantity !== null && ['buy', 'sell', 'opening_position', 'opening_inventory', 'split', 'merge'].includes(row.type)))
    .sort((a, b) => a.observation.timestamp.localeCompare(b.observation.timestamp))
  const open = new Map<string, { quantity: Decimal; from: string | null; asset: string; instrument: string }>()
  const intervals: HeldInterval[] = []
  for (const { observation: row } of rows) {
    const key = JSON.stringify([row.instrument, row.asset])
    const state = open.get(key) ?? { quantity: new Decimal(0), from: null, asset: row.asset, instrument: row.instrument! }
    const before = state.quantity
    if (terminal(row)) state.quantity = new Decimal(0)
    else {
      const quantity = new Decimal(row.quantity!).abs()
      state.quantity = Decimal.max(0, before.plus(['sell', 'merge'].includes(row.type) ? quantity.neg() : quantity))
    }
    if (before.lte(0) && state.quantity.gt(0)) state.from = row.timestamp
    if (before.gt(0) && state.quantity.lte(0) && state.from) {
      intervals.push({ instrument: state.instrument, asset: state.asset, from: state.from, through: row.timestamp })
      state.from = null
    }
    open.set(key, state)
  }
  for (const state of open.values()) if (state.quantity.gt(0) && state.from) {
    intervals.push({ instrument: state.instrument, asset: state.asset, from: state.from, through: asOf })
  }
  return intervals
}

/** Maps ledger instruments (including Sample capture aliases) to the catalog instruments that carry shared history. */
export async function catalogInstruments(db: Pick<Database, 'select'>, ids: string[]) {
  if (!ids.length) return new Map<string, { id: string; provider: string; market: string }>()
  const rows = await db.select({ id: instruments.id, external: instruments.externalId, asset: instruments.settlementAssetCode,
    market: markets.externalId, provider: markets.providerCode, marketId: markets.id }).from(instruments)
    .innerJoin(markets, eq(markets.id, instruments.marketId)).where(inArray(instruments.id, ids))
  const result = new Map<string, { id: string; provider: string; market: string }>()
  const alias = /^simulation:[0-9a-f]{64}:(.+)$/
  const wanted: Array<{ from: string; provider: string; market: string; instrument: string; asset: string | null }> = []
  for (const row of rows) {
    const market = alias.exec(row.market)?.[1]
    const instrument = alias.exec(row.external)?.[1]
    if (!market) { result.set(row.id, { id: row.id, provider: row.provider, market: row.marketId }); continue }
    if (instrument) wanted.push({ from: row.id, provider: row.provider, market, instrument, asset: row.asset })
  }
  for (const item of wanted) {
    const [native] = await db.select({ id: instruments.id, market: markets.id }).from(instruments).innerJoin(markets, eq(markets.id, instruments.marketId))
      .where(and(eq(markets.providerCode, item.provider), eq(markets.externalId, item.market), eq(instruments.externalId, item.instrument),
        item.asset ? eq(instruments.settlementAssetCode, item.asset) : undefined)).limit(1)
    if (native) result.set(item.from, { id: native.id, provider: item.provider, market: native.market })
  }
  return result
}

/**
 * Groups missing days into jobs of at most 30 required days. Two missing days are contiguous when no required day lies
 * between them, so an ECB range is not split at a weekend.
 */
function ranges(days: number[], required?: number[], step = day) {
  const index = required ? new Map(required.map((time, position) => [time, position])) : null
  const adjacent = (a: number, b: number) => index ? index.get(b)! - index.get(a)! === 1 : b - a === step
  const out: Array<{ from: number; through: number; days: number }> = []
  for (const time of days.sort((a, b) => a - b)) {
    const last = out.at(-1)
    if (last && adjacent(last.through, time) && last.days < maxJobDays) { last.through = time; last.days += 1 }
    else out.push({ from: time, through: time, days: 1 })
  }
  return out
}

/**
 * Detection reopens a range it still finds missing:
 * - an exhausted or failed range (the provider had nothing, or failed repeatedly) after a backoff of 1, 2 and 4 days,
 *   at most three times, so a provider that publishes late is picked up without retrying forever;
 * - any range evaluated under an older coverage policy, at once (a corrected policy re-evaluates old outcomes).
 * Unsupported ranges are reopened only when the missing capability becomes available (`reopenForCapabilities`).
 */
const reopenMissing = () => ({ target: historyRecoveryJobs.dedupeKey, set: { status: 'pending', nextAttemptAt: new Date(),
  completedAt: null, updatedAt: new Date(), failures: 0, policy: RECOVERY_POLICY,
  reopens: sql`case when ${historyRecoveryJobs.policy} < ${RECOVERY_POLICY} then ${historyRecoveryJobs.reopens} else ${historyRecoveryJobs.reopens} + 1 end` },
where: sql`(${historyRecoveryJobs.status} in ('exhausted', 'failed') and ${historyRecoveryJobs.reopens} < 3
    and ${historyRecoveryJobs.updatedAt} < now() - make_interval(days => power(2, ${historyRecoveryJobs.reopens})::int))
  or (${historyRecoveryJobs.status} in ('exhausted', 'failed', 'complete') and ${historyRecoveryJobs.policy} < ${RECOVERY_POLICY})` })

/** Buckets (UTC days or hours) with a valuation-qualified observation for one instrument and asset. */
async function coveredMarketBuckets(db: Pick<Database, 'execute'>, instrumentId: string, asset: string, from: number, through: number, unit: 'day' | 'hour' = 'day') {
  const size = unit === 'day' ? day : hour
  const result = await db.execute<{ bucket: string }>(sql`
    select distinct (extract(epoch from date_trunc(${sql.raw(`'${unit}'`)}, ${historicalMarkAvailability} at time zone 'UTC')) * 1000)::bigint::text as bucket
    from ${sharedMarketObservations}
    where ${sharedMarketObservations.instrumentId} = ${instrumentId} and ${sharedMarketObservations.asset} = ${asset} and ${qualifiedHistoricalMark}
      and ${historicalMarkAvailability} >= ${new Date(from).toISOString()}::timestamptz
      and ${historicalMarkAvailability} < ${new Date(through + size).toISOString()}::timestamptz`)
  return new Set(result.rows.map((row) => Number(row.bucket)))
}
const coveredMarketDays = (db: Pick<Database, 'execute'>, instrumentId: string, asset: string, from: number, through: number) =>
  coveredMarketBuckets(db, instrumentId, asset, from, through, 'day')

/**
 * Completes open jobs (pending, exhausted or failed) of one series whose required buckets are all covered now, by any
 * job, live collection or a corrected policy: a stale outcome never keeps history looking incomplete.
 */
async function settleCoveredJobs(db: Database, where: ReturnType<typeof and>, required: (job: typeof historyRecoveryJobs.$inferSelect) => number[], missing: Set<number>) {
  const open = await db.select().from(historyRecoveryJobs).where(and(where, inArray(historyRecoveryJobs.status, ['pending', 'exhausted', 'failed'])))
  let settled = 0
  for (const job of open) {
    // A range with no required bucket left (for example after trading closed) is superseded elsewhere, not completed.
    const days = required(job)
    if (!days.length || days.some((time) => missing.has(time))) continue
    await db.update(historyRecoveryJobs).set({ status: 'complete', completedAt: new Date(), remainingDays: 0, lastFailure: null,
      policy: RECOVERY_POLICY, updatedAt: new Date() }).where(and(eq(historyRecoveryJobs.id, job.id), inArray(historyRecoveryJobs.status, ['pending', 'exhausted', 'failed'])))
    settled += 1
  }
  return settled
}

/** Ranges whose missing capability (a configured FX archive or market history adapter) is available again. */
export async function reopenForCapabilities(db: Database, capabilities: { fxArchive: boolean; marketHistory: boolean }) {
  const reasons = [...(capabilities.fxArchive ? ['fx_archive_unavailable'] : []), ...(capabilities.marketHistory ? ['market_history_unconfigured'] : [])]
  if (!reasons.length) return 0
  const reopened = await db.update(historyRecoveryJobs).set({ status: 'pending', nextAttemptAt: new Date(), completedAt: null, lastFailure: null,
    failures: 0, updatedAt: new Date() }).where(and(eq(historyRecoveryJobs.status, 'unsupported'), inArray(historyRecoveryJobs.lastFailure, reasons)))
    .returning({ id: historyRecoveryJobs.id })
  return reopened.length
}

function requiredMarketDays(from: number, through: number) {
  const days: number[] = []
  for (let time = utcDay(from); time <= through; time += day) days.push(time)
  return days
}

/**
 * The days whose close can be converted. ECB fixings are dated publications, so a EUR day is covered by its own fixing.
 * A stablecoin day is covered only when an observation lies inside its source's freshness window (fx/reference.ts)
 * before the day's close: intraday CoinGecko prices that stop mid-day leave the close unconvertible even though the
 * day has rows, and such a day must be recovered from the daily archive.
 */
async function coveredFxDays(db: Pick<Database, 'execute'>, base: string, quote: string, from: number, through: number) {
  if (base === 'EUR') {
    const result = await db.execute<{ day: string }>(sql`
      select distinct to_char((${fxReferences.observedAt} at time zone 'UTC')::date, 'YYYY-MM-DD') as day from ${fxReferences}
      where ${fxReferences.base} = ${base} and ${fxReferences.quote} = ${quote}
        and ${fxReferences.observedAt} >= ${new Date(from).toISOString()}::timestamptz
        and ${fxReferences.observedAt} < ${new Date(through + day).toISOString()}::timestamptz`)
    return new Set(result.rows.map((row) => Date.parse(row.day + 'T00:00:00.000Z')))
  }
  const result = await db.execute<{ day: string }>(sql`
    select to_char(d at time zone 'UTC', 'YYYY-MM-DD') as day
    from generate_series(${new Date(utcDay(from)).toISOString()}::timestamptz, ${new Date(utcDay(through)).toISOString()}::timestamptz, interval '1 day') as d
    where exists (select 1 from ${fxReferences} as ref
      where ref.base = ${base} and ref.quote = ${quote}
        and ref.observed_at <= d + interval '1 day' - interval '1 millisecond'
        and ref.observed_at >= d + interval '1 day' - interval '1 millisecond' - (case
          when ref.methodology = 'fiat_reference' then interval '5 days'
          when ref.source in ('coingecko_polygon_pusd_usd', 'coingecko_solana_jupusd_usd') then interval '6 hours'
          when left(ref.source, 18) = 'defillama_polygon_' then interval '25 hours'
          else interval '24 hours' end))`)
  return new Set(result.rows.map((row) => Date.parse(row.day + 'T00:00:00.000Z')))
}

export type RecoverySummary = { series: number; missingDays: number; enqueued: number; unsupported: number; settled: number }

/** When each market stopped trading (scheduled close, or the first closed or resolved observation). */
async function tradingClosedAt(db: Pick<Database, 'execute'>, marketIds: string[]) {
  const closes = marketIds.length ? await db.execute<{ market_id: string; closed_at: string | null }>(sql`
    select market_id, least(min(trading_closes_at), min(retrieved_at) filter (where lifecycle in ('closed', 'resolved')))::text as closed_at
    from ${marketLifecycleEvidence} where market_id in (${sql.join(marketIds.map((id) => sql`${id}::uuid`), sql`, `)})
      and conflict is not true group by market_id`) : { rows: [] }
  return new Map(closes.rows.filter((row) => row.closed_at).map((row) => [row.market_id, Date.parse(row.closed_at!)]))
}

/** Providers whose market history archive is supported at hourly resolution by the existing adapters. */
const hourlyProviders = new Set(['kalshi', 'polymarket', 'hyperliquid'])
const hourlyWindow = 48 * hour

/**
 * Enqueues hourly market-history jobs for the trailing 48 hours (the hourly 1D analysis): completed hours a position was
 * held and its market traded, without a qualified observation (typically while the runtime was down). Hours a provider
 * already answered for (a completed hourly job) are not requested again: an hour without a published close means the
 * market didn't trade, and valuation then uses the last observation. Providers without an archive (Jupiter, Manifold)
 * are not enqueued; their hours stay provisional (docs/METHODOLOGY.md).
 */
export async function detectHourlyGaps(db: Database, evidence: Evidence[], asOf: string): Promise<RecoverySummary> {
  const now = Date.parse(asOf)
  const windowStart = utcHour(now) - hourlyWindow
  const lastComplete = utcHour(now) - hour
  const intervals = heldIntervals(evidence, asOf).filter((row) => Date.parse(row.through) >= windowStart)
  const catalog = await catalogInstruments(db, [...new Set(intervals.map((row) => row.instrument))])
  const closedAt = await tradingClosedAt(db, [...new Set([...catalog.values()].map((row) => row.market))])
  const summary: RecoverySummary = { series: 0, missingDays: 0, enqueued: 0, unsupported: 0, settled: 0 }
  const bySeries = new Map<string, { id: string; provider: string; asset: string; hours: Set<number> }>()
  for (const interval of intervals) {
    const target = catalog.get(interval.instrument)
    if (!target || !hourlyProviders.has(target.provider)) continue
    const key = target.id + '|' + interval.asset
    const series = bySeries.get(key) ?? { ...target, asset: interval.asset, hours: new Set<number>() }
    const tradingEnd = closedAt.get(target.market)
    const end = Math.min(lastComplete, utcHour(Date.parse(interval.through)), tradingEnd === undefined ? Infinity : utcHour(tradingEnd) - hour)
    for (let time = Math.max(windowStart, utcHour(Date.parse(interval.from))); time <= end; time += hour) series.hours.add(time)
    bySeries.set(key, series)
  }
  for (const series of bySeries.values()) {
    if (!series.hours.size) continue
    summary.series += 1
    const sorted = [...series.hours].sort((a, b) => a - b)
    const covered = await coveredMarketBuckets(db, series.id, series.asset, sorted[0]!, sorted.at(-1)!, 'hour')
    const answered = await db.select({ from: historyRecoveryJobs.rangeFrom, through: historyRecoveryJobs.rangeThrough }).from(historyRecoveryJobs)
      .where(and(eq(historyRecoveryJobs.kind, 'market_hourly'), eq(historyRecoveryJobs.instrumentId, series.id), eq(historyRecoveryJobs.quote, series.asset),
        eq(historyRecoveryJobs.status, 'complete'), gt(historyRecoveryJobs.rangeThrough, new Date(windowStart))))
    const checked = (time: number) => answered.some((job) => job.from.getTime() <= time && job.through.getTime() >= time + hour - 1)
    const missing = sorted.filter((time) => !covered.has(time) && !checked(time))
    summary.missingDays += missing.length
    summary.settled += await settleCoveredJobs(db, and(eq(historyRecoveryJobs.kind, 'market_hourly'), eq(historyRecoveryJobs.instrumentId, series.id),
      eq(historyRecoveryJobs.quote, series.asset)), (job) => requiredMarketHours(job.rangeFrom.getTime(), job.rangeThrough.getTime()), new Set(missing))
    for (const range of ranges(missing, undefined, hour)) {
      const inserted = await db.insert(historyRecoveryJobs).values({ dedupeKey: ['market-hour', series.id, series.asset,
        new Date(range.from).toISOString(), new Date(range.through).toISOString()].join('|'), kind: 'market_hourly',
        provider: series.provider, instrumentId: series.id, quote: series.asset, rangeFrom: new Date(range.from),
        rangeThrough: new Date(range.through + hour - 1), missingDays: range.days, policy: RECOVERY_POLICY,
      }).onConflictDoUpdate(reopenMissing()).returning({ id: historyRecoveryJobs.id })
      if (inserted.length) summary.enqueued += 1
    }
  }
  return summary
}

function requiredMarketHours(from: number, through: number) {
  const hours: number[] = []
  for (let time = utcHour(from); time <= through; time += hour) hours.push(time)
  return hours
}

/**
 * Enqueues market-history jobs for the held days of one portfolio that have no qualified observation. Today is left
 * to live tracking; only completed UTC days are recovered. Existing jobs for the same range are never duplicated.
 */
export async function detectMarketGaps(db: Database, evidence: Evidence[], asOf: string): Promise<RecoverySummary> {
  const intervals = heldIntervals(evidence, asOf)
  const catalog = await catalogInstruments(db, [...new Set(intervals.map((row) => row.instrument))])
  const lastCompleteDay = utcDay(Date.parse(asOf)) - day
  const summary: RecoverySummary = { series: 0, missingDays: 0, enqueued: 0, unsupported: 0, settled: 0 }
  // Market prices exist only while the market trades. After trading closes (pending resolution or resolved), daily
  // valuation follows the inactive-market policy and verified settlement, so those days are not provider gaps.
  const closedAt = await tradingClosedAt(db, [...new Set([...catalog.values()].map((row) => row.market))])
  const bySeries = new Map<string, { id: string; provider: string; asset: string; days: Set<number> }>()
  for (const interval of intervals) {
    const target = catalog.get(interval.instrument)
    if (!target) continue
    const tradingEnd = closedAt.get(target.market)
    const key = target.id + '|' + interval.asset
    const series = bySeries.get(key) ?? { ...target, asset: interval.asset, days: new Set<number>() }
    const end = Math.min(lastCompleteDay, utcDay(Date.parse(interval.through)), tradingEnd === undefined ? Infinity : utcDay(tradingEnd))
    for (let time = utcDay(Date.parse(interval.from)); time <= end; time += day) series.days.add(time)
    bySeries.set(key, series)
  }
  for (const series of bySeries.values()) {
    if (!series.days.size) continue
    summary.series += 1
    const sorted = [...series.days].sort((a, b) => a - b)
    const covered = await coveredMarketDays(db, series.id, series.asset, sorted[0]!, sorted.at(-1)!)
    const missing = sorted.filter((time) => !covered.has(time))
    summary.missingDays += missing.length
    summary.settled += await settleCoveredJobs(db, and(eq(historyRecoveryJobs.kind, 'market_daily'), eq(historyRecoveryJobs.instrumentId, series.id),
      eq(historyRecoveryJobs.quote, series.asset)), (job) => requiredMarketDays(job.rangeFrom.getTime(), utcDay(job.rangeThrough.getTime()))
      .filter((time) => series.days.has(time)), new Set(missing))
    // Work that is no longer required (for example days after the market stopped trading) is superseded, not run.
    await db.update(historyRecoveryJobs).set({ status: 'superseded', completedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(historyRecoveryJobs.instrumentId, series.id), eq(historyRecoveryJobs.quote, series.asset),
        inArray(historyRecoveryJobs.status, ['pending', 'exhausted']), gt(historyRecoveryJobs.rangeFrom, new Date(sorted.at(-1)!))))
    // Jupiter publishes no price archive; its history is the stored executions. Record the limit, don't retry it.
    const unsupported = series.provider === 'jupiter' || series.provider === 'manifold'
    for (const range of ranges(missing)) {
      const inserted = await db.insert(historyRecoveryJobs).values({ dedupeKey: ['market', series.id, series.asset,
        new Date(range.from).toISOString(), new Date(range.through).toISOString()].join('|'), kind: 'market_daily',
        provider: series.provider, instrumentId: series.id, quote: series.asset, rangeFrom: new Date(range.from),
        rangeThrough: new Date(range.through + day - 1), missingDays: range.days,
        policy: RECOVERY_POLICY,
        ...(unsupported ? { status: 'unsupported', lastFailure: 'provider_publishes_no_price_archive', completedAt: new Date() } : {}),
      }).onConflictDoUpdate(unsupported ? { target: historyRecoveryJobs.dedupeKey, set: { policy: RECOVERY_POLICY },
        where: sql`${historyRecoveryJobs.policy} < ${RECOVERY_POLICY}` } : reopenMissing()).returning({ id: historyRecoveryJobs.id })
      if (inserted.length) unsupported ? summary.unsupported += 1 : summary.enqueued += 1
    }
  }
  return summary
}

/** Reporting paths needed daily: each settlement asset to USD, and the ECB legs for EUR and GBP. */
export function requiredFxPairs(assets: string[]) {
  const pairs = new Set<string>(['EUR/USD', 'EUR/GBP'])
  for (const asset of assets) if (['USDC', 'PUSD', 'JUPUSD'].includes(asset)) pairs.add(asset + '/USD')
  return [...pairs]
}

/** Easter Sunday (Gregorian, anonymous algorithm), as a UTC day. */
function easter(year: number) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31), date = ((h + l - 7 * m + 114) % 31) + 1
  return Date.UTC(year, month - 1, date)
}

/**
 * ECB euro reference rates are published on TARGET2 business days only: not on weekends, New Year's Day, Good Friday,
 * Easter Monday, 1 May, 25 or 26 December. Those days are not gaps.
 */
export function targetBusinessDay(time: number) {
  const date = new Date(time)
  const weekday = date.getUTCDay()
  if (weekday === 0 || weekday === 6) return false
  const year = date.getUTCFullYear(), month = date.getUTCMonth() + 1, dom = date.getUTCDate()
  if ((month === 1 && dom === 1) || (month === 5 && dom === 1) || (month === 12 && (dom === 25 || dom === 26))) return false
  const sunday = easter(year)
  return time !== sunday - 2 * day && time !== sunday + day
}

/** The UTC days a daily FX path must have a reference on. */
export function requiredFxDays(base: string, from: number, through: number) {
  const days: number[] = []
  for (let time = utcDay(from); time <= through; time += day) if (base !== 'EUR' || targetBusinessDay(time)) days.push(time)
  return days
}

export async function detectFxGaps(db: Database, assets: string[], inception: string, asOf: string): Promise<RecoverySummary> {
  const summary: RecoverySummary = { series: 0, missingDays: 0, enqueued: 0, unsupported: 0, settled: 0 }
  const from = utcDay(Date.parse(inception))
  const through = utcDay(Date.parse(asOf)) - day
  if (through < from) return summary
  for (const pair of requiredFxPairs(assets)) {
    const [base, quote] = pair.split('/') as [string, string]
    summary.series += 1
    const covered = await coveredFxDays(db, base, quote, from, through)
    const fiat = base === 'EUR'
    const required = requiredFxDays(base, from, through)
    const missing = required.filter((time) => !covered.has(time))
    summary.missingDays += missing.length
    const requiredSet = new Set(required)
    summary.settled += await settleCoveredJobs(db, and(eq(historyRecoveryJobs.kind, 'fx_daily'), eq(historyRecoveryJobs.base, base),
      eq(historyRecoveryJobs.quote, quote)), (job) => requiredFxDays(base, job.rangeFrom.getTime(), utcDay(job.rangeThrough.getTime()))
      .filter((time) => requiredSet.has(time)), new Set(missing))
    for (const range of ranges(missing, required)) {
      const inserted = await db.insert(historyRecoveryJobs).values({ dedupeKey: ['fx', base, quote, new Date(range.from).toISOString(),
        new Date(range.through).toISOString()].join('|'), kind: 'fx_daily', provider: fiat ? 'ecb' : base === 'USDC' ? 'kraken' : 'coingecko',
        base, quote, rangeFrom: new Date(range.from), rangeThrough: new Date(range.through + day - 1), missingDays: range.days, policy: RECOVERY_POLICY })
        .onConflictDoUpdate(reopenMissing()).returning({ id: historyRecoveryJobs.id })
      if (inserted.length) summary.enqueued += 1
    }
  }
  return summary
}

export type FxArchive = (job: { base: string; quote: string; provider: string; days: number }, signal: AbortSignal) => Promise<void>

const maxAttempts = 8
const recoveryBackoff = (failures: number) => Math.min(6 * 3_600_000, 5 * 60_000 * 2 ** Math.min(failures - 1, 6))

/**
 * Claims one due job, acquires history for its range and records the resulting coverage. Returns false when idle.
 */
export async function runRecoveryJob(db: Database, deps: { acquireHistory?: AcquireHistory | undefined; fxArchive?: FxArchive | undefined },
  signal: AbortSignal, now = new Date()) {
  const token = randomUUID()
  const job = await db.transaction(async (tx) => {
    const [candidate] = await tx.select().from(historyRecoveryJobs)
      .where(and(inArray(historyRecoveryJobs.status, ['pending', 'running']), lte(historyRecoveryJobs.nextAttemptAt, now),
        or(isNull(historyRecoveryJobs.leaseUntil), lte(historyRecoveryJobs.leaseUntil, now))))
      .orderBy(asc(historyRecoveryJobs.nextAttemptAt), asc(historyRecoveryJobs.rangeFrom)).limit(1).for('update', { skipLocked: true })
    if (!candidate) return null
    await tx.update(historyRecoveryJobs).set({ status: 'running', leaseToken: token, leaseUntil: new Date(now.getTime() + 300_000),
      attempts: candidate.attempts + 1, updatedAt: now }).where(eq(historyRecoveryJobs.id, candidate.id))
    return candidate
  })
  if (!job) return false
  const mine = and(eq(historyRecoveryJobs.id, job.id), eq(historyRecoveryJobs.leaseToken, token))
  // Coverage is measured against the days the job must cover, so work another job (or live collection) already did
  // counts, and a range that is already covered completes without calling the provider again.
  const hourly = job.kind === 'market_hourly'
  const market = job.kind === 'market_daily' || hourly
  const last = hourly ? utcHour(job.rangeThrough.getTime()) : utcDay(job.rangeThrough.getTime())
  const required = hourly ? requiredMarketHours(job.rangeFrom.getTime(), job.rangeThrough.getTime())
    : job.kind === 'market_daily' ? requiredMarketDays(job.rangeFrom.getTime(), last)
      : requiredFxDays(job.base!, job.rangeFrom.getTime(), last)
  const countDays = async () => {
    const covered = market
      ? await coveredMarketBuckets(db, job.instrumentId!, job.quote!, job.rangeFrom.getTime(), last, hourly ? 'hour' : 'day')
      : await coveredFxDays(db, job.base!, job.quote!, job.rangeFrom.getTime(), last)
    return required.filter((time) => covered.has(time)).length
  }
  const before = await countDays()
  if (before >= required.length) {
    await db.update(historyRecoveryJobs).set({ status: 'complete', completedAt: new Date(), observationsBefore: before,
      observationsAfter: before, remainingDays: 0, cursor: null, lastFailure: null, leaseToken: null, leaseUntil: null,
      policy: RECOVERY_POLICY, updatedAt: new Date() }).where(mine)
    return true
  }
  try {
    let cursor = job.cursor ?? undefined
    let archiveAnswered = true
    if (market) {
      if (!deps.acquireHistory) throw new HistoryRefusal(503, 'market_history_unconfigured')
      // Bounded pages per claim; a continuation is persisted so a restart resumes where it left off.
      for (let page = 0; page < 20 && !signal.aborted; page += 1) {
        const result = await deps.acquireHistory({ instrumentId: job.instrumentId!, from: new Date(job.rangeFrom.getTime() - 1).toISOString(),
          through: new Date(Math.min(job.rangeThrough.getTime(), Date.now() - 1000)).toISOString(), ...(cursor ? { cursor } : {}),
          ...(hourly ? { granularity: 'hour' as const } : {}) })
        archiveAnswered &&= result.archiveAnswersEmptyHours === true
        const next = result.nextCursor && !result.nextCursor.startsWith('stored:') ? result.nextCursor : null
        cursor = next ?? undefined
        if (!next) break
      }
    } else {
      if (!deps.fxArchive) throw new HistoryRefusal(503, 'fx_archive_unavailable')
      const days = Math.min(365, Math.ceil((Date.now() - job.rangeFrom.getTime()) / day) + 1)
      await deps.fxArchive({ base: job.base!, quote: job.quote!, provider: job.provider, days }, signal)
      cursor = undefined
    }
    const after = await countDays()
    const remaining = required.length - after
    // An hourly archive that publishes a close for every traded hour answers for its whole range: an hour without one
    // is an hour without trading, so the range is checked (complete). Any other source's empty answer (an aggregator
    // page, a sampled price history) proves nothing: the range stays exhausted as `provider_coverage_unverified`,
    // retried with backoff, and is never an archive check for the carry-forward policy (tracking/evidence.ts).
    const answered = hourly && !cursor && archiveAnswered
    const done = remaining === 0 || answered
    await db.update(historyRecoveryJobs).set({ observationsBefore: before, observationsAfter: after, remainingDays: remaining,
      cursor: cursor ?? null, leaseToken: null, leaseUntil: null, updatedAt: new Date(), failures: 0, policy: RECOVERY_POLICY,
      lastFailure: remaining === 0 ? null : answered ? 'provider_published_no_close' : cursor ? null
        : market && !archiveAnswered ? 'provider_coverage_unverified' : 'provider_history_incomplete',
      ...(done ? { status: 'complete', completedAt: new Date() } : cursor ? { status: 'pending', nextAttemptAt: new Date() }
        : { status: 'exhausted', completedAt: new Date() }) }).where(mine)
    return true
  } catch (error) {
    if (signal.aborted) {
      await db.update(historyRecoveryJobs).set({ status: 'pending', leaseToken: null, leaseUntil: null }).where(mine)
      return true
    }
    const refusal = error instanceof HistoryRefusal ? error.code : null
    const unsupported = refusal === 'market_history_provider_unavailable' || refusal === 'market_history_identity_unverified'
      || refusal === 'fx_archive_unavailable' || refusal === 'market_history_unconfigured'
    const failures = job.failures + 1
    await db.update(historyRecoveryJobs).set({ failures, lastFailure: refusal ?? 'acquisition_failed', leaseToken: null, leaseUntil: null,
      updatedAt: new Date(), observationsBefore: before,
      ...(unsupported ? { status: 'unsupported', completedAt: new Date() } : failures >= maxAttempts ? { status: 'failed', completedAt: new Date() }
        : { status: 'pending', nextAttemptAt: new Date(Date.now() + recoveryBackoff(failures)) }) }).where(mine)
    return true
  }
}

export async function recoveryStatus(db: Pick<Database, 'execute'>) {
  const result = await db.execute<{ status: string; kind: string; jobs: number; missing_days: number; oldest: string | null }>(sql`
    select status, kind, count(*)::int as jobs, coalesce(sum(coalesce(remaining_days, missing_days)), 0)::int as missing_days,
      min(created_at) filter (where status in ('pending', 'running'))::text as oldest
    from ${historyRecoveryJobs} group by status, kind order by kind, status`)
  return result.rows
}
