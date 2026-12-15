/* Public market lookup for scenario construction: search markets and resolve supported market links.

   This is the boundary the Scenario Lab UI talks to. Today it is backed by a small, deterministic SAMPLE catalog
   (data/sampleMarkets.ts), clearly labelled as such. In Phase 2 a backend implementation replaces it: provider
   APIs are called by trusted backend adapters, never from the browser, and the browser never fetches the pasted URL.
   Public market data is independent of the user's private portfolio. */
import type { Category, Denomination, Platform } from '../data/types'
import type { InstrumentRef, Outcome } from './finance'
import type { FeeSchedule } from './fees'
import { venueForHost } from '../data/venues'

/** `unknown`: the provider listing doesn't establish the lifecycle (identification does, or it stays unknown). */
export type MarketStatus = 'open' | 'closed' | 'resolved' | 'unknown'
/** One outcome of a binary market. `nativeId` is the provider's own outcome/instrument id (a Polymarket token id, a
 *  Kalshi ticker side) when the market service supplies it; null for the fictional sample (never invented). */
export interface CatalogOutcome {
  outcome: Outcome; refPrice: number | null; nativeId?: string | null
  /** Best bid and ask of the market service's current reference, when it reports book depth (null = not reported). */
  bestBid?: number | null; bestAsk?: number | null
  /** A stale reference keeps its last known price apart from the current one (which is then null, never this). */
  lastKnownPrice?: number | null
  /** The market service's canonical instrument (outcome) UUID, when established. Carried into instruments, scenarios and
   *  reference lookups; never derived from a title or a native id. */
  canonicalOutcomeId?: string | null
}
export interface CatalogMarket {
  provider: Platform
  /** Provider-native market id. */
  marketId: string
  marketTitle: string
  /** Settlement group used by the binary calculations: contracts that settle together share it (reviewed equivalence). */
  settlementGroup: string
  category: Category
  status: MarketStatus
  resolves: string
  rules: string
  outcomes: CatalogOutcome[]
  /** When the reference prices were observed (UTC date); null when unknown. */
  refAsOf: string | null
  /** Fee parameters for this market (Phase 2: from the provider, e.g. Polymarket `feeRateBps`); null = unavailable. */
  fee: FeeSchedule | null
  /** Lifecycle (UTC date or timestamp; null = not recorded). `listedAt`: trading opened. `closesAt`: trading closed —
   *  this alone ends execution eligibility; it is never inferred from `resolves` (the expected resolution) or from the
   *  resolution, which can come later. */
  listedAt?: string | null
  closesAt?: string | null
  /** Verified resolution (outcome and time), or null while unresolved. Settlement payouts follow it. */
  resolution?: { outcome: Outcome; at: string } | null
  /** Native settlement asset of the market as established by the market service (USD, USDC, PUSD); null = not
   *  established. Never inferred from the venue: Polymarket has legacy USDC and current PUSD markets. */
  denomination?: Denomination | null
  /** Where the identity comes from: the bundled fictional catalog (synthetic ids) or the backend market service. */
  identity?: 'fixture' | 'provider'
  /** Which supporting evidence the market service has. A market can be found even when pricing it isn't possible. */
  evidence?: MarketEvidence
  /** Canonical instrument identity from the market service, when it has established one. Equal canonical ids mean
   *  the same economic market however it was found; a similar title never does. */
  canonicalId?: string
  /** Chain or deployment of the market, when it has one (e.g. a Solana program or Polygon contract). */
  network?: string
  /** Acquisition providers that returned this market (data sources, not venues). Merged, never duplicated. */
  acquiredVia?: string[]
  /** Fields on which acquisition providers disagreed when merged. Those fields are left unavailable (never decided by
   *  response order) until the backend's normalized result settles them. */
  conflicts?: string[]
  /** True while the service hasn't identified the exact market yet (search results and event choices): its outcomes
   *  have no canonical ids or prices until `MarketCatalog.identify` is called for the chosen market. */
  needsIdentification?: boolean
  /** The venue a venue-intermediated market refers to (e.g. a Jupiter market on a Polymarket question), as reported by
   *  the service. It stays a separate instrument: no equivalence is implied. */
  upstream?: string | null
}

/** The market's economic identity: the service's canonical id, else venue + native market id. Never the title. */
export const catalogMarketKey = (m: Pick<CatalogMarket, 'provider' | 'marketId' | 'canonicalId'>) => m.canonicalId ?? `${m.provider}:${m.marketId}`

