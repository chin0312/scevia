/* The Scenario Lab's research example: a curated, versioned hypothetical portfolio on real canonical markets
   (backend `GET /scenario-examples/research`). It needs no connected portfolio. Only the capital and purchases are
   hypothetical: each market's price is the archived reference the backend freezes at the example's reference date,
   under the normal lifecycle and freshness rules. The example opens only when every market resolved and priced; if the
   archived references can't be frozen, current references are used only when they are complete too. Variants are
   alternative purchase amounts over the same markets, evaluated by the backend like any draft. */
import { backendRequest } from '../../data/liveWorkspace'
import { previewBaseline, type Baseline, type ScenarioRoot } from '../../data/live/scenarios'
import { defaultFundingAsset } from './labMulti'

export interface ResearchMarket { key: string; provider: string; nativeMarket: string; instrument: string; asset: string; category: string }
export interface ResearchVariant { id: string; name: string; description: string; amounts: Record<string, string> }
export interface ResearchExample {
  id: string; version: string; name: string; referenceDate: string
  capital: Record<string, string>; markets: ResearchMarket[]; variants: ResearchVariant[]
}
type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const s = (v: unknown) => (typeof v === 'string' && v ? v : null)

/** The example as the backend resolved it, or null when any market couldn't be resolved, priced or classified. */
export function readResearchExample(raw: unknown): ResearchExample | null {
  if (!isObj(raw) || raw.complete !== true || !Array.isArray(raw.markets) || !Array.isArray(raw.variants)) return null
  const markets = raw.markets.filter(isObj).map((m) => ({ key: s(m.key), provider: s(m.provider), nativeMarket: s(m.nativeMarket), instrument: s(m.instrument), asset: s(m.asset), category: s(m.category) }))
  if (!markets.length || markets.some((m) => Object.values(m).some((v) => v == null))) return null
  const variants = raw.variants.filter(isObj).flatMap((v) => (s(v.id) && s(v.name) && isObj(v.amounts)
    ? [{ id: s(v.id)!, name: s(v.name)!, description: s(v.description) ?? '', amounts: Object.fromEntries(Object.entries(v.amounts).flatMap(([k, a]) => (typeof a === 'string' ? [[k, a]] : []))) }] : []))
  const capital = isObj(raw.capital) ? Object.fromEntries(Object.entries(raw.capital).flatMap(([k, a]) => (typeof a === 'string' ? [[k, a]] : []))) : {}
  if (!variants.length || !s(raw.referenceDate) || !s(raw.name)) return null
  return { id: s(raw.id) ?? 'research', version: s(raw.version) ?? '', name: s(raw.name)!, referenceDate: s(raw.referenceDate)!, capital, markets: markets as ResearchMarket[], variants }
}

/** The example's virtual accounts: one per venue it uses, in the asset its markets settle in. */
export function researchBuckets(ex: ResearchExample) {
  const venues = [...new Set(ex.markets.map((m) => m.provider))]
  return venues.map((venue) => ({ id: `v-${venue}`, venue, asset: ex.markets.find((m) => m.provider === venue)?.asset ?? defaultFundingAsset(venue), cash: ex.capital[venue] ?? '0' }))
}

/** A variant's purchase per instrument (markets it leaves out have no purchase). */
export function variantAmounts(ex: ResearchExample, variant: ResearchVariant) {
  return new Map(ex.markets.flatMap((m) => { const a = variant.amounts[m.key]; return a && Number(a) > 0 ? [[m.instrument, a] as const] : [] }))
}

/** Freezes the example's baselines at a cutoff and checks every market has a reference there. */
async function freeze(root: ScenarioRoot, ex: ResearchExample, asOf: string): Promise<Baseline[] | null> {
  const buckets = researchBuckets(ex)
  const assets = [...new Set(buckets.map((b) => b.asset))].sort()
  const baselines = await Promise.all(assets.map((asset) => previewBaseline(root, { mode: 'scratch', asset, asOf,
    buckets: buckets.filter((b) => b.asset === asset).map((b) => ({ id: b.id, venue: b.venue, account: `virtual-${b.id}`, cash: b.cash })),
    catalog: ex.markets.filter((m) => m.asset === asset).map((m) => m.instrument) })))
  const priced = ex.markets.every((m) => baselines.some((b) => b.instruments.some((i) => i.id === m.instrument && i.mark != null)))
  return priced ? baselines : null
}

/** The example and the reference date it can be frozen at completely: its archived reference date first, then
 *  current references. Throws when neither is complete, so a partial example is never opened. */
export async function prepareResearchExample(root: ScenarioRoot): Promise<{ example: ResearchExample; asOf: string; archived: boolean }> {
  const example = readResearchExample(await backendRequest('scenario-examples/research'))
  if (!example) throw new Error('The research example’s markets aren’t available in this workspace.')
  if (await freeze(root, example, example.referenceDate)) return { example, asOf: example.referenceDate, archived: true }
  const now = new Date().toISOString()
  if (await freeze(root, example, now)) return { example, asOf: now, archived: false }
  throw new Error('Some of the example’s markets have no recent reference price right now. Try again later.')
}
