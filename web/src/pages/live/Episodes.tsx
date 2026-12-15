import { readStored, scopedKey, writeStored } from '../../lib/storage'
/* Position episodes for backend portfolios: trading statistics (Analytics), the daily realized P&L calendar
   (Analytics), closed positions (Overview) and the episode detail drawer. Every figure is the backend's
   (/analytics/position-episodes, /analytics/realized-calendar, /accounting/position-detail); nothing is recomputed from
   a loaded page. Three populations stay apart: executions, closed position episodes and verified settlements. */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Drawer, InfoTip } from '../../components/overlays'
import { Button, Callout, Card, CardHeader, Chip, PlatformBadge, Seg, cx } from '../../components/ui'
import { useReporting } from '../../lib/reporting'
import { count } from '../../lib/text'
import { readReportingPerformance, readResolved, type ResolvedSummary } from '../../data/live/research'
import { exportEpisodes, readPositionEpisodes, readRealizedCalendar, readRealizedDay, readRealizedPeriods, type AmountEvidence, type CalendarDate, type CalendarNet, type CalendarUnit, type DayPosting, type DayStatistics, type Episode, type EpisodeEvent, type EpisodeStatistics, type EpisodeQuery, type ExecutionActivity, readStoredReferenceHistory } from '../../data/live/episodes'
import { BackendError } from '../../data/liveWorkspace'
import { day, instant, native, num, reporting, useRead, venueName } from './common'
import { monthsOf, reportPoints } from './Report'
import { OfficialActions, PositionLedger, useMarketContext } from './PositionDetail'
import { readLivePositionTransactions } from '../../data/live/positionDetail'
import { PositionDeepDive, type DeepDiveModel, type Fact } from '../../components/PositionDeepDive'

export const duration = (ms: string | null | undefined) => {
  const n = num(ms)
  if (n == null) return 'Unavailable'
  const h = n / 3_600_000
  return h < 1 ? `${Math.max(1, Math.round(n / 60_000))} min` : h < 48 ? `${h.toFixed(h < 10 ? 1 : 0)} h` : `${(h / 24).toFixed(h < 240 ? 1 : 0)} days`
}
const pct = (d: string | null | undefined, places = 1) => { const n = num(d); return n == null ? 'Unavailable' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n * 100).toFixed(places)}%` }
const ratio = (d: string | null | undefined) => { const n = num(d); return n == null ? null : `${Math.round(n * 100)}%` }
const tone = (d: string | null | undefined) => { const n = num(d); return n == null || n === 0 ? undefined : n > 0 ? 'gain' as const : 'loss' as const }
/** Signed money in one denomination: a settlement asset, or the reporting currency. */
type Money = (d: string | null | undefined) => string
/** A calendar cell's value on a narrow card: sign and magnitude only (the unit is in the card's subtitle). */
const shortSigned = (d: string | null | undefined) => { const n = num(d); if (n == null) return ''; const a = Math.abs(n)
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${a >= 1000 ? `${(a / 1000).toFixed(1)}k` : a >= 100 ? a.toFixed(0) : a.toFixed(2)}` }
const signedMoney = (fmt: Money): Money => (d) => { const n = num(d); return n == null ? 'Unavailable' : `${n > 0 ? '+' : ''}${fmt(d)}` }
const moneyIn = (unit: { asset: string } | { currency: string }): Money => (d) => ('asset' in unit ? native(d, unit.asset) : num(d) == null ? 'Unavailable' : reporting(num(d)!, unit.currency))

export const EVIDENCE_LABEL: Record<AmountEvidence, string> = { provider_reported: 'Reported by the platform', execution_derived: 'Execution quantity × price',
  user_declared: 'Declared by you', hypothetical: 'Simulated execution', unavailable: 'Amount unavailable' }
const EXCLUSION: Record<string, string> = { unresolved_evidence: 'conflicting evidence', opening_boundary_unverified: 'no established opening inventory', complete_set_conversion: 'complete-set conversion',
  acquisition_cost_unavailable: 'unknown acquisition cost', fee_unavailable: 'unknown fees', result_unavailable: 'no recorded result', reporting_reference_missing: 'no reporting-currency reference at close' }
const CLOSING: Record<string, string> = { exit: 'Sold', settlement: 'Held to settlement', complete_set_conversion: 'Merged' }
const PAYOUT: Record<string, string> = { pending_payout: 'Payout pending', paid: 'Paid out', no_payout: 'No payout due', not_held_to_settlement: '' }
const EVENT_LABEL: Record<string, string> = { buy: 'Buy', sell: 'Sell', opening_position: 'Declared opening', settlement: 'Settlement', redemption: 'Payout', split: 'Split', merge: 'Merge', paper_resolution_review: 'Settlement correction' }
export const episodeTitle = (e: Pick<Episode, 'title' | 'outcome'>) => `${e.title ?? 'Unnamed market'}${e.outcome ? ` (${e.outcome.toUpperCase()})` : ''}`
const exclusionText = (rows: { reason: string; count: number }[]) => rows.map((r) => `${r.count} with ${EXCLUSION[r.reason] ?? r.reason.replaceAll('_', ' ')}`).join(', ')

interface Scope { translation?: 'cutoff'; fxAsOf?: string; rateEvidenceMode?: 'retrospective'; portfolioId: string; from: string; asOf: string; asset: string | null; currency: string; venue?: string | null; accounts?: string; revision?: string }
const query = (sc: Scope, extra: Partial<EpisodeQuery> = {}): EpisodeQuery => ({ from: sc.from, asOf: sc.asOf, asset: sc.asset, currency: sc.asset ? null : sc.currency, venue: sc.venue ?? null, accounts: sc.accounts, translation: sc.translation, fxAsOf: sc.fxAsOf, rateEvidenceMode: sc.rateEvidenceMode, ...extra })

function ReadState({ loading, error, retry, what, h = 120 }: { loading: boolean; error: string | null; retry: () => void; what: string; h?: number }) {
  if (loading) return <div className="card-b"><div className="skeleton" style={{ height: h }} aria-busy="true" aria-label={`Loading ${what}`} /></div>
  return <div className="card-b"><Callout tone="warn" icon="alert">{what} couldn’t be loaded. {error} <button type="button" className="link" onClick={retry}>Try again</button></Callout></div>
}

/* ---------------- Trading statistics ---------------- */

/** Execution activity, closed-position statistics and verified settlement outcomes for the period, kept as three
 *  populations. Whole portfolio: one reporting-currency column when every result translates, otherwise one column per
 *  settlement asset (never summed across assets). */
export function useTradingSummary(sc: Scope | null, chart = false) {
  const options: Partial<EpisodeQuery> = { view: 'summary', valuationEvidenceMode: 'retrospective', ...(chart ? { netSeries: 'daily' } : {}) }
  return useRead(sc ? JSON.stringify(['episodes-stats', sc, options]) : null, () => readPositionEpisodes(sc!.portfolioId, query(sc!, options)))
}

export function TradingStatisticsCard({ sc, summary: r }: { sc: Scope; summary: ReturnType<typeof useTradingSummary> }) {
  const preference = scopedKey('scevia-trading-statistics', sc.portfolioId)
  const [expanded, setExpanded] = useState(() => location.hash === '#trading-detail' || readStored(preference, false, (value) => typeof value === 'boolean' ? value : null))
  useEffect(() => {
    setExpanded(location.hash === '#trading-detail' || readStored(preference, false, (value) => typeof value === 'boolean' ? value : null))
  }, [preference])
  const [closedOpen, setClosedOpen] = useState(() => location.hash === '#closed-positions')
  const resolved = useRead(expanded ? JSON.stringify(['resolved-stats', sc]) : null, () => readResolved(sc.portfolioId, { asset: sc.asset, ...(sc.accounts ? { accounts: sc.accounts } : {}), ...(sc.venue ? { venue: sc.venue } : {}), asOf: sc.asOf, from: sc.from }))
  return (
    <div id="patterns" className="anchor section-stack">
      <span id="trading-stats" className="anchor" />
      <details id="trading-detail" className="card anchor perf-sec perf-stats" aria-label="Trading statistics" open={expanded}
        onFocus={(event) => { if (event.target === event.currentTarget) setExpanded(true) }}
        onToggle={(event) => { const open = event.currentTarget.open; setExpanded(open); writeStored(preference, open) }}>
        <summary className="perf-h">Trading statistics</summary>
        {expanded && (r.value ? <StatisticsBody r={r.value} resolved={resolved.value} sc={sc} />
          : <ReadState loading={r.loading} error={r.error} retry={r.retry} what="Trading statistics" />)}
        {expanded && resolved.error && <ReadState loading={false} error={resolved.error} retry={resolved.retry} what="Settlement results" />}
      </details>
      <details id="closed-positions" className="card anchor perf-sec perf-stats" open={closedOpen}
        onFocus={(event) => { if (event.target === event.currentTarget) setClosedOpen(true) }}
        onToggle={(event) => setClosedOpen(event.currentTarget.open)}>
        <summary className="perf-h">Closed positions</summary>
        {closedOpen && <ClosedPositions sc={sc} title={false} />}
      </details>
    </div>
  )
}

