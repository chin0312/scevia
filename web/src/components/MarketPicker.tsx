/* The one market discovery surface: search by name, or paste a market link or a native id, then choose one exact
   outcome. Used wherever a market is chosen (Scenario Lab, Historical Replay, Add transaction, Add by market link).
   Both paths end in the same event card, so the outcome choice is identical however the market was found.

   - A link can name an event with several markets: every market is listed and none is preselected.
   - Search results and event choices are identified by the market service only when an outcome is chosen; until
     then they have no canonical id and no price, and identification can fail on its own without hiding the others.
   - Prices are the market service's current references: a stale one shows its last known price as such, a missing
     one shows "no price", never a guess. Bid and ask appear when the service reports book depth.
   - Nothing here fetches a pasted URL or calls a provider: the catalog (data/markets.ts or the backend's) does. */
import { useEffect, useRef, useState } from 'react'
import { useMarketCatalog } from '../lib/marketContext'
import { assetLabel } from '../lib/fx'
import { evidenceOf, instrumentFrom, type CatalogEvent, type CatalogMarket, type CatalogOutcome, type LinkResolution, type VenuePage } from '../lib/markets'
import { Button, Callout, Chip, PlatformBadge, Seg, cx } from './ui'
import { CATEGORIES } from '../data/labels'
import type { Platform } from '../data/types'
import { fmtDate, instrumentKey, type InstrumentRef } from '../lib/finance'
import { count, joinList } from '../lib/text'
import { categoryLabel, knownVenues, linkVenueNames, orderCategories, venueName } from '../data/venues'

/** One choice: an exact outcome of one market. `held` is set by callers that pick from holdings. */
export interface Pick<H = unknown> { key: string; i: InstrumentRef; held: H | null }
export interface PickProps {
  isPicked: (p: Pick) => boolean
  /** Why this outcome can't be chosen here (e.g. "in scenario"), or null. */
  blocked?: (p: Pick) => string | null
  toggle: (p: Pick) => void
  /** Closed and resolved markets can be chosen (e.g. to record a past trade). Default: open markets only. */
  allowClosed?: boolean
}

const day = (v: string | null | undefined) => (v ? fmtDate(v.slice(0, 10), { month: 'short', day: 'numeric', year: 'numeric' }) : null)
const price = (v: number | null | undefined) => (v == null ? null : v < 0.01 || v > 0.99 ? v.toFixed(4) : v.toFixed(2))
const STATUS_TEXT: Record<string, string> = {
  provider_disabled: 'not enabled', provider_temporarily_unavailable: 'temporarily unavailable', filter_unsupported: 'doesn’t support this filter',
  source_required_for_cursor: 'needs a source', supported_families_only: 'supported market families only',
}

