export const allocationDimensions = ['byPosition', 'byInstrument', 'byMarket', 'byEvent', 'byCategory', 'byVenue',
  'byAccount', 'byOutcome', 'bySettlementAsset', 'byUnderlying', 'byRegion', 'byResolutionHorizon', 'bySubcategory', 'byContractType'] as const
export const allocationBases = ['marked_value', 'gross_acquisition_notional', 'fee_inclusive_basis', 'position_count', 'cash_inclusive'] as const

const day = 86_400_000

export const eventRegions = ['Global', 'North America', 'South America', 'Europe', 'Asia',
  'Africa', 'Oceania', 'Multi-region', 'Unclassified'] as const

export function classifyEventRegion(venue: string, eventId: string) {
  // Only recognize an exact venue series. An unknown market title cannot establish geography.
  const nativeEvent = eventId.replace(/^simulation:[a-f0-9]{64}:/, '')
  if (venue === 'kalshi' && /^KXFEDDECISION-[0-9]{2}[A-Z]{3}$/.test(nativeEvent)) {
    return { value: 'North America' as const, provenance: 'kalshi_us_federal_reserve_decision_series' }
  }
  return { value: 'Unclassified' as const, provenance: 'insufficient_geographic_evidence' }
}

export function resolutionHorizon(expectedResolutionAt: Date | string | null | undefined, cutoff: string) {
  if (!expectedResolutionAt) return 'unknown'
  const remaining = (typeof expectedResolutionAt === 'string' ? Date.parse(expectedResolutionAt) : expectedResolutionAt.getTime()) - Date.parse(cutoff)
  if (!Number.isFinite(remaining)) return 'unknown'
  if (remaining <= 0) return 'overdue'
  if (remaining <= 7 * day) return 'within7Days'
  if (remaining <= 30 * day) return 'within30Days'
  if (remaining <= 90 * day) return 'within90Days'
  return 'later'
}

type ReviewedUnderlying = { underlying: string; condition: string }
const globalPriceBenchmarks = new Set(['bitcoin', 'ethereum', 'solana', 'hyperliquid'])

export function classifyMarket(venue: string, eventId: string, category: string | null,
  expectedResolutionAt: Date | null | undefined, cutoff: string, underlying?: ReviewedUnderlying, binary = false) {
  const eventRegion = classifyEventRegion(venue, eventId)
  const globalPrice = underlying && globalPriceBenchmarks.has(underlying.underlying)
  const contractType = underlying?.condition.startsWith('touch_') ? 'price_touch'
    : underlying?.condition === 'close_up' || underlying?.condition === 'close_down' ? 'price_direction'
      : underlying ? 'price_threshold' : binary ? 'standard_binary' : null
  return {
    category,
    subcategory: eventRegion.provenance === 'kalshi_us_federal_reserve_decision_series' ? 'monetary_policy'
      : globalPrice ? 'crypto_price' : null,
    region: globalPrice && eventRegion.value === 'Unclassified'
      ? { value: 'Global' as const, provenance: 'reviewed_global_crypto_price_condition' } : eventRegion,
    underlying: underlying?.underlying ?? null,
    contractType,
    contractTypeProvenance: underlying ? 'reviewed_underlying_mapping' : binary ? 'reviewed_binary_payout' : null,
    resolutionHorizon: resolutionHorizon(expectedResolutionAt, cutoff),
  }
}
