/* Market catalog backed by the backend's market-evidence service (development connection). Provider APIs are called by
   the backend's trusted adapters; the browser only talks to the loopback proxy and never fetches a pasted URL.

   What is kept from the service, never invented:
   - capability: discovery reports how many provider candidates were seen and how many the service supports;
   - acquisition source vs venue: `acquiredVia` names the data source, `provider` the venue;
   - canonical identity: the service's market UUID and outcome UUIDs once the market is identified;
   - nullable prices: an outcome without an eligible reference has no price (never 0 or a midpoint guess);
   - lifecycle and the scheduled deadline; the underlying the contract references (BTC, HYPE, …). */
import { backendRequest } from '../liveWorkspace'
import { parseMarketLink, type CatalogEvent, type CatalogMarket, type LinkResolution, type MarketCatalog } from '../../lib/markets'
import { readDecimal } from '../workspace'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown) => (typeof v === 'string' && v ? v : null)

export interface DiscoveredMarket { id: string; title: string; underlying: string | null; threshold: string | null; deadline: string | null; outcomes: { nativeId: string; side: 'YES' | 'NO' }[] }
export interface Discovery { markets: DiscoveredMarket[]; candidates: number | null; supported: number | null; denomination: string | null }
export function readDiscovery(raw: unknown): Discovery {
  const v = isObj(raw) ? raw : {}
  const markets = (Array.isArray(v.markets) ? v.markets : []).filter(isObj).flatMap((m): DiscoveredMarket[] => {
    const id = s(m.id) ?? (typeof m.id === 'number' ? String(m.id) : null), title = s(m.title)
    if (!id || !title) return []
    const outcomes = (Array.isArray(m.outcomes) ? m.outcomes : []).filter(isObj).flatMap((o) => {
      const nativeId = s(o.id), side = o.side === 'yes' ? 'YES' as const : o.side === 'no' ? 'NO' as const : null
      return nativeId && side ? [{ nativeId, side }] : []
    })
    return [{ id, title, underlying: s(m.underlying), threshold: s(m.threshold), deadline: s(m.deadline), outcomes }]
  })
  return { markets, candidates: typeof v.rawCount === 'number' ? v.rawCount : null, supported: typeof v.supportedCount === 'number' ? v.supportedCount : null, denomination: s(v.denomination) }
}

export interface Reference { instrumentId: string; price: number | null; lastKnownPrice: number | null; availability: string; lifecycle: string | null; source: string | null; observedAt: string | null }
export interface IdentifiedMarket { marketId: string; lifecycle: string | null; closesAt: string | null; underlying: string | null; quoteAvailability: string | null
  outcomes: { id: string; outcome: 'YES' | 'NO' | null; nativeId: string | null; denomination: string | null; reference: Reference | null }[] }

const outcomeSide = (name: string | null) => (name && /^yes$/i.test(name) ? 'YES' as const : name && /^no$/i.test(name) ? 'NO' as const : null)

/** Identify a provider market (canonical UUIDs) and read its current references. */
export async function identify(provider: string, market: string, transport: typeof fetch = fetch): Promise<IdentifiedMarket | { status: string }> {
  const r = await backendRequest('market-evidence', { provider, market }, transport)
  if (!isObj(r) || r.status !== 'identified' || !s(r.marketId)) return { status: isObj(r) ? s(r.status) ?? 'unidentified' : 'unidentified' }
  const meta = isObj(r.metadata) ? r.metadata : {}
  const legs = (Array.isArray(r.outcomes) ? r.outcomes : []).filter(isObj).flatMap((o) => (s(o.id) ? [o] : []))
  const refs = legs.length ? await backendRequest('market-references?' + new URLSearchParams({ instruments: legs.map((o) => s(o.id)!).join(',') }), undefined, transport) : null
  const list = isObj(refs) && Array.isArray(refs.references) ? refs.references.filter(isObj) : []
  const close = typeof meta.closeTime === 'number' ? new Date(meta.closeTime).toISOString() : s(meta.closeTime)
  return {
    marketId: s(r.marketId)!, lifecycle: s(meta.lifecycle), closesAt: close, underlying: s(meta.underlying), quoteAvailability: s(r.quoteAvailability),
    outcomes: legs.map((o) => {
      const ref = list.find((x) => (s(x.instrumentId) ?? s(x.id)) === s(o.id))
      return { id: s(o.id)!, outcome: outcomeSide(s(o.outcome)), nativeId: s(o.nativePosition), denomination: s(o.denomination),
        reference: ref ? { instrumentId: s(o.id)!, price: readDecimal(ref.price), lastKnownPrice: readDecimal(ref.lastKnownPrice), availability: s(ref.availability) ?? 'unavailable',
          lifecycle: s(ref.lifecycle), source: s(ref.source), observedAt: s(ref.observedAt) } : null }
    }),
  }
}

