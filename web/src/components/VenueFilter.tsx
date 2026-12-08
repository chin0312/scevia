/* The platform filter for Overview and Analytics, built from the venues the selected portfolio actually holds
   accounts on. It isn't shown when there's only one venue (or none), and a preference for a venue the portfolio
   doesn't hold falls back to all venues. The value is a venue id, so every figure on the page uses the same scope. */
import { useMemo, useState } from 'react'
import { venueName, venuesOf, type VenueId } from '../data/venues'
import type { PlatformFilter } from '../lib/finance'
import { Pills } from './ui'
import { PlatformBadge } from './PlatformLogo'

export function useVenueFilter(accounts: { venue: VenueId }[], preferred: PlatformFilter = 'all') {
  const venues = useMemo(() => venuesOf(accounts), [accounts])
  const [chosen, setChosen] = useState<PlatformFilter>(preferred)
  const f: PlatformFilter = chosen !== 'all' && venues.includes(chosen) ? chosen : 'all'
  return { venues, f, setF: setChosen, label: f === 'all' ? 'All' : venueName(f) }
}

export function VenueFilter({ venues, f, setF, counts }: { venues: VenueId[]; f: PlatformFilter; setF: (f: PlatformFilter) => void; counts?: (f: PlatformFilter) => number }) {
  if (venues.length <= 1) return null
  const options = ['All', ...venues.map(venueName)]
  const idOf = (label: string): PlatformFilter => (label === 'All' ? 'all' : venues.find((v) => venueName(v) === label) ?? 'all')
  const value = f === 'all' ? 'All' : venueName(f)
  return <Pills label="Platform" options={options} value={value} onChange={(l) => setF(idOf(l))} icons={Object.fromEntries(venues.map((v) => [venueName(v), <PlatformBadge key={v} p={v} size={16} />]))} counts={counts ? Object.fromEntries(options.map((o) => [o, counts(idOf(o))])) : undefined} />
}