export function MarketSearch({ autoFocus = true, ...pick }: PickProps & { autoFocus?: boolean }) {
  const catalog = useMarketCatalog()
  const [q, setQ] = useState('')
  const discoverable = catalog.idVenues ? catalog.idVenues.map((id) => ({ id, name: venueName(id) })) : knownVenues().filter((v) => v.capabilities.marketDiscovery)
  const [prov, setProv] = useState<string>('All')
  const [cat, setCat] = useState<string>('All categories')
  const [openOnly, setOpenOnly] = useState(!pick.allowClosed)
  // Results are keyed by the request that produced them; only results for the current query and venue are shown.
  type Result = { q: string; prov: string; events: CatalogEvent[]; venues: VenuePage[]; pages: Partial<Record<Platform, number>> } | { q: string; prov: string; error: true }
  const [state, setState] = useState<Result | null>(null)
  const [loading, setLoading] = useState(false)
  const [more, setMore] = useState<{ provider: Platform; q: string; prov: string; failed?: boolean } | null>(null)
  const [retry, setRetry] = useState(0)
  const seq = useRef(0)
  useEffect(() => {
    const n = ++seq.current, provider: Platform | undefined = discoverable.find((v) => v.name === prov)?.id
    setLoading(true)
    // Only the latest request may update the list (stale responses are dropped); a failure is shown, never an empty list.
    const t = window.setTimeout(() => {
      const run = catalog.searchCoverage ? catalog.searchCoverage(q, { provider }) : catalog.search(q, { provider }).then((events) => ({ events, venues: [] }))
      run.then((r) => { if (n === seq.current) { setState({ q, prov, ...r, events: mergeEvents([], r.events), pages: {} }); setLoading(false) } })
        .catch(() => { if (n === seq.current) { setState({ q, prov, error: true }); setLoading(false) } })
    }, catalog.live ? 350 : 150)
    return () => window.clearTimeout(t)
  }, [q, prov, retry, catalog]) // eslint-disable-line react-hooks/exhaustive-deps
  // A closed dialog (or another service) can't receive an obsolete response.
  useEffect(() => () => { seq.current++ }, [])
  const current = !!state && state.q === q && state.prov === prov
  // More from one venue: same query, that venue's cursor and source, appended without duplicates. Bounded per venue
  // (the service limits catalog reads); a response for an older query or venue is dropped.
  const loadMore = (v: VenuePage) => {
    if (!state || !('events' in state) || !v.nextCursor || !catalog.searchCoverage) return
    const n = seq.current, base = state
    setMore({ provider: v.provider, q: base.q, prov: base.prov })
    catalog.searchCoverage(base.q, { provider: v.provider, cursor: v.nextCursor, source: v.source ?? undefined }).then((r) => {
      if (n !== seq.current) return
      const page = r.venues.find((x) => x.provider === v.provider)
      setState({ ...base, events: mergeEvents(base.events, r.events), pages: { ...base.pages, [v.provider]: (base.pages[v.provider] ?? 0) + 1 },
        venues: base.venues.map((x) => (x.provider === v.provider ? { ...x, nextCursor: page?.nextCursor ?? null, source: page?.source ?? x.source } : x)) })
      setMore(null)
    }, () => { if (n === seq.current) setMore({ provider: v.provider, q: base.q, prov: base.prov, failed: true }) })
  }
  const result = current && state && 'events' in state ? state : null
  const events = result ? result.events.map((ev) => ({ ...ev, markets: ev.markets.filter((m) => (cat === 'All categories' || categoryLabel(m.category) === cat) && (!openOnly || m.status === 'open' || m.status === 'unknown')) })).filter((ev) => ev.markets.length) : []
  const quiet = result?.venues.filter((v) => v.status !== 'observed' && v.status !== 'supported_families_only') ?? []
  return (<>
    <div className="row" style={{ flexWrap: 'wrap' }}>
      <input data-autofocus autoFocus={autoFocus} className="text-input" style={{ flex: 1, minWidth: 200 }} type="search" placeholder="Search markets, e.g. “Fed” or “Bitcoin”" aria-label="Search markets" value={q} onChange={(e) => setQ(e.target.value)} />
      {discoverable.length > 1 && <Seg label="Venue" options={['All', ...discoverable.map((v) => v.name)]} value={prov} onChange={setProv} />}
    </div>
    <div className="row search-filters" style={{ flexWrap: 'wrap' }}>
      <select className="select" aria-label="Category" value={cat} onChange={(e) => setCat(e.target.value)}>{['All categories', ...orderCategories([...CATEGORIES, ...(result ? result.events.flatMap((ev) => ev.markets.map((m) => m.category)) : [])])].map((c) => <option key={c}>{c}</option>)}</select>
      <label className="check"><input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} />Open markets only</label>
      {!catalog.live && <Chip tone="warn">{catalog.label}</Chip>}
    </div>
    <div className="addpos-list" aria-busy={loading} aria-live="polite">
      {(loading || !current) && <small className="t3" role="status">Searching{q.trim() ? ` for “${q.trim()}”` : ''}…</small>}
      {!current && <div className="skeleton" style={{ height: 120 }} />}
      {current && state && 'error' in state && <Callout tone="warn" icon="alert">Market search isn’t available right now. Nothing is shown in its place. <button type="button" className="link" onClick={() => setRetry((r) => r + 1)}>Try again</button></Callout>}
      {quiet.length > 0 && <small className="t3 note">{joinList(quiet.map((v) => `${venueName(v.provider)} ${STATUS_TEXT[v.status] ?? 'unavailable'}`))}.</small>}
      {result && events.length === 0 && <div className="empty"><p>No markets match{result.q ? ` “${result.q}”` : ''} with these filters.</p></div>}
      {events.map((ev) => <MarketEventCard key={`${ev.provider}:${ev.eventId}`} ev={ev} {...pick} />)}
      {result && result.venues.filter((v) => v.nextCursor).map((v) => {
        const mine = more && more.provider === v.provider && more.q === result.q && more.prov === result.prov ? more : null
        const capped = (result.pages[v.provider] ?? 0) >= MAX_MORE, busy = !!mine && !mine.failed
        return (
          <div className="row" key={v.provider}>
            {capped ? <small className="t3">More {venueName(v.provider)} markets exist. Narrow the search to see them.</small>
              : <Button size="sm" variant="ghost" disabled={busy || loading} onClick={() => loadMore(v)}>{busy ? 'Loading…' : `More from ${venueName(v.provider)}`}</Button>}
            {mine?.failed && <small className="t3 warn-t" role="status">Couldn’t load more. The list above is unchanged.</small>}
          </div>
        )
      })}
    </div>
  </>)
}

