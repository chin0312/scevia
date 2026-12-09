/* Backend market and event detail (PR #11):

     GET /markets/:id[?asOf]     identity, outcomes, lifecycle by cutoff, trading window, verified resolution, reviewed
                                 relationships and `navigation` (the official page, or the venue's home page)
     GET /market-events/:id      event, constituent markets (paged), reviewed relationships and `navigation`

   Ids are registered catalog UUIDs (a Sample capture's ids are owner-scoped aliases, `identity.kind=sample_capture`).
   Values the backend doesn't establish stay null. Results are cached briefly per id. */
import { backendRequest } from '../liveWorkspace'
import { officialLink, upstreamNavigation, type OfficialLinkState, type UpstreamNavigation } from '../../lib/officialLink'
import { ContractError } from './contracts'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown) => (typeof v === 'string' && v ? v : null)
const obj = (v: unknown, f: string): Obj => { if (!isObj(v)) throw new ContractError(f); return v }

export interface TimeEvidence { value: string | null; status: 'established' | 'conflicting' | 'unavailable' }
export interface ReviewedRelationship { a: string; b: string; cls: string; review: string; direction: string | null }
export interface MarketDetail {
  id: string; venue: string; title: string | null; category: string | null; settlementRules: string | null; settlementAsset: string | null
  event: { id: string; name: string | null; description: string | null; resolutionRules: string | null; resolvesAt: string | null }
  identity: { kind: 'canonical' | 'sample_capture'; nativeId: string }
  canonicalMarketId: string | null; canonicalEventId: string | null
  official: OfficialLinkState
  /** Jupiter only: the separately mapped upstream market (never the execution venue). */
  upstream: UpstreamNavigation | null
  outcomes: { id: string; type: string | null; canonicalInstrumentId: string | null }[]
  lifecycle: string | null; lifecycleEvidence: 'available' | 'unavailable' | 'work_limit'
  opensAt: TimeEvidence; closesAt: TimeEvidence; expectedResolutionAt: string | null
  resolution: { evidenceRevision: string; retrievedAt: string | null; winner: string | null; knownAt: string | null } | null
  relationships: ReviewedRelationship[]
  asOf: string
  underlyingSubject?: string | null
}
export interface EventDetail {
  id: string; venue: string; name: string | null; description: string | null; resolutionRules: string | null; resolvesAt: string | null
  identity: { kind: 'canonical' | 'sample_capture'; nativeId: string }
  official: OfficialLinkState
  markets: { id: string; title: string | null; lifecycle: string | null }[]; nextOffset: number | null
  relationships: ReviewedRelationship[]
  /** The catalog event a Sample capture stands for; reviewed relationships are recorded between canonical events. */
  canonicalEventId: string | null
}

const time = (v: unknown): TimeEvidence => {
  const o = isObj(v) ? v : {}
  const status = o.status === 'established' || o.status === 'conflicting' ? o.status : 'unavailable'
  return { value: status === 'established' ? s(o.value) : null, status }
}
const identity = (v: unknown, f: string) => {
  const o = obj(v, f)
  if (o.kind !== 'canonical' && o.kind !== 'sample_capture') throw new ContractError(f + '.kind')
  const nativeId = s(o.nativeId); if (!nativeId) throw new ContractError(f + '.nativeId')
  return { kind: o.kind, nativeId } as const
}
const relationships = (v: unknown): ReviewedRelationship[] => (Array.isArray(v) ? v : []).filter(isObj).flatMap((r) => {
  const a = s(r.eventAId), b = s(r.eventBId), cls = s(r.relationshipClass)
  return a && b && cls ? [{ a, b, cls, review: s(r.review) ?? 'unknown', direction: s(r.direction) }] : []
})

