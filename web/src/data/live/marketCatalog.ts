/* The shared four-venue market catalog backed by the backend's market service (development connection, PR #11):

     GET  /market-catalog?q=&provider=&status=          bounded provider pages (Polymarket, Kalshi, Jupiter, Hyperliquid)
     POST /market-catalog/resolve { url }               a supported Polymarket or Kalshi link (parsed by the backend)
     POST /market-catalog/resolve { provider, market }  an exact native id → canonical market and outcome UUIDs
     GET  /market-references?instruments=               current references (nullable price, last known, book depth)

   Provider APIs are called by the backend's trusted adapters. The browser never fetches a pasted URL, never calls a
   provider and sends links only to the backend's resolver, which accepts exact hosts only. What the service reports
   is kept, never invented:
   - each venue's own page status (disabled, filter unsupported, temporarily unavailable) next to the results;
   - search results and event choices aren't identified yet: no canonical ids and no prices until one is chosen;
   - execution venue vs acquisition source (`acquiredVia`), native ids exactly as given (never lower-cased);
   - the settlement asset of each outcome once identified (JUPUSD stays JUPUSD), never inferred from the venue;
   - a stale reference has no current price; its last known price is kept apart. */
import { backendRequest, BackendError } from '../liveWorkspace'
import { readDecimal } from '../workspace'
import { registerVenues, type VenueInfo } from '../venues'
import type { Platform } from '../types'
import type { CatalogEvent, CatalogMarket, CatalogOutcome, LinkResolution, MarketCatalog, MarketStatus } from '../../lib/markets'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown) => (typeof v === 'string' && v ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : null)

/** Backend provider code ↔ the frontend's venue id (the Sample uses short ids for its fictional Polymarket and Kalshi). */
export const VENUE_OF: Record<string, Platform> = { polymarket: 'pm', kalshi: 'ks', hyperliquid: 'hyperliquid', jupiter: 'jupiter' }
const PROVIDER_OF: Record<string, string> = Object.fromEntries(Object.entries(VENUE_OF).map(([k, v]) => [v, k]))
export const providerCode = (venue: Platform) => PROVIDER_OF[venue] ?? venue

/** Presentation for the two venues the Sample doesn't have. Account connection stays unavailable here: discovering a
 *  venue's markets says nothing about connecting an account on it. */
export const LIVE_VENUES: VenueInfo[] = [
  { id: 'hyperliquid', providerCode: 'hyperliquid', name: 'Hyperliquid', settlementAssets: ['USDC'], linkHosts: [], accountMethods: [{ kind: 'manual', label: 'Manual records', status: 'available' }],
    capabilities: { marketDiscovery: true, currentReference: true, historicalReference: true, positions: true, accountHistory: false, settlement: ['binary'] } },
  { id: 'jupiter', providerCode: 'jupiter', name: 'Jupiter', network: 'Solana', settlementAssets: ['JUPUSD'], linkHosts: [], accountMethods: [{ kind: 'manual', label: 'Manual records', status: 'available' }],
    capabilities: { marketDiscovery: true, currentReference: true, historicalReference: true, positions: true, accountHistory: false, settlement: ['binary'] } },
]

const side = (v: unknown): CatalogOutcome['outcome'] | null => { const t = s(v); return t && /^yes$/i.test(t) ? 'YES' : t && /^no$/i.test(t) ? 'NO' : null }
/** Only an explicit lifecycle is trusted; anything else (a catalog candidate, a missing field) stays unknown. */
const lifecycle = (v: unknown): MarketStatus => { const t = (s(v) ?? '').toLowerCase(); return /^(resolved|settled|finalized)$/.test(t) ? 'resolved' : /^(closed|expired)$/.test(t) ? 'closed' : /^(open|active|live)$/.test(t) ? 'open' : 'unknown' }
const time = (v: unknown) => (typeof v === 'number' ? new Date(v).toISOString() : s(v))
/** Outcomes as listed by discovery: binary sides with the native id when given, never a price (discovery prices are
 *  provider listings, not current references). */