const MAX_MORE = 5
/** Events from several pages: one card per venue + native event, each market once (by venue + native market id). */
function mergeEvents(into: CatalogEvent[], add: CatalogEvent[]): CatalogEvent[] {
  const out = new Map(into.map((ev) => [`${ev.provider}:${ev.eventId}`, { ...ev, markets: [...ev.markets] }]))
  for (const ev of add) {
    const k = `${ev.provider}:${ev.eventId}`, have = out.get(k)
    if (!have) { out.set(k, { ...ev, markets: ev.markets.filter((m, i, a) => a.findIndex((x) => x.marketId === m.marketId) === i) }); continue }
    for (const m of ev.markets) if (!have.markets.some((x) => x.marketId === m.marketId)) have.markets.push(m)
  }
  return [...out.values()]
}

const isLink = (t: string) => /^https?:\/\//i.test(t.trim()) || /\.[a-z]{2,}\//i.test(t)

export function MarketLink({ autoFocus = true, ...pick }: PickProps & { autoFocus?: boolean }) {
  const catalog = useMarketCatalog()
  const [url, setUrl] = useState('')
  const [venue, setVenue] = useState<string>('')
  const [state, setState] = useState<{ loading: boolean; res: LinkResolution | null; failed?: boolean }>({ loading: false, res: null })
  const seq = useRef(0)
  const resolve = async () => {
    if (!url.trim()) return
    const n = ++seq.current
    setState({ loading: true, res: null })
    try {
      const res = await catalog.resolveLink(url, venue && !isLink(url) ? { provider: venue } : undefined)
      if (n === seq.current) setState({ loading: false, res })
    } catch { if (n === seq.current) setState({ loading: false, res: null, failed: true }) }
  }
  const r = state.res
  const reset = () => { seq.current++; setState({ loading: false, res: null }) }
  const idVenues = catalog.idVenues ?? []
  const vname = (p?: Platform) => (p ? venueName(p) : 'this venue')
  return (<>
    <form className="row" style={{ flexWrap: 'wrap' }} onSubmit={(e) => { e.preventDefault(); void resolve() }}>
      <input data-autofocus autoFocus={autoFocus} className="text-input" style={{ flex: 1, minWidth: 220 }} inputMode="url" spellCheck={false} autoCapitalize="off" placeholder="Market link or market id" aria-label="Market link or id" value={url} onChange={(e) => { setUrl(e.target.value); reset() }} />
      {idVenues.length > 0 && !isLink(url) && <select className="select" aria-label="Venue of the market id" value={venue} onChange={(e) => { setVenue(e.target.value); reset() }}>
        <option value="">Venue: detect</option>{idVenues.map((v) => <option key={v} value={v}>{venueName(v)}</option>)}</select>}
      <Button type="submit" disabled={!url.trim() || state.loading}>{state.loading ? 'Finding market…' : 'Find market'}</Button>
    </form>
    <p className="t3 note">{linkVenueNames().length ? `${joinList(linkVenueNames())} links` : 'Market links'}{idVenues.length ? `, or a ${joinList(idVenues.map(venueName), 'or')} market id` : ''}.{catalog.live ? '' : ` Resolved against the ${catalog.label.toLowerCase()}.`}</p>
    <div aria-live="polite">
      {state.loading && <div className="skeleton" style={{ height: 80 }} />}
      {state.failed && <Callout tone="warn" icon="alert">The market couldn’t be looked up. <button type="button" className="link" onClick={() => void resolve()}>Try again</button></Callout>}
      {r && r.status !== 'resolved' && <ResolutionNote r={r} live={catalog.live} label={catalog.label} retry={() => void resolve()} vname={vname} />}
      {r?.status === 'resolved' && <>
        <p className="t2 note">{r.event.markets.length > 1 ? `This link covers ${count(r.event.markets.length, 'market')}. Choose the market and outcome.` : 'Choose the outcome.'}</p>
        <MarketEventCard ev={r.event} {...pick} />
      </>}
    </div>
  </>)
}

