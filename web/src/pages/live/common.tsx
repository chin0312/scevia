/* Shared presentation for backend (authoritative) portfolio results: formatting of decimal strings in their own asset,
   qualifiers (estimate, stale, unavailable with reason), per-request failure notes and the reporting-currency view.
   Nothing here calculates a financial result; amounts are the backend's, and a missing one is unavailable. */
import { count } from '../../lib/text'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { readDecimal } from '../../data/workspace'
import { FAILURE_TEXT, failureKind, reportingValuation, type LivePortfolio, type LiveScope, type Outcome, type TrackingState } from '../../data/liveWorkspace'
import type { Exposure, Quality, Valuation } from '../../data/live/contracts'
import { fmtContractPrice, fmtNative, fmtReporting, pricePlaces } from '../../lib/format'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { useReporting } from '../../lib/reporting'
import { Callout, Chip, PlatformBadge, Pills, Seg } from '../../components/ui'
import { readEventNames } from '../../data/live/marketDetail'

export const num = (d: string | null | undefined) => (d == null ? null : readDecimal(d))
/** A backend amount in its own asset ("99.22 USDC"); missing is unavailable, never zero. */
export const native = (d: string | null | undefined, asset: string, places = 2) => { const n = num(d); return n == null ? 'Unavailable' : fmtNative(n, asset, places) }
/** A native amount in a table cell, where a figure that isn't established is a dash (its card explains why). */
export const nativeOr = (d: string | null | undefined, asset: string, places = 2) => { const n = num(d); return n == null ? '—' : fmtNative(n, asset, places) }
/** A contract price at its recorded precision. Use one `places` for values shown together (bid, ask, spread). */
export const contract = (d: string | null | undefined, places: number, asset: string) => { const n = num(d); return n == null ? 'Unavailable' : fmtContractPrice(n, places, asset) }
export { pricePlaces }

