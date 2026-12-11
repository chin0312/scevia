/* Position episodes for backend portfolios: trading statistics (Analytics), the daily realized P&L calendar
   (Analytics), closed positions (Overview) and the episode detail drawer. Every figure is the backend's
   (/analytics/position-episodes, /analytics/realized-calendar, /accounting/position-detail); nothing is recomputed from
   a loaded page. Three populations stay apart: executions, closed position episodes and verified settlements. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Drawer } from '../../components/overlays'
import { Button, Callout, Card, CardHeader, Chip, PlatformBadge, Seg, Tile, cx } from '../../components/ui'
import { count } from '../../lib/text'
import { backendRequest } from '../../data/liveWorkspace'
import { collectHistory, type HistoryPageDto, type HistoryResult } from '../../lib/references'
import { readLiveMarket } from '../../data/live/marketDetail'
import { readResolved, type ResolvedSummary } from '../../data/live/research'
import { readPositionEpisodes, readRealizedCalendar, type AmountEvidence, type Episode, type EpisodeEvent, type EpisodeStatistics, type EpisodeQuery, type ExecutionActivity } from '../../data/live/episodes'
import { day, instant, native, num, reporting, useRead, venueName } from './common'
import { PositionLedger } from './PositionDetail'
import { readLivePositionTransactions } from '../../data/live/positionDetail'
import { PositionDeepDive, type DeepDiveModel, type Fact } from '../../components/PositionDeepDive'

const DAY_MS = 86_400_000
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
  user_declared: 'Declared by you', hypothetical: 'Hypothetical Sample execution', unavailable: 'Amount unavailable' }
const EXCLUSION: Record<string, string> = { unresolved_evidence: 'conflicting evidence', complete_set_conversion: 'complete-set conversion',
  acquisition_cost_unavailable: 'unknown acquisition cost', fee_unavailable: 'unknown fees', result_unavailable: 'no recorded result', reporting_reference_missing: 'no reporting-currency reference at close' }
const CLOSING: Record<string, string> = { exit: 'Sold', settlement: 'Held to settlement', complete_set_conversion: 'Merged' }
const PAYOUT: Record<string, string> = { pending_payout: 'Payout pending', paid: 'Paid out', no_payout: 'No payout due', not_held_to_settlement: '' }
const EVENT_LABEL: Record<string, string> = { buy: 'Buy', sell: 'Sell', opening_position: 'Declared opening', settlement: 'Settlement', redemption: 'Payout', split: 'Split', merge: 'Merge', paper_resolution_review: 'Settlement correction' }
export const episodeTitle = (e: Pick<Episode, 'title' | 'outcome'>) => `${e.title ?? 'Unnamed market'}${e.outcome ? ` (${e.outcome.toUpperCase()})` : ''}`
const exclusionText = (rows: { reason: string; count: number }[]) => rows.map((r) => `${r.count} with ${EXCLUSION[r.reason] ?? r.reason.replaceAll('_', ' ')}`).join(', ')

interface Scope { portfolioId: string; from: string; asOf: string; asset: string | null; currency: string; venue?: string | null }
const query = (sc: Scope, extra: Partial<EpisodeQuery> = {}): EpisodeQuery => ({ from: sc.from, asOf: sc.asOf, asset: sc.asset, currency: sc.asset ? null : sc.currency, venue: sc.venue ?? null, ...extra })

function ReadState({ loading, error, retry, what, h = 120 }: { loading: boolean; error: string | null; retry: () => void; what: string; h?: number }) {
  if (loading) return <div className="card-b"><div className="skeleton" style={{ height: h }} aria-busy="true" aria-label={`Loading ${what}`} /></div>
  return <div className="card-b"><Callout tone="warn" icon="alert">{what} couldn’t be loaded. {error} <button type="button" className="link" onClick={retry}>Try again</button></Callout></div>
}

/* ---------------- Trading statistics ---------------- */

/** Execution activity, closed-position statistics and verified settlement outcomes for the period, kept as three
 *  populations. Whole portfolio: one reporting-currency column when every result translates, otherwise one column per
 *  settlement asset (never summed across assets). */
export function TradingStatisticsCard({ sc, onEpisodes }: { sc: Scope; onEpisodes?: () => void }) {
  const key = JSON.stringify(['episodes-stats', sc])
  const r = useRead(key, () => readPositionEpisodes(sc.portfolioId, query(sc, { limit: 1 })))
  const resolved = useRead(JSON.stringify(['resolved-stats', sc]), () => readResolved(sc.portfolioId, { asset: sc.asset, ...(sc.venue ? { venue: sc.venue } : {}), asOf: sc.asOf, from: sc.from }))
  return (
    <Card id="trading-stats" flush>
      <CardHeader title="Trading statistics" sub={`Since ${day(sc.from)}`} info="Executions are posted buys and sells. A closed position runs from the first entry while flat until the position is flat again; its result is net realized after fees. Settlement outcomes count positions held to a verified resolution. The three populations are counted separately." />
      {!r.value ? <ReadState loading={r.loading} error={r.error} retry={r.retry} what="Trading statistics" h={200} />
        : <StatisticsBody r={r.value} resolved={resolved.value} sc={sc} onEpisodes={onEpisodes} />}
    </Card>
  )
}