const READ_ONLY_MARKET = 'This read-only demo can’t add new markets.'

function ResolutionNote({ r, live, label, retry, vname }: { r: Exclude<LinkResolution, { status: 'resolved' }>; live: boolean; label: string; retry: () => void; vname: (p?: Platform) => string }) {
  switch (r.status) {
    case 'invalid': return <Callout tone="warn" icon="alert">{r.message}</Callout>
    case 'unsupported': return <Callout tone="warn" icon="alert">Links from {r.host} aren’t supported. Use a {joinList(linkVenueNames(), 'or')} market link.</Callout>
    case 'not-found': return <Callout icon="info">No {vname(r.provider)} market found for this reference{live ? '' : ` in the ${label.toLowerCase()}`}.</Callout>
    case 'unavailable': return <Callout tone="warn" icon="alert">{r.eventTitle} on {vname(r.provider)}: market data is unavailable, so it can’t be chosen.</Callout>
    case 'unsupported-market': return <Callout tone="warn" icon="alert">This {vname(r.provider)} market type isn’t supported: {r.reason}</Callout>
    case 'native-id-required': return <Callout icon="info">{vname(r.provider)} links don’t identify a market. Paste the {vname(r.provider)} market id instead.</Callout>
    case 'venue-required': return <Callout icon="info">Choose the venue of this market id.</Callout>
    case 'identity-conflict': return <Callout tone="warn" icon="alert">The market service found conflicting identities for this market, so it can’t be chosen until they’re reviewed.</Callout>
    case 'read-only-demo': return <Callout icon="info">{READ_ONLY_MARKET}</Callout>
    case 'access-unavailable': return <Callout tone="warn" icon="alert">Market data access isn’t enabled for {vname(r.provider)}. Nothing is shown in its place.</Callout>
    default: return <Callout tone="warn" icon="alert">Market data is temporarily unavailable for this reference. Nothing is shown in its place. <button type="button" className="link" onClick={retry}>Try again</button></Callout>
  }
}

/** One event with its markets and selectable outcomes. A market that isn't identified yet is identified when one of its
 *  outcomes is chosen; closed or resolved markets are shown but can't be chosen unless the caller allows it. */
