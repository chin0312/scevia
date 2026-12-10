/* Human descriptions of canonical instruments (outcome UUIDs) for record lists: market title, outcome and venue.
   1. GET /market-references?instruments=… (≤ 50 per request) gives each instrument's venue, native market id and
      lifecycle.
   2. POST /market-catalog/resolve { provider, market } for each distinct native market gives its title and which
      canonical outcome is YES or NO.
   3. Instruments without a reference (the Sample's captured instruments) are described through the portfolio that holds
      them, when the caller names it: the market comes from what the workspace already read (exposure and performance
      attribution rows carry instrument → market), else from GET /portfolios/:id/accounting/instrument-catalog (≤ 50 per
      request);
      GET /markets/:id (cached per tab) then gives the title and which outcome the instrument is.
   Results are cached for the tab by instrument id (identity never changes). A failure leaves the instrument
   undescribed; callers then show it as an unnamed instrument with its id available, never a guessed title. */
import { backendRequest } from '../liveWorkspace'
import { readLiveMarket } from './marketDetail'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown) => (typeof v === 'string' && v ? v : null)

export interface InstrumentInfo { id: string; venue: string | null; asset?: string | null; nativeMarket: string | null; lifecycle: string | null; title: string | null; outcome: 'YES' | 'NO' | null }
const cache = new Map<string, Promise<InstrumentInfo>>()
const heldCache = new Map<string, Promise<InstrumentInfo>>()
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Where an instrument without a reference is held: the portfolio and, per instrument, an account holding it. */
export interface HeldIn { portfolioId: string; accountOf: (instrument: string) => string | null; marketOf?: (instrument: string) => string | null
  /** The cutoff the caller shows (the workspace valuation's); catalog identity is read at it. */
  asOf?: string }
/** instrument → catalog market for instruments held or traded in a portfolio, read in batches of 50 per portfolio (one
 *  backend read instead of a position detail per instrument). Cached per portfolio and instrument; a failed batch is
 *  forgotten so a later call can retry it. */
