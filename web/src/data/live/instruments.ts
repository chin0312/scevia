/* Human descriptions of canonical instruments (outcome UUIDs) for record lists: market title, outcome and venue.
   1. GET /market-references?instruments=… (≤ 50 per request) gives each instrument's venue, native market id and
      lifecycle.
   2. POST /market-catalog/resolve { provider, market } for each distinct native market gives its title and which
      canonical outcome is YES or NO.
   3. Instruments without a reference (the Sample's captured instruments) are described through the portfolio that holds
      them, when the caller names it: the market comes from what the workspace already read (exposure and performance
      attribution rows carry instrument → market), else from GET /portfolios/:id/accounting/position-detail (limit 1);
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
export interface HeldIn { portfolioId: string; accountOf: (instrument: string) => string | null; marketOf?: (instrument: string) => string | null }
async function throughPortfolio(info: InstrumentInfo, held: HeldIn, transport: typeof fetch): Promise<InstrumentInfo> {
  let marketId = held.marketOf?.(info.id) ?? null
  if (!marketId) {
    const account = held.accountOf(info.id)
    if (!account || !UUID.test(account)) return info
    const detail = await backendRequest(`portfolios/${encodeURIComponent(held.portfolioId)}/accounting/position-detail?` + new URLSearchParams({ instrumentId: info.id, account, limit: '1' }), undefined, transport).catch(() => null)
    marketId = isObj(detail) && isObj(detail.catalog) ? s(detail.catalog.marketId) : null
  }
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
  const out = new Map<string, InstrumentInfo>()
  for (const id of want) {
    const info = await cache.get(id)!
    if (info.title || !held) { out.set(id, info); continue }
    const key = held.portfolioId + '|' + id
    if (!heldCache.has(key)) heldCache.set(key, throughPortfolio(info, held, transport).then((x) => { if (!x.title) heldCache.delete(key); return x }))
    out.set(id, await heldCache.get(key)!)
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
export const clearInstrumentCache = () => { cache.clear(); heldCache.clear() }
