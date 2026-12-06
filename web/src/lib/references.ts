/* Market references and their history, as returned by the market-reference service.

   - `GET /market-references?instruments=<uuid,…>` (up to 50 canonical instrument ids) → `{ asOf, revision, references }`.
     A reference carries lifecycle, availability, acquisition, price or last-known price, liquidity, method and its own
     clocks (observed, retrieved). Decimal values are strings and are parsed here, never with a default of zero.
   - `POST /market-references/history` with a fixed `{ instrumentId, from, through, cursor? }` → one page of
     observations (newest first), `nextCursor`, the observation range and, for hourly sources, the requested and
     queried ranges, `partialCoverage` and `missingHourlyCloses`.

   A reference price is indicative: it is never Scevia's forecast and never a probability of the outcome. The midpoint
   is shown only as an indicative value between bid and ask. `relativeSpread` is a ratio (0.02 = 2%). */
import { pricePlaces } from './format'
import { toMs } from './timescale'

/* ───────────── Contract shapes ───────────── */
export interface ReferenceLiquidity { bestBid: string | null; bestAsk: string | null; bidQuantity: string | null; askQuantity: string | null; absoluteSpread: string | null; relativeSpread: string | null }
export type ReferenceAvailability = 'terminal' | 'unavailable' | 'stale_reference' | 'recent_reference'
export interface MarketReferenceDto {
  instrumentId: string
  marketId?: string; nativeMarket?: string; nativeInstrument?: string; provider?: string; asset?: string
  lifecycle?: string
  availability: ReferenceAvailability
  acquisition?: 'stream' | 'archive' | 'poll' | null
  price?: string | null; lastKnownPrice?: string | null
  liquidity?: ReferenceLiquidity | null
  method?: string | null
  /** The acquisition source of the observation behind this reference (PR #11 head 51b5d77). Not shown yet. */
  source?: string | null
  observedAt?: string | null; retrievedAt?: string | null; marketRevision?: string | null
}
export interface MarketReferencesResponse { asOf: string; revision: string; references: MarketReferenceDto[] }
export interface HistoryObservationDto { instrumentId: string; asset: string; price: string; observedAt: string; effectiveAt: string; retrievedAt: string; method: 'historical_close' | 'historical_sample' | string; source: string; revision: string }
export interface HistoryPageDto {
  instrumentId: string
  coverage: 'observations_only' | 'unavailable'
  openingReference: HistoryObservationDto | null
  observationRange: { earliestReturned: string | null; latestReturned: string | null; continuityEstablished: boolean }
  requestedRange?: { from: string; through: string }
  queriedRange?: { from: string; through: string }
  partialCoverage?: boolean
  missingHourlyCloses?: string[]
  cached: boolean
  nextCursor: string | null
  observations: HistoryObservationDto[]
  truncated: boolean
}
export const MAX_REFERENCE_IDS = 50