function StatisticsBody({ r, resolved, sc }: { r: Awaited<ReturnType<typeof readPositionEpisodes>>; resolved: ResolvedSummary | null; sc: Scope }) {
  const executions = r.activity.executions.reduce((a, x) => a + x.executions, 0)
  const closed = r.statistics.reduce((a, x) => a + x.closed, 0)
  if (executions === 0 && closed === 0 && r.openEpisodes === 0) return <div className="card-b"><div className="empty"><p>No executions or closed positions in this period.</p></div></div>
  // Columns: the reporting currency when every eligible result translates; otherwise each settlement asset.
  const columns: { label: string; s: EpisodeStatistics | null; money: Money; activity: ExecutionActivity[]; days: DayStatistics | null; activeDays: number | null }[] = r.reporting?.statistics && !sc.asset && r.activity.executions.length + r.statistics.length > 0
    ? [{ label: r.reporting.currency, s: r.reporting.statistics, money: moneyIn({ currency: r.reporting.currency }), activity: r.activity.executions, days: r.days?.reporting ?? null,
      // Active days across assets are a union of dates (the backend's), never the largest per-asset count.
      activeDays: r.activity.activeTradingDays }]
    : [...new Set([...r.statistics.map((x) => x.asset), ...r.activity.executions.map((x) => x.asset)])].sort().map((asset) => {
      const activity = r.activity.executions.filter((x) => x.asset === asset), days = r.days?.byAsset.find((x) => x.asset === asset) ?? null
      return { label: asset, s: r.statistics.find((x) => x.asset === asset) ?? null, money: moneyIn({ asset }), activity, days, activeDays: days?.activeTradingDays ?? activity[0]?.activeDays ?? null }
    })
  const reportingColumn = !!(r.reporting?.statistics && !sc.asset)
  const directional = (c: typeof columns[number]) => reportingColumn && sc.translation ? r.direction ?? c.s : c.s
  const volume = (c: typeof columns[number]) => {
    const executed = c.activity.filter((x) => x.executions > 0)
    if (!executed.length) return '—'
    const result = r.activity.reportingVolume
    if (reportingColumn && result?.complete && result.total != null) return c.money(result.total)
    if (sc.translation) return result?.total != null ? c.money(result.total) + ' (known trades)' : '—'
    return executed.map(({ asset, volume }) => <div key={asset}>{volume.total == null ? `No amounts in ${asset}`
      : <>{native(volume.total, asset)}{volume.completeness !== 'complete' && <small className="t3"> (recorded amounts)</small>}</>}</div>)
  }
  const narrowed = columns.some((c) => c.s && c.s.aligned.excluded > 0)
  const excluded = r.statistics.flatMap((x) => x.excluded)
  const row = (label: ReactNode, cell: (c: typeof columns[number]) => ReactNode, info?: string) =>
    <tr><th scope="row">{label}{info && <> <InfoTip label={typeof label === 'string' ? `About ${label}` : undefined} text={info} /></>}</th>{columns.map((c) => <td key={c.label} className="r tnum">{cell(c)}</td>)}</tr>
  const head = (t: string) => <tr className="dt-group"><th scope="rowgroup" colSpan={columns.length + 1}>{t}</th></tr>
  const st = (c: typeof columns[number], f: (s: EpisodeStatistics) => ReactNode) => (c.s && c.s.eligible ? f(c.s) : '—')
  const table = (label: string, rows: ReactNode) => <div className="dt-wrap"><table className="dt compact stats-table" aria-label={label}>
    <thead><tr><th scope="col">Statistic</th>{columns.map((c) => <th key={c.label} scope="col" className="r">{reportingColumn ? 'Result' : c.label}</th>)}</tr></thead>
    <tbody>{rows}</tbody>
  </table></div>
  return <>
    <div className="card-b grid g-2 top">
      {table('Position performance', <>
        {head('Profitability')}
        {row('Net realized P&L', (c) => st(c, (s) => signedMoney(c.money)(s.netRealized)))}
        {row('Gross realized P&L', (c) => st(c, (s) => s.aligned.episodes ? signedMoney(c.money)(s.aligned.grossRealized) : '—'), 'Gross, fees and net are compared over positions with recorded fees.')}
        {row('Fees', (c) => st(c, (s) => s.aligned.episodes ? c.money(s.aligned.fees) : '—'))}
        {narrowed && row('Net after recorded fees', (c) => st(c, (s) => s.aligned.episodes ? signedMoney(c.money)(s.aligned.netRealized) : '—'))}
        {row('Profit factor', (c) => st(c, (s) => s.profitFactor != null ? num(s.profitFactor)!.toFixed(2) : s.profitFactorReason === 'no_losing_episodes' ? 'No losing positions' : '—'))}
        {columns.some((c) => c.s?.averageWinLossRatio != null) && row('Average win/loss ratio',
          (c) => c.s?.averageWinLossRatio == null ? '—' : num(c.s.averageWinLossRatio)!.toFixed(2),
          'Average winning position divided by the absolute average losing position, after fees.')}
        {row('Expectancy', (c) => st(c, (s) => signedMoney(c.money)(s.expectancy)), 'Average net result per closed position with a recorded result.')}
        {row('Average gain', (c) => st(c, (s) => s.averageGain == null ? '—' : signedMoney(c.money)(s.averageGain)))}
        {row('Average loss', (c) => st(c, (s) => s.averageLoss == null ? '—' : signedMoney(c.money)(s.averageLoss)))}
        {row('Largest gain', (c) => st(c, (s) => s.largestGain == null ? '—' : signedMoney(c.money)(s.largestGain)))}
        {row('Largest loss', (c) => st(c, (s) => s.largestLoss == null ? '—' : signedMoney(c.money)(s.largestLoss)))}
        {row('Return on cost', (c) => st(c, (s) => pct(s.returnOnCost.value)), 'Net results as a share of what you paid, including fees.')}
        {head('Closed positions')}
        {row('Closed positions', (c) => c.s?.closed ?? '—')}
        {row('Closed positions with results', (c) => directional(c)?.eligible ?? '—', excluded.length ? `Some results are missing: ${exclusionText(excluded)}` : undefined)}
        {row('Profitable positions', (c) => directional(c)?.profitable ?? '—')}
        {row('Losing positions', (c) => directional(c)?.losing ?? '—')}
        {row('Break-even positions', (c) => directional(c)?.breakeven ?? '—')}
        {row('Position win rate', (c) => ratio(directional(c)?.winRate) ?? '—')}
        {columns.some((c) => directional(c)?.streaks.longestWin != null) && <>
          {row('Longest winning streak', (c) => directional(c)?.streaks.longestWin == null ? '—' : count(directional(c)!.streaks.longestWin!, 'position'), 'Consecutive profitable closures. Break-even, unknown results and mixed simultaneous outcomes break a streak.')}
          {row('Longest losing streak', (c) => directional(c)?.streaks.longestLoss == null ? '—' : count(directional(c)!.streaks.longestLoss!, 'position'))}
          {columns.some((c) => directional(c)?.streaks.current) && row('Current streak', (c) => {
            const current = directional(c)?.streaks.current
            return current ? count(current.count, current.outcome) : '—'
          })}
        </>}
        {resolved && <><tr><th scope="row">Verified settlements</th><td className="r tnum" colSpan={columns.length}>{resolved.eligibleCount}</td></tr>
        {resolved.winRate != null && <tr><th scope="row">Settlement win rate <InfoTip text={`${resolved.wins} wins from ${count(resolved.eligibleCount, 'verified settlement')}.`} /></th>
          <td className="r tnum" colSpan={columns.length}>{Math.round(resolved.winRate * 100)}%</td></tr>}</>}
        {head('Holding periods')}
        {row('Median holding period', (c) => c.s?.holding.measured ? duration(c.s.holding.medianMs) : '—',
          columns.some((c) => c.s?.holding.unmeasured) ? 'Only positions with a verified opening date are included' : 'From opening to close')}
        {row('Average holding period', (c) => c.s?.holding.measured ? duration(c.s.holding.meanMs) : '—')}
      </>)}
      {table('Trading activity and daily results', <>
        {head('Trading activity')}
        {row('Executions', (c) => c.activity.length ? c.activity.reduce((sum, x) => sum + x.executions, 0) : '—')}
        {row('Buys', (c) => c.activity.length ? c.activity.reduce((sum, x) => sum + x.buys, 0) : '—')}
        {row('Sells', (c) => c.activity.length ? c.activity.reduce((sum, x) => sum + x.sells, 0) : '—')}
        {(['buy', 'sell'] as const).map((side) => r.activity.executions.some((entry) => entry[side === 'buy' ? 'buys' : 'sells'] > 0) &&
          <Fragment key={side}>{row(side === 'buy' ? 'Buy volume' : 'Sell volume', (column) => { const translated = r.activity.reportingVolume?.sides?.[side]; return sc.translation ? translated?.amount == null ? '—' : column.money(translated.amount) + (translated.complete ? '' : ' (known trades)') : reportingColumn && translated?.complete && translated.amount != null ? column.money(translated.amount) : column.activity.filter((entry) => entry.executions > 0).map((entry) => {
            const value = entry.volume[side]
            const missing = entry.volume.sides?.[side]?.unavailableExecutions ?? 0
            return <div key={entry.asset}>{value == null ? `No amounts in ${entry.asset}` : native(value, entry.asset)}{value != null && missing > 0 && <small className="t3"> ({count(missing, 'trade')} without an amount)</small>}</div>
          }) }, 'Shown in the reporting currency when all amounts can be converted.')}</Fragment>)}
        {r.activity.distinctMarkets > 0 && row('Markets traded', () => r.activity.distinctMarkets, 'Across the selected portfolio or platform')}
        {r.activity.distinctEvents > 0 && row('Events traded', () => r.activity.distinctEvents, 'Each platform’s events are counted separately')}
        {row('Trading volume', volume, 'Uses the reporting currency when all trade amounts can be converted.')}
        {!sc.translation && row('Trading fees', (c) => c.activity.length ? c.activity.map(({ fees, asset }) => <div key={asset}>
          {fees.knownExecutionFees === null ? `No fees recorded in ${asset}` : native(fees.knownExecutionFees, asset)}
          {fees.executionsWithUnknownFee > 0 && <small className="t3"> ({count(fees.executionsWithUnknownFee, 'trade')} with no fee recorded)</small>}
          {fees.executionsWithCrossAssetFee > 0 && <small className="t3"> (excludes {count(fees.executionsWithCrossAssetFee, 'fee')} paid in another currency)</small>}
        </div>) : '—')}
        {head('Trading days')}
        {row('Active trading days', (c) => c.activeDays == null ? '—' : c.days ? `${c.activeDays} of ${c.days.calendarDays}` : String(c.activeDays), 'Days with at least one recorded buy or sell, in UTC')}
        {row('Trading frequency', (c) => c.days?.tradingFrequency != null ? ratio(c.days.tradingFrequency) : '—', 'Share of days when you traded')}
        {row('Profitable days', (c) => c.days?.realizedDays ? c.days.profitableDays : '—')}
        {row('Losing days', (c) => c.days?.realizedDays ? c.days.losingDays : '—')}
        {row('Break-even days', (c) => c.days?.realizedDays ? c.days.breakevenDays : '—')}
        {columns.some((c) => c.days?.incompleteDays) && row('Days with missing amounts', (c) => c.days?.incompleteDays ?? '—', 'These days are excluded from the results below')}
        {row('Day win rate', (c) => c.days?.dayWinRate != null ? <>{ratio(c.days.dayWinRate)}{c.days.realizedDays < 5 && <> <Chip>Fewer than 5 days</Chip></>}</> : '—', 'Share of realized days that were profitable. Break-even days count toward the total.')}
        {row('Average on profitable days', (c) => c.days?.averageProfitableDay == null ? '—' : signedMoney(c.money)(c.days.averageProfitableDay))}
        {row('Average on losing days', (c) => c.days?.averageLosingDay == null ? '—' : signedMoney(c.money)(c.days.averageLosingDay))}
        {row('Best day', (c) => c.days?.bestDay ? <>{signedMoney(c.money)(c.days.bestDay.value)} <small className="t3">on {day(c.days.bestDay.day, { month: 'short', day: 'numeric' })}</small></> : '—')}
        {row('Worst day', (c) => c.days?.worstDay ? <>{signedMoney(c.money)(c.days.worstDay.value)} <small className="t3">on {day(c.days.worstDay.day, { month: 'short', day: 'numeric' })}</small></> : '—')}
      </>)}
    </div>
    <div className="foot"><span className="t3">{r.historyCoverage.notDeclared ? `${count(r.historyCoverage.notDeclared, 'closed position')} from accounts with gaps in their earlier trade history.` : 'Closed-position results include positions with enough trade and fee history.'}{r.openEpisodes ? ` ${count(r.openEpisodes, 'position')} still open.` : ''}</span>
      </div>
  </>
}