/** A discovered market as a catalog event. Prices stay unavailable until the market is identified and referenced. */
export function toCatalogEvent(provider: string, m: DiscoveredMarket, denomination: string | null, id?: IdentifiedMarket): CatalogEvent {
  const market: CatalogMarket = {
    provider, marketId: m.id, marketTitle: m.title, settlementGroup: id?.marketId ?? `${provider}:${m.id}`, category: 'Crypto',
    status: id?.lifecycle === 'resolved' ? 'resolved' : id?.lifecycle === 'closed' ? 'closed' : 'open',
    resolves: m.deadline ?? id?.closesAt ?? '', rules: m.title, refAsOf: null, fee: null, closesAt: id?.closesAt ?? m.deadline,
    denomination: (denomination as CatalogMarket['denomination']) ?? null, identity: 'provider', acquiredVia: [provider],
    ...(id ? { canonicalId: id.marketId } : {}),
    outcomes: m.outcomes.map((o) => {
      const leg = id?.outcomes.find((x) => x.outcome === o.side)
      return { outcome: o.side, refPrice: leg?.reference?.price ?? null, nativeId: o.nativeId, canonicalOutcomeId: leg?.id ?? null }
    }),
  }
  const observed = id?.outcomes.map((o) => o.reference?.observedAt).filter((t): t is string => !!t).sort()[0]
  if (observed) market.refAsOf = observed
  return { provider, eventId: m.id, eventTitle: m.title, url: '', markets: [market], available: true }
}

/** The backend market catalog for one venue's discovery route (today: Hyperliquid outcome markets). */
export function backendCatalog(provider = 'hyperliquid', transport: typeof fetch = fetch): MarketCatalog & { discover(q?: string): Promise<Discovery> } {
  const discover = async (q?: string) => readDiscovery(await backendRequest(`market-evidence/${provider}${q ? '?' + new URLSearchParams({ q }) : ''}`, undefined, transport))
  return {
    label: 'Market data', live: true, discover,
    async search(query, opts) {
      if (opts?.provider && opts.provider !== provider) return []
      const d = await discover(query.trim() || undefined)
      return d.markets.map((m) => toCatalogEvent(provider, m, d.denomination))
    },
    async resolveLink(raw): Promise<LinkResolution> {
      const id = raw.trim().replace(/^#/, '')
      if (!/^\d{1,12}$/.test(id)) { const p = parseMarketLink(raw); return p.ok ? { status: 'not-found', provider: p.provider } : p.res }
      try {
        const d = await discover(id)
        const m = d.markets.find((x) => x.id === id)
        if (!m) return { status: 'not-found', provider }
        const found = await identify(provider, id, transport)
        if (!('marketId' in found)) return { status: 'unavailable', provider, eventTitle: m.title }
        return { status: 'resolved', event: toCatalogEvent(provider, m, d.denomination, found) }
      } catch { return { status: 'temporarily-unavailable', provider } }
    },
  }
}