function StatisticsBody({ r, resolved, sc, onEpisodes }: { r: Awaited<ReturnType<typeof readPositionEpisodes>>; resolved: ResolvedSummary | null; sc: Scope; onEpisodes?: () => void }) {
  const executions = r.activity.executions.reduce((a, x) => a + x.executions, 0)
  const closed = r.statistics.reduce((a, x) => a + x.closed, 0)
  if (executions === 0 && closed === 0 && r.openEpisodes === 0) return <div className="card-b"><div className="empty"><p>No executions or closed positions in this period.</p></div></div>
  // Columns: the reporting currency when every eligible result translates; otherwise each settlement asset.
  const columns: { label: string; s: EpisodeStatistics | null; money: Money; activity: ExecutionActivity[] }[] = r.reporting?.statistics && !sc.asset && r.activity.executions.length + r.statistics.length > 0
    ? [{ label: r.reporting.currency, s: r.reporting.statistics, money: moneyIn({ currency: r.reporting.currency }), activity: r.activity.executions }]
    : [...new Set([...r.statistics.map((x) => x.asset), ...r.activity.executions.map((x) => x.asset)])].sort().map((asset) => ({
      label: asset, s: r.statistics.find((x) => x.asset === asset) ?? null, money: moneyIn({ asset }), activity: r.activity.executions.filter((x) => x.asset === asset) }))
  const single = columns.length === 1 ? columns[0] : null
  const lead = single?.s ?? null
  const reportingColumn = !!(r.reporting?.statistics && !sc.asset)
  /** Volume in the column's unit. In the reporting currency, translated at each execution; an execution without a
   *  reference makes the figure a labelled known subtotal. */
  const volume = (c: typeof columns[number]) => {
    if (!c.activity.length) return '—'
    if (reportingColumn) {
      const rep = c.activity.map((x) => x.reporting)
      const known = c.money(String(rep.reduce((a, x) => a + (num(x?.total) ?? 0), 0)))
      return rep.every((x) => x && x.completeness === 'complete') ? known : `${known}*`
    }
    return c.money(c.activity[0].volume.total)
  }
  const qualifications = new Set(r.activity.executions.map((x) => x.volume.qualification))
  const partialVolume = r.activity.executions.some((x) => x.volume.completeness === 'known_subtotal')
  const excluded = r.statistics.flatMap((x) => x.excluded)
  const row = (label: ReactNode, cell: (c: typeof columns[number]) => ReactNode, info?: string) =>
    <tr><th scope="row">{label}{info && <small className="t3" style={{ display: 'block' }}>{info}</small>}</th>{columns.map((c) => <td key={c.label} className="r tnum">{cell(c)}</td>)}</tr>
  const head = (t: string) => <tr className="dt-group"><th scope="rowgroup" colSpan={columns.length + 1}>{t}</th></tr>
  const st = (c: typeof columns[number], f: (s: EpisodeStatistics) => ReactNode) => (c.s && c.s.eligible ? f(c.s) : '—')
  return <>
    <div className="card-b">
      <div className="tiles tiles-4">
        <Tile label="Closed positions" info="Episodes closed in the period. Win rate counts profitable episodes over all with a known net result, break-even included in the denominator." value={String(closed)}
          foot={lead ? `${ratio(lead.winRate) ?? '—'} profitable of ${lead.eligible} with a known result` : `${count(r.openEpisodes, 'position')} still open`} />
        <Tile label="Net realized" info="Sum of net realized results of eligible closed positions, after acquisition and exit fees." value={lead ? signedMoney(single!.money)(lead.netRealized) : columns.length > 1 ? 'By asset' : '—'}
          tone={lead ? tone(lead.netRealized) : undefined} foot={lead && lead.eligible < lead.closed ? `${lead.closed - lead.eligible} excluded` : 'After fees'} />
        <Tile label="Profit factor" info="Sum of gains ÷ absolute sum of losses over eligible closed positions (net of fees). Not shown when there are no losses." value={lead ? (lead.profitFactor ? (num(lead.profitFactor) ?? 0).toFixed(2) : lead.profitFactorReason === 'no_losing_episodes' ? 'No losses' : '—') : columns.length > 1 ? 'By asset' : '—'}
          foot={lead ? `${lead.profitable} gains, ${lead.losing} losses` : undefined} />
        <Tile label="Execution volume" info="Executed amount of posted buys and sells before fees: platform-reported, execution quantity × price, or declared. Deposits, transfers, settlements and payouts aren’t trading volume." value={single ? volume(single).replace('*', '') : columns.length > 1 ? 'By asset' : '—'}
          foot={`${count(executions, 'execution')}${single && volume(single).endsWith('*') ? ', known subtotal' : ''}${qualifications.has('hypothetical') ? ', hypothetical Sample' : ''}`} />
      </div>
      {reportingColumn && r.reporting!.completeness !== 'complete' && <p className="t3 comp-denom">Known subtotal in {r.reporting!.currency}: {count(r.reporting!.missingReference, 'closed position')} without a {r.reporting!.currency} reference at its close {r.reporting!.missingReference === 1 ? 'is' : 'are'} excluded{r.activity.executions.some((x) => x.reporting?.missingReference) ? ', and some executions aren’t in the volume' : ''}. Choose one settlement asset for its complete native figures.</p>}
      {qualifications.has('hypothetical') && <p className="t3 comp-denom">Sample executions are hypothetical, at recorded reference prices.</p>}
    </div>
    <div className="dt-wrap"><table className="dt stats-table" aria-label="Trading statistics">
      <thead><tr><th scope="col">Statistic</th>{columns.map((c) => <th key={c.label} scope="col" className="r">{c.label}</th>)}</tr></thead>
      <tbody>
        {head('Activity')}
        {row('Executions', (c) => (c.activity.length ? `${c.activity.reduce((a, x) => a + x.buys, 0)} buys · ${c.activity.reduce((a, x) => a + x.sells, 0)} sells` : '—'))}
        {row('Execution volume', (c) => volume(c).replace('*', ' (known subtotal)'), partialVolume ? 'Some executions have no amount' : undefined)}
        {row('Execution fees', (c) => (c.activity.length ? c.activity.map((x) => `${native(x.fees.knownExecutionFees, x.asset)}${x.fees.executionsWithUnknownFee ? ` (${x.fees.executionsWithUnknownFee} unknown)` : ''}`).join(' · ') : '—'))}
        {row('Active trading days', (c) => (c.activity.length ? String(Math.max(...c.activity.map((x) => x.activeDays))) : '—'))}
        {head('Closed positions')}
        {row('Closed (with a known result)', (c) => (c.s ? `${c.s.closed} (${c.s.eligible})` : '—'), excluded.length ? `Excluded: ${exclusionText(excluded)}` : undefined)}
        {row('Profitable · losing · break-even', (c) => st(c, (s) => `${s.profitable} · ${s.losing} · ${s.breakeven}`))}
        {row('Win rate', (c) => st(c, (s) => <>{ratio(s.winRate)}{s.eligible < 5 && <> <Chip>small sample</Chip></>}</>))}
        {row('Net realized', (c) => st(c, (s) => <span className={tone(s.netRealized)}>{signedMoney(c.money)(s.netRealized)}</span>))}
        {row('Gross realized (before fees)', (c) => st(c, (s) => signedMoney(c.money)(s.gross.realized)))}
        {row('Fees of closed positions', (c) => st(c, (s) => `${c.money(s.fees.total)}${s.fees.unknown ? ` (${s.fees.unknown} unknown)` : ''}`))}
        {row('Average gain · average loss', (c) => st(c, (s) => `${s.averageGain ? signedMoney(c.money)(s.averageGain) : '—'} · ${s.averageLoss ? signedMoney(c.money)(s.averageLoss) : '—'}`))}
        {row('Largest gain · largest loss', (c) => st(c, (s) => `${s.largestGain ? signedMoney(c.money)(s.largestGain) : '—'} · ${s.largestLoss ? signedMoney(c.money)(s.largestLoss) : '—'}`))}
        {row('Profit factor', (c) => st(c, (s) => (s.profitFactor ? (num(s.profitFactor) ?? 0).toFixed(2) : 'No losses')), 'Gains ÷ losses, after fees')}
        {row('Expectancy', (c) => st(c, (s) => signedMoney(c.money)(s.expectancy)), 'Net result per closed position')}
        {row('Return on cost', (c) => st(c, (s) => pct(s.returnOnCost.value)), 'Net results ÷ fee-inclusive acquisition cost')}
        {head('Holding')}
        {row('Median · mean holding period', (c) => (c.s && c.s.holding.measured ? `${duration(c.s.holding.medianMs)} · ${duration(c.s.holding.meanMs)}` : '—'),
          columns.some((c) => c.s?.holding.unmeasured) ? 'Positions with a declared opening have no measured duration' : 'First entry to final exit')}
        {head('Settlement outcomes')}
        <tr><th scope="row">Held to verified settlement<small className="t3" style={{ display: 'block' }}>A separate population from closed positions</small></th>
          <td className="r tnum" colSpan={columns.length}>{resolved ? `${resolved.wins} of ${count(resolved.eligibleCount, 'verified settlement')} in your favour${resolved.winRate != null ? ` (${Math.round(resolved.winRate * 100)}%)` : ''}${resolved.excludedCount ? `, ${resolved.excludedCount} unverified` : ''}` : '—'}</td></tr>
      </tbody>
    </table></div>
    <div className="foot"><span className="t3">{r.historyCoverage.notDeclared ? `${count(r.historyCoverage.notDeclared, 'closed position')} on accounts whose earlier history isn’t declared complete.` : 'Statistics use only eligible closed positions; nothing unknown is counted as zero.'}{r.openEpisodes ? ` ${count(r.openEpisodes, 'position')} still open.` : ''}</span>
      {onEpisodes && <Button size="sm" variant="ghost" onClick={onEpisodes}>Closed positions</Button>}</div>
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
  const [open, setOpen] = useState<Episode | null>(null)
  useEffect(() => { const t = setTimeout(() => setSearch(text.trim()), 300); return () => clearTimeout(t) }, [text])
  useEffect(() => setPage(0), [status, result, sort, search, sc.portfolioId, sc.from, sc.asOf, sc.asset, sc.venue])
  const [by, dir] = SORTS[status === 'Open' && sort === 'Closed, newest' ? 'Opened, newest' : sort]
  const q = query(sc, { status: status === 'Open' ? 'open' : 'closed', settlement: status === 'Payout pending' ? 'pending_payout' : null,
    result: status === 'Open' || result === 'All results' ? null : result === 'Break-even' ? 'breakeven' : (result.toLowerCase() as 'profitable' | 'losing' | 'excluded'),
    search: search || null, sort: by, direction: dir, offset: page * PAGE, limit: PAGE })
  const r = useRead(JSON.stringify(['episodes', sc.portfolioId, q]), () => readPositionEpisodes(sc.portfolioId, q))
  const pages = r.value ? Math.max(1, Math.ceil(r.value.total / PAGE)) : 1
  const money = (e: Episode) => (d: string | null | undefined) => native(d, e.asset)
  return <>
    {title && <div className="card-b"><p className="t3">Positions you have fully exited or held to settlement since {day(sc.from)}. Each entry-to-exit cycle is one row; a reopened position starts a new one.</p></div>}
    <div className="card-b res-tools">
      <Seg label="Position status" options={STATUS} value={status} onChange={setStatus} />
      {status !== 'Open' && <label className="tool">Result<select className="select" aria-label="Result" value={result} onChange={(e) => setResult(e.target.value as typeof result)}>{RESULT.map((x) => <option key={x}>{x}</option>)}</select></label>}
      <label className="tool">Sort<select className="select" aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as SortLabel)}>{(Object.keys(SORTS) as SortLabel[]).filter((k) => status !== 'Open' || !k.startsWith('Closed')).map((x) => <option key={x}>{x}</option>)}</select></label>
      <input className="text-input search-input" type="search" placeholder="Search markets" aria-label="Search markets" value={text} onChange={(e) => setText(e.target.value)} />
    </div>
    {!r.value ? <ReadState loading={r.loading} error={r.error} retry={r.retry} what="Positions" h={160} />
      : r.value.items.length === 0 ? <div className="card-b"><div className="empty"><p>{search ? `No position matches “${search}”.` : status === 'Open' ? 'No open positions.' : status === 'Payout pending' ? 'No settled position is waiting for a payout.' : 'No position closed in this period.'}</p></div></div>
      : <>
        <div className="dt-wrap"><table className="dt rec-table" aria-label={status === 'Open' ? 'Open position episodes' : 'Closed positions'}>
          <thead><tr><th scope="col">Market</th><th scope="col">{status === 'Open' ? 'Opened' : 'Held'}</th><th scope="col" className="r">Cost (with fees)</th><th scope="col" className="r">{status === 'Open' ? 'Realized so far' : 'Net result'}</th><th scope="col" className="r">Return on cost</th><th scope="col">Status</th></tr></thead>
          <tbody>{r.value.items.map((e) => <tr key={e.id}>
            <td className="mkt"><div className="mk"><PlatformBadge p={e.venue} /><div><button type="button" className="link" onClick={() => setOpen(e)}>{e.title ?? 'Unnamed market'}</button>
              <small className="t3" style={{ display: 'block' }}>{e.outcome ? `${e.outcome.toUpperCase()} · ` : ''}{venueName(e.venue)} · {e.asset}</small></div></div></td>
            <td className="tnum">{e.status === 'open' ? day(e.openedAt) : `${day(e.openedAt, { month: 'short', day: 'numeric' })} – ${day(e.closedAt)}`}<small className="t3" style={{ display: 'block' }}>{e.status === 'open' ? `${e.quantity} contracts` : e.opening === 'declared_opening' ? 'declared opening' : duration(e.durationMs)}</small></td>
            <td className="r tnum">{money(e)(e.feeInclusiveAcquisitionCost)}</td>
            <td className={cx('r tnum', tone(e.netRealized))}>{e.netRealized == null ? <span className="t3">{EXCLUSION[e.eligibility] ?? 'Unavailable'}</span> : signedMoney(money(e))(e.netRealized)}</td>
            <td className="r tnum">{e.status === 'open' ? '—' : pct(e.returnOnCost)}</td>
            <td>{e.status === 'open' ? 'Open' : CLOSING[e.closing ?? 'exit']}{PAYOUT[e.settlement.status] && <small className="t3" style={{ display: 'block' }}>{PAYOUT[e.settlement.status]}</small>}</td>
          </tr>)}</tbody>
        </table></div>
        <div className="foot"><span>{count(r.value.total, status === 'Open' ? 'open position' : 'position')}, page {page + 1} of {pages}</span>
          <span className="row"><Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</Button><Button size="sm" variant="ghost" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)}>Next</Button></span></div>
      </>}
    {open && <EpisodeDrawer portfolioId={sc.portfolioId} episode={open} asOf={sc.asOf} onClose={() => setOpen(null)} />}
  </>
}