/** Authoritative fields on which two records of the same market disagree. Titles and descriptions aren't compared. */
function conflictsBetween(a: CatalogMarket, b: CatalogMarket): string[] {
  const out: string[] = []
  const prices = (m: CatalogMarket) => JSON.stringify(m.outcomes.map((o) => [o.outcome, o.refPrice]))
  const ids = (m: CatalogMarket) => JSON.stringify(m.outcomes.map((o) => [o.outcome, o.nativeId ?? null, o.canonicalOutcomeId ?? null]))
  if (prices(a) !== prices(b) || (a.refAsOf ?? null) !== (b.refAsOf ?? null)) out.push('prices')
  if (ids(a) !== ids(b)) out.push('outcomes')
  if ((a.denomination ?? null) !== (b.denomination ?? null)) out.push('settlement asset')
  if (JSON.stringify(a.resolution ?? null) !== JSON.stringify(b.resolution ?? null)) out.push('resolution')
  if (a.status !== b.status) out.push('status')
  return out
}
/** Combines results from several acquisition providers without duplicating a market. Events are keyed by venue and
 *  native event id, markets by catalogMarketKey; the first record's fields win and `acquiredVia` is unioned. Markets
 *  with matching titles but different identities stay separate, and nothing unmapped is merged. */
export function mergeCatalogEvents(lists: CatalogEvent[][]): CatalogEvent[] {
  const events = new Map<string, CatalogEvent>(), seen = new Map<string, CatalogMarket>()
  for (const list of lists) for (const ev of list) {
    const ek = `${ev.provider}:${ev.eventId}`
    const target = events.get(ek) ?? { ...ev, markets: [] }
    for (const m of ev.markets) {
      const mk = catalogMarketKey(m), prior = seen.get(mk)
      if (prior) {
        prior.acquiredVia = [...new Set([...(prior.acquiredVia ?? []), ...(m.acquiredVia ?? [])])]
        const differs = conflictsBetween(prior, m)
        if (differs.length) {
          prior.conflicts = [...new Set([...(prior.conflicts ?? []), ...differs])]
          if (differs.includes('prices')) { prior.outcomes = prior.outcomes.map((o) => ({ ...o, refPrice: null })); prior.refAsOf = null }
          if (differs.includes('settlement asset')) prior.denomination = null
          if (differs.includes('resolution')) prior.resolution = null
          if (differs.includes('outcomes')) prior.outcomes = prior.outcomes.map((o) => ({ ...o, nativeId: null, canonicalOutcomeId: null }))
        }
        continue
      }
      const copy = { ...m, acquiredVia: m.acquiredVia ? [...m.acquiredVia] : undefined }
      seen.set(mk, copy); target.markets.push(copy)
    }
    if (target.markets.length && !events.has(ek)) events.set(ek, target)
  }
  return [...events.values()]
}
export type EvidenceState = 'available' | 'partial' | 'unavailable' | 'loading' | 'unchecked'
export interface MarketEvidence { price: EvidenceState; history: EvidenceState; fee: EvidenceState; resolution: EvidenceState | 'not-resolved' }
/** Evidence a market carries: explicit when the service reports it, otherwise derived from the fields present. */
export function evidenceOf(m: CatalogMarket): MarketEvidence {
  return m.evidence ?? {
    price: m.needsIdentification ? 'unchecked' : m.outcomes.every((o) => o.refPrice != null) ? 'available' : m.outcomes.some((o) => o.refPrice != null) ? 'partial' : 'unavailable',
    history: 'unavailable', fee: m.fee ? 'available' : 'unavailable',
    resolution: m.resolution ? 'available' : m.status === 'resolved' ? 'unavailable' : 'not-resolved',
  }
}
export interface CatalogEvent { provider: Platform; eventId: string; eventTitle: string; url: string; markets: CatalogMarket[]; available: boolean }

export type LinkResolution =
  | { status: 'invalid'; message: string }
  | { status: 'unsupported'; host: string }
  | { status: 'not-found'; provider: Platform }
  | { status: 'unavailable'; provider: Platform; eventTitle: string }
  | { status: 'resolved'; event: CatalogEvent }
  /** A supported provider, but a market type Scevia can't model (e.g. scalar or multi-outcome payouts). */
  | { status: 'unsupported-market'; provider: Platform; reason: string }
  /** The market service couldn't answer right now / isn't accessible in this build; never replaced by other data. */
  | { status: 'temporarily-unavailable' | 'access-unavailable'; provider?: Platform }
  /** The public read-only demo identifies no new market: identifying one records it. */
  | { status: 'read-only-demo'; provider?: Platform }
  /** The venue's links can't identify a market: its native market id is needed (e.g. Jupiter, Hyperliquid). */
  | { status: 'native-id-required'; provider: Platform }
  /** A bare id that could belong to several venues: the venue has to be chosen. */
  | { status: 'venue-required' }
  /** The service found conflicting identities for this market and won't pick one. */
  | { status: 'identity-conflict'; provider?: Platform }

/** One venue's page of a search: its status and, when the venue has more, the cursor (and the source that issued it)
 *  to continue the same query. */
