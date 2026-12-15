import { lifecycleAt } from './lifecycle.js'
import { and, or, desc, eq, gt, inArray, isNull, lte, ne, notInArray, sql } from 'drizzle-orm'
import { Decimal } from 'decimal.js'
import { canonicalInstrumentKeys, instrumentKey } from '../analytics/scope.js'
import type { Evidence } from '../accounting/model.js'
import type { Database } from '../db/client.js'
import { historyRecoveryJobs, instruments, markets, marketTracking, sharedMarketObservations } from '../db/schema.js'
import { liveReferenceExpired } from './freshness.js'

const dailyPage = 5000

/**
 * The valuation eligibility of a shared market observation as historical (retrospective) evidence, shared by valuation
 * and by history-gap recovery so a recovered day is exactly a day valuation can use: execution evidence never values a
 * holding, a price must exist, and an archival close is available at its effective time while any other observation is
 * available only once it was both effective and retrieved.
 */
export const qualifiedHistoricalMark = sql`${sharedMarketObservations.method} <> 'historical_execution' and ${sharedMarketObservations.price} is not null`
export const historicalMarkAvailability = sql`case when ${sharedMarketObservations.method} in ('historical_close', 'historical_sample')
  then ${sharedMarketObservations.effectiveAt} else greatest(${sharedMarketObservations.effectiveAt}, ${sharedMarketObservations.retrievedAt}) end`
const maxDailyMarks = 60_000
const maxProjected = 120_000