/* ---------------- Episode detail ---------------- */

/** One episode: summary, lifecycle, its transactions (paginated, scoped to the episode) and the market reference
 *  history with the recorded executions at their own times and prices. */
export function EpisodeDrawer({ portfolioId, episode: listed, asOf, onClose }: { portfolioId: string; episode: Episode; asOf: string; onClose: () => void }) {
  // List rows carry no events; the detail read returns the same episode with its posted lifecycle.
  const full = useRead(`episode:${portfolioId}:${listed.id}:${asOf}`, () => readLivePositionTransactions(portfolioId, listed.instrument, listed.account, fetch, asOf, { episode: listed.id, limit: 1 })
    .then((r) => r.episodes.find((x) => x.id === listed.id) ?? null))
  const e: Episode = full.value ? { ...listed, events: full.value.events } : listed
  const lifecycle = full.loading ? <p className="t3 dd-note">Loading lifecycle…</p>
    : full.error ? <Callout tone="warn">Lifecycle could not be loaded. {full.error} <Button size="sm" onClick={full.retry}>Retry</Button></Callout>
    : <Lifecycle events={e.events} asset={e.asset} />
  const m = (d: string | null | undefined) => native(d, e.asset)
  const summary: Fact[] = [
    { label: 'Status', value: e.status === 'open' ? 'Open' : CLOSING[e.closing ?? 'exit'], foot: PAYOUT[e.settlement.status] || undefined },
    { label: 'Opened', value: instant(e.openedAt), foot: e.opening === 'declared_opening' ? 'declared opening, acquisition time not recorded' : e.opening === 'complete_set_conversion' ? 'from a complete-set split' : undefined },
    { label: 'Closed', value: e.closedAt ? instant(e.closedAt) : 'Still open' },
    ...(e.status === 'closed' && e.opening === 'recorded_entry' ? [{ label: 'Holding period', value: duration(e.durationMs) }] : []),
    { label: 'Net realized', value: signedMoney(m)(e.netRealized), tone: tone(e.netRealized), foot: e.netRealized == null && e.status === 'closed' ? EXCLUSION[e.eligibility] : 'after fees' },
    { label: 'Return on cost', value: pct(e.returnOnCost), foot: 'net result ÷ cost with fees' },
  ]
  const performance: Fact[] = [
    { label: 'Acquisition cost, before fees', value: m(e.grossAcquisitionCost) },
    { label: 'Acquisition cost, with fees', value: m(e.feeInclusiveAcquisitionCost) },
    { label: e.closing === 'settlement' ? 'Exit proceeds and payout' : 'Exit proceeds', value: m(e.exitProceeds) },
    { label: 'Acquisition · exit fees', value: `${m(e.acquisitionFees)} · ${m(e.exitFees)}` },
    { label: 'Gross realized', value: signedMoney(m)(e.grossRealized), tone: tone(e.grossRealized) },
    { label: 'Net realized', value: signedMoney(m)(e.netRealized), tone: tone(e.netRealized) },
    { label: 'Entries · exits', value: `${e.entries} · ${e.exits}` },
    { label: 'Contracts acquired · released', value: `${e.acquiredQuantity} · ${e.releasedQuantity}` },
  ]
  const model: DeepDiveModel = {
    header: <><PlatformBadge p={e.venue} />{e.outcome && <Chip>{e.outcome.toUpperCase()}</Chip>}<Chip>{e.asset}</Chip>{e.amountEvidence.includes('hypothetical') && <Chip tone="info">Hypothetical Sample</Chip>}
      <span className="spacer" /><span className="t3">{e.status === 'open' ? `${e.quantity} contracts held` : `Closed ${day(e.closedAt)}`}</span></>,
    summary: { facts: summary, body: <><h5 className="caps">Lifecycle</h5>{lifecycle}</> },
    performance: { facts: performance, body: <p className="t3 dd-note">Results of this entry-to-exit cycle only, from the posted ledger. Earlier or later cycles in the same market are separate positions.{e.amountEvidence.length ? ` Amounts: ${e.amountEvidence.map((x) => EVIDENCE_LABEL[x].toLowerCase()).join(', ')}.` : ''}</p> },
    transactions: { body: <PositionLedger portfolioId={portfolioId} instrument={e.instrument} account={e.account} asset={e.asset} asOf={asOf} episode={e.id} /> },
    market: { body: <><h5 className="caps">Executions on the reference price</h5>{full.value ? <ExecutionChart episode={e} asOf={asOf} /> : lifecycle}</> },
    exposure: { facts: [{ label: 'Platform', value: venueName(e.venue) }, { label: 'Category', value: e.category ?? 'No category' }, { label: 'Settlement asset', value: e.asset }],
      body: <p className="t3 dd-note">{e.status === 'open' ? 'Current exposure, related events and cross-venue overlap are in Portfolio risk.' : 'This position no longer carries market exposure.'}</p> },
    settlement: e.settlement.status === 'not_held_to_settlement' ? (e.status === 'open' ? 'Not settled yet.' : 'Exited before settlement.') : { facts: [
      ...(e.settlement.resolvedAt ? [{ label: 'Resolved', value: instant(e.settlement.resolvedAt) }] : []),
      { label: 'Payout due', value: m(e.settlement.entitled) },
      { label: 'Paid', value: m(e.settlement.paid), foot: e.settlement.paidAt ? day(e.settlement.paidAt) : undefined },
      { label: 'Pending', value: m(e.settlement.pending) },
    ], body: <p className="t3 dd-note">The result is recognized when the position settles; the payout itself moves cash and adds no result.</p> },
  }
  return (
    <Drawer title={episodeTitle(e)} sub={`${venueName(e.venue)} · ${e.status === 'open' ? 'Open position' : 'Closed position'}`} onClose={onClose} size="research">
      <PositionDeepDive m={model} />
    </Drawer>
  )
}