/* ---------------- Closed positions ---------------- */

const STATUS = ['Closed', 'Payout pending', 'Open'] as const
const RESULT = ['All results', 'Profitable', 'Losing', 'Break-even', 'Excluded'] as const
const SORTS = { 'Closed, newest': ['closedAt', 'desc'], 'Net result, highest': ['netRealized', 'desc'], 'Net result, lowest': ['netRealized', 'asc'], 'Return on cost': ['returnOnCost', 'desc'], 'Holding period': ['duration', 'desc'], 'Opened, newest': ['openedAt', 'desc'] } as const
type SortLabel = keyof typeof SORTS
const PAGE = 25

/** Closed position episodes (and open ones, on request), searchable, filterable and server-paginated. Rows open the
 *  episode detail. A portfolio with no open positions stays fully researchable here. */
export function ClosedPositions({ sc, title = true }: { sc: Scope; title?: boolean }) {
  const [status, setStatus] = useState<(typeof STATUS)[number]>('Closed')
  const [result, setResult] = useState<(typeof RESULT)[number]>('All results')
  const [sort, setSort] = useState<SortLabel>('Closed, newest')
  const [text, setText] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const scope = JSON.stringify([sc.portfolioId, sc.from, sc.asOf, sc.asset, sc.currency, sc.venue])
  const [selected, setSelected] = useState<{ scope: string; episode: Episode } | null>(null)
  const open = selected?.scope === scope ? selected.episode : null
  useEffect(() => { const t = setTimeout(() => setSearch(text.trim()), 300); return () => clearTimeout(t) }, [text])
  useEffect(() => setPage(0), [status, result, sort, search, sc.portfolioId, sc.from, sc.asOf, sc.asset, sc.venue])
  const [by, dir] = SORTS[status === 'Open' && sort === 'Closed, newest' ? 'Opened, newest' : sort]
  const q = query(sc, { status: status === 'Open' ? 'open' : 'closed', settlement: status === 'Payout pending' ? 'pending_payout' : null,
    result: status === 'Open' || result === 'All results' ? null : result === 'Break-even' ? 'breakeven' : (result.toLowerCase() as 'profitable' | 'losing' | 'excluded'),
    search: search || null, sort: by, direction: dir, offset: page * PAGE, limit: PAGE, view: 'items' })
  const r = useRead(JSON.stringify(['episodes', sc.portfolioId, q]), () => readPositionEpisodes(sc.portfolioId, q))
  const total = r.value?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / PAGE))
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  // The whole filtered scope (not the page), bounded by the backend; Sample files are labelled inside.
  const download = () => {
    setExporting(true); setExportError(null)
    exportEpisodes(sc.portfolioId, q).then((x) => {
      const url = URL.createObjectURL(new Blob([x.csv], { type: 'text/csv;charset=utf-8' }))
      const a = document.createElement('a')
      a.href = url; a.download = x.filename; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 0)
    }, (e: unknown) => setExportError(e instanceof BackendError && e.code === 'episode_export_limit' ? 'More than 5,000 positions match. Narrow the period or filters to export.'
      : e instanceof BackendError && e.kind === 'rate_limited' ? 'Too many exports in a short time. Try again in a minute.' : 'The export couldn’t be prepared. Try again.'))
      .finally(() => setExporting(false))
  }
  const money = (e: Episode) => sc.translation ? moneyIn({ currency: sc.currency }) : (d: string | null | undefined) => native(d, e.asset)
  const net = (e: Episode) => sc.translation ? e.reporting?.netRealized ?? null : e.netRealized
  return <>
    {title && <div className="card-b"><p className="t3">Positions you have fully exited or held to settlement since {day(sc.from)}. Each entry-to-exit cycle is one row. Filters apply to this list and its export.</p></div>}
    <div className="card-b res-tools">
      <Seg label="Position status" options={STATUS} value={status} onChange={setStatus} />
      {status !== 'Open' && <label className="tool">Result<select className="select" aria-label="Result" value={result} onChange={(e) => setResult(e.target.value as typeof result)}>{RESULT.map((x) => <option key={x}>{x}</option>)}</select></label>}
      <label className="tool">Sort<select className="select" aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as SortLabel)}>{(Object.keys(SORTS) as SortLabel[]).filter((k) => status !== 'Open' || !k.startsWith('Closed')).map((x) => <option key={x}>{x}</option>)}</select></label>
      <input className="text-input search-input" type="search" placeholder="Search markets" aria-label="Search markets" value={text} onChange={(e) => setText(e.target.value)} />
      <Button size="sm" variant="ghost" icon="download" disabled={exporting || !total} onClick={download} aria-label={`Export ${count(total, 'position')} as CSV`}>{exporting ? 'Preparing…' : 'Export CSV'}</Button>
    </div>
    {exportError && <div className="card-b"><Callout tone="warn" icon="alert">{exportError}</Callout></div>}
    {!r.value ? <ReadState loading={r.loading} error={r.error} retry={r.retry} what="Positions" h={160} />
      : r.value.items.length === 0 ? <div className="card-b"><div className="empty"><p>{search ? `No position matches “${search}”.` : status === 'Open' ? 'No open positions.' : status === 'Payout pending' ? 'No settled position is waiting for a payout.' : 'No position closed in this period.'}</p></div></div>
      : <>
        <div className="dt-wrap"><table className="dt rec-table" aria-label={status === 'Open' ? 'Open position episodes' : 'Closed positions'}>
          <thead><tr><th scope="col">Market</th><th scope="col">{status === 'Open' ? 'Opened' : 'Held'}</th><th scope="col" className="r">Cost (with fees)</th><th scope="col" className="r">{status === 'Open' ? 'Realized so far' : 'Net result'}</th><th scope="col" className="r">Return on cost</th><th scope="col">Status</th></tr></thead>
          <tbody>{r.value.items.map((e) => <tr key={e.id}>
            <td className="mkt"><div className="mk"><PlatformBadge p={e.venue} /><div><button type="button" className="link" onClick={() => setSelected({ scope, episode: e })}>{e.title ?? 'Unnamed market'}</button>
              <small className="t3" style={{ display: 'block' }}>{e.outcome ? `${e.outcome.toUpperCase()} on ` : ''}{venueName(e.venue)} ({e.asset})</small></div></div></td>
            <td className="tnum">{e.status === 'open' ? day(e.openedAt) : `${day(e.openedAt, { month: 'short', day: 'numeric' })} – ${day(e.closedAt)}`}<small className="t3" style={{ display: 'block' }}>{e.status === 'open' ? `${e.quantity} contracts` : e.openingBoundary === 'first_observed' ? 'first observed entry' : e.opening === 'declared_opening' ? 'declared opening' : duration(e.durationMs)}</small></td>
            <td className="r tnum">{money(e)(sc.translation ? e.reporting?.feeInclusiveAcquisitionCost : e.feeInclusiveAcquisitionCost)}</td>
            <td className={cx('r tnum', tone(net(e)))}>{net(e) == null ? <span className="t3">{EXCLUSION[e.eligibility] ?? 'Unavailable'}</span> : signedMoney(money(e))(net(e))}</td>
            <td className="r tnum">{e.status === 'open' ? '—' : pct(e.returnOnCost)}</td>
            <td>{e.status === 'open' ? 'Open' : CLOSING[e.closing ?? 'exit']}{PAYOUT[e.settlement.status] && <small className="t3" style={{ display: 'block' }}>{PAYOUT[e.settlement.status]}</small>}</td>
          </tr>)}</tbody>
        </table></div>
        <div className="foot"><span>{count(total, status === 'Open' ? 'open position' : 'position')}, page {page + 1} of {pages}</span>
          <span className="row"><Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</Button><Button size="sm" variant="ghost" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)}>Next</Button></span></div>
      </>}
    {open && <EpisodeDrawer portfolioId={sc.portfolioId} episode={open} asOf={sc.asOf} onClose={() => setSelected(null)} />}
  </>
}