const VENUE: Record<string, string> = { polymarket: 'Polymarket', kalshi: 'Kalshi', manifold: 'Manifold', hyperliquid: 'Hyperliquid', jupiter: 'Jupiter', dflow: 'DFlow' }
export const venueName = (v: string) => VENUE[v] ?? v
/** A backend timestamp or date as a UTC calendar date ("Dec 6, 2026"). */
export const day = (t: string | null, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }) => (t && Number.isFinite(Date.parse(t)) ? new Date(t).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' }) : 'Unavailable')
/** A backend timestamp with its UTC time ("Dec 6, 2026, 10:46 UTC"). */
export const instant = (t: string | null) => (t && Number.isFinite(Date.parse(t)) ? `${day(t)}, ${new Date(t).toISOString().slice(11, 16)} UTC` : 'Unavailable')
/** Discloses a chart point valued with carried-forward references (the documented last-observation policy): how many
 *  holdings used a reference past its freshness window, and how many were older than 7 days. Nothing when all current. */
export function carriedNote(point: { carried?: number; lastObserved?: number }) {
  const carried = point.carried ?? 0, observed = point.lastObserved ?? 0
  if (!carried && !observed) return null
  const plural = (n: number) => `${n} position${n === 1 ? '' : 's'}`
  return <div className="t3">{[observed ? `${plural(observed)} at the last observed price` : '', carried ? `${plural(carried)} at a provisional price while history is recovered` : ''].filter(Boolean).join(', ')}</div>
}
/** Chart axis values for an amount in its own asset (the chart names the asset). */
export const axis = (x: number) => x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Plain-language reasons for backend availability codes; unknown codes are shown as written, never hidden. */
const REASON: Record<string, string> = {
  return_index_unavailable: 'The period’s external flows and valuations aren’t complete enough to chain returns.',
  insufficient_history: 'Not enough valuation history in the period.',
  insufficient_period: 'The period is too short to annualize.',
  fee_evidence_unavailable: 'Fee evidence isn’t complete.',
  no_supported_groups: 'No verified payout rule covers these markets.',
  verified_payout_unavailable: 'No verified payout rule covers these markets.',
  opening_inventory_unknown: 'The asset has no recorded opening balance, so there’s no eligible period.',
  period_too_short: 'The eligible period has no elapsed time yet.',
  cutoff_outside_declared_history_interval: 'The cutoff is after the latest complete history the records declare.',
  eligible_exact_daily_window_unavailable: 'No eligible daily point exactly at the window’s start.',
  eligible_index_series_missing: 'The eligible return series doesn’t cover the period.',
  history_starts_after_period_start: 'The history starts after the period’s opening.',
  eligible_cash_flow_schedule_or_unique_bounded_root_missing: 'The external flows don’t give a single bounded rate.',
}
export const reasonText = (code: string | null) => (code ? REASON[code] ?? code.replaceAll('_', ' ') : 'Not enough evidence for this view.')
export const QUALITY: Record<Quality, string> = { unavailable: 'Unavailable', carry_forward_reference_estimate: 'Estimate', reconstructed_selected_value: 'Reconstructed' }
export const QUALITY_HELP: Record<Quality, string> = {
  unavailable: 'No valuation for this point.',
  carry_forward_reference_estimate: 'Some marks were carried forward from earlier references, so the value is an estimate.',
  reconstructed_selected_value: 'Reconstructed from the selected financial evidence.',
}
export const QualityChip = ({ q }: { q: Quality | null }) => (q === 'carry_forward_reference_estimate' ? <Chip tone="warn">Estimate</Chip> : null)

/** Why one result isn't shown: its own failure, named, while the rest of the page stays usable. */
export function Unavailable<T>({ r, what }: { r: Outcome<T>; what: string }) {
  if (r.ok) return null
  if (r.code === 'loading_scope') return <p className="unavailable" role="status">Loading {what.toLowerCase()}…</p>
  // The evidence doesn't support this view: say why. A failure: say what couldn't load and what to do; the backend's
  // code stays available to support (title), not in the sentence.
  if (r.kind === 'not_eligible') return <p className="unavailable" role="status">{what}: {reasonText(r.code)}</p>
  return <p className="unavailable" role="status" title={r.code}>Couldn’t load {what.toLowerCase()}. {FAILURE_TEXT[r.kind]}</p>
}

/** One backend read keyed by its inputs: a result for another key is never shown, and `retry` reads again. */
export function useRead<T>(key: string | null, read: () => Promise<T>) {
  const [st, setSt] = useState<{ key: string; v: T | null; error: string | null } | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (key == null) return
    let on = true
    read().then((v) => on && setSt({ key: key + '#' + tick, v, error: null }), (e: unknown) => on && setSt({ key: key + '#' + tick, v: null, error: FAILURE_TEXT[failureKind(e)] }))
    return () => { on = false }
  }, [key, tick]) // eslint-disable-line react-hooks/exhaustive-deps
  const cur = key != null && st && st.key === key + '#' + tick ? st : null
  return { value: cur?.v ?? null, error: cur?.error ?? null, loading: key != null && !cur, retry: () => setTick((t) => t + 1) }
}

export function useApproachingSection(enabled = true) {
  const ref = useRef<HTMLElement>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (!enabled || ready || !ref.current) return
    const observer = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) setReady(true) }, { rootMargin: '100px' })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [enabled, ready])
  return { ref, ready }
}

export function useLive(): LivePortfolio {
  const { snapshot } = useActiveWorkspace()
  return snapshot.live!
}
/** The portfolio scope every module shows, shared across pages for the session (per portfolio): the whole portfolio
 *  (`All`, the default) or one platform, as in the Fixture's platform filter. A platform is the backend's venue; its
 *  results come from the backend over that venue's own accounts (`accounts` / `venue` selections), never filtered or
 *  summed here. Native amounts are never summed: the whole-portfolio view takes aggregate figures from the backend's
 *  reporting-currency results. A platform that holds more than one settlement asset is shown per asset. */
export const ALL_ASSETS = 'All'
const scopeChoice = new Map<string, string>()
const scopeSubs = new Set<() => void>()
const subscribeScope = (f: () => void) => { scopeSubs.add(f); return () => { scopeSubs.delete(f) } }
export function setScopeChoice(portfolioId: string, v: string) { scopeChoice.set(portfolioId, v); scopeSubs.forEach((f) => f()) }
const openCount = (s: LiveScope) => (s.exposure.ok ? s.exposure.value.instruments.filter((i) => i.lifecycle === 'open').length : undefined)
const sumCounts = (xs: LiveScope[]) => xs.reduce<number | undefined>((n, s) => (n == null || openCount(s) == null ? undefined : n + openCount(s)!), 0)
const wholeCount = (xs: LiveScope[], venue: string) => xs.reduce<number | undefined>((n, s) => (n == null || !s.exposure.ok ? undefined
  : n + s.exposure.value.instruments.filter((i) => i.venue === venue && i.lifecycle === 'open').length), 0)