export function Lifecycle({ events, asset }: { events: EpisodeEvent[]; asset: string }) {
  if (!events.length) return <p className="t3 dd-note">No posted lifecycle events.</p>
  return <ol className="plain-list ep-life">{events.map((x, k) => {
    const q = num(x.quantityDelta) ?? 0
    return <li key={x.eventId + k}><span className="tnum t3">{instant(x.at)}</span>
      <span><b>{EVENT_LABEL[x.type] ?? x.type.replaceAll('_', ' ')}</b>{q !== 0 && ` ${q > 0 ? '+' : '−'}${Math.abs(q)} contracts`}{x.price != null && (x.type === 'buy' || x.type === 'sell') ? ` at ${x.price}` : x.type === 'settlement' && x.price != null ? ` at ${x.price} per contract` : ''}
        {x.evidence === 'hypothetical' && <small className="t3"> hypothetical</small>}</span>
      <span className={cx('r tnum', tone(x.realized))}>{x.realized != null ? signedMoney((d) => native(d, asset))(x.realized) : ''}</span></li>
  })}</ol>
}

/** Reference history of the episode's market with the recorded executions drawn at their own time and execution price.
 *  A marker is never drawn at a substitute price; a settlement marker uses the settlement rate. */
function ExecutionChart({ episode: e, asOf }: { episode: Episode; asOf: string }) {
  const [h, setH] = useState<HistoryResult | 'none' | 'error' | null>(null)
  const start = new Date(Date.parse(e.openedAt) - DAY_MS).toISOString()
  const endT = Math.min(Date.parse(asOf), Date.parse(e.lastActivityAt) + DAY_MS)
  const end = new Date(endT).toISOString()
  useEffect(() => {
    let live = true
    setH(null)
    const canonical = e.market ? readLiveMarket(e.market).then((md) => (md.identity.kind === 'canonical' ? e.instrument : md.outcomes.find((o) => o.id === e.instrument)?.canonicalInstrumentId ?? null)) : Promise.resolve(null)
    canonical.then((id): Promise<HistoryResult | 'none'> => id ? collectHistory({ instrumentId: id, from: start, through: end }, (body) => backendRequest('market-references/history', body) as Promise<HistoryPageDto>, 4) : Promise.resolve('none' as const))
      .then((r) => live && setH(r), () => live && setH('error'))
    return () => { live = false }
  }, [e.market, e.instrument, start, end])
  const marks = useMemo(() => e.events.filter((x) => x.price != null && (x.type === 'buy' || x.type === 'sell' || x.type === 'settlement'))
    .map((x) => ({ t: Date.parse(x.at), price: num(x.price)!, type: x.type, hypothetical: x.evidence === 'hypothetical', at: x.at, q: x.quantityDelta })), [e.events])
  const [hot, setHot] = useState<number | null>(null)
  if (h === null) return <div className="skeleton" style={{ height: 160 }} aria-busy="true" />
  const obs = h === 'none' || h === 'error' ? [] : h.observations.map((o) => ({ t: Date.parse(o.observedAt), price: o.price }))
  const W = 640, H = 200, P = { l: 40, r: 12, t: 10, b: 24 }
  const t0 = Date.parse(start), t1 = endT
  const X = (t: number) => P.l + ((t - t0) / Math.max(1, t1 - t0)) * (W - P.l - P.r), Y = (v: number) => P.t + (1 - v) * (H - P.t - P.b)
  const line = obs.map((o, k) => `${k ? 'L' : 'M'}${X(o.t).toFixed(1)},${Y(o.price).toFixed(1)}`).join('')
  const hotMark = hot == null ? null : marks[hot]
  return <div className="chart exec-chart">
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="group" aria-label="Market reference price with recorded executions">
      <g className="axis"><line x1={P.l} x2={W - P.r} y1={Y(0)} y2={Y(0)} /><text x={P.l - 6} y={Y(1) + 4} textAnchor="end">1.00</text><text x={P.l - 6} y={Y(0.5) + 4} textAnchor="end">0.50</text><text x={P.l - 6} y={Y(0) + 4} textAnchor="end">0.00</text>
        <text x={P.l} y={H - 6}>{day(start, { month: 'short', day: 'numeric' })}</text><text x={W - P.r} y={H - 6} textAnchor="end">{day(end, { month: 'short', day: 'numeric' })}</text></g>
      {line && <path d={line} className="ref-line" />}
      {marks.map((x, k) => {
        const cxv = X(x.t), cy = Y(Math.max(0, Math.min(1, x.price))), label = `${EVENT_LABEL[x.type]} ${x.q.replace('-', '')} at ${x.price} on ${instant(x.at)}${x.hypothetical ? ', hypothetical' : ''}`
        const common = { tabIndex: 0, role: 'img', 'aria-label': label, onPointerEnter: () => setHot(k), onPointerLeave: () => setHot(null), onFocus: () => setHot(k), onBlur: () => setHot(null) }
        return x.type === 'settlement' ? <rect key={k} x={cxv - 5} y={cy - 5} width={10} height={10} transform={`rotate(45 ${cxv} ${cy})`} className="mk-settle" {...common} />
          : <circle key={k} cx={cxv} cy={cy} r={hot === k ? 6 : 5} className={x.type === 'buy' ? 'mk-buy' : 'mk-sell'} {...common} />
      })}
    </svg>
    <div className="legend-row t3"><span><i className="lg-ref" /> Reference price</span><span><i className="lg-buy" /> Buy</span><span><i className="lg-sell" /> Sell</span>{marks.some((x) => x.type === 'settlement') && <span><i className="lg-settle" /> Settlement</span>}</div>
    <div className="t3 tm-readout" aria-live="polite">{hotMark ? `${EVENT_LABEL[hotMark.type]} ${hotMark.q.replace('-', '')} contracts at ${hotMark.price}, ${instant(hotMark.at)}${hotMark.hypothetical ? ' (hypothetical Sample execution)' : ''}` : 'Markers are recorded executions at their own time and price.'}</div>
    {(h === 'none' || h === 'error' || obs.length === 0) && <p className="t3 dd-note">{h === 'error' ? 'The reference history couldn’t be read; executions are shown alone.' : 'No recorded reference observations in this window; executions are shown alone.'}</p>}
    {h !== 'none' && h !== 'error' && (h.partial || h.incomplete) && <p className="t3 dd-note">Reference history covers part of this window. Nothing is filled between observations.</p>}
  </div>
}