/** A decimal string as a number, or null when it is missing or not a plain decimal (never 0 by default). */
export function decimal(v: unknown): number | null {
  if (typeof v !== 'string' || !/^-?\d+(\.\d+)?$/.test(v.trim())) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/* ───────────── View model ───────────── */
export type ReferenceState = 'current' | 'stale' | 'terminal' | 'unavailable'
export interface ReferenceView {
  instrumentId: string
  asset: string | null
  state: ReferenceState
  lifecycle: string | null
  /** The current reference price; null when stale (see `lastKnown`), terminal or unavailable. */
  price: number | null
  /** The last price observed before the reference went stale. Never presented as current. */
  lastKnown: number | null
  liquidity: null | {
    bid: number | null; ask: number | null; bidQty: number | null; askQty: number | null
    spread: number | null
    /** Relative spread as a ratio (0.02 = 2%). */
    spreadRatio: number | null
    /** Indicative midpoint of bid and ask; null unless both sides are present and not crossed. */
    mid: number | null
  }
  /** Decimal places the source used for prices (pricePlaces of price, last known, bid and ask), so a recorded
   *  0.046905 isn't shown as 0.047 and a distinct bid and ask never look equal. The midpoint may need one more. */
  places: number
  method: string | null
  acquisition: string | null
  observedAt: string | null
  retrievedAt: string | null
}
export function referenceView(r: MarketReferenceDto): ReferenceView {
  const state: ReferenceState = r.availability === 'terminal' ? 'terminal' : r.availability === 'recent_reference' ? 'current' : r.availability === 'stale_reference' ? 'stale' : 'unavailable'
  const l = state === 'terminal' ? null : r.liquidity ?? null
  const bid = decimal(l?.bestBid), ask = decimal(l?.bestAsk)
  return {
    instrumentId: r.instrumentId, asset: r.asset ?? null, state, lifecycle: r.lifecycle ?? null,
    price: state === 'current' ? decimal(r.price) : null,
    lastKnown: state === 'stale' ? decimal(r.lastKnownPrice) ?? decimal(r.price) : null,
    liquidity: l ? {
      bid, ask, bidQty: decimal(l.bidQuantity), askQty: decimal(l.askQuantity),
      spread: decimal(l.absoluteSpread) ?? (bid != null && ask != null && ask >= bid ? ask - bid : null),
      spreadRatio: decimal(l.relativeSpread),
      mid: bid != null && ask != null && ask >= bid ? (bid + ask) / 2 : null,
    } : null,
    places: pricePlaces(r.price, r.lastKnownPrice, l?.bestBid, l?.bestAsk, l?.absoluteSpread),
    method: r.method ?? null, acquisition: r.acquisition ?? null,
    observedAt: state === 'terminal' ? null : r.observedAt ?? null, retrievedAt: state === 'terminal' ? null : r.retrievedAt ?? null,
  }
}
/** Instrument ids for one references request: canonical ids only, de-duplicated, in chunks of at most 50. */
export function referenceBatches(ids: string[]): string[][] {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const u = [...new Set(ids.filter((id) => uuid.test(id)))]
  return Array.from({ length: Math.ceil(u.length / MAX_REFERENCE_IDS) }, (_, i) => u.slice(i * MAX_REFERENCE_IDS, (i + 1) * MAX_REFERENCE_IDS))
}

/* ───────────── History pagination ───────────── */
/** `source` (PR #11, optional) selects an acquisition source; like the range it stays fixed across pages, and the
 *  returned cursor (possibly an opaque `page:` token) is sent back unchanged. */
export interface HistoryRequest { instrumentId: string; from: string; through: string; source?: 'native' | 'auto' | 'predexon' | 'prediction' }
export interface HistoryResult {
  instrumentId: string
  /** The fixed range every page was requested with. */
  requested: { from: string; through: string }
  /** Observations, oldest first, de-duplicated by revision; each keeps its observed, effective and retrieved times. */
  observations: { t: string; price: number; observedAt: string; retrievedAt: string; method: string }[]
  opening: { t: string; price: number } | null
  /** Earliest and latest observation returned across all pages. */
  observed: { from: string | null; through: string | null }
  /** Ranges the source actually queried (hourly sources), merged across pages. */
  queried: { from: string; through: string } | null
  missingHourlyCloses: string[]
  /** True when hourly closes are still missing after every page, a page was capped at its row limit, or pages remain. */
  partial: boolean
  /** True when the walk stopped before `nextCursor` ran out (page limit reached or a cursor repeated). */
  incomplete: boolean
  coverage: 'observations_only' | 'unavailable'
}
/** Walks history pages for one fixed range. `from` and `through` never change between pages; only the cursor does.
 *  Stops when `nextCursor` is null; a repeated cursor or `maxPages` stops it and marks it incomplete. `fetchPage` is injected (no request is made here). */
export async function collectHistory(req: HistoryRequest, fetchPage: (body: HistoryRequest & { cursor?: string }) => Promise<HistoryPageDto>, maxPages = 20): Promise<HistoryResult> {
  const seen = new Set<string>(), cursors = new Set<string>()
  const obs: HistoryResult['observations'] = []
  let opening = null as HistoryResult['opening'], queried = null as HistoryResult['queried'], partial = false, coverage: HistoryResult['coverage'] = 'unavailable'
  const missing = new Set<string>()
  let cursor: string | undefined, pages = 0, incomplete = false
  for (;;) {
    const page = await fetchPage({ ...req, ...(cursor ? { cursor } : {}) })
    pages++
    if (page.coverage === 'observations_only') coverage = 'observations_only'
    for (const o of page.observations) {
      const p = decimal(o.price)
      if (p == null || seen.has(o.revision)) continue
      seen.add(o.revision)
      obs.push({ t: o.effectiveAt, price: p, observedAt: o.observedAt, retrievedAt: o.retrievedAt, method: o.method })
    }
    if (!opening && page.openingReference) { const p = decimal(page.openingReference.price); if (p != null) opening = { t: page.openingReference.effectiveAt, price: p } }
    if (page.queriedRange) {
      const q = page.queriedRange, prev: { from: string; through: string } | null = queried
      queried = prev ? { from: toMs(q.from) < toMs(prev.from) ? q.from : prev.from, through: toMs(q.through) > toMs(prev.through) ? q.through : prev.through } : { from: q.from, through: q.through }
    }
    for (const m of page.missingHourlyCloses ?? []) missing.add(m)
    // A page capped at its row limit lost observations in its window. `partialCoverage` on an intermediate page only
    // means more pages follow (or closes are missing, which is recomputed below after every page is merged).
    if (page.truncated && page.observations.length >= 500) partial = true
    const next = page.nextCursor
    if (!next) break
    if (cursors.has(next)) { incomplete = true; break }
    if (pages >= maxPages) { incomplete = true; break }
    cursors.add(next); cursor = next
  }
  // Observations that arrived in a later page fill gaps reported by an earlier one.
  for (const o of obs) missing.delete(new Date(Date.parse(o.t)).toISOString())
  obs.sort((a, b) => Date.parse(a.t) - Date.parse(b.t))
  return {
    instrumentId: req.instrumentId, requested: { from: req.from, through: req.through }, observations: obs, opening,
    observed: { from: obs[0]?.t ?? null, through: obs.at(-1)?.t ?? null }, queried,
    missingHourlyCloses: [...missing].sort(), partial: partial || missing.size > 0 || incomplete, incomplete, coverage,
  }
}