/** Open positions per platform pill. A platform's own scopes load when it is selected; until then its count comes from
 *  the whole portfolio's exposure. Unknown stays unknown (no count shown), never zero. */
export function platformCounts(live: Pick<LivePortfolio, 'scopes' | 'venues'>, venues: string[]): Record<string, number | undefined> {
  const venueCount = (v: string) => sumCounts(live.venues.find((x) => x.venue === v)?.scopes ?? []) ?? wholeCount(live.scopes, v)
  return { All: sumCounts(live.scopes), ...Object.fromEntries(venues.map((v) => [venueName(v), venueCount(v)])) }
}
/** The whole-portfolio scopes, with each asset's history read on demand when `history` is set (the workspace load
 *  reads their exposure only). Until it arrives, and when not requested, the workspace's scopes are returned. */
export function useWholeScopes(live: LivePortfolio, history: boolean): LiveScope[] {
  const [loaded, setLoaded] = useState<{ loader: LivePortfolio['loadWhole']; scopes: LiveScope[] }>()
  const loader = live.loadWhole
  useEffect(() => {
    if (!loader || !history) return
    let active = true
    void loader().then((scopes) => { if (active) setLoaded({ loader, scopes }) }, () => undefined)
    return () => { active = false }
  }, [loader, history])
  if (!history || !loader) return live.scopes
  if (loaded && loaded.loader === loader) return loaded.scopes
  return live.scopes.map((sc) => (sc.performance.ok || sc.performance.code !== 'load_on_platform_selection' ? sc
    : { ...sc, performance: { ok: false, kind: 'not_eligible', code: 'loading_scope' } }))
}
export function useScope(live: LivePortfolio, history = true, loadNative = true) {
  const venues = live.venues.map((v) => v.venue).sort((a, b) => VENUE_ORDER.indexOf(a) - VENUE_ORDER.indexOf(b) || a.localeCompare(b))
  const chosen = useSyncExternalStore(subscribeScope, () => scopeChoice.get(live.portfolioId) ?? ALL_ASSETS)
  const venue = venues.includes(chosen) && venues.length > 1 ? chosen : null
  const [loaded, setLoaded] = useState<{ loader: LivePortfolio['loadVenue']; venue: string; scopes: LiveScope[] }>()
  const loader = live.loadVenue
  useEffect(() => {
    if (!loader || !venue || !loadNative) return
    let active = true
    void loader(venue, history).then((scopes) => {
      if (active) setLoaded({ loader, venue, scopes })
    }, () => undefined)
    return () => { active = false }
  }, [loader, venue, history, loadNative])
  const own = venue
    ? loaded && loaded.loader === loader && loaded.venue === venue ? loaded.scopes : live.venues.find((v) => v.venue === venue)!.scopes
    : live.scopes
  // One platform: its busiest asset (a platform normally settles in one asset). All: every asset, or the only one.
  const busiest = [...own].sort((a, b) => (openCount(b) ?? 0) - (openCount(a) ?? 0))[0]
  const all = !venue && live.scopes.length > 1
  const scope: LiveScope | undefined = all ? undefined : busiest
  /** True when figures come from the backend's whole-portfolio reporting-currency reads (no platform selected). */
  const whole = !venue && (all || live.scopes.length <= 1 || !scope)
  const counts = platformCounts(live, venues)
  const options = ['All', ...venues.map(venueName)]
  const control = venues.length > 1
    ? <Pills label="Platform" options={options} value={venue ? venueName(venue) : 'All'} counts={counts}
      icons={Object.fromEntries(venues.map((v) => [venueName(v), <PlatformBadge key={v} p={v} size={16} />]))}
      onChange={(l) => setScopeChoice(live.portfolioId, l === 'All' ? ALL_ASSETS : venues.find((v) => venueName(v) === l) ?? ALL_ASSETS)} />
    : null
  /** Selection parameters for reads that accept a venue (allocation history, trade research, resolved positions). */
  const sel = venue ? { venue } : {}
  return { all, whole, venue, scope, scopes: own, multiAsset: own.length > 1, control, sel, label: venue ? venueName(venue) : 'All platforms' }
}
const VENUE_ORDER = ['polymarket', 'kalshi', 'jupiter', 'hyperliquid']
/** A page section that works per settlement asset: in the whole-portfolio view it takes the first asset with open
 *  holdings unless the reader picks another, and says so. Never a sum across assets. */