export async function sharedTrackingEvidence(db: Pick<Database, 'select' | 'selectDistinctOn' | 'execute'>, evidence: Evidence[], cutoff: string, from: string | undefined, demo?: { revision: string; catalogRevision?: string; dataset: import('../demo/dataset.js').DemoDataset } | null,
  reported: Array<{ instrument: string; asset: string | null }> = [], retrospective = false) {
  const canonical = canonicalInstrumentKeys(evidence, cutoff)
  const scoped = new Map<string, Map<string, { instrument: string; asset: string; account: string; venue: string }>>()
  for (const item of evidence) {
    const { instrument, asset, account, venue, type } = item.observation
    if (!instrument || !['buy', 'sell', 'opening_position', 'split', 'merge'].includes(type)
      || item.unresolvedReason || item.observation.timestamp > cutoff || !canonical.has(instrumentKey({ venue, account }, instrument))) continue
    const scopes = scoped.get(instrument) ?? new Map()
    scopes.set(JSON.stringify([asset, venue, account]), { instrument, asset, account, venue })
    scoped.set(instrument, scopes)
  }
  const reportedMarks = new Map<string, typeof sharedMarketObservations.$inferSelect>()
  const reportedIds = reported.filter((row) => row.asset).map((row) => row.instrument)
  if (!scoped.size && !reportedIds.length) return { evidence: [], truncated: false, reportedMarks }
  if (demo) {
    const prefix = 'simulation:' + (demo.catalogRevision ?? demo.revision) + ':'
    const demoLegs = await db.select({ id: instruments.id, leg: instruments.externalId,
      provider: markets.providerCode, market: markets.externalId }).from(instruments)
      .innerJoin(markets, eq(instruments.marketId, markets.id)).where(inArray(instruments.id, [...scoped.keys()]))
    const wanted = demoLegs.flatMap((row) => {
      const source = demo.dataset.markets.find((market) => market.provider === row.provider && prefix + market.nativeMarket === row.market
        && market.outcomes.some((leg) => prefix + leg.instrument === row.leg))
      return source ? [{ row, key: [row.provider, source.nativeMarket, source.asset, row.leg.slice(prefix.length)] as const }] : []
    })
    // One read for every leg (markets are unique by provider and external id, instruments by market and external id,
    // so each leg matches at most one native instrument), applied in the legs' order.
    const natives = wanted.length ? await db.select({ id: instruments.id, provider: markets.providerCode, market: markets.externalId,
      asset: markets.settlementAssetCode, leg: instruments.externalId }).from(instruments)
      .innerJoin(markets, eq(instruments.marketId, markets.id))
      .where(sql`(${markets.providerCode}, ${markets.externalId}, ${markets.settlementAssetCode}, ${instruments.externalId}) in (${
        sql.join(wanted.map(({ key }) => sql`(${key[0]}, ${key[1]}, ${key[2]}, ${key[3]})`), sql`, `)})`) : []
    const nativeIds = new Map(natives.map((row) => [JSON.stringify([row.provider, row.market, row.asset, row.leg]), row.id]))
    for (const { row, key } of wanted) {
      const native = nativeIds.get(JSON.stringify(key))
      if (native) scoped.set(native, scoped.get(row.id)!)
    }
  }
  const table = sharedMarketObservations
  const ids = [...new Set([...scoped.keys(), ...reportedIds])]
  const archivalMethods = ['historical_close', 'historical_sample']
  // Executions are trade evidence, never a mark: they are excluded from every valuation path.
  const eligible = (through: string) => and(inArray(table.instrumentId, ids), notInArray(table.method, ['historical_execution']),
    lte(table.effectiveAt, new Date(through)),
    retrospective ? or(lte(table.retrievedAt, new Date(through)), inArray(table.method, archivalMethods))
      : and(lte(table.retrievedAt, new Date(through)), notInArray(table.method, archivalMethods)))
  // The latest eligible observation of every (instrument, asset) pair. The pairs are found by an index skip scan and each
  // latest row by a backward index scan, instead of sorting every observation of the instruments (the same rows and
  // order as DISTINCT ON over (instrument, asset) ordered by effective time and id, descending).
  const idValues = sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)
  const latestAt = (through: string) => db.select({ row: table }).from(table).where(sql`${table.id} in (
      with recursive pairs(instrument_id, asset) as (
        select candidate.id, (select head.asset from ${table} as head where head.instrument_id = candidate.id order by head.asset limit 1)
        from unnest(array[${idValues}]) as candidate(id)
        union all
        select pair.instrument_id, (select step.asset from ${table} as step where step.instrument_id = pair.instrument_id and step.asset > pair.asset order by step.asset limit 1)
        from pairs pair where pair.asset is not null
      )
      select picked.id from pairs cross join lateral (
        select ${table.id} as id from ${table}
        where ${table.instrumentId} = pairs.instrument_id and ${table.asset} = pairs.asset and ${eligible(through)}
        order by ${table.effectiveAt} desc, ${table.id} desc limit 1
      ) picked where pairs.asset is not null)`).orderBy(table.instrumentId, table.asset).limit(5001)
  const latest = await latestAt(cutoff)
  const forecast = await db.select({ instrument: instruments.id, market: markets.id, provider: markets.providerCode }).from(instruments)
    .innerJoin(markets, eq(instruments.marketId, markets.id))
    .where(and(inArray(instruments.id, ids), inArray(markets.providerCode, ['jupiter', 'manifold', 'hyperliquid'])))
  const forecastJournal = await lifecycleAt(db, [...new Set(forecast.map((item) => item.market))], cutoff)
  const closes = new Map(forecast.flatMap(({ instrument, market, provider }) => {
    const close = forecastJournal.get(market)?.findLast((item) => !item.conflict && item.tradingClosesAt)
    return close?.tradingClosesAt ? [[instrument, {
      time: close.tradingClosesAt, known: close.retrievedAt, provider, revision: close.revision,
    }] as const] : []
  }))
  for (const { row } of latest) {
    const close = closes.get(row.instrumentId)
    if (['jupiter_forecast', 'manifold_cpmm', 'hyperliquid_outcome_book'].includes(row.source) && (!close || close.time <= new Date(cutoff))) continue
    if (row.source === 'hyperliquid_outcome_book') {
      const identity = forecast.find((item) => item.instrument === row.instrumentId)
      const status = identity && forecastJournal.get(identity.market)?.at(-1)
      if (status?.lifecycle !== 'open') continue
    }
    if (liveReferenceExpired(row, cutoff)) continue
    reportedMarks.set(JSON.stringify([row.instrumentId, row.asset]), row)
  }
  const availability = retrospective ? historicalMarkAvailability : sql`greatest(${table.effectiveAt}, ${table.retrievedAt})`
  // One mark per UTC day; a period of up to two days (1D) keeps one per hour, matching its hourly closes.
  const unit = from && Date.parse(cutoff) - Date.parse(from) <= 2 * 86_400_000 ? sql.raw(`'hour'`) : sql.raw(`'day'`)
  const day = sql`date_trunc(${unit}, ${availability} AT TIME ZONE 'UTC')`
  // Daily marks are read in bounded pages within the caller's snapshot, so multi-year periods are processed in segments
  // rather than refused at the first page; beyond `maxDailyMarks` the projection reports truncation.
  const daily: Array<{ row: typeof table.$inferSelect }> = []
  let dailyTruncated = false
  if (from && scoped.size) {
    for (let offset = 0; ; offset += dailyPage) {
      if (offset >= maxDailyMarks) { dailyTruncated = true; break }
      const page = await db.selectDistinctOn([table.instrumentId, table.asset, day], { row: table }).from(table)
        .where(and(eligible(cutoff), inArray(table.instrumentId, [...scoped.keys()]), gt(availability, new Date(from))))
        .orderBy(table.instrumentId, table.asset, day, desc(table.effectiveAt), desc(table.id)).limit(dailyPage).offset(offset)
      daily.push(...page)
      if (page.length < dailyPage) break
    }
  }
  const boundaries = from ? [...new Set(evidence.filter(({ observation }) => ['deposit', 'withdrawal'].includes(observation.type)
    && observation.timestamp > from && observation.timestamp <= cutoff).map(({ observation }) => observation.timestamp))] : []
  const anchors = from ? await latestAt(from) : []
  const boundaryLimit = boundaries.length * Math.max(scoped.size, 1) > 10_000
  if (!boundaryLimit && boundaries.length && scoped.size) {
    const times = boundaries.flatMap((value) => [new Date(Date.parse(value) - 1).toISOString(), value])
    const timeValues = sql.join(times.map((value) => sql`(${value}::timestamptz)`), sql`, `)
    const scopes = [...scoped.entries()].flatMap(([id, rows]) => [...new Set([...rows.values()].map((scope) => scope.asset))]
      .map((asset) => sql`(${id}::uuid, ${asset}::text)`))
    const scopeValues = sql.join(scopes, sql`, `)
    const exact = await db.execute<{ id: string }>(sql`
      select distinct picked.id
      from (values ${timeValues}) as cutoffs(at)
      cross join (values ${scopeValues}) as selected(instrument, asset)
      cross join lateral (
        select observation.id from ${table} observation
        where observation.instrument_id = selected.instrument and observation.asset = selected.asset
          and observation.effective_at <= cutoffs.at and observation.method <> 'historical_execution'
          and ((observation.retrieved_at <= cutoffs.at and observation.method not in ('historical_close', 'historical_sample'))
            or (${retrospective} and observation.method in ('historical_close', 'historical_sample')))
        order by observation.effective_at desc, observation.id desc limit 1
      ) picked limit 5001`)
    if (exact.rows.length) anchors.push(...await db.select({ row: table }).from(table)
      .where(inArray(table.id, exact.rows.map((row) => row.id))))
  }
  const rows = [...new Map([...anchors, ...daily, ...latest].map((entry) => [entry.row.id, entry])).values()]
  const projected: Evidence[] = []
  const timestamp = (row: typeof table.$inferSelect) => retrospective && archivalMethods.includes(row.method)
    ? row.effectiveAt : row.retrievedAt > row.effectiveAt ? row.retrievedAt : row.effectiveAt
  const sourceTimes = new Map<string, number>()
  rows.sort((a, b) => timestamp(a.row).getTime() - timestamp(b.row).getTime() || a.row.effectiveAt.getTime() - b.row.effectiveAt.getTime())
  for (const { row } of rows) {
    const close = closes.get(row.instrumentId)
    if (['jupiter_forecast', 'manifold_cpmm', 'hyperliquid_outcome_book'].includes(row.source) && (!close || row.effectiveAt >= close.time || row.retrievedAt >= close.time)) continue
    for (const scope of (scoped.get(row.instrumentId)?.values() ?? [])) {
      if (scope.asset !== row.asset) continue
      const key = JSON.stringify([scope.venue, scope.account, scope.instrument, scope.asset])
      const effective = row.effectiveAt.getTime()
      if (effective < (sourceTimes.get(key) ?? 0)) continue
      sourceTimes.set(key, effective)
      if (projected.length === maxProjected) return { evidence: projected, truncated: true, reportedMarks }
      projected.push({ batchId: row.id, row: 0, marketReference: { source: row.source, method: row.method, revision: row.revision,
        retrievedAt: row.retrievedAt.toISOString(), observedAt: row.observedAt?.toISOString() ?? null,
        ...(row.liquidity ? { liquidity: row.liquidity } : {}) }, observation: { ...scope, id: 'shared-mark:' + row.id, type: 'mark',
        timestamp: timestamp(row).toISOString(), sequence: null, price: new Decimal(row.price).toFixed(),
        quantity: null, amount: null, fee: null, feeAsset: null } })
    }
  }
  for (const { instrument, market, provider } of forecast) {
    if (provider !== 'hyperliquid') continue
    const history = forecastJournal.get(market) ?? []
    for (const item of history.filter((row, index) => row.lifecycle === 'unknown' && !row.tradingClosesAt
      && (index === 0 || history[index - 1]!.lifecycle !== 'unknown' || history[index - 1]!.tradingClosesAt))) {
      for (const scope of scoped.get(instrument)?.values() ?? []) {
        if (projected.length === maxProjected) return { evidence: projected, truncated: true, reportedMarks }
        projected.push({ batchId: item.revision, row: 0, marketReference: { source: 'hyperliquid_outcome_book',
          method: 'catalog_presence_unverified', revision: item.revision, retrievedAt: item.retrievedAt.toISOString(), observedAt: null },
        observation: { ...scope, id: 'outcome-absent:' + item.revision + ':' + instrument, type: 'mark',
          timestamp: item.retrievedAt.toISOString(), sequence: null, price: null, quantity: null, amount: null, fee: null, feeAsset: null } })
      }
    }
  }
  for (const [instrument, close] of closes) {
    const closedAt = retrospective || close.known <= close.time ? close.time : close.known
    if (closedAt > new Date(cutoff)) continue
    for (const scope of scoped.get(instrument)?.values() ?? []) {
      if (projected.length === maxProjected) return { evidence: projected, truncated: true, reportedMarks }
      projected.push({ batchId: close.revision, row: 0, marketReference: { source: close.provider === 'manifold' ? 'manifold_cpmm' : close.provider === 'hyperliquid' ? 'hyperliquid_outcome_book' : 'jupiter_forecast',
        method: 'trading_window_closed', revision: close.revision, retrievedAt: close.known.toISOString(), observedAt: null },
      observation: { ...scope, id: 'jupiter-close:' + instrument, type: 'mark', terminalMarketReference: true,
        timestamp: closedAt.toISOString(), sequence: null, price: null, quantity: null, amount: null, fee: null, feeAsset: null } })
    }
  }
  // Checked archive ranges (history recovery completed or exhausted): evidence for the carry-forward policy that the
  // provider published no newer qualified price over the range (accounting/ledger.ts). Not a price.
  if (scoped.size) {
    const checks = await db.select({ id: historyRecoveryJobs.id, instrument: historyRecoveryJobs.instrumentId, asset: historyRecoveryJobs.quote,
      provider: historyRecoveryJobs.provider, from: historyRecoveryJobs.rangeFrom, through: historyRecoveryJobs.rangeThrough,
      status: historyRecoveryJobs.status, completedAt: historyRecoveryJobs.completedAt }).from(historyRecoveryJobs)
      .where(and(inArray(historyRecoveryJobs.instrumentId, [...scoped.keys()]), inArray(historyRecoveryJobs.kind, ['market_daily', 'market_hourly']),
        inArray(historyRecoveryJobs.status, ['complete', 'exhausted']), lte(historyRecoveryJobs.rangeFrom, new Date(cutoff)),
        // An empty answer from a source whose archive can't vouch for its coverage is not a check.
        or(isNull(historyRecoveryJobs.lastFailure), ne(historyRecoveryJobs.lastFailure, 'provider_coverage_unverified')),
        retrospective ? undefined : lte(historyRecoveryJobs.completedAt, new Date(cutoff)))).limit(20_000)
    for (const check of checks) {
      for (const scope of scoped.get(check.instrument!)?.values() ?? []) {
        if (scope.asset !== check.asset) continue
        if (projected.length === maxProjected) return { evidence: projected, truncated: true, reportedMarks }
        projected.push({ batchId: check.id, row: 0, marketReference: { source: check.provider + '_archive', method: 'archive_checked',
          revision: check.id + ':' + check.status, retrievedAt: (check.completedAt ?? check.through).toISOString(), observedAt: null },
        observation: { ...scope, id: 'archive-checked:' + check.id, type: 'mark', timestamp: check.from.toISOString(),
          coveredThrough: check.through.toISOString(), sequence: null, price: null, quantity: null, amount: null, fee: null, feeAsset: null } })
      }
    }
  }
  if (!demo && scoped.size) {
    const terminal = await db.select({ market: marketTracking, instrument: instruments.id }).from(marketTracking)
      .innerJoin(instruments, eq(instruments.marketId, marketTracking.marketId))
      .where(inArray(instruments.id, [...scoped.keys()]))
    const journal = await lifecycleAt(db, [...new Set(terminal.map(({ market }) => market.marketId))], cutoff)
    for (const { market, instrument } of terminal) {
      const event = journal.get(market.marketId)?.find((row) => row.resolution && !row.conflict)
      const observedAt = event?.retrievedAt.toISOString() ?? market.metadataAt?.toISOString()
      const proof = event?.resolution ?? (!journal.has(market.marketId) ? market.resolution : null)
      if (!proof || !observedAt || observedAt > cutoff) continue
      for (const scope of scoped.get(instrument)!.values()) {
        if (projected.length === maxProjected) return { evidence: projected, truncated: true, reportedMarks }
        projected.push({ batchId: market.marketId, row: 0, marketReference: { source: proof.source ?? 'kalshi_trade_api',
          method: 'verified_resolution', revision: market.marketId + ':' + proof.knownAt,
          retrievedAt: observedAt, observedAt: proof.settlementTime ?? null }, observation: { ...scope,
          id: 'shared-terminal:' + instrument, type: 'mark', terminalMarketReference: true, timestamp: observedAt,
          sequence: null, price: null, quantity: null, amount: null, fee: null, feeAsset: null } })
      }
    }
  }
  return { evidence: projected, truncated: latest.length === 5001 || dailyTruncated || boundaryLimit, reportedMarks }
}