function listedOutcomes(raw: unknown): CatalogOutcome[] {
  const rows = (Array.isArray(raw) ? raw : []).flatMap((o) => {
    if (typeof o === 'string') return side(o) ? [{ outcome: side(o)!, refPrice: null, nativeId: null }] : []
    if (!isObj(o)) return []
    const out = side(o.side) ?? side(o.outcome) ?? side(o.name)
    return out ? [{ outcome: out, refPrice: null, nativeId: s(o.id) ?? s(o.nativeId) ?? s(o.tokenId) }] : []
  })
  const yes = rows.find((o) => o.outcome === 'YES'), no = rows.find((o) => o.outcome === 'NO')
  return [yes ?? { outcome: 'YES', refPrice: null, nativeId: null }, no ?? { outcome: 'NO', refPrice: null, nativeId: null }]
}
function listedMarket(venue: Platform, row: Obj, acquiredVia: string | null): CatalogMarket | null {
  const id = s(row.nativeMarket) ?? s(row.market) ?? s(row.id)
  if (!id) return null
  const asset = s(row.settlementAsset)
  return {
    provider: venue, marketId: id, marketTitle: s(row.title) ?? s(row.question) ?? s(row.eventTitle) ?? id, settlementGroup: `${venue}:${id}`,
    category: s(row.category) ?? '', status: lifecycle(row.lifecycle), resolves: time(row.deadline) ?? time(row.closeTime) ?? time(row.endDate) ?? '',
    rules: s(row.rules) ?? '', outcomes: listedOutcomes(row.outcomes), refAsOf: null, fee: null, closesAt: time(row.closeTime) ?? null,
    denomination: (asset as CatalogMarket['denomination']) ?? null, identity: 'provider', needsIdentification: true,
    acquiredVia: [acquiredVia ?? providerCode(venue)], upstream: s(row.upstreamVenue),
    evidence: { price: 'unchecked', history: 'unchecked', fee: 'unavailable', resolution: lifecycle(row.lifecycle) === 'resolved' ? 'unavailable' : 'not-resolved' },
  }
}
/** Group listed markets by native event (a multi-market event is one card, its markets chosen explicitly). */
function toEvents(venue: Platform, rows: Obj[], acquiredVia: string | null): CatalogEvent[] {
  const events = new Map<string, CatalogEvent>()
  for (const row of rows) {
    const m = listedMarket(venue, row, acquiredVia)
    if (!m) continue
    const eid = s(row.nativeEvent) ?? m.marketId
    const ev = events.get(eid) ?? { provider: venue, eventId: eid, eventTitle: s(row.eventTitle) ?? m.marketTitle, url: '', markets: [], available: true }
    if (!ev.markets.some((x) => x.marketId === m.marketId)) ev.markets.push(m)
    events.set(eid, ev)
  }
  return [...events.values()]
}

export interface CatalogPage { provider: Platform; status: string; source: string | null; nextCursor: string | null; events: CatalogEvent[] }
/** `GET /market-catalog` → one page per venue, each with its own status. */
export function readCatalogPages(raw: unknown): CatalogPage[] {
  if (!isObj(raw) || !Array.isArray(raw.pages)) throw new BackendError('invalid_response', 'market_catalog')
  return raw.pages.filter(isObj).flatMap((p) => {
    const code = s(p.provider)
    if (!code) return []
    const venue = VENUE_OF[code] ?? code
    return [{ provider: venue, status: s(p.status) ?? 'unknown', source: s(p.source), nextCursor: s(p.nextCursor),
      events: toEvents(venue, (Array.isArray(p.items) ? p.items : []).filter(isObj), s(p.source)) }]
  })
}

export interface Reference { instrumentId: string; price: number | null; lastKnownPrice: number | null; availability: string; observedAt: string | null; source: string | null; bestBid: number | null; bestAsk: number | null }
export function readReferences(raw: unknown): Reference[] {
  const list = isObj(raw) && Array.isArray(raw.references) ? raw.references.filter(isObj) : []
  return list.flatMap((r) => {
    const id = s(r.instrumentId) ?? s(r.id)
    const liq = isObj(r.liquidity) ? r.liquidity : {}
    return id ? [{ instrumentId: id, price: readDecimal(r.price), lastKnownPrice: readDecimal(r.lastKnownPrice), availability: s(r.availability) ?? 'unavailable',
      observedAt: s(r.observedAt), source: s(r.source), bestBid: readDecimal(liq.bestBid), bestAsk: readDecimal(liq.bestAsk) }] : []
  })
}