const catalogCache = new Map<string, Promise<string | null>>()
function catalogMarkets(portfolioId: string, ids: string[], transport: typeof fetch, asOf?: string) {
  const missing = ids.filter((id) => !catalogCache.has(portfolioId + '|' + id))
  for (let i = 0; i < missing.length; i += 50) {
    const batch = missing.slice(i, i + 50)
    const read = backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/accounting/instrument-catalog?` + new URLSearchParams({ instruments: batch.join(','), ...(asOf ? { asOf } : {}) }), undefined, transport)
      .then((raw) => new Map((isObj(raw) && Array.isArray(raw.items) ? raw.items : []).filter(isObj).flatMap((r) => (s(r.instrumentId) && s(r.marketId) ? [[s(r.instrumentId)!, s(r.marketId)!] as const] : []))))
    for (const id of batch) {
      const key = portfolioId + '|' + id
      const market = read.then((m) => m.get(id) ?? null)
      catalogCache.set(key, market)
      market.then((m) => { if (!m) catalogCache.delete(key) }, () => catalogCache.delete(key))
    }
  }
  return new Map(ids.map((id) => [id, catalogCache.get(portfolioId + '|' + id)!.catch(() => null)]))
}
async function throughPortfolio(info: InstrumentInfo, held: HeldIn, transport: typeof fetch, catalog: Map<string, Promise<string | null>>): Promise<InstrumentInfo> {
  const marketId = held.marketOf?.(info.id) ?? await catalog.get(info.id) ?? null
  if (!marketId || !UUID.test(marketId)) return info
  const m = await readLiveMarket(marketId, transport).catch(() => null)
  if (!m?.title) return info
  const type = m.outcomes.find((o) => o.id === info.id)?.type?.toUpperCase()
  return { ...info, venue: info.venue ?? m.venue, title: m.title, outcome: type === 'YES' ? 'YES' : type === 'NO' ? 'NO' : null,
    lifecycle: m.resolution ? 'resolved' : m.lifecycle ?? info.lifecycle }
}

export async function describeInstruments(ids: string[], transport: typeof fetch = fetch, held?: HeldIn): Promise<Map<string, InstrumentInfo>> {
  const want = [...new Set(ids.filter((id) => UUID.test(id)))]
  const missing = want.filter((id) => !cache.has(id))
  for (let i = 0; i < missing.length; i += 50) {
    const batch = missing.slice(i, i + 50)
    const refs = backendRequest('market-references?' + new URLSearchParams({ instruments: batch.join(',') }), undefined, transport)
      .then((raw) => new Map((isObj(raw) && Array.isArray(raw.references) ? raw.references : []).filter(isObj).flatMap((r) => (s(r.instrumentId) ? [[s(r.instrumentId)!, r] as const] : []))))
      .catch(() => new Map<string, Obj>())
    const markets = new Map<string, Promise<Obj | null>>()
    for (const id of batch) {
      cache.set(id, refs.then(async (byId): Promise<InstrumentInfo> => {
        const r = byId.get(id), venue = s(r?.provider), market = s(r?.nativeMarket)
        const base: InstrumentInfo = { id, venue, asset: s(r?.asset), nativeMarket: market, lifecycle: s(r?.lifecycle), title: null, outcome: null }
        if (!venue || !market) return base
        const key = venue + '|' + market
        if (!markets.has(key)) markets.set(key, backendRequest('market-catalog/resolve', { provider: venue, market }, transport).then((x) => (isObj(x) ? x : null), () => null))
        const m = await markets.get(key)!
        if (!m || m.status !== 'identified') return base
        const meta = isObj(m.metadata) ? m.metadata : {}
        const leg = (Array.isArray(m.outcomes) ? m.outcomes : []).filter(isObj).find((o) => o.id === id)
        const side = String(leg?.outcome ?? leg?.nativePosition ?? '').toUpperCase()
        return { ...base, title: s(meta.title) ?? s(meta.question), outcome: side === 'YES' ? 'YES' : side === 'NO' ? 'NO' : null }
      }).catch(() => { cache.delete(id); return { id, venue: null, nativeMarket: null, lifecycle: null, title: null, outcome: null } }))
    }
  }
  const infos = new Map(await Promise.all(want.map(async (id) => [id, await cache.get(id)!] as const)))
  if (!held) return infos
  // Instruments without a reference are described through the portfolio, all at once: one catalog read per 50
  // instruments, then each distinct market (cached per tab), in parallel.
  const pending = want.filter((id) => !infos.get(id)!.title && !heldCache.has(held.portfolioId + '|' + id))
  const lookup = pending.filter((id) => !held.marketOf?.(id) && held.accountOf(id))
  const catalog = lookup.length ? catalogMarkets(held.portfolioId, lookup, transport, held.asOf) : new Map<string, Promise<string | null>>()
  for (const id of pending) {
    const key = held.portfolioId + '|' + id
    heldCache.set(key, throughPortfolio(infos.get(id)!, held, transport, catalog).then((x) => { if (!x.title) heldCache.delete(key); return x }))
  }
  const out = new Map<string, InstrumentInfo>()
  for (const id of want) {
    const info = infos.get(id)!
    out.set(id, info.title ? info : await heldCache.get(held.portfolioId + '|' + id) ?? info)
  }
  return out
}
/** instrument → catalog market from what the workspace already read: exposure rows and performance attribution. */
export function marketsFromScopes(scopes: { exposure: { ok: boolean; value?: unknown }; performance: { ok: boolean; value?: unknown } }[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const sc of scopes) {
    const rows = [...(sc.exposure.ok && isObj(sc.exposure.value) && Array.isArray(sc.exposure.value.instruments) ? sc.exposure.value.instruments : []),
      ...(sc.performance.ok && isObj(sc.performance.value) && Array.isArray(sc.performance.value.trackedAttribution) ? sc.performance.value.trackedAttribution : [])]
    for (const r of rows) if (isObj(r) && s(r.instrument) && s(r.market)) out.set(s(r.instrument)!, s(r.market)!)
  }
  return out
}
/** For tests: forget cached descriptions. */
export const clearInstrumentCache = () => { cache.clear(); heldCache.clear(); catalogCache.clear() }

/** Identity only, from the owner's recorded instruments at the visible valuation cutoff. */
export async function readHeldInstrumentIdentities(portfolioId: string, ids: string[], asOf: string) {
  const instruments = [...new Set(ids.filter((id) => UUID.test(id)))]
  const batches: Promise<unknown>[] = []
  for (let i = 0; i < instruments.length; i += 50) {
    const params = new URLSearchParams({ instruments: instruments.slice(i, i + 50).join(','), asOf, include: 'identity' })
    batches.push(backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/accounting/instrument-catalog?${params}`))
  }
  const responses = await Promise.allSettled(batches)
  return new Map(responses.flatMap((response) => {
    const raw = response.status === 'fulfilled' ? response.value : null
    if (!isObj(raw) || !Array.isArray(raw.items)) return []
    return raw.items.filter(isObj).flatMap((row) => {
      const id = s(row.instrumentId)
      return id ? [[id, { title: s(row.title), outcome: s(row.outcome)?.toUpperCase() ?? null }] as const] : []
    })
  }))
}
