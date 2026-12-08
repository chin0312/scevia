/* Investment classification dimensions shared by Composition, Risk and Scenario Lab, for every portfolio mode.

   Each dimension is an exclusive taxonomy, so its group weights add to 100% of one denominator:
   - Region is the geographic subject of the event (not the user, venue, network or settlement asset).
     An event about the whole world is Global; one with no geographic subject (a crypto price) is Non-geographic; one
     without recorded geography is Unclassified. An event with more than one subject goes to one "Multiple …" group
     instead of being split, because the source gives no allocated weights.
   - Underlying follows the same rule: one recorded underlying is its own group, several go to "Multiple underlyings",
     none recorded for an event that has no financial underlying is "No financial underlying", unknown is Unclassified.
   Classifications are read from recorded metadata only; nothing here infers them from market titles. */
import type { Geography } from '../data/types'

/** Region is the one geographic breakdown. Country isn't a classification in the MVP (the backend excludes country
 *  grouping), so it appears in no view, drill-down, hierarchy, detail or comparison. */
export const PRIMARY_DIMENSIONS = ['category', 'underlying', 'region', 'platform', 'outcome'] as const
export const MORE_DIMENSIONS = ['subcategory', 'horizon', 'settlement', 'contract', 'account'] as const
export const DIMENSIONS = [...PRIMARY_DIMENSIONS, ...MORE_DIMENSIONS] as const
export type Dimension = (typeof DIMENSIONS)[number]
export const DIMENSION_LABEL: Record<Dimension, string> = {
  category: 'Category', underlying: 'Underlying', region: 'Region', platform: 'Platform', outcome: 'Outcome',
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
export const underlyingOf = (u: readonly string[] | null | undefined) => exclusive(u, 'No financial underlying', 'Multiple underlyings')
/** The backend's reviewed underlying ids as people read them; `none` is an event with no financial underlying. */
export const UNDERLYING_LABEL: Record<string, string> = {
  subject_nba: 'NBA', subject_wnba: 'WNBA', subject_nfl: 'NFL', subject_mlb: 'MLB', subject_nhl: 'NHL',
  subject_ufc: 'UFC', subject_formula_1: 'Formula 1', subject_openai: 'OpenAI',
  subject_us_presidential_elections: 'US presidential elections', subject_us_presidential_nominations: 'US presidential nominations', subject_us_congress: 'US Congress', subject_us_federal_budget: 'US federal budget',
  subject_premier_league: 'Premier League', subject_fifa_world_cup: 'FIFA World Cup', subject_wimbledon: 'Wimbledon',
  subject_basketball: 'Basketball', subject_football: 'American football', subject_soccer: 'Soccer', subject_tennis: 'Tennis',
  subject_elections: 'Elections', subject_awards: 'Awards', subject_artificial_intelligence: 'Artificial intelligence', subject_geopolitics: 'Geopolitics',
  none: 'No financial underlying', us_federal_funds_rate: 'US federal funds rate', uk_bank_rate: 'UK Bank Rate', us_cpi: 'US CPI',
  us_unemployment_rate: 'US unemployment rate', us_real_gdp: 'US real GDP', uk_real_gdp: 'UK real GDP', japan_real_gdp: 'Japan real GDP',
  global_surface_temperature: 'Global surface temperature', bitcoin: 'Bitcoin', ethereum: 'Ether', solana: 'Solana', hyperliquid: 'HYPE',
}

/** Days from the as-of date to the scheduled resolution date, in the same buckets the backend uses. */
export const HORIZONS = [['overdue', 'Past scheduled date'], ['within7Days', 'Within 7 days'], ['within30Days', '8 to 30 days'], ['within90Days', '31 to 90 days'], ['later', 'Over 90 days'], ['unknown', 'No scheduled date']] as const
export function horizonOf(resolves: string | null | undefined, asOf: string): Group {
  const at = resolves ? Date.parse(resolves) : NaN, now = Date.parse(asOf)
  if (!Number.isFinite(at) || !Number.isFinite(now)) return { key: 'unknown', label: 'No scheduled date' }
  const d = (at - now) / 86_400_000
  const k = d <= 0 ? 'overdue' : d <= 7 ? 'within7Days' : d <= 30 ? 'within30Days' : d <= 90 ? 'within90Days' : 'later'
  return { key: k, label: HORIZONS.find(([x]) => x === k)![1] }
}