/* ---------------- Episode detail ---------------- */

/** One episode: summary, lifecycle, its transactions (paginated, scoped to the episode) and the market reference
 *  history with the recorded executions at their own times and prices. */
export function EpisodeDrawer({ portfolioId, episode: listed, asOf, onClose }: { portfolioId: string; episode: Episode; asOf: string; onClose: () => void }) {
  const { currency } = useReporting()
  // List rows carry no events; the detail read returns the same episode with its posted lifecycle.
  const full = useRead(`episode:${portfolioId}:${listed.id}:${asOf}:${currency}`, () => readLivePositionTransactions(portfolioId, listed.instrument, listed.account, fetch, asOf, { episode: listed.id, limit: 1, asset: listed.asset, venue: listed.venue, currency })
    .then((r) => r.episodes.find((x) => x.id === listed.id) ?? null))
  const e: Episode = full.value ? { ...listed, events: full.value.events, reporting: full.value.reporting } : { ...listed, reporting: null }
  // Official pages are read on demand when the detail opens (batched and cached), never per list row.
  const { market, event } = useMarketContext({ market: listed.market, event: listed.event })
  const simulated = listed.amountEvidence.includes('hypothetical')
  const lifecycle = full.loading ? <p className="t3 dd-note">Loading lifecycle…</p>
    : full.error ? <Callout tone="warn">Lifecycle could not be loaded. {full.error} <Button size="sm" onClick={full.retry}>Retry</Button></Callout>
    : <Lifecycle events={e.events} asset={e.reporting ? currency : e.asset} reporting={!!e.reporting} />
  const m = (d: string | null | undefined) => native(d, e.reporting ? currency : e.asset)
  const amount = (key: keyof Omit<NonNullable<Episode['reporting']>, 'netRealized'> | 'netRealized', fallback: string | null) => !full.value ? null : e.reporting ? e.reporting[key] ?? null : fallback
  const summary: Fact[] = [
    { label: 'Status', value: e.status === 'open' ? 'Open' : CLOSING[e.closing ?? 'exit'], foot: PAYOUT[e.settlement.status] || undefined },
    { label: e.openingBoundary === 'first_observed' ? 'First observed entry' : 'Opened', value: instant(e.openedAt), foot: e.opening === 'declared_opening' ? 'declared opening, acquisition time not recorded' : e.opening === 'complete_set_conversion' ? 'from a complete-set split' : undefined },
    { label: 'Closed', value: e.closedAt ? instant(e.closedAt) : 'Still open' },
    ...(e.durationMs !== null ? [{ label: 'Holding period', value: duration(e.durationMs) }] : []),
    { label: 'Net realized', value: signedMoney(m)(amount('netRealized', e.netRealized)), tone: tone(amount('netRealized', e.netRealized)), foot: e.openingBoundary === 'first_observed' ? 'Results from recorded trades only' : e.netRealized == null && e.status === 'closed' ? EXCLUSION[e.eligibility] : 'after fees' },
    { label: 'Return on cost', value: pct(e.returnOnCost), foot: 'net result ÷ cost with fees' },
  ]
  const performance: Fact[] = [
    { label: 'Acquisition cost, before fees', value: m(amount('grossAcquisitionCost', e.grossAcquisitionCost)) },
    { label: 'Acquisition cost, with fees', value: m(amount('feeInclusiveAcquisitionCost', e.feeInclusiveAcquisitionCost)) },
    { label: e.closing === 'settlement' ? 'Exit proceeds and payout' : 'Exit proceeds', value: m(amount('exitProceeds', e.exitProceeds)) },
    { label: 'Fees to open', value: m(amount('acquisitionFees', e.acquisitionFees)) },
    { label: 'Fees to close', value: m(amount('exitFees', e.exitFees)) },
    { label: 'Gross realized', value: signedMoney(m)(amount('grossRealized', e.grossRealized)), tone: tone(amount('grossRealized', e.grossRealized)) },
    { label: 'Net realized', value: signedMoney(m)(amount('netRealized', e.netRealized)), tone: tone(amount('netRealized', e.netRealized)) },
    { label: 'Entries and exits', value: `${count(e.entries, 'entry')}, ${count(e.exits, 'exit')}` },
    { label: 'Contracts', value: `${e.acquiredQuantity} acquired, ${e.releasedQuantity} released` },
  ]
  const model: DeepDiveModel = {
    header: <><PlatformBadge p={e.venue} />{e.outcome && <Chip>{e.outcome.toUpperCase()}</Chip>}<Chip>{e.asset}</Chip>{e.amountEvidence.includes('hypothetical') && <Chip tone="info">Simulated trades</Chip>}
      <span className="spacer" /><span className="t3">{e.status === 'open' ? `${e.quantity} contracts held` : `Closed ${day(e.closedAt)}`}</span></>,
    summary: { facts: summary, body: <><h5 className="caps">Lifecycle</h5>{lifecycle}</> },
    performance: { facts: performance, body: <p className="t3 dd-note">Results of this entry-to-exit cycle only, from the posted ledger. Earlier or later cycles in the same market are separate positions.{e.amountEvidence.length ? ` Amounts: ${e.amountEvidence.map((x) => EVIDENCE_LABEL[x].toLowerCase()).join(', ')}.` : ''}</p> },
    transactions: { body: <PositionLedger portfolioId={portfolioId} instrument={e.instrument} account={e.account} asset={e.asset} venue={e.venue} asOf={asOf} episode={e.id} /> },
    market: { body: <><h5 className="caps">Executions on the reference price</h5>{full.value ? <ExecutionChart portfolioId={portfolioId} episode={e} asOf={asOf} /> : lifecycle}</> },
    exposure: { facts: [{ label: 'Platform', value: venueName(e.venue) }, { label: 'Category', value: e.category ?? 'No category' }, { label: 'Settlement asset', value: e.asset }],
      body: <p className="t3 dd-note">{e.status === 'open' ? 'Current exposure, related events and cross-venue overlap are in Portfolio risk.' : 'This position no longer carries market exposure.'}</p> },
    settlement: e.settlement.status === 'not_held_to_settlement' ? (e.status === 'open' ? 'Not settled yet.' : 'Exited before settlement.') : { facts: [
      ...(e.settlement.resolvedAt ? [{ label: 'Resolved', value: instant(e.settlement.resolvedAt) }] : []),
      { label: 'Payout due', value: m(amount('payoutDue', e.settlement.entitled)) },
      { label: 'Paid', value: m(amount('payoutPaid', e.settlement.paid)), foot: e.settlement.paidAt ? day(e.settlement.paidAt) : undefined },
      { label: 'Pending', value: m(amount('payoutPending', e.settlement.pending)) },
    ], body: <p className="t3 dd-note">The result is recognized when the position settles; the payout itself moves cash and adds no result.</p> },
  }
  return (
    <Drawer title={episodeTitle(e)} sub={`${e.status === 'open' ? 'Open position' : 'Closed position'} on ${venueName(e.venue)}`} onClose={onClose} size="research"
      actions={<OfficialActions market={market} event={event && event !== 'error' ? event : null} />}>
      {simulated && <p className="t3 dd-note">Simulated trades on a real market. Market identity and prices come from {venueName(e.venue)}.</p>}
      <PositionDeepDive m={model} />
    </Drawer>
  )
}