export function readMarketDetail(raw: unknown): MarketDetail {
  const v = obj(raw, 'market_detail'), m = obj(v.market, 'market'), e = obj(v.event, 'event')
  const id = s(m.id), venue = s(m.providerCode), eventId = s(e.id)
  if (!id || !venue || !eventId) throw new ContractError('market.identity')
  const tw = isObj(v.tradingWindow) ? v.tradingWindow : {}
  const res = isObj(v.resolution) ? v.resolution : null
  const lifecycleEvidence = v.lifecycleEvidenceStatus === 'available' || v.lifecycleEvidenceStatus === 'work_limit' ? v.lifecycleEvidenceStatus : 'unavailable'
  return {
    id, venue, title: s(m.title), category: s(m.category), settlementRules: typeof m.settlementRules === 'string' ? m.settlementRules : null, settlementAsset: s(m.settlementAssetCode),
    event: { id: eventId, name: s(e.name), description: s(e.description), resolutionRules: s(e.resolutionRules), resolvesAt: s(e.resolvesAt) },
    identity: identity(v.identity, 'identity'), canonicalMarketId: s(v.canonicalMarketId), canonicalEventId: s(v.canonicalEventId),
    official: officialLink(v.navigation, venue), upstream: upstreamNavigation(v.upstreamNavigation),
    outcomes: (Array.isArray(v.outcomes) ? v.outcomes : []).filter(isObj).flatMap((o) => (s(o.id) ? [{ id: s(o.id)!, type: s(o.outcomeType), canonicalInstrumentId: s(o.canonicalInstrumentId) }] : [])),
    lifecycle: s(v.lifecycle), lifecycleEvidence,
    opensAt: time(tw.opensAt), closesAt: time(tw.closesAt), expectedResolutionAt: s(tw.expectedResolutionAt),
    resolution: res && s(res.evidenceRevision) ? { evidenceRevision: s(res.evidenceRevision)!, retrievedAt: s(res.retrievedAt), winner: s(res.winningInstrument), knownAt: s(res.knownAt) } : null,
    relationships: relationships(v.relationships), asOf: s(v.asOf) ?? '',
    ...(isObj(v.classification) ? { underlyingSubject: s(v.classification.underlyingSubject) } : {}),
  }
}
export function readEventDetail(raw: unknown): EventDetail {
  const v = obj(raw, 'event_detail'), e = obj(v.event, 'event')
  const id = s(e.id), venue = s(e.providerCode)
  if (!id || !venue) throw new ContractError('event.identity')
  return {
    id, venue, name: s(e.name), description: s(e.description), resolutionRules: s(e.resolutionRules), resolvesAt: s(e.resolvesAt),
    identity: identity(v.identity, 'identity'), official: officialLink(v.navigation, venue),
    markets: (Array.isArray(v.markets) ? v.markets : []).filter(isObj).flatMap((m) => (s(m.id) ? [{ id: s(m.id)!, title: s(m.title), lifecycle: s(m.lifecycle) }] : [])),
    nextOffset: typeof v.nextOffset === 'number' ? v.nextOffset : null, relationships: relationships(v.relationships),
    canonicalEventId: s(v.canonicalEventId),
  }
}

const TTL = 60_000
const cache = new Map<string, { at: number; p: Promise<unknown> }>()
function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL) return hit.p as Promise<T>
  const p = load()
  p.catch(() => cache.delete(key))
  cache.set(key, { at: Date.now(), p })
  if (cache.size > 200) cache.delete(cache.keys().next().value!)
  return p
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function readLiveMarket(id: string, t: typeof fetch = fetch): Promise<MarketDetail> {
  if (!UUID.test(id)) return Promise.reject(new ContractError('market_id'))
  return cached('m:' + id, () => backendRequest('markets/' + id, undefined, t).then(readMarketDetail))
}
export function readLiveEvent(id: string, t: typeof fetch = fetch): Promise<EventDetail> {
  if (!UUID.test(id)) return Promise.reject(new ContractError('event_id'))
  return cached('e:' + id, () => backendRequest('market-events/' + id, undefined, t).then(readEventDetail))
}
/** Event names for lists, up to 100 per backend read (GET /market-events/names): the name and how many markets the event
 *  lists. Cached per tab like the details; events the owner can't read are absent, never guessed. */
export interface EventName { id: string; name: string | null; marketCount: number }
export async function readEventNames(ids: string[], t: typeof fetch = fetch): Promise<Map<string, EventName>> {
  const want = [...new Set(ids.filter((id) => UUID.test(id)))].sort()
  const out = new Map<string, EventName>()
  const missing = want.filter((id) => !cache.has('n:' + id))
  for (let i = 0; i < missing.length; i += 100) {
    const batch = missing.slice(i, i + 100)
    const read = backendRequest('market-events/names?' + new URLSearchParams({ ids: batch.join(',') }), undefined, t).then((raw) => {
      const v = obj(raw, 'event_names')
      return new Map((Array.isArray(v.items) ? v.items : []).filter(isObj).flatMap((e) => (s(e.id) ? [[s(e.id)!, { id: s(e.id)!, name: s(e.name), marketCount: typeof e.marketCount === 'number' ? e.marketCount : 0 }] as const] : [])))
    })
    for (const id of batch) cached('n:' + id, () => read.then((m) => m.get(id) ?? null))
  }
  for (const id of want) {
    const e = await (cache.get('n:' + id)?.p as Promise<EventName | null> | undefined)?.catch(() => null)
    if (e) out.set(id, e)
  }
  return out
}
export const clearMarketDetailCache = () => cache.clear()
