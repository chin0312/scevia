/* Shared presentation for backend (authoritative) portfolio results: formatting of decimal strings in their own asset,
   qualifiers (estimate, stale, unavailable with reason), per-request failure notes and the reporting-currency view.
   Nothing here calculates a financial result; amounts are the backend's, and a missing one is unavailable. */
import { count } from '../../lib/text'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { readDecimal } from '../../data/workspace'
import { FAILURE_TEXT, reportingValuation, type LivePortfolio, type LiveScope, type Outcome, type TrackingState } from '../../data/liveWorkspace'
import type { Exposure, Quality, Valuation } from '../../data/live/contracts'
import { fmtContractPrice, fmtNative, fmtReporting, pricePlaces } from '../../lib/format'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { useReporting } from '../../lib/reporting'
import { Callout, Chip, Seg } from '../../components/ui'

export const num = (d: string | null | undefined) => (d == null ? null : readDecimal(d))
/** A backend amount in its own asset ("99.22 USDC"); missing is unavailable, never zero. */
export const native = (d: string | null | undefined, asset: string, places = 2) => { const n = num(d); return n == null ? 'Unavailable' : fmtNative(n, asset, places) }
/** A contract price at its recorded precision. Use one `places` for values shown together (bid, ask, spread). */
export const contract = (d: string | null | undefined, places: number, asset: string) => { const n = num(d); return n == null ? 'Unavailable' : fmtContractPrice(n, places, asset) }
export { pricePlaces }

const VENUE: Record<string, string> = { polymarket: 'Polymarket', kalshi: 'Kalshi', manifold: 'Manifold', hyperliquid: 'Hyperliquid', jupiter: 'Jupiter', dflow: 'DFlow' }
export const venueName = (v: string) => VENUE[v] ?? v
/** A backend timestamp or date as a UTC calendar date ("Dec 6, 2026"). */
export const day = (t: string | null, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }) => (t && Number.isFinite(Date.parse(t)) ? new Date(t).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' }) : 'Unavailable')
/** A backend timestamp with its UTC time ("Dec 6, 2026, 10:46 UTC"). */
export const instant = (t: string | null) => (t && Number.isFinite(Date.parse(t)) ? `${day(t)}, ${new Date(t).toISOString().slice(11, 16)} UTC` : 'Unavailable')
/** Chart axis values for an amount in its own asset (the chart names the asset). */
export const axis = (x: number) => x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Plain-language reasons for backend availability codes; unknown codes are shown as written, never hidden. */
const REASON: Record<string, string> = {
  return_index_unavailable: 'The period’s external flows and valuations aren’t complete enough to chain returns.',
  insufficient_history: 'Not enough valuation history in the period.',
  insufficient_period: 'The period is too short to annualize.',
  fee_evidence_unavailable: 'Fee evidence isn’t complete.',
  verified_payout_unavailable: 'No verified payout rule covers these markets.',
  opening_inventory_unknown: 'The asset has no recorded opening balance, so there’s no eligible period.',
  period_too_short: 'The eligible period has no elapsed time yet.',
}
export const reasonText = (code: string | null) => (code ? REASON[code] ?? code.replaceAll('_', ' ') : 'Unavailable.')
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
  return <p className="unavailable" role="status">{what} unavailable. {r.kind === 'not_eligible' ? reasonText(r.code) : FAILURE_TEXT[r.kind]} <span className="mono">{r.kind === 'not_eligible' ? '' : r.code}</span></p>
}

export function useLive(): LivePortfolio {
  const { snapshot } = useActiveWorkspace()
  return snapshot.live!
}
/** The asset a page shows. Assets are never summed together; with more than one, the page offers a choice. It opens on
 *  the asset with the most open holdings (the first listed on a tie), so the first view has the most to analyse. */
export function useAsset(live: LivePortfolio) {
  const assets = live.scopes.map((s) => s.asset)
  const held = (s: LiveScope) => (s.exposure.ok ? s.exposure.value.instruments.length : 0)
  const busiest = live.scopes.reduce<LiveScope | undefined>((best, s) => (!best || held(s) > held(best) ? s : best), undefined)
  const [asset, setAsset] = useState(busiest?.asset ?? assets[0] ?? '')
  const scope: LiveScope | undefined = live.scopes.find((s) => s.asset === asset) ?? live.scopes[0]
  const control = assets.length > 1 ? <Seg label="Asset" options={assets} value={scope?.asset ?? ''} onChange={setAsset} /> : null
  return { scope, control }
}

/** The backend valuation in the reporting currency (backend FX). Requested on a currency change without reloading the
 *  workspace; a revision that moved in between is reported instead of combined. */
export function useReportingValuation(live: LivePortfolio) {
  const { currency } = useReporting()
  const [state, setState] = useState<{ key: string; v: Valuation | null; failed: boolean }>({ key: '', v: null, failed: false })
  const key = live.portfolioId + live.valuation.revision + currency
  useEffect(() => {
    let on = true
    reportingValuation(live, currency).then((v) => { if (on) setState({ key, v, failed: false }) }, () => { if (on) setState({ key, v: null, failed: true }) })
    return () => { on = false }
  }, [live, currency, key])
  const v = state.key === key ? state.v : null
  const moved = !!v && (v.financialRevision !== live.valuation.financialRevision || v.marketRevision !== live.valuation.marketRevision)
  return { currency, valuation: v, loading: state.key !== key, failed: state.key === key && state.failed, moved }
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

/** Event titles from the exposure's instruments (the backend's catalog metadata). */
export function useEventNames(e: Exposure | null) {
  return useMemo(() => new Map((e?.instruments ?? []).flatMap((i) => (i.event && i.title ? [[i.event, i.title] as const] : []))), [e])
}
export const BUCKET_LABEL: Record<string, string> = { overdue: 'Past scheduled date', within7Days: 'Within 7 days', within30Days: 'Within 30 days', within90Days: 'Within 90 days', later: 'Later', unknown: 'No date' }