export function Lifecycle({ events, asset, reporting }: { events: EpisodeEvent[]; asset: string; reporting?: boolean }) {
  if (!events.length) return <p className="t3 dd-note">No posted lifecycle events.</p>
  return <ol className="plain-list ep-life">{events.map((x, k) => {
    const q = num(x.quantityDelta) ?? 0
    const realized = reporting ? x.reportingRealized : x.realized
    return <li key={x.eventId + k}><span className="tnum t3">{instant(x.at)}</span>
      <span><b>{EVENT_LABEL[x.type] ?? x.type.replaceAll('_', ' ')}</b>{q !== 0 && ` ${q > 0 ? '+' : '−'}${Math.abs(q)} contracts`}{x.price != null && (x.type === 'buy' || x.type === 'sell') ? ` at ${x.price}` : x.type === 'settlement' && x.price != null ? ` at ${x.price} per contract` : ''}
        {x.evidence === 'hypothetical' && <small className="t3"> simulated</small>}</span>
      <span className={cx('r tnum', tone(realized))}>{realized != null ? signedMoney((d) => native(d, asset))(realized) : ''}</span></li>
  })}</ol>
}

/** Gaps longer than this (or 4× the usual spacing) break the reference line: nothing is drawn across missing data. */
const GAP_MS = 6 * 3_600_000
const glyph = (type: string, x: number, y: number, r: number) => type === 'buy' ? `M${x},${y - r}L${x + r},${y + r * 0.8}L${x - r},${y + r * 0.8}Z`
  : type === 'sell' ? `M${x - r},${y - r * 0.8}L${x + r},${y - r * 0.8}L${x},${y + r}Z` : `M${x},${y - r}L${x + r},${y}L${x},${y + r}L${x - r},${y}Z`
const MARK_CLASS: Record<string, string> = { buy: 'mk-buy', sell: 'mk-sell', settlement: 'mk-settle' }

/** Stored reference history of the episode's instrument with the recorded executions at their own time and execution
 *  price. Read-only (no acquisition); the scale is never clamped, so every marker sits at its recorded price; markers
 *  differ by shape; gaps in the reference are left open. A settlement marker uses the settlement rate. */
function ExecutionChart({ portfolioId, episode: e, asOf }: { portfolioId: string; episode: Episode; asOf: string }) {
  const h = useRead(JSON.stringify(['episode-history', portfolioId, e.id, asOf]), () => readStoredReferenceHistory(portfolioId, { asOf, episode: e.id }))
  const marks = useMemo(() => e.events.filter((x) => x.price != null && (x.type === 'buy' || x.type === 'sell' || x.type === 'settlement'))
    .map((x) => ({ t: Date.parse(x.at), price: num(x.price)!, type: x.type, hypothetical: x.evidence === 'hypothetical', at: x.at, q: x.quantityDelta })), [e.events])
  const [hot, setHot] = useState<number | null>(null)
  if (!h.value) return h.loading ? <div className="skeleton" style={{ height: 160 }} aria-busy="true" aria-label="Loading reference history" />
    : <p className="unavailable">The stored reference history couldn’t be read. <button type="button" className="link" onClick={h.retry}>Try again</button></p>
  const hist = h.value
  const obs = hist.observations.map((o) => ({ t: Date.parse(o.at), price: o.price }))
  const W = 640, H = 200, P = { l: 40, r: 12, t: 10, b: 24 }
  const t0 = Date.parse(hist.window.from), t1 = Math.max(t0 + 1, Date.parse(hist.window.through))
  // The scale covers every recorded price (at least 0–1); nothing is pinned to an edge.
  const prices = [...obs.map((o) => o.price), ...marks.map((m) => m.price)]
  const lo = Math.min(0, ...prices), hi = Math.max(1, ...prices)
  const X = (t: number) => P.l + ((t - t0) / (t1 - t0)) * (W - P.l - P.r), Y = (v: number) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b)
  const steps = obs.slice(1).map((o, k) => o.t - obs[k].t).sort((a, b) => a - b)
  const gap = Math.max(GAP_MS, 4 * (steps[Math.floor(steps.length / 2)] ?? 0))
  const line = obs.map((o, k) => `${k && o.t - obs[k - 1].t <= gap ? 'L' : 'M'}${X(o.t).toFixed(1)},${Y(o.price).toFixed(1)}`).join('')
  const gaps = obs.slice(1).filter((o, k) => o.t - obs[k].t > gap).length
  // An observation with no neighbour inside the gap limit is drawn as a dot, never hidden.
  const isolated = obs.filter((o, k) => (k === 0 || o.t - obs[k - 1].t > gap) && (k === obs.length - 1 || obs[k + 1].t - o.t > gap))
  const hotMark = hot == null ? null : marks[hot]
  const ticks = [hi, (hi + lo) / 2, lo]
  return <div className="chart exec-chart">
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="group" aria-label="Stored market reference price with recorded executions">
      <g className="axis"><line x1={P.l} x2={W - P.r} y1={Y(lo)} y2={Y(lo)} />{ticks.map((v) => <text key={v} x={P.l - 6} y={Y(v) + 4} textAnchor="end">{v.toFixed(2)}</text>)}
        <text x={P.l} y={H - 6}>{day(hist.window.from, { month: 'short', day: 'numeric' })}</text><text x={W - P.r} y={H - 6} textAnchor="end">{day(hist.window.through, { month: 'short', day: 'numeric' })}</text></g>
      {line && <path d={line} className="ref-line" />}
      {isolated.map((o) => <circle key={o.t} cx={X(o.t)} cy={Y(o.price)} r={2.5} className="ref-dot" />)}
      {marks.map((x, k) => {
        const label = `${EVENT_LABEL[x.type]} ${x.q.replace('-', '')} at ${x.price} on ${instant(x.at)}${x.hypothetical ? ', simulated' : ''}`
        return <path key={k} d={glyph(x.type, X(x.t), Y(x.price), hot === k ? 7 : 5.5)} className={MARK_CLASS[x.type]} tabIndex={0} role="img" aria-label={label}
          onPointerEnter={() => setHot(k)} onPointerLeave={() => setHot(null)} onFocus={() => setHot(k)} onBlur={() => setHot(null)} />
      })}
    </svg>
    <div className="legend-row t3"><span><i className="lg-ref" /> Reference price</span>
      {(['buy', 'sell', 'settlement'] as const).filter((t) => t !== 'settlement' || marks.some((x) => x.type === 'settlement')).map((t) =>
        <span key={t}><svg className="lg-glyph" viewBox="0 0 12 12" aria-hidden="true"><path d={glyph(t, 6, 6, 4.5)} className={MARK_CLASS[t]} /></svg> {EVENT_LABEL[t]}</span>)}</div>
    <div className="t3 tm-readout" aria-live="polite">{hotMark ? `${EVENT_LABEL[hotMark.type]} ${hotMark.q.replace('-', '')} contracts at ${hotMark.price}, ${instant(hotMark.at)}${hotMark.hypothetical ? ' (simulated execution)' : ''}` : 'Markers are recorded executions at their own time and price.'}</div>
    <p className="t3 dd-note">{hist.identity === 'unverified' ? 'This instrument has no verified catalog identity, so no reference history is drawn; executions are shown alone.'
      : obs.length === 0 ? 'No stored reference observations in this window; executions are shown alone.'
        : `${count(obs.length, 'stored observation')}${gaps ? `, ${count(gaps, 'gap')} left open` : ''}. Reference observations support retrospective research. Execution markers use recorded execution prices.${hist.truncated ? ' Showing the first observations of a longer history.' : ''}`}</p>
  </div>
}

/* ---------------- Daily realized P&L calendar ---------------- */

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const monthOf = (t: string) => t.slice(0, 7)
const shift = (m: string, by: number) => { const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + by, 1)); return d.toISOString().slice(0, 7) }

/** Daily net realized P&L (after fees) for one UTC month. Realized results only: a day without postings is empty, a
 *  day with executions but nothing realized says so, and a day with an unknown result is marked incomplete. */
type CalendarReturn = { period: string; value: number | null; from: string; through: string }
type CalendarReturns = Partial<Record<CalendarUnit, CalendarReturn[]>>
type Granularity = 'Daily' | 'Weekly' | 'Monthly' | 'Annually'
type CalendarMetric = 'Net P&L' | 'Realized P&L' | 'Return'
const CALENDAR_UNITS = { Daily: 'day', Weekly: 'week', Monthly: 'month', Annually: 'year' } as const
const GRANULARITIES: Granularity[] = ['Daily', 'Weekly', 'Monthly', 'Annually']
const yearStart = (year: string) => `${year}-01-01T00:00:00.000Z`
const addDays = (date: string, days: number) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10)
const weekLabel = (start: string) => {
  const end = addDays(start, 6)
  return `${day(start, { month: 'short', day: 'numeric' })}–${start.slice(0, 7) === end.slice(0, 7) ? +end.slice(8) : day(end, { month: 'short', day: 'numeric' })}`
}
const conciseDates = (from: string, through: string) => `${day(from, { month: 'short', day: 'numeric' })}–${day(through, { month: 'short', day: 'numeric' })}`
const periodLabel = (key: string, cutoff: string, opening: string) => {
  if (key.length === 4) return key === cutoff.slice(0, 4) && opening <= yearStart(key) && cutoff.slice(5, 10) !== '12-31' ? `${key} YTD` : key
  const lastDay = new Date(Date.UTC(+key.slice(0, 4), +key.slice(5), 0)).toISOString().slice(0, 10)
  return day(key + '-01T00:00:00Z', { month: 'short' }) + (key === cutoff.slice(0, 7) && opening <= key + '-01T00:00:00.000Z' && cutoff.slice(0, 10) < lastDay ? ' MTD' : '')
}

