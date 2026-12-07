/* Investment classification dimensions shared by Composition, Risk and Scenario Lab, for every portfolio mode.

   Each dimension is an exclusive taxonomy, so its group weights add to 100% of one denominator:
   - Region and Country are the geographic subject of the event (not the user, venue, network or settlement asset).
     An event about the whole world is Global; one with no geographic subject (a crypto price) is Non-geographic; one
     without recorded geography is Unclassified. An event with more than one subject goes to one "Multiple …" group
     instead of being split, because the source gives no allocated weights.
   - Underlying follows the same rule: one recorded underlying is its own group, several go to "Multiple underlyings",
     none recorded for an event that has no financial underlying is "No financial underlying", unknown is Unclassified.
   Classifications are read from recorded metadata only; nothing here infers them from market titles. */
import type { Geography } from '../data/types'

/** Region is the one geographic breakdown in navigation. Country is kept as metadata: it is reached through a Region
 *  drill-down, the geographic treemap hierarchy, event and market details and comparison attributes, never as a
 *  second, near-duplicate primary view. */
export const PRIMARY_DIMENSIONS = ['category', 'underlying', 'region', 'platform', 'outcome'] as const
export const MORE_DIMENSIONS = ['subcategory', 'horizon', 'settlement', 'contract', 'account'] as const
export const DIMENSIONS = [...PRIMARY_DIMENSIONS, ...MORE_DIMENSIONS] as const
/** Metadata dimensions that exist for drill-down and details but aren't navigation choices. */
export const DETAIL_DIMENSIONS = ['country'] as const
export type Dimension = (typeof DIMENSIONS)[number] | (typeof DETAIL_DIMENSIONS)[number]
export const DIMENSION_LABEL: Record<Dimension, string> = {
  category: 'Category', underlying: 'Underlying', region: 'Region', country: 'Country', platform: 'Platform', outcome: 'Outcome',
  subcategory: 'Subcategory', horizon: 'Resolution horizon', settlement: 'Settlement asset', contract: 'Contract type', account: 'Account',
}

export const UNCLASSIFIED = { key: 'unclassified', label: 'Unclassified' } as const
/** Group keys that say nothing about what is held: two positions in them don't share an exposure. */
const OPAQUE = new Set(['unclassified', 'unmapped', 'multiple', 'none'])
export const comparableKey = (key: string) => !OPAQUE.has(key)
type Group = { key: string; label: string }
const one = (v: string): Group => ({ key: v, label: v })

/** Exclusive group of a multi-valued attribute: null is unknown, [] is "none", several values share one group. */
export function exclusive(values: readonly string[] | null | undefined, none: string, many: string): Group {
  if (values == null) return UNCLASSIFIED
  if (values.length === 0) return { key: 'none', label: none }
  return values.length === 1 ? one(values[0]) : { key: 'multiple', label: many }
}

export function regionOf(g: Geography | null | undefined): Group {
  if (!g) return UNCLASSIFIED
  if (g.scope === 'global') return { key: 'global', label: 'Global' }
  if (g.scope === 'non_geographic') return { key: 'non_geographic', label: 'Non-geographic' }
  return exclusive(g.regions, 'Unclassified', 'Multiple regions')
}
export function countryOf(g: Geography | null | undefined): Group {
  if (!g) return UNCLASSIFIED
  if (g.scope === 'global') return { key: 'global', label: 'Global' }
  if (g.scope === 'non_geographic') return { key: 'non_geographic', label: 'Non-geographic' }
  return exclusive(g.countries, 'Regional, no single country', 'Multiple countries')
}
export const underlyingOf = (u: readonly string[] | null | undefined) => exclusive(u, 'No financial underlying', 'Multiple underlyings')

/** Days from the as-of date to the scheduled resolution date, in the same buckets the backend uses. */
export const HORIZONS = [['overdue', 'Past scheduled date'], ['within7Days', 'Within 7 days'], ['within30Days', '8 to 30 days'], ['within90Days', '31 to 90 days'], ['later', 'Over 90 days'], ['unknown', 'No scheduled date']] as const
export function horizonOf(resolves: string | null | undefined, asOf: string): Group {
  const at = resolves ? Date.parse(resolves) : NaN, now = Date.parse(asOf)
  if (!Number.isFinite(at) || !Number.isFinite(now)) return { key: 'unknown', label: 'No scheduled date' }
  const d = (at - now) / 86_400_000
  const k = d <= 0 ? 'overdue' : d <= 7 ? 'within7Days' : d <= 30 ? 'within30Days' : d <= 90 ? 'within90Days' : 'later'
  return { key: k, label: HORIZONS.find(([x]) => x === k)![1] }
}