/** An identified market (`status: identified`) with its references, as one resolved catalog market. */
async function identified(r: Obj, base: Partial<CatalogMarket> & { provider: Platform; marketId: string }, transport: typeof fetch): Promise<CatalogMarket> {
  const meta = isObj(r.metadata) ? r.metadata : {}
  const legs = (Array.isArray(r.outcomes) ? r.outcomes : []).filter(isObj).flatMap((o) => (s(o.id) ? [o] : []))
  let refs: Reference[] = [], refsFailed = false
  if (legs.length) {
    try { refs = readReferences(await backendRequest('market-references?' + new URLSearchParams({ instruments: legs.map((o) => s(o.id)!).join(',') }), undefined, transport)) }
    catch { refsFailed = true }
  }
  const assets = [...new Set(legs.map((o) => s(o.denomination)).filter((x): x is string => !!x))]
  const outcomes = (['YES', 'NO'] as const).flatMap((want): CatalogOutcome[] => {
    const o = legs.find((x) => side(x.outcome) === want || side(x.side) === want)
    if (!o) return []
    const ref = refs.find((x) => x.instrumentId === s(o.id))
    return [{ outcome: want, refPrice: ref?.price ?? null, lastKnownPrice: ref?.lastKnownPrice ?? null, bestBid: ref?.bestBid ?? null, bestAsk: ref?.bestAsk ?? null,
      nativeId: s(o.nativePosition), canonicalOutcomeId: s(o.id) }]
  })
  const observed = refs.map((x) => x.observedAt).filter((t): t is string => !!t).sort()[0] ?? null
  const status = lifecycle(meta.lifecycle ?? base.status)
  const priced = outcomes.filter((o) => o.refPrice != null).length
  return {
    category: '', rules: '', fee: null, settlementGroup: `${base.provider}:${base.marketId}`, marketTitle: base.marketId, ...base,
    ...(s(meta.title) ?? s(meta.question) ? { marketTitle: s(meta.title) ?? s(meta.question)! } : {}),
    status, closesAt: time(meta.closeTime) ?? base.closesAt ?? null, resolves: time(meta.closeTime) ?? base.resolves ?? '',
    canonicalId: s(r.marketId)!, outcomes, refAsOf: observed, needsIdentification: false, identity: 'provider',
    // One settlement asset per market; outcomes that disagree leave it unestablished.
    denomination: assets.length === 1 ? assets[0] as CatalogMarket['denomination'] : null,
    evidence: { price: refsFailed ? 'unavailable' : priced === outcomes.length && priced ? 'available' : priced ? 'partial' : 'unavailable', history: 'unchecked', fee: 'unavailable',
      resolution: status === 'resolved' ? 'unavailable' : 'not-resolved' },
  }
}

/** A resolver answer that isn't a market, as a catalog resolution. */
function notResolved(status: string | null, venue: Platform | undefined): LinkResolution {
  switch (status) {
    case 'invalid_link': case 'invalid_market_reference': return { status: 'invalid', message: 'That link or id isn’t a valid market reference.' }
    case 'unsupported_link': return { status: 'unsupported', host: 'this site' }
    case 'native_identifier_required': return venue ? { status: 'native-id-required', provider: venue } : { status: 'venue-required' }
    case 'unknown_market': return venue ? { status: 'not-found', provider: venue } : { status: 'invalid', message: 'No market found for this reference.' }
    case 'provider_disabled': return { status: 'access-unavailable', provider: venue }
    case 'identity_conflict': case 'market_identity_conflict': return { status: 'identity-conflict', provider: venue }
    case 'native_identity_required': case 'lifecycle_unverified': case 'outcome_definition_conflict': return { status: 'unsupported-market', provider: venue ?? 'unknown', reason: 'the market service can’t establish this market’s exact outcomes yet.' }
    default: return { status: 'temporarily-unavailable', provider: venue }
  }
}