export function ReturnsCalendar({ sc, returns, net, historyFrom }: { sc: Scope; returns: CalendarReturns; net?: Partial<Record<CalendarUnit, CalendarNet[]>>; historyFrom: string | null }) {
  const [granularity, setGranularity] = useState<Granularity>(location.hash === '#monthly' ? 'Monthly' : 'Daily')
  const [metric, setMetric] = useState<CalendarMetric | null>(null)
  const selected = metric ?? (net?.day?.some((row) => row.amount !== null) ? 'Net P&L' : 'Realized P&L')
  const [year, setYear] = useState(sc.asOf.slice(0, 4))
  const [month, setMonth] = useState(sc.asOf.slice(0, 7))
  const [week, setWeek] = useState<string | null>(null)
  const [historical, setHistorical] = useState(false)
  useEffect(() => { setYear(sc.asOf.slice(0, 4)); setMonth(sc.asOf.slice(0, 7)); setWeek(null); setHistorical(false) },
    [sc.portfolioId, sc.from, sc.asOf, sc.venue, sc.asset, sc.accounts, sc.currency])
  useEffect(() => {
    const follow = () => { if (location.hash === '#monthly') setGranularity('Monthly') }
    window.addEventListener('hashchange', follow)
    return () => window.removeEventListener('hashchange', follow)
  }, [])
  const [historyRequestedFor, requestHistory] = useState<string | null>(null)
  const group = granularity === 'Annually' ? 'year' : 'month'
  const unit = CALENDAR_UNITS[granularity]
  const annualLimit = new Date(Date.UTC(+sc.asOf.slice(0, 4) - 4, 0, 1) - 1).toISOString()
  const firstCalendarDate = historyFrom && historyFrom < sc.from ? historyFrom : sc.from
  const calendarStart = firstCalendarDate > annualLimit ? firstCalendarDate : annualLimit
  const historyKey = JSON.stringify([sc, calendarStart])
  const hasEarlierYears = calendarStart < sc.from
  const years = Array.from({ length: Math.min(5, +sc.asOf.slice(0, 4) - +calendarStart.slice(0, 4) + 1) },
    (_, index) => String(+sc.asOf.slice(0, 4) - index))
  const bounds = (year: string, earliest: string) => {
    const opening = new Date(Date.parse(yearStart(year)) - 1).toISOString()
    const closing = new Date(Date.parse(yearStart(String(+year + 1))) - 1).toISOString()
    return { from: earliest > opening ? earliest : opening, through: sc.asOf < closing ? sc.asOf : closing }
  }
  const history = useRead(historyRequestedFor === historyKey && hasEarlierYears ? historyKey : null, async () => {
    const results = await Promise.all(years.map(async (year) => {
      const { from, through } = bounds(year, calendarStart)
      if (from >= through) return null
      const start = from < yearStart(year) ? yearStart(year) : from
      const report = await readReportingPerformance(sc.portfolioId, { from: start, asOf: through, currency: sc.currency, ...(sc.venue ? { venue: sc.venue } : {}), ...(sc.asset ? { asset: sc.asset } : {}), ...(sc.accounts ? { accounts: sc.accounts } : {}) }, fetch, sc.revision)
      const annual = num(report.twr)
      return { annual: { period: year, value: annual !== null && Number.isFinite(annual) && annual >= -1 ? annual : null, from: start, through },
        months: monthsOf(reportPoints(report), false, 'month', { from: start, through }).map((m) => ({ period: m.periodKey, value: m.value, from: m.from, through: m.through })) }
    }))
    return { year: results.flatMap((row) => row?.annual ?? []), month: results.flatMap((row) => row?.months ?? []) }
  })
  useEffect(() => {
    if (granularity === 'Annually' && selected === 'Return' && hasEarlierYears) requestHistory(historyKey)
  }, [granularity, selected, hasEarlierYears, historyKey])
  const options = ((unit === 'year' || unit === 'month' ? history.value?.[unit] : undefined) ?? returns[unit] ?? [])
    .filter((r) => r.value !== null)
  const netPeriods = net?.[unit] ?? []
  const canReturn = options.length > 0 || (unit === 'year' && hasEarlierYears)
  const metrics: CalendarMetric[] = ['Net P&L', 'Realized P&L']
  if (canReturn || selected === 'Return') metrics.push('Return')
  const selectedYear = years.includes(year) ? year : years[0]
  const monthBounds = bounds(selectedYear, historical ? calendarStart : sc.from)
  const activeBounds = historical ? { from: calendarStart, through: sc.asOf } : { from: sc.from, through: sc.asOf }
  const monday = (date: string) => addDays(date, -(new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7)
  const boundedWeek = historical || Date.parse(activeBounds.through) - Date.parse(activeBounds.from) > 365 * 86_400_000
  const weeklyStart = boundedWeek ? new Date(Date.parse(monday(addDays(month + '-01', -14)) + 'T00:00:00Z') - 1).toISOString() : activeBounds.from
  const weeklyEnd = boundedWeek ? addDays(monday(addDays(shift(month, 1) + '-01', 14)), 6) + 'T23:59:59.999Z' : activeBounds.through
  const from = group === 'year' ? calendarStart : granularity === 'Weekly' ? (weeklyStart > activeBounds.from ? weeklyStart : activeBounds.from) : monthBounds.from
  const through = group === 'year' ? sc.asOf : granularity === 'Weekly' ? (weeklyEnd < activeBounds.through ? weeklyEnd : activeBounds.through) : monthBounds.through
  const q = { ...sc, from, through, group: granularity === 'Weekly' ? 'week' : group, currency: sc.asset ? null : sc.currency } as const
  const result = useRead(granularity !== 'Daily' && selected === 'Realized P&L' && from < through ? JSON.stringify(['realized-periods', q]) : null, () => readRealizedPeriods(sc.portfolioId, q))
  const go = (key: string) => {
    if (key.length === 4) {
      setHistorical(hasEarlierYears); setYear(key); setMonth(`${key}-01`); setGranularity('Monthly')
    } else {
      const weekly = key.length === 10
      setWeek(weekly ? key : null)
      const start = weekly && key < activeBounds.from.slice(0, 10) ? activeBounds.from.slice(0, 10) : key
      setMonth(start.slice(0, 7)); setGranularity('Daily')
    }
  }
  const weekFrom = week ? new Date(Date.parse(week + 'T00:00:00Z') - 1).toISOString() : null
  const weekThrough = week ? addDays(week, 6) + 'T23:59:59.999Z' : null
  const dailyScope = { ...sc,
    from: weekFrom && weekFrom > activeBounds.from ? weekFrom : activeBounds.from,
    through: weekThrough && weekThrough < activeBounds.through ? weekThrough : activeBounds.through }
  const dailyMonth = [monthOf(new Date(Date.parse(dailyScope.from) + 1).toISOString()), month, monthOf(dailyScope.through)].sort()[1]
  const changeGranularity = (view: Granularity) => {
    if (view !== 'Daily') setWeek(null)
    if (view === 'Annually' && selected === 'Return' && hasEarlierYears) requestHistory(historyKey)
    setGranularity(view)
  }
  const pnl = result.value?.filter((entry) => entry.reporting?.postings || entry.totals.some((value) => value.postings))
  const periodResults = selected === 'Return' ? options.map((row) => ({ ...row, amount: String(row.value) })) : netPeriods
  const shownPeriods = periodResults.filter((r) => unit === 'year' || r.period.startsWith(selectedYear))
  const formattedPeriod = (amount: string | null) => amount === null ? '—' : selected === 'Return' ? pct(amount, 2) : signedMoney((d) => reporting(num(d), sc.currency))(amount)
  const dailyValues = selected === 'Realized P&L' ? undefined : new Map(periodResults.map((row) => [row.period, row.amount]))
  const dailyMonthTotal = week ? null : selected === 'Net P&L' ? net?.month?.find((row) => row.period === dailyMonth)?.amount ?? null
    : selected === 'Return' ? returns.month?.find((row) => row.period === dailyMonth)?.value?.toString() ?? null : null
  return <Card id="pnl-calendar" flush>
    <span id="monthly" className="anchor" onFocus={() => setGranularity('Monthly')} />
    <CardHeader title={selected === 'Return' ? 'Portfolio returns' : selected}
      info={selected === 'Return' ? 'Time-weighted returns account for deposits and withdrawals. Each figure uses the return index at the start and end of the displayed period.' : selected === 'Net P&L' ? 'Realized P&L after fees plus the change in unrealized P&L, using prices at each period boundary.' : 'Realized amounts after fees. Trades and settlements appear on the UTC date when the result was recorded.'}
      right={<div className="row exp-tools">
        <Seg label="Calendar period" options={GRANULARITIES} value={granularity} onChange={changeGranularity} />
        <Seg label="Calendar metric" options={metrics} value={selected} onChange={(value) => {
          setMetric(value)
          if (value === 'Return' && group === 'year' && hasEarlierYears) requestHistory(historyKey)
        }} />
      </div>} />
    {granularity === 'Daily' ? <>
      {week && <div className="card-b"><Button size="sm" variant="ghost" onClick={() => setWeek(null)}>Clear week filter</Button> <span className="t3">{weekLabel(week)}</span></div>}
      <DailyRealizedCalendar key={JSON.stringify(dailyScope)} sc={dailyScope} month={dailyMonth} values={dailyValues} labelOfMetric={selected} format={formattedPeriod} monthTotal={dailyMonthTotal}
        onMonth={(next) => { setMonth(next); setYear(next.slice(0, 4)) }} />
    </>
      : <div className="card-b">
        {selected === 'Realized P&L' && <p className="t3 comp-denom">{day(new Date(Date.parse(from) + 1).toISOString(), { month: 'short', day: 'numeric', year: 'numeric' })} to {day(through, { month: 'short', day: 'numeric', year: 'numeric' })}{pnl?.some((r) => r.reporting && r.reporting.netRealized == null) ? '. Some results need exchange rates.' : ''}</p>}
        {granularity === 'Weekly' && historical && <div className="row res-tools cal-nav">
          <Button size="sm" variant="ghost" aria-label="Previous month" disabled={month <= monthOf(activeBounds.from)}
            onClick={() => { const next = shift(month, -1); setMonth(next); setYear(next.slice(0, 4)) }}>Previous</Button>
          <b>{day(month + '-01T00:00:00Z', { month: 'long', year: 'numeric' })}</b>
          <Button size="sm" variant="ghost" aria-label="Next month" disabled={month >= monthOf(activeBounds.through)}
            onClick={() => { const next = shift(month, 1); setMonth(next); setYear(next.slice(0, 4)) }}>Next</Button>
        </div>}
        {granularity === 'Monthly' && years.length > 1 && <Seg label="Calendar year" options={years} value={selectedYear} onChange={(year) => { setYear(year); if (month.slice(0, 4) !== year) setMonth(`${year}-01`); setHistorical(hasEarlierYears) }} />}
        {selected === 'Return' && unit === 'year' && (history.loading || history.error) ? <ReadState loading={history.loading} error={history.error} retry={history.retry} what="Portfolio returns" />
          : selected === 'Realized P&L' && !result.value ? <ReadState loading={result.loading} error={result.error} retry={result.retry} what="Realized P&L" />
          : selected !== 'Realized P&L' && !shownPeriods.some((r) => r.amount !== null) ? <p className="t3">{selected === 'Return' ? 'This period needs portfolio values and cash-flow history to calculate returns.' : 'This period needs market prices and cost basis to calculate Net P&L.'}</p>
          : selected !== 'Realized P&L' ? <div className="heat calendar-periods" role="list" aria-label={`${unit === 'year' ? 'Annual' : granularity} ${selected === 'Return' ? 'returns' : 'Net P&L'}`}>
            {shownPeriods.map((r) => <button type="button" role="listitem" className={cx('heat-c', tone(r.amount))} key={r.period} onClick={() => go(r.period)}>
              <span className="t3" title={`${day(r.from)} to ${day(r.through)}`}>{unit === 'week' && (new Date(Date.parse(r.from) + 1).toISOString().slice(0, 10) > r.period || r.through.slice(0, 10) < addDays(r.period, 6))
                ? conciseDates(new Date(Date.parse(r.from) + 1).toISOString(), r.through)
                : unit === 'week' ? weekLabel(r.period) : periodLabel(r.period, sc.asOf, r.from)}</span><b>{formattedPeriod(r.amount)}</b>
              {r.period.length === 4 && r.from > yearStart(r.period) && <small className="t3">{conciseDates(r.from, r.through)}</small>}
            </button>)}
          </div>
          : pnl?.length ? <div className="heat calendar-periods" role="list" aria-label={group === 'year' ? 'Annual realized P&L' : granularity === 'Weekly' ? 'Weekly realized P&L' : 'Monthly realized P&L'}>
            {pnl.map((entry) => {
              const values = entry.reporting?.netRealized != null ? [{ asset: sc.currency, ...entry.reporting }] : sc.translation ? [{ asset: sc.currency, netRealized: null }] : entry.totals.filter((value) => value.postings)
              return <button type="button" role="listitem" className={cx('heat-c', values.length === 1 && tone(values[0].netRealized))} key={entry.period} aria-label={`${entry.period.length === 10 ? weekLabel(entry.period) : day(entry.period + (entry.period.length === 4 ? '-01-01' : '-01'), entry.period.length === 4 ? { year: 'numeric' } : { month: 'short', year: 'numeric' })}: ${values.map((value) => value.netRealized == null ? value.asset : native(value.netRealized, value.asset)).join(', ')}`} onClick={() => go(entry.period)}>
                <span className="t3">{granularity === 'Weekly' ? weekLabel(entry.period) : periodLabel(entry.period, sc.asOf, from)}</span>
                {values.map((value) => <b key={value.asset}>{value.netRealized == null ? `See ${value.asset} activity` : signedMoney((v) => native(v, value.asset))(value.netRealized)}</b>)}
              </button>
            })}
          </div> : <p className="t3">No realized gains or losses in this period.</p>}
      </div>}
  </Card>
}

function DailyRealizedCalendar({ sc, month, onMonth, values, labelOfMetric, format, monthTotal }: {
  sc: Scope & { through: string }; month: string; onMonth: (month: string) => void
  values?: Map<string, string | null>; labelOfMetric: CalendarMetric; format: (amount: string | null) => string; monthTotal: string | null
}) {
  // The calendar is bounded by the Analytics period: (from, asOf], in UTC days.
  const periodStart = new Date(Date.parse(sc.from) + 1).toISOString().slice(0, 10), lastDay = sc.through.slice(0, 10)
  const last = monthOf(sc.through), earliest = monthOf(periodStart)
  const [sel, setSel] = useState<string | null>(null)
  const whole = !sc.asset
  const r = useRead(!values || sel ? JSON.stringify(['calendar', sc, month]) : null, () => readRealizedCalendar(sc.portfolioId, { month, from: sc.from, asOf: sc.asOf, ...(sc.through === sc.asOf ? {} : { through: sc.through }), asset: sc.asset, currency: whole ? sc.currency : null, venue: sc.venue ?? null, accounts: sc.accounts, translation: sc.translation, fxAsOf: sc.fxAsOf, rateEvidenceMode: sc.rateEvidenceMode }))
  const c = r.value
  // One unit per calendar: the reporting currency for the whole portfolio, the asset for one settlement asset.
  const unit: Money = whole ? (d) => (num(d) == null ? 'Unavailable' : reporting(num(d)!, sc.currency)) : (d) => native(d, sc.asset!)
  const dayValue = (d: CalendarDate) => {
    const result = whole ? d.reporting : d.assets[0]
    return { v: result?.netRealized ?? null, state: !result?.postings ? 'activity' : result.netRealized === null ? 'incomplete' : 'complete' }
  }
  const byDay = new Map((c?.days ?? []).map((d) => [d.day, d]))
  const startDow = (new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1, 1)).getUTCDay() + 6) % 7
  const days = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate()
  const cells = [...Array(startDow).fill(null), ...Array.from({ length: days }, (_, k) => `${month}-${String(k + 1).padStart(2, '0')}`)]
  const monthResult = whole ? c?.reporting : c?.totals[0]
  const total = monthResult?.netRealized ?? null
  const selected = sel ? byDay.get(sel) : undefined
  const label = new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  return (
    <>
      <div className="card-b res-tools cal-nav">
        <Button size="sm" variant="ghost" aria-label="Previous month" disabled={month <= earliest} onClick={() => { onMonth(shift(month, -1)); setSel(null) }}>Previous</Button>
        <b className="cal-month">{label}</b>
        <Button size="sm" variant="ghost" aria-label="Next month" disabled={month >= last} onClick={() => { onMonth(shift(month, 1)); setSel(null) }}>Next</Button>
        {values && monthTotal !== null && <span className="t3">Month <b className={tone(monthTotal)}>{format(monthTotal)}</b></span>}
        {c && !values && <span className="t3">Month: {total != null ? <b className={tone(total)}>{signedMoney(unit)(total)}</b>
          : !monthResult?.postings ? <b>{c.days.length ? 'Nothing realized' : 'No activity'}</b>
            : !sc.translation && c.totals.some((value) => value.netRealized != null)
              ? c.totals.filter((value) => value.netRealized != null).map((value) => <b key={value.asset}> {signedMoney((amount) => native(amount, value.asset))(value.netRealized)} </b>)
              : <b>No realized amount available in {whole ? sc.currency : sc.asset}</b>}</span>}
      </div>
      {!c && !values ? <ReadState loading={r.loading} error={r.error} retry={r.retry} what="The calendar" h={220} />
        : <div className="card-b">
          <div className="cal-grid" role="grid" aria-label={`Daily ${labelOfMetric === 'Realized P&L' ? 'realized P&L' : labelOfMetric}, ${label}`}>
            {WEEK.map((w) => <div key={w} className="cal-wd t3" role="columnheader">{w}</div>)}
            {cells.map((d, k) => {
              if (!d) return <div key={'x' + k} className="cal-cell empty" aria-hidden="true" />
              const entry = byDay.get(d), outside = d > lastDay || d < periodStart
              const measured = values?.get(d)
              const dv = values ? { v: measured ?? null, state: measured == null ? 'incomplete' : 'complete' } : entry ? dayValue(entry) : null
              const n = num(dv?.v)
              const show = values ? values.has(d) : !!entry
              const cellFormat = values ? format : signedMoney(unit)
              const desc = outside ? 'outside the period' : !show ? 'no result for this date'
                : dv?.v != null ? cellFormat(dv.v)
                : dv?.state === 'activity' ? 'no realized result'
                : values ? 'needs prices or valuations' : 'result in the day breakdown, incomplete'
              return <button key={d} type="button" role="gridcell" className={cx('cal-cell', show && 'has', n != null && n > 0 && 'gain', n != null && n < 0 && 'loss', sel === d && 'on', show && !outside && dv?.state === 'incomplete' && 'partial', outside && 'out')}
                disabled={!show || outside} aria-pressed={sel === d} aria-label={`${day(d)}: ${desc}`} onClick={() => setSel(sel === d ? null : d)}>
                <span className="cal-d">{+d.slice(8)}</span>
                {show && <span className={cx('cal-v tnum', dv!.v == null && 'cal-v-words')}>{dv!.v == null ? '—' : <><span className="cal-v-full">{cellFormat(dv!.v)}</span><span className="cal-v-short" aria-hidden="true">{values && labelOfMetric === 'Return' ? format(dv!.v) : shortSigned(dv!.v)}</span></>}</span>}

              </button>
            })}
          </div>

          {!values && c?.days.length === 0 && <p className="t3 comp-denom">No executions or realized results in {label}.</p>}
          {whole && c?.reporting && c.reporting.missingReference > 0 && <p className="t3 comp-denom">Some amounts have no exchange rate to {sc.currency}. Open a day to see them in the original currency.</p>}
          {c && c.historyCoverage.declaredComplete < c.historyCoverage.total && <p className="t3 comp-denom">Earlier trades may be missing from some accounts.</p>}
          {values && ![...values.entries()].some(([date, amount]) => date.startsWith(month) && amount !== null) && <p className="t3 comp-denom">This month needs more valuation history.</p>}
          {values && sel && <p className="t3 comp-denom">{day(sel)} {labelOfMetric} {format(values.get(sel) ?? null)}</p>}
          {values && sel && !c && <ReadState loading={r.loading} error={r.error} retry={r.retry} what="Transactions" h={60} />}
          {values && sel && c && !selected && <p className="t3">No recorded transactions on this date.</p>}
          {selected && <CalendarDay key={JSON.stringify([sc.portfolioId, sc.asOf, sc.from, sc.asset, sc.currency, sc.venue, selected.day])} sc={sc} d={selected} unit={unit} whole={whole} />}
        </div>}
    </>
  )
}