/* ---------------- Daily realized P&L calendar ---------------- */

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const monthOf = (t: string) => t.slice(0, 7)
const shift = (m: string, by: number) => { const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + by, 1)); return d.toISOString().slice(0, 7) }

/** Daily net realized P&L (after fees) for one UTC month. Realized results only: a day without postings is empty, a
 *  day with executions but nothing realized says so, and a day with an unknown result is marked incomplete. */
export function RealizedCalendarCard({ sc, first }: { sc: Scope; first: string | null }) {
  const last = monthOf(sc.asOf), earliest = first ? monthOf(first) : last
  const [month, setMonth] = useState(last)
  const [sel, setSel] = useState<string | null>(null)
  useEffect(() => { setMonth(last); setSel(null) }, [last, sc.portfolioId])
  const whole = !sc.asset
  const r = useRead(JSON.stringify(['calendar', sc.portfolioId, month, sc.asOf, sc.asset, sc.currency, sc.venue]), () => readRealizedCalendar(sc.portfolioId, { month, asOf: sc.asOf, asset: sc.asset, currency: whole ? sc.currency : null, venue: sc.venue ?? null }))
  const c = r.value
  // One unit per calendar: the reporting currency for the whole portfolio, the asset for one settlement asset.
  const unit: Money = whole ? (d) => (num(d) == null ? 'Unavailable' : reporting(num(d)!, sc.currency)) : (d) => native(d, sc.asset!)
  const dayValue = (d: { assets: { netRealized: string | null; reporting: { netRealized: string | null } | null; status: string }[] }) => {
    if (d.assets.every((a) => a.status === 'executions_without_realization')) return { v: null, state: 'activity' as const }
    const values = d.assets.filter((a) => a.status !== 'executions_without_realization').map((a) => (whole ? a.reporting?.netRealized ?? null : a.netRealized))
    // A missing reference or an unknown posting leaves the day's total unavailable rather than a partial sum.
    const incomplete = d.assets.some((a) => a.status === 'incomplete') || values.some((x) => x == null)
    return { v: incomplete ? null : String(values.reduce((s, x) => s + (num(x) ?? 0), 0)), state: incomplete ? 'incomplete' as const : 'complete' as const }
  }
  const byDay = new Map((c?.days ?? []).map((d) => [d.day, d]))
  const startDow = (new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1, 1)).getUTCDay() + 6) % 7
  const days = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate()
  const cells = [...Array(startDow).fill(null), ...Array.from({ length: days }, (_, k) => `${month}-${String(k + 1).padStart(2, '0')}`)]
  const total = c ? (whole ? c.reporting?.netRealized ?? null : c.totals[0]?.completeness === 'complete' ? c.totals[0].netRealized : null) : null
  const selected = sel ? byDay.get(sel) : undefined
  const label = new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  return (
    <Card id="pnl-calendar" flush>
      <CardHeader title="Daily realized P&L" sub={`Net of fees, UTC days${whole ? `, in ${sc.currency}` : `, in ${sc.asset}`}`} info="Realized results posted each UTC day: exits, settlements (recognized once, when the position settles; the later payout adds nothing), complete-set conversions and standalone fees. Unrealized changes aren’t included, so this isn’t total daily P&L." />
      <div className="card-b res-tools cal-nav">
        <Button size="sm" variant="ghost" aria-label="Previous month" disabled={month <= earliest} onClick={() => { setMonth((m) => shift(m, -1)); setSel(null) }}>Previous</Button>
        <b className="cal-month">{label}</b>
        <Button size="sm" variant="ghost" aria-label="Next month" disabled={month >= last} onClick={() => { setMonth((m) => shift(m, 1)); setSel(null) }}>Next</Button>
        {c && <span className="t3">Month: {total != null ? <b className={tone(total)}>{signedMoney(unit)(total)}</b>
          : !c.totals.some((t) => t.realizedDays) ? <b>{c.days.length ? 'Nothing realized' : 'No activity'}</b>
            : <><b>Incomplete in {whole ? sc.currency : sc.asset}</b>{' · '}{c.totals.filter((t) => t.realizedDays).map((t) => `${signedMoney((x) => native(x, t.asset))(t.netRealized)}${t.completeness !== 'complete' ? ' known' : ''}`).join(' · ')}</>}</span>}
      </div>
      {!c ? <ReadState loading={r.loading} error={r.error} retry={r.retry} what="The calendar" h={220} />
        : <div className="card-b">
          <div className="cal-grid" role="grid" aria-label={`Daily realized P&L, ${label}`}>
            {WEEK.map((w) => <div key={w} className="cal-wd t3" role="columnheader">{w}</div>)}
            {cells.map((d, k) => {
              if (!d) return <div key={'x' + k} className="cal-cell empty" aria-hidden="true" />
              const entry = byDay.get(d), future = d > sc.asOf.slice(0, 10)
              const dv = entry ? dayValue(entry) : null
              const n = num(dv?.v)
              const desc = !entry ? 'no recorded activity' : dv!.state === 'activity' ? 'executions, nothing realized' : `${dv!.v == null ? 'result in the day breakdown' : signedMoney(unit)(dv!.v)}${dv!.state === 'incomplete' ? ', incomplete' : ''}`
              return <button key={d} type="button" role="gridcell" className={cx('cal-cell', entry && 'has', n != null && n > 0 && 'gain', n != null && n < 0 && 'loss', sel === d && 'on', dv?.state === 'incomplete' && 'partial')}
                disabled={!entry || future} aria-pressed={sel === d} aria-label={`${day(d)}: ${desc}`} onClick={() => setSel(sel === d ? null : d)}>
                <span className="cal-d">{+d.slice(8)}</span>
                {entry && <span className={cx('cal-v tnum', dv!.state !== 'activity' && dv!.v == null && 'cal-v-words')}>{dv!.state === 'activity' ? '·' : dv!.v == null ? 'See day' : <><span className="cal-v-full">{signedMoney(unit)(dv!.v)}</span><span className="cal-v-short" aria-hidden="true">{shortSigned(dv!.v)}</span></>}</span>}
                {dv?.state === 'incomplete' && <span className="cal-flag" aria-hidden="true">partial</span>}
              </button>
            })}
          </div>
          {c.days.length === 0 && <p className="t3 comp-denom">No executions or realized results in {label}.</p>}
          {whole && c.reporting && c.reporting.missingReference > 0 && <p className="t3 comp-denom">Days marked partial have a result without a {sc.currency} reference at its time; open the day for its amounts in each settlement asset.</p>}
          {c.historyCoverage.declaredComplete < c.historyCoverage.total && <p className="t3 comp-denom">Some accounts’ earlier history isn’t declared complete, so days before their first record may be missing.</p>}
          {selected && <CalendarDay sc={sc} d={selected} unit={unit} whole={whole} />}
        </div>}
    </Card>
  )
}