/** The venue of a bare native id, when its format names exactly one venue. Case is kept as typed. */
export function idVenue(id: string): Platform | null {
  if (/^0x[0-9a-fA-F]{64}$/.test(id)) return 'pm'
  if (/^#?[1-9][0-9]{0,8}$/.test(id)) return 'hyperliquid'
  return null
}

export function backendMarketCatalog(transport: typeof fetch = fetch): MarketCatalog {
  registerVenues(LIVE_VENUES)
  const resolveBody = async (body: object, venue?: Platform): Promise<{ raw: Obj | null; failure: LinkResolution | null }> => {
    try {
      const raw = await backendRequest('market-catalog/resolve', body, transport)
      return { raw: isObj(raw) ? raw : null, failure: isObj(raw) ? null : { status: 'temporarily-unavailable', provider: venue } }
    } catch (e) {
      const code = e instanceof BackendError ? e.code : ''
      return { raw: null, failure: e instanceof BackendError && e.status === 422 ? notResolved('invalid_market_reference', venue)
        : e instanceof BackendError && e.kind === 'authorization' ? { status: 'access-unavailable', provider: venue } : notResolved(code || null, venue) }
    }
  }
  const native = async (venue: Platform, market: string, base?: CatalogMarket, event?: CatalogEvent): Promise<LinkResolution> => {
    const { raw, failure } = await resolveBody({ provider: providerCode(venue), market }, venue)
    if (!raw) return failure!
    if (raw.status !== 'identified' || !s(raw.marketId)) return notResolved(s(raw.status), venue)
    const m = await identified(raw, { ...(base ?? {}), provider: venue, marketId: market, acquiredVia: base?.acquiredVia ?? [providerCode(venue)] }, transport)
    return { status: 'resolved', event: { provider: venue, eventId: event?.eventId ?? market, eventTitle: event?.eventTitle ?? m.marketTitle, url: event?.url ?? '', markets: [m], available: true } }
  }
  // A continuation names one venue, its cursor unchanged and the source that issued it (the service refuses `auto` with
  // a cursor), with the same query.
  const coverage = async (q: string, opts?: { provider?: Platform; cursor?: string; source?: string; status?: 'active' | 'all' }) => {
    const params = new URLSearchParams({ status: opts?.status ?? 'all' })
    if (q.trim().length >= 2) params.set('q', q.trim())
    if (opts?.provider) params.set('provider', providerCode(opts.provider))
    if (opts?.cursor && opts.provider) { params.set('cursor', opts.cursor); if (opts.source && ['predexon', 'prediction'].includes(opts.source)) params.set('source', opts.source) }
    const pages = readCatalogPages(await backendRequest('market-catalog?' + params, undefined, transport))
    return { events: pages.flatMap((p) => p.events), venues: pages.map((p) => ({ provider: p.provider, status: p.status, nextCursor: p.nextCursor, source: p.source })) }
  }
  return {
    label: 'Market data', live: true, idVenues: ['pm', 'ks', 'hyperliquid', 'jupiter'],
    searchCoverage: coverage,
    async search(q, opts) { return (await coverage(q, opts)).events },
    async resolveLink(raw, opts) {
      const text = raw.trim()
      if (!text) return { status: 'invalid', message: 'Paste a market link or id.' }
      if (/^https?:\/\//i.test(text) || /\.(com|xyz|ag)\//i.test(text)) {
        const { raw: r, failure } = await resolveBody({ url: text })
        if (!r) return failure!
        const venue = VENUE_OF[s(r.provider) ?? ''] ?? undefined
        if (r.status === 'event_choices' && venue) {
          const choices = (Array.isArray(r.choices) ? r.choices : []).filter(isObj)
          const ev = toEvents(venue, choices.map((c) => ({ ...c, nativeMarket: s(c.market), nativeEvent: 'link' })), null)[0]
          return ev ? { status: 'resolved', event: { ...ev, eventTitle: s(r.eventTitle) ?? (choices.length > 1 ? `${choices.length} markets on this ${venue === 'ks' ? 'Kalshi' : 'Polymarket'} event${r.partial ? ' (partial list)' : ''}` : ev.eventTitle), url: text } } : notResolved('unknown_market', venue)
        }
        if (r.status === 'identified' && venue && s(r.marketId)) {
          const nativeMarket = s((isObj(r.metadata) ? r.metadata : {}).nativeMarket) ?? s(r.market) ?? s(r.marketId)!
          const m = await identified(r, { provider: venue, marketId: nativeMarket, acquiredVia: [providerCode(venue)] }, transport)
          return { status: 'resolved', event: { provider: venue, eventId: nativeMarket, eventTitle: m.marketTitle, url: text, markets: [m], available: true } }
        }
        return notResolved(s(r.status), venue)
      }
      const venue = opts?.provider ?? idVenue(text)
      if (!venue) return { status: 'venue-required' }
      // Hyperliquid ids may be pasted with a leading #. Kalshi tickers are upper case by definition; other ids are exact.
      const id = venue === 'hyperliquid' ? text.replace(/^#/, '') : venue === 'ks' ? text.toUpperCase() : text
      return native(venue, id)
    },
    async identify(m, ev) { return native(m.provider, m.marketId, m, ev) },
  }
}

let shared: MarketCatalog | undefined
/** The one backend catalog for this tab (its venues are registered once). */
export const liveMarketCatalog = () => (shared ??= backendMarketCatalog())