const POSTING_LABEL: Record<string, string> = { ...EVENT_LABEL, fee: 'Fee', rebate: 'Rebate', reward: 'Reward', deposit: 'Deposit', withdrawal: 'Withdrawal' }
const DAY_PAGE = 25

/** One UTC day: its per-asset result, then the actual postings (realized legs and executions), server-paged. The
 *  realized postings add up to the day's result; a partial exit shows its own leg, never the episode's total. */
function CalendarDay({ sc, d, unit, whole }: { sc: Scope & { through: string }; d: CalendarDate; unit: Money; whole: boolean }) {
  const [page, setPage] = useState(0)
  useEffect(() => setPage(0), [d.day])
  const q = { day: d.day, from: sc.from, asOf: sc.asOf, ...(sc.through === sc.asOf ? {} : { through: sc.through }), asset: sc.asset, currency: whole ? sc.currency : null, venue: sc.venue ?? null, accounts: sc.accounts, translation: sc.translation, fxAsOf: sc.fxAsOf, rateEvidenceMode: sc.rateEvidenceMode, offset: page * DAY_PAGE, limit: DAY_PAGE }
  const r = useRead(JSON.stringify(['realized-day', sc.portfolioId, q]), () => readRealizedDay(sc.portfolioId, q))
  const [open, setOpen] = useState<Episode | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const [openError, setOpenError] = useState(false)
  // A posting opens the position cycle it belongs to (by ledger event identity).
  const openPosting = (p: DayPosting) => {
    if (!p.instrument || !p.episodes.length) return
    setOpening(p.eventId); setOpenError(false)
    readLivePositionTransactions(sc.portfolioId, p.instrument, p.account, fetch, sc.asOf, { episode: p.episodes[0], limit: 1, asset: p.asset, venue: p.venue })
      .then((x) => { const e = x.episodes.find((y) => y.id === p.episodes[0]); if (e) setOpen(e); else setOpenError(true) }, () => setOpenError(true))
      .finally(() => setOpening(null))
  }
  const pages = r.value ? Math.max(1, Math.ceil(r.value.total / DAY_PAGE)) : 1
  const complete = whole ? d.reporting?.netRealized != null : d.assets.every((a) => a.status !== 'incomplete')
  return <div className="cal-day" aria-live="polite">
    <h4 className="comp-h">{day(d.day, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</h4>
    {d.partial && <p className="t3">Only part of this day falls within the selected dates.</p>}
    {whole && d.reporting && (d.reporting.postings > 0 || d.reporting.netRealized !== null) ? <p className="t3">{d.reporting.netRealized !== null ? signedMoney(unit)(d.reporting.netRealized)
      : d.reporting.knownSubtotal !== null ? signedMoney(unit)(d.reporting.knownSubtotal) + ' (some amounts missing)' : 'No realized amount available in ' + sc.currency}</p> : null}
    {!sc.translation && <dl className="conc-stats res-counts">{d.assets.map((a) => <div key={a.asset}><dt>{a.asset}{whole && a.reporting?.netRealized != null ? ` (${unit(a.reporting.netRealized)})` : ''}</dt>
      <dd className={tone(a.netRealized)}>{a.status === 'executions_without_realization' ? `${count(a.executions, 'execution')}, nothing realized` : a.netRealized != null ? signedMoney((x) => native(x, a.asset))(a.netRealized) : `${count(a.unknownPostings, 'entry')} without a recorded result`}
        <small className="t3" style={{ display: 'block' }}>{a.status === 'complete' ? `Trading ${native(a.trading, a.asset)}, settlement ${native(a.settlement, a.asset)}, fees and other ${native(a.other, a.asset)}` : ''}{a.executions && a.status !== 'executions_without_realization' ? `${a.status === 'complete' ? '. ' : ''}${count(a.executions, 'execution')}` : ''}</small></dd></div>)}</dl>}
    {!r.value ? (r.loading ? <div className="skeleton" style={{ height: 60 }} aria-busy="true" aria-label="Loading the day’s activity" /> : <p className="unavailable">Couldn’t load this day’s activity. <button type="button" className="link" onClick={r.retry}>Try again</button></p>)
      : r.value.items.length === 0 ? <p className="t3">No activity for this day in the current view.</p>
        : <>
          <div className="dt-wrap"><table className="dt compact day-postings" aria-label={`Postings on ${day(d.day)}`}>
            <thead><tr><th scope="col">Time (UTC)</th><th scope="col">Market</th><th scope="col">Activity</th><th scope="col" className="r">Contracts</th><th scope="col" className="r">Price</th><th scope="col" className="r">Realized</th></tr></thead>
            <tbody>{r.value.items.map((p) => { const q = num(p.quantityDelta) ?? 0
              return <tr key={p.eventId + p.kind + p.asset}>
                <td className="tnum">{p.at.slice(11, 16)}</td>
                <td>{p.episodes.length && p.instrument ? <button type="button" className="link" disabled={opening === p.eventId} onClick={() => openPosting(p)}>{p.title ?? 'Unnamed market'}</button> : (p.title ?? <span className="t3">{venueName(p.venue)} account</span>)}
                  <small className="t3" style={{ display: 'block' }}>{p.outcome ? `${p.outcome.toUpperCase()} on ` : ''}{venueName(p.venue)} ({p.asset})</small></td>
                <td>{POSTING_LABEL[p.type] ?? p.type.replaceAll('_', ' ')}{!sc.translation && p.fee != null && p.feeAsset && p.feeAsset !== p.asset && <small className="t3" style={{ display: 'block' }}>{native(p.fee, p.feeAsset)} fee paid in another currency</small>}{p.kind === 'execution' && <small className="t3" style={{ display: 'block' }}>Trade with no realized gain or loss</small>}</td>
                <td className="r tnum">{q === 0 ? '—' : `${q > 0 ? '+' : '−'}${Math.abs(q)}`}</td>
                <td className="r tnum">{p.price ?? '—'}</td>
                <td className={cx('r tnum', tone(p.realized))}>{p.kind === 'execution' ? '' : p.resultKnown === false ? <span className="t3">result not recorded</span> : sc.translation ? (p.reporting?.realized == null ? '—' : signedMoney(unit)(p.reporting.realized)) : signedMoney((x) => native(x, p.asset))(p.realized)}</td>
              </tr> })}</tbody>
          </table></div>
          <div className="foot"><span className="t3">{count(r.value.total, 'posting')}{complete ? '. The realized amounts add up to the day’s result.' : '. Some entries have no realized amount in this view.'}</span>
            {pages > 1 && <span className="row"><Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage((x) => x - 1)}>Previous</Button><span className="t3 tnum">{page + 1} / {pages}</span><Button size="sm" variant="ghost" disabled={page >= pages - 1} onClick={() => setPage((x) => x + 1)}>Next</Button></span>}</div>
          {openError && <Callout tone="warn" icon="alert">That position couldn’t be opened. Try again.</Callout>}
        </>}
    {open && <EpisodeDrawer portfolioId={sc.portfolioId} episode={open} asOf={sc.asOf} onClose={() => setOpen(null)} />}
  </div>
}
