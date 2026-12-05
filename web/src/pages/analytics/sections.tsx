/* Analytics sections built on lib/analytics.ts: returns and drawdown, calendar-month returns, grouped attribution, the
   trade-pattern explorer and trade analysis. Every section keeps the page's period and platform scope, drills down to
   the trades behind a figure, and shows a metric as unavailable (with its reason) rather than estimating it. */
import { useMemo, useState } from 'react'
import { InfoTip } from '../../components/overlays'
import { Card, CardHeader, Chip, Seg, Tabs, cx } from '../../components/ui'
import { PLATFORM_NAME } from '../../data/labels'
import type { ClosedTrade } from '../../data/types'
import { activityByMonth, attributionBridge, byMarket, cohorts, COHORT_DIMS, feeBurden, marketKey, returnDistribution, type Cohort, type CohortDim, type QualityMetric } from '../../lib/analytics'
import { fmtDate, insights, tradeGross, tradeNet, type PeriodStats } from '../../lib/finance'
import { fmt, kfmt, pct, sfmt } from '../../lib/format'
import { HELP } from '../../lib/help'
import { Waterfall } from '../../components/Waterfall'
import { accountName } from '../../lib/useWorkspace'
import { count } from '../../lib/text'

type Open = (title: string, trades: ClosedTrade[]) => void
const spct = (v: number, d = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${pct(Math.abs(v) * 100, d)}`
const SMALL = 30

/** A quality-labelled metric: its value, or "Unavailable" with the reason. Estimates say so. */
export function MetricValue({ m, f }: { m: QualityMetric; f: (v: number) => string }) {
  if (m.value == null) return <span className="t3" title={m.reason ?? undefined}>Unavailable</span>
  return <>{f(m.value)}{m.quality === 'estimate' && <small className="t3"> est.</small>}</>
}

const ATTR_BY = ['Category', 'Platform', 'Market', 'Side'] as const
type AttrBy = (typeof ATTR_BY)[number] | 'Account'
export function AttributionCard({ stats, open, initial }: { stats: PeriodStats; open: Open; initial: AttrBy }) {
  const [by, setBy] = useState<AttrBy>(initial)
  // Account grouping only when trades carry their account.
  const byOptions = (stats.trades.some((t) => t.accountId) ? [...ATTR_BY, 'Account'] : [...ATTR_BY]) as AttrBy[]
  const [all, setAll] = useState(false)
  const groups = useMemo(() => {
    const m = new Map<string, ClosedTrade[]>()
    for (const t of stats.trades) { const k = by === 'Category' ? t.category : by === 'Platform' ? PLATFORM_NAME[t.platform] : by === 'Market' ? marketKey(t) : by === 'Account' ? (t.accountId ? accountName(t.accountId) : 'Unknown account') : t.side; m.set(k, [...(m.get(k) ?? []), t]) }
    return [...m.entries()].map(([key, ts]) => ({ key, label: by === 'Market' ? ts[0].market : key, sub: by === 'Market' ? PLATFORM_NAME[ts[0].platform] : null, trades: ts, gross: ts.reduce((a, t) => a + tradeGross(t), 0), fees: ts.reduce((a, t) => a + t.fees, 0), net: ts.reduce((a, t) => a + tradeNet(t), 0) })).sort((a, b) => b.net - a.net)
  }, [stats, by])
  const ranked = by === 'Market' ? [...groups].sort((a, b) => Math.abs(b.net) - Math.abs(a.net)) : groups
  const shown = by === 'Market' && !all ? ranked.slice(0, 12) : ranked
  const maxAbs = Math.max(1, ...shown.map((g) => Math.abs(g.net)))
  const estFees = stats.trades.some((t) => !t.feeKnown)
  return (
    <Card id="attribution" flush>
      <CardHeader pad title="Attribution" info={HELP.attribution} />
      {stats.trades.length + Math.abs(stats.unrealizedChange) > 0 && <div className="card-b attr-bridge"><Waterfall label="Net P&L bridge" steps={attributionBridge(stats)} fmt={(v) => sfmt(v)} yFmt={kfmt} /></div>}
      <div className="attr-tools"><span className="t3">Realized by</span><Seg label="Group by" options={byOptions} value={by} onChange={setBy} /></div>
      {groups.length === 0 ? <div className="empty"><p>No trades closed in this period.</p></div> : (
        <div className="dt-wrap"><table className="dt attr-t">
          <thead><tr><th scope="col">{by}</th><th scope="col" className="r">Trades</th><th scope="col" className="r">Before fees</th><th scope="col" className="r">Fees{estFees && <small className="t3"> (incl. est.)</small>}</th><th scope="col" className="r">Realized</th><th scope="col" aria-label="Share" /></tr></thead>
          <tbody>
            {shown.map((g) => (
              <tr key={g.key} className="clickable" tabIndex={0} aria-label={`${g.label}: ${sfmt(g.net)} realized across ${count(g.trades.length, 'trade')}. View trades`}
                onClick={() => open(`${g.label} closed trades`, g.trades)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); open(`${g.label} closed trades`, g.trades) } }}>
                <td className="mkt">{g.label}{g.sub && <small className="t3 cell-sub">{g.sub}</small>}</td><td className="r t2">{g.trades.length}</td><td className="r t2">{sfmt(g.gross)}</td><td className="r t3">{fmt(g.fees)}</td>
                <td className={cx('r', g.net >= 0 ? 'gain' : 'loss')}>{sfmt(g.net)}</td>
                <td className="attr-bar"><i className={g.net >= 0 ? 'pos' : 'neg'} style={{ width: `${(Math.abs(g.net) / maxAbs) * 100}%` }} /></td>
              </tr>))}
            {by === 'Market' && ranked.length > 12 && <tr><td colSpan={6}><button type="button" className="link" onClick={() => setAll((x) => !x)}>{all ? 'Show top 12' : `Show all ${ranked.length} markets`}</button></td></tr>}
          </tbody>
          <tfoot>
            <tr><th scope="row">Realized</th><td className="r t2">{stats.trades.length}</td><td className="r t2">{sfmt(stats.realized + stats.trades.reduce((a, t) => a + t.fees, 0))}</td><td className="r t3">{fmt(stats.trades.reduce((a, t) => a + t.fees, 0))}</td><td className={cx('r', stats.realized >= 0 ? 'gain' : 'loss')}>{sfmt(stats.realized)}</td><td /></tr>
            <tr><th scope="row">Change in unrealized</th><td /><td /><td className="r t3">{stats.openFillFees > 0 ? fmt(stats.openFillFees) : ''}</td><td className={cx('r', stats.unrealizedChange >= 0 ? 'gain' : 'loss')}>{sfmt(stats.unrealizedChange)}</td><td /></tr>
            <tr><th scope="row">Net P&amp;L</th><td /><td /><td /><td className={cx('r', stats.netPnl >= 0 ? 'gain' : 'loss')}>{sfmt(stats.netPnl)}</td><td /></tr>
          </tfoot>
        </table></div>)}
    </Card>
  )
}

const METRICS = ['Net P&L', 'Return on entry', 'Win rate', 'Trades', 'Fees'] as const
type PatternMetric = (typeof METRICS)[number]
const metricOf = (c: Cohort, m: PatternMetric): number | null => (m === 'Net P&L' ? c.net : m === 'Return on entry' ? c.returnOnEntry : m === 'Win rate' ? c.winRate : m === 'Trades' ? c.n : c.fees)
const fmtMetric = (v: number, m: PatternMetric) => (m === 'Net P&L' ? sfmt(v) : m === 'Return on entry' ? spct(v, 0) : m === 'Win rate' ? pct(v * 100, 0) : m === 'Trades' ? String(v) : fmt(v))

export function PatternExplorer({ trades, open, scope }: { trades: ClosedTrade[]; open: Open; scope: string }) {
  const [dim, setDim] = useState<CohortDim>('Entry price')
  const [metric, setMetric] = useState<PatternMetric>('Net P&L')
  const [filter, setFilter] = useState('all')
  // One optional filter, applied before grouping. Options come from the trades in scope.
  const options = useMemo(() => [
    ...[...new Set(trades.map((t) => t.side))].map((v) => [`side:${v}`, `${v} trades`]),
    ...[...new Set(trades.map((t) => t.platform))].map((v) => [`platform:${v}`, PLATFORM_NAME[v]]),
    ...[...new Set(trades.map((t) => t.category))].sort().map((v) => [`category:${v}`, v]),
  ], [trades])
  const filtered = useMemo(() => {
    if (filter === 'all') return trades
    const [k, v] = filter.split(':')
    return trades.filter((t) => (k === 'side' ? t.side : k === 'platform' ? t.platform : t.category) === v)
  }, [trades, filter])
  const cs = useMemo(() => cohorts(filtered, dim), [filtered, dim])
  const early = dim === 'Exit type' ? insights(filtered).earlyExits : null
  const small = cs.some((c) => (c.resolved || c.n) < SMALL)
  const fLabel = options.find(([k]) => k === filter)?.[1]
  const title = (c: Cohort) => `${dim}: ${c.label}${fLabel ? `, ${fLabel}` : ''}`
  const vals = cs.map((c) => metricOf(c, metric))
  const maxAbs = Math.max(1e-9, ...vals.map((v) => Math.abs(v ?? 0)))
  const signed = metric === 'Net P&L' || metric === 'Return on entry'
  return (
    <div className="research-view">
      <div className="res-tools"><span className="row pat-controls">{small && <Chip tone="warn">Limited sample size</Chip>}
          <select className="select" aria-label="Group trades by" value={dim} onChange={(e) => setDim(e.target.value as CohortDim)}>{COHORT_DIMS.map((d) => <option key={d}>{d}</option>)}</select>
          <select className="select" aria-label="Only include" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="all">All trades</option>{options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></span></div>
      {cs.length === 0 ? <div className="empty"><p>No trades closed in this period{fLabel ? ` for ${fLabel}` : ''}.</p></div> : (<>
        <div className="card-b pat-chart">
          <Seg label="Chart metric" options={METRICS} value={metric} onChange={setMetric} />
          <div className="pat-bars" role="list" aria-label={`${metric} by ${dim.toLowerCase()}`}>
            {cs.map((c, i) => { const v = vals[i]; return (
              <button type="button" role="listitem" key={c.key} className="pat-bar hoverable" onClick={() => open(title(c), c.trades)}
                aria-label={`${c.label}: ${v == null ? 'unavailable' : fmtMetric(v, metric)}. View trades`}>
                <span className="t2 pat-l">{c.label}</span>
                <span className={cx('pat-track', signed && 'signed')}>{v != null && <i className={cx(signed && (v >= 0 ? 'pos' : 'neg'))} style={{ width: `${(Math.abs(v) / maxAbs) * (signed ? 50 : 100)}%`, ...(signed ? (v >= 0 ? { left: '50%' } : { right: '50%' }) : {}) }} />}</span>
                <span className={cx('r', signed && v != null && (v >= 0 ? 'gain' : 'loss'), v == null && 't3')}>{v == null ? 'No data' : fmtMetric(v, metric)}</span>
              </button>) })}
          </div>
        </div>
        <div className="dt-wrap"><table className="dt">
          <thead><tr><th scope="col">{dim === 'Position size' ? 'Entry notional' : dim}</th><th scope="col" className="r">Trades</th><th scope="col" className="r">Resolved</th><th scope="col">{dim === 'Entry price' ? 'Resolved win rate vs. entry price' : 'Resolved win rate'}</th><th scope="col" className="r">Return on entry</th><th scope="col" className="r">Avg gain</th><th scope="col" className="r">Avg loss</th><th scope="col" className="r">Fees</th><th scope="col" className="r">Net P&amp;L</th></tr></thead>
          <tbody>{cs.map((c) => (
            <tr key={c.key} className="clickable" tabIndex={0} aria-label={`${c.label}: ${count(c.n, 'trade')}, ${sfmt(c.net)}. View trades`}
              onClick={() => open(title(c), c.trades)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); open(title(c), c.trades) } }}>
              <td className="mkt">{c.label}</td><td className="r t2">{c.n}</td><td className="r t2">{c.resolved}</td>
              <td>{c.winRate == null ? <span className="t3">No resolved trades</span> : c.impliedWinRate != null
                ? <div className="cal"><div className="a" style={{ width: `${c.winRate * 100}%` }} /><div className="m" style={{ left: `${c.impliedWinRate * 100}%` }} /><span>{pct(c.winRate * 100, 0)} <span className="t3">vs {pct(c.impliedWinRate * 100, 0)}</span></span></div>
                : pct(c.winRate * 100, 0)}</td>
              <td className="r">{c.returnOnEntry == null ? <span className="t3">—</span> : spct(c.returnOnEntry, 0)}</td>
              <td className="r t2">{c.avgGain == null ? '—' : fmt(c.avgGain)}</td><td className="r t2">{c.avgLoss == null ? '—' : fmt(c.avgLoss)}</td>
              <td className="r t3">{fmt(c.fees)}</td><td className={cx('r', c.net >= 0 ? 'gain' : 'loss')}>{sfmt(c.net)}</td></tr>))}</tbody>
        </table></div></>)}
      {early && <div className="foot"><span>In hindsight, {early.missed} of {count(early.n, 'exit')} before resolution later resolved in your favour, worth about {fmt(early.leftOnTable)} more if held.</span><span>{scope}</span></div>}
    </div>
  )
}

export function TradeAnalysis({ trades, open, openOne }: { trades: ClosedTrade[]; open: Open; openOne: (t: ClosedTrade) => void }) {
  const [side, setSide] = useState<'Largest gains' | 'Largest losses'>('Largest gains')
  const [mSort, setMSort] = useState<'Realized' | 'Trades' | 'Fees'>('Realized')
  const [allMarkets, setAllMarkets] = useState(false)
  const [view, setView] = useState<'Largest results' | 'By market' | 'Distribution' | 'Activity'>('Largest results')
  const sorted = [...trades].sort((a, b) => tradeNet(b) - tradeNet(a))
  const full = side === 'Largest gains' ? sorted.filter((t) => tradeNet(t) > 0) : [...sorted].reverse().filter((t) => tradeNet(t) < 0)
  const list = full.slice(0, 6)
  const dist = returnDistribution(trades), dmax = Math.max(1, ...dist.bins.map((b) => b.n))
  const act = activityByMonth(trades), burden = feeBurden(trades)
  const ranked = byMarket(trades).sort((a, b) => (mSort === 'Trades' ? b.n - a.n : mSort === 'Fees' ? b.fees - a.fees : Math.abs(b.net) - Math.abs(a.net)))
  const markets = allMarkets ? ranked : ranked.slice(0, 8)
  if (!trades.length) return <Card id="results"><div className="empty"><p>No trades closed in this period.</p></div></Card>
  return (
    <Card id="results" flush>
      <CardHeader pad title="Trade results" right={<Tabs label="Trade results view" options={['Largest results', 'By market', 'Distribution', 'Activity'] as const} value={view} onChange={setView} />} />
      {view === 'Largest results' && <div id="largest" className="res-block">
        <div className="res-tools">{<Tabs label="Largest results" options={['Largest gains', 'Largest losses'] as const} value={side} onChange={setSide} />}</div>
        <div className="card-b">{list.length === 0 ? <p className="t3">None in this period.</p> : list.map((t) => (
          <button type="button" key={t.id} className="list-row list-btn" onClick={() => openOne(t)}>
            <span className="trade-li"><b>{t.market}</b><small className="t3">{t.side}, {t.outcome === 'Closed early' ? 'sold' : t.outcome.toLowerCase()} {fmtDate(t.closed)}</small></span>
            <span className={cx('r', tradeNet(t) >= 0 ? 'gain' : 'loss')}>{sfmt(tradeNet(t), 2)}</span></button>))}
          {full.length > list.length && <button type="button" className="link more-link" onClick={() => open(side === 'Largest gains' ? 'All gains, largest first' : 'All losses, largest first', full)}>View all {full.length}</button>}</div>
      </div>}
      {view === 'Distribution' && <div id="distribution" className="res-block">
        <p className="t3 res-sub">Return on entry per closed trade</p>
        <div className="card-b">{dist.bins.map((b) => (
          <button type="button" key={b.label} className="dist-row hoverable" disabled={!b.n} onClick={() => open(`Trades returning ${b.label}`, b.trades)} aria-label={`${b.label}: ${count(b.n, 'trade')}${b.n ? '. View trades' : ''}`}>
            <span className="t2">{b.label}</span><span className="dist-bar"><i style={{ width: `${(b.n / dmax) * 100}%` }} /></span><span className="r t2">{b.n}</span><span className={cx('r', b.net >= 0 ? 'gain' : 'loss')}>{b.n ? sfmt(b.net) : ''}</span></button>))}
          {dist.excluded > 0 && <small className="t3">{count(dist.excluded, 'trade')} without an entry notional not shown</small>}
        </div>
      </div>}
      {view === 'By market' && <div id="by-market" className="res-block flush">
        <div className="res-tools">{<Seg label="Sort markets by" options={['Realized', 'Trades', 'Fees'] as const} value={mSort} onChange={setMSort} />}</div>
        <div className="dt-wrap"><table className="dt"><thead><tr><th scope="col">Market</th><th scope="col" className="r">Trades</th><th scope="col" className="r">Fees</th><th scope="col" className="r">Realized</th></tr></thead>
          <tbody>{markets.map((m) => <tr key={m.key} className="clickable" tabIndex={0} onClick={() => open(m.market, m.trades)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); open(m.market, m.trades) } }}>
            <td className="mkt">{m.market}<small className="t3 cell-sub">{PLATFORM_NAME[m.platform]}</small></td><td className="r t2">{m.n}</td><td className="r t3">{fmt(m.fees)}</td><td className={cx('r', m.net >= 0 ? 'gain' : 'loss')}>{sfmt(m.net)}</td></tr>)}</tbody></table></div>
        {ranked.length > 8 && <div className="foot"><button type="button" className="link" onClick={() => setAllMarkets((x) => !x)}>{allMarkets ? 'Show top 8' : `Show all ${ranked.length} markets`}</button><span /></div>}
      </div>}
      {view === 'Activity' && <div id="activity" className="res-block flush">
        <div className="res-tools"><span className="t3">Closed-trade activity</span>{<span className="t2 fee-burden">Fees <MetricValue m={burden} f={(v) => pct(v * 100, 2)} /> of entry notional{burden.reason === 'Includes estimated fees' && <InfoTip text="Some fees weren’t reported by the source and are estimated." />}</span>}</div>
        <div className="dt-wrap"><table className="dt"><thead><tr><th scope="col">Month</th><th scope="col" className="r">Closed trades</th><th scope="col" className="r">Entry notional</th><th scope="col" className="r">Fees</th><th scope="col" className="r">Realized</th></tr></thead>
          <tbody>{act.map((a) => <tr key={a.month} className="clickable" tabIndex={0} onClick={() => open(`Trades closed in ${fmtDate(`${a.month}-01`, { month: 'long', year: 'numeric' })}`, a.trades)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); open(`Trades closed in ${fmtDate(`${a.month}-01`, { month: 'long', year: 'numeric' })}`, a.trades) } }}>
            <td>{fmtDate(`${a.month}-01`, { month: 'short', year: 'numeric' })}</td><td className="r t2">{a.n}</td><td className="r t2">{kfmt(a.notional)}</td><td className="r t3">{fmt(a.fees)}</td><td className={cx('r', a.net >= 0 ? 'gain' : 'loss')}>{sfmt(a.net)}</td></tr>)}</tbody></table></div>
      </div>}
    </Card>
  )
}