export function MarketEventCard({ ev, isPicked, blocked, toggle, allowClosed }: PickProps & { ev: CatalogEvent }) {
  const catalog = useMarketCatalog()
  const [ids, setIds] = useState<Record<string, CatalogMarket | { failed: LinkResolution } | 'loading'>>({})
  const choose = async (m: CatalogMarket, o: CatalogOutcome) => {
    if (!m.needsIdentification || !catalog.identify) return toggle(pickOf(ev, m, o, catalog.live))
    setIds((x) => ({ ...x, [m.marketId]: 'loading' }))
    try {
      const r = await catalog.identify(m, ev)
      const found = r.status === 'resolved' ? r.event.markets[0] : null
      setIds((x) => ({ ...x, [m.marketId]: found ?? { failed: r } }))
      const leg = found?.outcomes.find((x) => x.outcome === o.outcome)
      if (found && leg && (allowClosed || found.status === 'open')) toggle(pickOf(ev, found, leg, true))
    } catch { setIds((x) => ({ ...x, [m.marketId]: { failed: { status: 'temporarily-unavailable', provider: m.provider } } })) }
  }
  return (
    <div className="addpos-event">
      <div className="row"><PlatformBadge p={ev.provider} /><b className="addpos-title">{ev.eventTitle}</b>{ev.markets.length > 1 && <small className="t3">{count(ev.markets.length, 'market')}, pick any</small>}</div>
      {ev.markets.map((raw) => {
        const state = ids[raw.marketId]
        const m = state && state !== 'loading' && !('failed' in state) ? state : raw
        const busy = state === 'loading', failed = state && state !== 'loading' && 'failed' in state ? state.failed : null
        const closes = day(m.closesAt) ?? day(m.resolves)
        return (
          <div className="addpos-market" key={raw.marketId}>
            <div className="addpos-t"><span className="addpos-title">{m.marketTitle}</span>
              <small className="t3">{venueName(m.provider)}{m.upstream ? ` (on a ${venueName(m.upstream)} market)` : ''}{m.denomination ? `, settles in ${assetLabel(m.denomination)}` : m.needsIdentification ? '' : ', settlement asset not established'}.
                {closes ? ` ${m.status === 'open' || m.status === 'unknown' ? 'Closes' : 'Closed'} ${closes}.` : ''} {m.status === 'open' ? (m.needsIdentification ? '' : m.refAsOf ? `Prices as of ${day(m.refAsOf)}` : 'No current price') : m.status === 'unknown' ? (m.needsIdentification ? 'Status checked when chosen' : 'Status unknown') : m.status === 'closed' ? 'Trading closed' : 'Resolved'}</small>
              <EvidenceBadges m={m} />
              {failed && <small className="t3 warn-t" role="status"><ResolutionText r={failed} /></small>}</div>
            <div className="addpos-outcomes">
              {m.outcomes.map((o) => {
                const pk = pickOf(ev, m, o, catalog.live)
                const why = blocked?.(pk) ?? null, on = isPicked(pk), closed = m.status !== 'open' && !(m.status === 'unknown' && m.needsIdentification) && !allowClosed
                const px = price(o.refPrice), last = price(o.lastKnownPrice)
                return (
                  <button type="button" key={o.outcome} className={cx('outcome-btn', o.outcome === 'YES' ? 'yes' : 'no', on && 'on')} disabled={closed || !!why || busy} aria-pressed={on}
                    aria-label={`${on ? 'Deselect' : 'Select'} ${m.marketTitle} ${o.outcome}${px ? ` at reference ${px}` : ''}`} onClick={() => void choose(m, o)}
                    title={closed ? (m.status === 'unknown' ? 'This market’s status isn’t known' : `This market is ${m.status}`) : why ?? undefined}>
                    <b>{o.outcome}</b><span>{busy ? 'identifying…' : why ? why : on ? 'selected' : px ?? (last ? `last ${last}` : m.needsIdentification ? 'choose' : 'no price')}</span>
                    {(o.bestBid != null || o.bestAsk != null) && !on && <small className="t3">{price(o.bestBid) ?? '–'} / {price(o.bestAsk) ?? '–'}</small>}
                  </button>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}
const pickOf = (ev: CatalogEvent, m: CatalogMarket, o: CatalogOutcome, live: boolean): Pick => { const i = instrumentFrom(ev, m, o, live ? 'provider' : 'sample'); return { key: instrumentKey(i), i, held: null } }
function ResolutionText({ r }: { r: LinkResolution }) {
  return <>{r.status === 'identity-conflict' ? 'Conflicting identities: can’t be chosen until reviewed.' : r.status === 'unsupported-market' ? `Not supported: ${r.reason}` : r.status === 'read-only-demo' ? READ_ONLY_MARKET : r.status === 'access-unavailable' ? 'Market data access isn’t enabled.' : r.status === 'not-found' ? 'The market service couldn’t find this market.' : 'Couldn’t identify this market right now.'}</>
}

/** What the market service has for a market. Finding a market and pricing it are different: a found market can lack a
 *  price, history, fee or resolution evidence, and each missing part stays visible instead of failing the search. */
export function EvidenceBadges({ m }: { m: CatalogMarket }) {
  const e = evidenceOf(m)
  if (m.needsIdentification) return null
  const items: [string, string][] = [['Price', e.price], ['History', e.history], ['Fees', e.fee], ['Resolution', e.resolution]]
  return (
    <span className="ev-badges" aria-label="Evidence">
      {m.conflicts?.length ? <span className="ev-b partial" title={`Sources disagree on ${m.conflicts.join(', ')}`}>Sources disagree</span> : null}
      {items.filter(([k, v]) => !(k === 'Resolution' && v === 'not-resolved') && v !== 'unchecked').map(([k, v]) => <span key={k} className={cx('ev-b', v)}>{k}: {v === 'available' ? 'yes' : v === 'partial' ? 'partial' : v === 'loading' ? 'loading…' : 'none'}</span>)}
    </span>
  )
}