export function useSectionAsset(live: LivePortfolio, all: boolean, scope: LiveScope | undefined) {
  const held = (s: LiveScope) => (s.exposure.ok ? s.exposure.value.instruments.length : 0)
  const busiest = live.scopes.reduce<LiveScope | undefined>((best, s) => (!best || held(s) > held(best) ? s : best), undefined)
  const [pick, setPick] = useState<string | null>(null)
  const chosen = all ? live.scopes.find((s) => s.asset === pick) ?? busiest : scope
  const control = all && live.scopes.length > 1 ? <Seg label="Settlement asset" options={live.scopes.map((s) => s.asset)} value={chosen?.asset ?? ''} onChange={setPick} /> : null
  return { scope: chosen, control }
}

/** The backend valuation in the reporting currency (backend FX). Requested on a currency change without reloading the
 *  workspace; a revision that moved in between is reported instead of combined. */
export function useReportingValuation(live: LivePortfolio | null) {
  const { currency } = useReporting()
  const [state, setState] = useState<{ key: string; v: Valuation | null; failed: boolean }>({ key: '', v: null, failed: false })
  const key = live ? live.portfolioId + live.valuation.revision + currency : ''
  useEffect(() => {
    if (!live) return
    let on = true
    reportingValuation(live, currency).then((v) => { if (on) setState({ key, v, failed: false }) }, () => { if (on) setState({ key, v: null, failed: true }) })
    return () => { on = false }
  }, [live, currency, key])
  const v = live && state.key === key ? state.v : null
  const moved = !!v && !!live && (v.financialRevision !== live.valuation.financialRevision || v.marketRevision !== live.valuation.marketRevision)
  return { currency, valuation: v, loading: !!live && state.key !== key, failed: !!live && state.key === key && state.failed, moved }
}
export const reporting = (v: number | null, currency: string) => fmtReporting(v, currency)

const TRACKING_LABEL: Record<TrackingState, string> = { observed: 'observed', pending: 'pending', closed: 'closed or resolved', stale: 'stale',
  unavailable: 'unavailable', disabled: 'venue disabled or unsupported', failed: 'with failed attempts' }
const REFRESH_STATUS: Record<string, string> = { refresh_pending: 'still being acquired', closed: 'closed (no new price)', provider_disabled: 'venue not enabled',
  identity_conflict: 'identity needs review', acquisition_unavailable: 'unavailable from the venue', unavailable: 'without a current quote', partial: 'with a partial quote' }

