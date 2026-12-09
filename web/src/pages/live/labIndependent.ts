/* The Scenario Lab's independent example: a hypothetical portfolio built from scratch with virtual capital, on real
   canonical markets from the approved Sample capture. It needs no connected portfolio and no holdings.

   Nothing here is observed data made up: the markets are canonical markets the backend already tracks, their prices
   are frozen by the backend from eligible reference evidence when the baseline is captured, and the capital and
   purchases are hypothetical (virtual funds). Markets without an eligible recent reference are left out. */
import { backendRequest } from '../../data/liveWorkspace'
import { readLiveMarket } from '../../data/live/marketDetail'
import { readReferences } from '../../data/live/marketCatalog'

export interface IndependentPosition { instrument: string; title: string; venue: string; asset: string; event: string; category: string | null }
export interface IndependentExample { name: string; capital: string; perPosition: string; positions: IndependentPosition[] }
export const INDEPENDENT_NAME = 'Cross-venue research example'
/** Settlement assets the example uses: each has a reporting reference in the backend. */
const ASSETS = new Set(['USD', 'USDC'])

type SampleMarket = { provider: string; nativeMarket: string; asset: string; lifecycle: string; title?: string; eventTitle?: string; nativeEvent?: string; category?: string }
type Sample = { status?: string; markets?: SampleMarket[]; trackingCoverage?: { provider: string; nativeMarket: string; canonicalMarketId?: string }[] }

/** Picks up to `limit` markets: one event with two markets (so related outcomes show in Analyze), then distinct events
 *  spread over venues and categories. Pure, so the selection is testable. */
export function pickMarkets<T extends { id: string; provider: string; event: string; category: string | null }>(xs: T[], limit = 6): T[] {
  const byEvent = new Map<string, T[]>()
  for (const x of xs) byEvent.set(x.event, [...(byEvent.get(x.event) ?? []), x])
  const pair = [...byEvent.values()].find((list) => list.length >= 2)?.slice(0, 2) ?? []
  const out = [...pair]
  const used = new Set(out.map((x) => x.event))
  // Round-robin over venues so the example is cross-venue, preferring categories not yet used.
  const rest = xs.filter((x) => !used.has(x.event))
  while (out.length < limit) {
    const venues = new Set(out.map((x) => x.provider)), cats = new Set(out.map((x) => x.category))
    const next = rest.find((x) => !used.has(x.event) && !venues.has(x.provider) && !cats.has(x.category))
      ?? rest.find((x) => !used.has(x.event) && !cats.has(x.category))
      ?? rest.find((x) => !used.has(x.event))
    if (!next) break
    out.push(next); used.add(next.event)
  }
  return out
}

let pending: Promise<IndependentExample> | null = null
export function independentExample(): Promise<IndependentExample> {
  pending ??= build().finally(() => { pending = null })
  return pending
}

async function build(): Promise<IndependentExample> {
  const sample = await backendRequest('sample') as Sample
  const coverage = new Map((sample.trackingCoverage ?? []).map((r) => [`${r.provider}|${r.nativeMarket}`, r.canonicalMarketId]))
  const candidates = (sample.status === 'available' ? sample.markets ?? [] : []).flatMap((m) => {
    const id = coverage.get(`${m.provider}|${m.nativeMarket}`)
    return m.lifecycle === 'open' && id && ASSETS.has(m.asset) ? [{ id, provider: m.provider, event: m.nativeEvent ?? m.eventTitle ?? id, category: m.category ?? null }] : []
  })
  // Twice as many as needed, so markets without an eligible reference can drop out.
  const shortlist = pickMarkets(candidates, 12)
  const details = await Promise.all(shortlist.map((x) => readLiveMarket(x.id).then((d) => ({ x, d }), () => null)))
  const yes = details.flatMap((r) => {
    if (!r || r.d.lifecycle !== 'open' || !r.d.settlementAsset || !ASSETS.has(r.d.settlementAsset)) return []
    const o = r.d.outcomes.find((o) => o.type?.toLowerCase() === 'yes' && o.canonicalInstrumentId)
    return o ? [{ id: r.x.id, provider: r.x.provider, event: r.d.event.id, category: r.d.category ?? r.x.category, instrument: o.canonicalInstrumentId!, title: r.d.title ?? 'Unnamed market', asset: r.d.settlementAsset }] : []
  })
  if (!yes.length) return { name: INDEPENDENT_NAME, capital: '1000', perPosition: '100', positions: [] }
  const refs = readReferences(await backendRequest('market-references?' + new URLSearchParams({ instruments: yes.map((x) => x.instrument).join(',') })))
  // Eligible: a recent reference strictly inside (0, 1), so a purchase at that price is meaningful.
  const eligible = yes.filter((x) => refs.some((r) => r.instrumentId === x.instrument && r.availability === 'recent_reference' && r.price != null && Number(r.price) > 0.02 && Number(r.price) < 0.98))
  const chosen = pickMarkets(eligible, 6)
  return { name: INDEPENDENT_NAME, capital: '1000', perPosition: '100',
    positions: chosen.map((x) => ({ instrument: x.instrument, title: x.title, venue: x.provider, asset: x.asset, event: x.event, category: x.category })) }
}
