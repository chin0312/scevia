import { backendRequest } from '../liveWorkspace'
import { readLiveMarket } from './marketDetail'
import { liveMarketCatalog, providerCode, readReferences } from './marketCatalog'
import type { HistoryPageDto } from '../../lib/references'

export interface ExamplePosition {
  instrumentId: string
  title: string
  outcome: string | null
  venue: string
  asset: string
  /** An exact stored observation time for the replay's original entry. */
  entryAt: string | null
}
type Capture = {
  status?: string
  markets?: { provider: string; nativeMarket: string; lifecycle: string; asset: string; tradingOpensAt?: string }[]
  trackingCoverage?: { provider: string; nativeMarket: string; canonicalMarketId?: string }[]
  quotes?: { provider: string; nativeMarket: string; effectiveAt: string; canonicalEvidence?: unknown }[]
}

async function captured(history: boolean): Promise<ExamplePosition[]> {
  const sample = await backendRequest('sample') as Capture
  if (sample.status !== 'available' || !Array.isArray(sample.markets) || !Array.isArray(sample.trackingCoverage)) return []
  const quotes = Array.isArray(sample.quotes) ? sample.quotes : []
  const matches = sample.markets.flatMap((m) => {
    if (m.lifecycle !== 'open') return []
    const id = sample.trackingCoverage!.find((r) => r.provider === m.provider && r.nativeMarket === m.nativeMarket)?.canonicalMarketId
    const hasHistory = quotes.some((q) => q.provider === m.provider && q.nativeMarket === m.nativeMarket && q.canonicalEvidence)
    return id && (!history || hasHistory) ? [{ id, m }] : []
  })
  // Prefer compatible funding and distinct markets. Exact assets come from canonical detail.
  const unique = [...new Map(matches.filter(({ m }) => m.asset === 'USDC' || m.asset === 'USD').map((x) => [x.id, x])).values()]
  const venues = [...new Set(unique.map(({ m }) => m.provider))]
  const selected = history ? unique.slice(0, 7) : [
    ...venues.flatMap((venue) => unique.filter(({ m }) => m.provider === venue).slice(0, 2)),
    ...unique,
  ].filter((item, i, all) => all.findIndex((x) => x.id === item.id) === i).slice(0, 7)
  const details = await Promise.all(selected.map(({ id }) => readLiveMarket(id).catch(() => null)))
  const mapped = details.flatMap((d) => d?.title && d.settlementAsset && d.lifecycle === 'open' ? d.outcomes.filter((o) => o.type?.toLowerCase() === 'yes').slice(0, 1).map((o) => ({
    instrumentId: o.canonicalInstrumentId ?? o.id, title: d.title!, outcome: o.type, venue: d.venue, asset: d.settlementAsset!, entryAt: null, opensAt: d.opensAt.value,
  })) : [])
  if (!mapped.length) return []
  if (history) return histories(mapped.slice(0, 4))
  const refs = readReferences(await backendRequest('market-references?' + new URLSearchParams({ instruments: mapped.map((x) => x.instrumentId).join(',') })))
  const eligible = mapped.filter((x) => refs.some((r) => r.instrumentId === x.instrumentId && r.availability === 'recent_reference' && Number(r.price) > 0))
  const groups = ['USDC', 'USD'].map((asset) => eligible.filter((x) => x.asset === asset))
  const group = groups.sort((a, b) => Math.min(b.length, 3) - Math.min(a.length, 3) ||
    new Set(b.map((x) => x.venue)).size - new Set(a.map((x) => x.venue)).size)[0]
  return [...new Map(group.map((x) => [x.venue, x])).values(), ...group]
    .filter((x, i, all) => all.findIndex((y) => y.instrumentId === x.instrumentId) === i).slice(0, 3)
}

async function histories(items: (ExamplePosition & { opensAt?: string | null })[]): Promise<ExamplePosition[]> {
  const through = new Date().toISOString()
  const from = new Date(Date.parse(through) - 30 * 86_400_000).toISOString()
  const positions = await Promise.all(items.map(async (item) => {
    const page = await backendRequest('market-references/history', { instrumentId: item.instrumentId, from, through }).catch(() => null) as HistoryPageDto | null
    const reference = page?.observations?.filter((o) => o.instrumentId === item.instrumentId && Number(o.price) > 0 &&
      Date.parse(o.effectiveAt) < Date.parse(through.slice(0, 10)) && (!item.opensAt || Date.parse(o.effectiveAt) >= Date.parse(item.opensAt)))
      .sort((a, b) => a.effectiveAt.localeCompare(b.effectiveAt)).at(0)
    return reference ? { ...item, entryAt: reference.effectiveAt } : null
  }))
  return positions.filter((p) => p !== null).slice(0, 2)
}

let pendingCurrent: Promise<ExamplePosition[]> | undefined
let pendingHistory: Promise<ExamplePosition[]> | undefined
export function researchExample(history: boolean): Promise<ExamplePosition[]> {
  const pending = history ? pendingHistory : pendingCurrent
  if (pending) return pending
  const request = (async () => {
    const verified = await captured(history).catch(() => [])
    if (verified.length) return verified
    // If the authorized capture has no eligible market, try a bounded catalog lookup.
    const catalog = liveMarketCatalog()
    const result = await catalog.searchCoverage!('', { provider: 'ks', status: 'active' })
    const candidates = result.events.flatMap((event) => event.markets).filter((m) => m.status === 'open').slice(0, 4)
    const eligible: ExamplePosition[] = []
    for (const candidate of candidates) {
      const resolved = await catalog.resolveLink(candidate.marketId, { provider: candidate.provider })
      if (resolved.status !== 'resolved') continue
      const market = resolved.event.markets[0]
      if (market?.denomination !== 'USD') continue
      const outcome = market.outcomes.find((o) => o.canonicalOutcomeId && (history || Number(o.refPrice) > 0))
      if (outcome?.canonicalOutcomeId) eligible.push({ instrumentId: outcome.canonicalOutcomeId, title: market.marketTitle, outcome: outcome.outcome, venue: providerCode(market.provider), asset: market.denomination, entryAt: null })
      if (eligible.length === 2) break
    }
    return history ? histories(eligible) : eligible
  })().finally(() => { if (history) pendingHistory = undefined; else pendingCurrent = undefined })
  if (history) pendingHistory = request
  else pendingCurrent = request
  return request
}
