/**
 * One freshness policy for live market references. Market references, accounting marks, analytics, Risk and
 * Scenario Lab baselines all use it, so a quote that is stale in one surface is stale in every surface.
 *
 * A live reference older than its window is not a current quote. Callers either drop it from current
 * valuation (unavailable, never zero) or expose it separately as a qualified last-known observation.
 * Archival closes, historical executions and captured Demo evidence are not live references.
 */
const liveReferenceSource = /^(?:hyperliquid_outcome_book|polymarket_clob|polymarket_clob_depth|polymarket_clob_ws|kalshi_book|jupiter_orderbook|jupiter_quote|jupiter_forecast|manifold_cpmm|predexon_[a-z]+_book|prediction_[a-z]+_book)$/

export function isLiveReferenceSource(source: string) {
  return liveReferenceSource.test(source)
}

/** Hyperliquid outcome books are polled at most every 90 seconds; other live sources at the five-minute cadence plus jitter. */
export function liveReferenceWindowMs(source: string) {
  return source === 'hyperliquid_outcome_book' ? 120_000 : 360_000
}

/** True when a live reference can no longer stand as a current quote at `at`. Non-live sources return false. */
export function liveReferenceExpired(reference: { source: string; effectiveAt: Date | string; observedAt?: Date | string | null }, at: Date | string | number) {
  if (!isLiveReferenceSource(reference.source)) return false
  const clock = reference.observedAt ?? reference.effectiveAt
  const time = typeof clock === 'string' ? Date.parse(clock) : clock.getTime()
  const cutoff = typeof at === 'number' ? at : typeof at === 'string' ? Date.parse(at) : at.getTime()
  return cutoff - time > liveReferenceWindowMs(reference.source)
}
