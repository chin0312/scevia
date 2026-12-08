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