export interface VenuePage { provider: Platform; status: string; nextCursor?: string | null; source?: string | null }

export interface MarketCatalog {
  /** Shown wherever results appear, e.g. "Sample market data". */
  readonly label: string
  /** True only for a live provider-backed implementation. */
  readonly live: boolean
  search(query: string, opts?: { provider?: Platform }): Promise<CatalogEvent[]>
  /** Resolve a supported provider URL or a provider-native market id / ticker (never an internal database id). A bare
   *  id can name its venue with `provider`. */
  resolveLink(url: string, opts?: { provider?: Platform }): Promise<LinkResolution>
  /** Identify one market found by search or an event link (canonical outcome ids and current references). Catalogs
   *  whose results are already identified don't need it. */
  identify?(market: CatalogMarket, event: CatalogEvent): Promise<LinkResolution>
  /** Search with each venue's own coverage status (disabled, unavailable, filter unsupported), when the service reports it. */
  searchCoverage?(query: string, opts?: { provider?: Platform; cursor?: string; source?: string }): Promise<{ events: CatalogEvent[]; venues: VenuePage[] }>
  /** Venues whose bare market ids can be resolved, for the venue choice next to a pasted id. */
  readonly idVenues?: Platform[]
}

/** Recognise a supported provider from a pasted link without fetching it. */
export function parseMarketLink(raw: string): { ok: true; provider: Platform; path: string } | { ok: false; res: LinkResolution } {
  const text = raw.trim()
  let url: URL
  try { url = new URL(text) } catch { return { ok: false, res: { status: 'invalid', message: 'That doesn’t look like a link. Paste the full address, starting with https://' } } }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, res: { status: 'invalid', message: 'Only web links (https://) can be resolved.' } }
  const host = url.hostname.replace(/^www\./, '').toLowerCase()
  // Exact hosts from the venue registry only; any other site is unsupported (links are never fetched).
  const provider: Platform | null = venueForHost(host)
  if (!provider) return { ok: false, res: { status: 'unsupported', host } }
  return { ok: true, provider, path: url.pathname.replace(/\/+$/, '').toLowerCase() }
}

/** Build an instrument reference for one outcome of a catalog market (what a scenario stores). */
export function instrumentFrom(ev: CatalogEvent, m: CatalogMarket, o: CatalogOutcome, source: InstrumentRef['source']): InstrumentRef {
  return {
    provider: m.provider, eventId: m.settlementGroup, eventTitle: ev.eventTitle, marketId: m.marketId, marketTitle: m.marketTitle,
    outcome: o.outcome, category: m.category, resolves: m.resolves, refPrice: o.refPrice, refAsOf: m.refAsOf, source, fee: m.fee,
    ...(m.canonicalId ? { canonicalId: m.canonicalId } : {}),
    ...(o.nativeId ? { nativeOutcomeId: o.nativeId } : {}), ...(o.canonicalOutcomeId ? { canonicalOutcomeId: o.canonicalOutcomeId } : {}), ...(m.denomination ? { denomination: m.denomination } : {}),
  }
}

/** Catalog backed by an in-memory list (the bundled sample). Async on purpose, so callers handle loading like a real service. */
export function fixtureCatalog(events: CatalogEvent[], label: string, delayMs = 200): MarketCatalog {
  const wait = () => new Promise((r) => setTimeout(r, delayMs))
  return {
    label, live: false,
    async search(query, opts) {
      await wait()
      const q = query.trim().toLowerCase()
      return events.filter((e) => (!opts?.provider || e.provider === opts.provider) && e.available &&
        (!q || e.eventTitle.toLowerCase().includes(q) || e.markets.some((m) => m.marketTitle.toLowerCase().includes(q))))
    },
    async resolveLink(raw) {
      // A provider-native market id or ticker (e.g. KXFED-26DEC or pm-btc-150k) resolves directly.
      const id = raw.trim()
      if (id && !/[/:\s]/.test(id)) {
        await wait()
        const ev = events.find((e) => e.markets.some((m) => m.marketId.toLowerCase() === id.toLowerCase()))
        return ev ? { status: 'resolved', event: { ...ev, markets: ev.markets.filter((m) => m.marketId.toLowerCase() === id.toLowerCase()) } } : { status: 'invalid', message: 'No market with that id. Paste a full market link, or a Polymarket or Kalshi market id.' }
      }
      const parsed = parseMarketLink(raw)
      if (!parsed.ok) return parsed.res
      await wait()
      const ev = events.find((e) => e.provider === parsed.provider && new URL(e.url).pathname.toLowerCase() === parsed.path)
      if (!ev) return { status: 'not-found', provider: parsed.provider }
      if (!ev.available) return { status: 'unavailable', provider: ev.provider, eventTitle: ev.eventTitle }
      return { status: 'resolved', event: ev }
    },
  }
}