/** Notices shared by the live pages: stale retained data, partial refresh, scope fallback and revision conflicts. */
export function LiveNotices({ live, scope }: { live: LivePortfolio; scope?: LiveScope }) {
  const { snapshot } = useActiveWorkspace()
  const out: ReactNode[] = []
  if (snapshot.reason === 'last_complete_snapshot' && live.heldFrom) out.push(<Callout key="held" tone="warn">Current quotes are interrupted, so these are the last complete figures, valued {instant(live.heldFrom.asOf)}. They update when quotes return.</Callout>)
  if (snapshot.reason === 'refresh_failed') out.push(<Callout key="stale" tone="warn">The last refresh failed. These are the previous backend results, valued {instant(live.valuation.asOf)}.</Callout>)
  if (live.refresh) {
    const r = live.refresh, st = r.statuses
    const parts = Object.entries(st).filter(([k]) => k !== 'observed').map(([k, n]) => `${n} ${REFRESH_STATUS[k] ?? k.replaceAll('_', ' ')}`)
    const cov = r.coverage ? (Object.entries(r.coverage) as [TrackingState, number][]).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${TRACKING_LABEL[k]}`) : []
    out.push(<Callout key="refresh" tone={parts.length || !r.complete ? 'warn' : undefined}>
      {r.complete ? `Refreshed all ${count(r.total, 'Sample market')} in ${count(r.pages, 'batch', 'batches')}` : `Refreshed ${r.attempted} of ${count(r.total, 'Sample market')} before the refresh stopped${r.stopped === 'rate_limited' ? ' (request limit; try again in a minute)' : ''}`}: {st.observed ?? 0} with a new reference{parts.length ? `, ${parts.join(', ')}` : ''}.
      {cov.length > 0 && <> Tracking now: {cov.join(', ')}.</>} Each holding’s mark shows its own reference time; a new reference for one outcome doesn’t make every outcome current.
    </Callout>)
  } else if (snapshot.reason === 'partial_market_refresh') out.push(<Callout key="partial" tone="warn">Some markets didn’t return fresh prices in the last refresh. Their marks are older references.</Callout>)
  if (live.scope.status === 'fallback') out.push(<Callout key="scope" tone="warn">The portfolio’s scope couldn’t be read ({FAILURE_TEXT[live.scope.issue!].toLowerCase()}), so only assets with a valuation are shown.</Callout>)
  if (live.scope.status === 'partial') out.push(<Callout key="scope-p">Some accounts in this portfolio have evidence for only part of their assets.</Callout>)
  if (scope?.conflicts.length) out.push(<Callout key="rev" tone="warn">Results for {scope.asset} were calculated from different evidence ({scope.conflicts.map((c) => c.replaceAll('_', ' ')).join(', ')}). Refresh to read them again together.</Callout>)
  return out.length ? <div className="live-notes">{out}</div> : null
}

/** A market title as people read it: catalog timestamps become dates, and a bare outcome label (“↓ 40,000”) is
 *  prefixed with its event's name when that is known. Nothing else in the title changes. */
export function marketTitle(title: string | null | undefined, eventName?: string | null): string | null {
  if (!title) return null
  const t = title.replace(/(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, (_, d: string) => day(d + 'T00:00:00Z'))
  return eventName && bareLabel(t) ? `${eventName} ${t}` : t
}
const bareLabel = (t: string) => !/[A-Za-z]{3,}/.test(t)
/** A market of a multi-outcome event as people read it: Jupiter and Hyperliquid name each market by its outcome alone
 *  (“San Antonio Spurs”, “No change”), so the event's name leads unless the title already carries it. */
export function outcomeTitle(title: string | null | undefined, eventName: string | null | undefined, venue: string | null | undefined): string | null {
  const t = marketTitle(title, eventName)
  const ev = marketTitle(eventName)
  if (!t || !ev || !(venue === 'jupiter' || venue === 'hyperliquid') || t.toLowerCase().includes(ev.toLowerCase()) || bareLabel(title ?? '')) return t
  return `${ev}: ${t}`
}
/** Event names for instruments whose market title doesn't stand alone: a bare outcome label (“40,000”), or one outcome
 *  of a multi-outcome Jupiter or Hyperliquid event (“No change”). Read once per event, cached. Use with `heldTitle`. */
export function useBareEventNames(rows: { title: string | null; event: string | null; venue?: string | null }[]) {
  const named = (r: { title: string | null; venue?: string | null }) => bareLabel(r.title!) || r.venue === 'jupiter' || r.venue === 'hyperliquid'
  const ids = [...new Set(rows.filter((r) => r.title && r.event && named(r)).map((r) => r.event!))].sort()
  const bare = new Set(rows.filter((r) => r.title && r.event && bareLabel(r.title)).map((r) => r.event!))
  const key = ids.join(',')
  const [st, setSt] = useState<{ key: string; m: Map<string, string> }>({ key: '', m: new Map() })
  useEffect(() => {
    if (!ids.length) return
    let on = true
    readEventNames(ids).then((names) => on && setSt({ key, m: new Map(ids.flatMap((id) => {
      const e = names.get(id)
      return e?.name && (bare.has(id) || e.marketCount > 1) ? [[id, e.name] as const] : []
    })) }), () => on && setSt({ key, m: new Map() }))
    return () => { on = false }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return st.key === key ? st.m : EMPTY_NAMES
}
/** A held market's title with its event when the title alone is ambiguous (names from `useBareEventNames`). */
export function heldTitle(title: string | null | undefined, eventName: string | null | undefined): string | null {
  const t = marketTitle(title, eventName)
  const ev = marketTitle(eventName)
  if (!t || !ev || bareLabel(title ?? '') || t.toLowerCase().includes(ev.toLowerCase())) return t
  return `${ev}: ${t}`
}
const EMPTY_NAMES = new Map<string, string>()

/** Event titles from the exposure's instruments (the backend's catalog metadata). */
export function useEventNames(e: Exposure | null) {
  return useMemo(() => new Map((e?.instruments ?? []).flatMap((i) => (i.event && i.title ? [[i.event, i.title] as const] : []))), [e])
}
export const BUCKET_LABEL: Record<string, string> = { overdue: 'Past scheduled date', within7Days: 'Within 7 days', within30Days: 'Within 30 days', within90Days: 'Within 90 days', later: 'Later', unknown: 'No date' }