function CalendarDay({ sc, d, unit, whole }: { sc: Scope; d: { day: string; assets: import('../../data/live/episodes').CalendarAsset[] }; unit: Money; whole: boolean }) {
  const from = new Date(Date.parse(`${d.day}T00:00:00.000Z`) - 1).toISOString()
  const end = `${d.day}T23:59:59.999Z`
  const asOf = end < sc.asOf ? end : sc.asOf
  const r = useRead(JSON.stringify(['cal-episodes', sc.portfolioId, d.day, sc.asset, sc.venue, asOf]), () => readPositionEpisodes(sc.portfolioId, { from, asOf, asset: sc.asset, venue: sc.venue ?? null, limit: 50 }))
  const [open, setOpen] = useState<Episode | null>(null)
  return <div className="cal-day" aria-live="polite">
    <h4 className="comp-h">{day(d.day, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</h4>
    <dl className="conc-stats res-counts">{d.assets.map((a) => <div key={a.asset}><dt>{a.asset}{whole && a.reporting?.netRealized != null ? ` (${unit(a.reporting.netRealized)})` : ''}</dt>
      <dd className={tone(a.netRealized)}>{a.status === 'executions_without_realization' ? `${count(a.executions, 'execution')}, nothing realized` : `${signedMoney((x) => native(x, a.asset))(a.netRealized)}`}
        <small className="t3" style={{ display: 'block' }}>{a.status !== 'executions_without_realization' ? `Trading ${native(a.trading, a.asset)} · settlement ${native(a.settlement, a.asset)} · fees and other ${native(a.other, a.asset)}` : ''}{a.unknownPostings ? ` · ${count(a.unknownPostings, 'posting')} with an unknown result` : ''}{a.executions && a.status !== 'executions_without_realization' ? ` · ${count(a.executions, 'execution')}` : ''}</small></dd></div>)}</dl>
    {!r.value ? (r.loading ? <div className="skeleton" style={{ height: 60 }} aria-busy="true" /> : <p className="unavailable">Positions closed this day couldn’t be loaded. <button type="button" className="link" onClick={r.retry}>Try again</button></p>)
      : r.value.items.length === 0 ? <p className="t3">No position closed this day; the result comes from partial exits, settlements of still-open positions or fees.</p>
        : <><p className="t3">{count(r.value.total, 'position')} closed this day:</p><ul className="plain-list">{r.value.items.map((e) => <li key={e.id}><button type="button" className="list-row list-btn" onClick={() => setOpen(e)}>
          <span>{episodeTitle(e)} <small className="t3">{venueName(e.venue)}</small></span><span className={cx('r tnum', tone(e.netRealized))}>{signedMoney((x) => native(x, e.asset))(e.netRealized)}</span></button></li>)}</ul></>}
    {open && <EpisodeDrawer portfolioId={sc.portfolioId} episode={open} asOf={sc.asOf} onClose={() => setOpen(null)} />}
  </div>
}
