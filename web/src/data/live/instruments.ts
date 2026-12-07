/* Human descriptions of canonical instruments (outcome UUIDs) for record lists: market title, outcome and venue.
   1. GET /market-references?instruments=… (≤ 50 per request) gives each instrument's venue, native market id and
      lifecycle.
   2. POST /market-catalog/resolve { provider, market } for each distinct native market gives its title and which
      canonical outcome is YES or NO.
   Results are cached for the tab by instrument id (identity never changes). A failure leaves the instrument
   undescribed; callers then show it as an unnamed instrument with its id available, never a guessed title. */
import { backendRequest } from '../liveWorkspace'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown) => (typeof v === 'string' && v ? v : null)

export interface InstrumentInfo { id: string; venue: string | null; nativeMarket: string | null; lifecycle: string | null; title: string | null; outcome: 'YES' | 'NO' | null }
const cache = new Map<string, Promise<InstrumentInfo>>()
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function describeInstruments(ids: string[], transport: typeof fetch = fetch): Promise<Map<string, InstrumentInfo>> {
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
        const base: InstrumentInfo = { id, venue, nativeMarket: market, lifecycle: s(r?.lifecycle), title: null, outcome: null }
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
  for (const id of want) out.set(id, await cache.get(id)!)
  return out
}
/** For tests: forget cached descriptions. */
export const clearInstrumentCache = () => cache.clear()
