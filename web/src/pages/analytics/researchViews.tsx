/* Sample trading-research views that share their presentation with the backend portfolio: the cohort matrix (shared
   Heatmap), entry-price bands, YES/NO, maker/taker and trade results. Every figure comes from lib/analytics.ts cohorts
   over the closed trades in scope; nothing here is a forecast. */
import { useMemo, useState, type ReactNode } from 'react'
import { Heatmap } from '../../components/research/charts'
import { Chip, Seg, cx } from '../../components/ui'
import type { ClosedTrade } from '../../data/types'
import { ENTRY, cohorts, type Cohort, type CohortDim } from '../../lib/analytics'
import { isResolved, tradeNet } from '../../lib/finance'
import { fmt, pct, sfmt } from '../../lib/format'
import { count } from '../../lib/text'

type Open = (title: string, trades: ClosedTrade[]) => void
const spct = (v: number, d = 0) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${pct(Math.abs(v) * 100, d)}`

/* ---------- Matrix ---------- */
export const MATRIX_DIMS: CohortDim[] = ['Entry price', 'Holding period', 'Category', 'Side', 'Platform', 'Exit type', 'Liquidity role']
export const MATRIX_METRICS = ['Net P&L', 'Return on entry', 'Resolved win rate', 'Trades'] as const
type MatrixMetric = (typeof MATRIX_METRICS)[number]
const POPULATIONS = ['All closed', 'Resolved', 'Sold early'] as const
type Population = (typeof POPULATIONS)[number]
export const MIN_CELL = 5
const metricOf = (c: Cohort, m: MatrixMetric) => (m === 'Net P&L' ? c.net : m === 'Return on entry' ? c.returnOnEntry : m === 'Resolved win rate' ? c.winRate : c.n)
const sampleOf = (c: Cohort, m: MatrixMetric) => (m === 'Resolved win rate' ? c.resolved : c.n)
const sampleNoun = (m: MatrixMetric) => (m === 'Resolved win rate' ? 'resolved trade' : 'trade')
const fmtM = (v: number, m: MatrixMetric) => (m === 'Net P&L' ? sfmt(v) : m === 'Return on entry' ? spct(v) : m === 'Resolved win rate' ? pct(v * 100, 0) : String(v))
const inPopulation = (p: Population) => (t: ClosedTrade) => p === 'All closed' || (p === 'Resolved' ? isResolved(t) : !isResolved(t))

export function ResearchMatrix({ trades, open, lead }: { trades: ClosedTrade[]; open: Open; lead?: ReactNode }) {
  const [rowDim, setRow] = useState<CohortDim>('Entry price')
  const [colDim, setCol] = useState<CohortDim>('Holding period')
  const [metric, setMetric] = useState<MatrixMetric>('Net P&L')
  const [pop, setPop] = useState<Population>('All closed')
  const ts = useMemo(() => trades.filter(inPopulation(pop)), [trades, pop])
  const cols = useMemo(() => cohorts(ts, colDim), [ts, colDim])
  const rows = useMemo(() => cohorts(ts, rowDim).map((r) => ({ r, cells: new Map(cohorts(r.trades, colDim).map((c) => [c.key, c])) })), [ts, rowDim, colDim])
  const signed = metric === 'Net P&L' || metric === 'Return on entry'
  const tools = <div className="res-tools">
    {lead}
    <label className="tool">Rows<select className="select" value={rowDim} onChange={(e) => setRow(e.target.value as CohortDim)}>{MATRIX_DIMS.filter((d) => d !== colDim).map((d) => <option key={d}>{d}</option>)}</select></label>
    <label className="tool">Columns<select className="select" value={colDim} onChange={(e) => setCol(e.target.value as CohortDim)}>{MATRIX_DIMS.filter((d) => d !== rowDim).map((d) => <option key={d}>{d}</option>)}</select></label>
    <Seg label="Matrix metric" options={MATRIX_METRICS} value={metric} onChange={setMetric} />
    <Seg label="Population" options={POPULATIONS} value={pop} onChange={setPop} />
  </div>
  if (!ts.length) return <div className="research-view">{tools}<div className="empty"><p>{trades.length ? `No ${pop === 'Resolved' ? 'resolved' : 'sold-early'} trades in this selection.` : 'No trades closed in this period.'}</p></div></div>
  const anySparse = rows.some(({ cells }) => [...cells.values()].some((c) => sampleOf(c, metric) < MIN_CELL))
  return (
    <div className="research-view">
      {tools}
      <Heatmap label={`${rowDim} by ${colDim}`} rowHead={`${rowDim} \\ ${colDim}`} valueLabel={metric.toLowerCase()} scale={signed ? 'diverging' : 'sequential'} minN={MIN_CELL}
        rows={rows.map(({ r }) => ({ key: r.key, label: r.label }))} cols={cols.map((c) => ({ key: c.key, label: c.label }))}
        cell={(rk, ck) => {
          const cell = rows.find((x) => x.r.key === rk)?.cells.get(ck)
          if (!cell) return null
          const v = metricOf(cell, metric), n = sampleOf(cell, metric)
          const nText = metric === 'Resolved win rate' ? `${count(n, 'resolved trade')} of ${count(cell.n, 'trade')}` : count(cell.n, 'trade')
          return { value: v, n, display: v == null ? 'n/a' : fmtM(v, metric), sub: metric === 'Resolved win rate' ? `${n} of ${count(cell.n, 'trade')}` : count(cell.n, 'trade'), nText }
        }}
        onCell={(rk, ck) => { const r = rows.find((x) => x.r.key === rk); const c = r?.cells.get(ck); if (r && c) open(`${rowDim}: ${r.r.label}, ${colDim}: ${cols.find((x) => x.key === ck)?.label}`, c.trades) }}
        unit={`${sampleNoun(metric)}s`} />
      <div className="foot"><span>{anySparse ? <Chip tone="warn">{`Cells under ${count(MIN_CELL, sampleNoun(metric))} aren’t colored`}</Chip> : null}</span><span className="t3">{fmt(ts.reduce((a, t) => a + tradeNet(t), 0))} across {count(ts.length, 'trade')}</span></div>
    </div>
  )
}

/* ---------- Ranked cohort bars (entry price, side, maker/taker) ---------- */
const emptyCohort = (key: string, label: string): Cohort => ({ key, label, trades: [], n: 0, resolved: 0, wins: 0, winRate: null, net: 0, fees: 0, notional: 0, returnOnEntry: null, avgGain: null, avgLoss: null, impliedWinRate: null })
const BAR_METRICS = ['Return on entry', 'Net P&L', 'Resolved win rate'] as const
type BarMetric = (typeof BAR_METRICS)[number]
function CohortBars({ cs, metric, open, title }: { cs: Cohort[]; metric: BarMetric; open: Open; title: string }) {
  const val = (c: Cohort) => (metric === 'Net P&L' ? c.net : metric === 'Return on entry' ? c.returnOnEntry : c.winRate)
  const max = Math.max(1e-9, ...cs.map((c) => Math.abs(val(c) ?? 0)))
  const signed = metric !== 'Resolved win rate'
  return (
    <div role="list" aria-label={title} className="cb">
      {cs.map((c) => {
        if (c.n === 0) return <div role="listitem" key={c.key} className="cb-row"><span className="cb-l">{c.label}<small className="t3">No trades</small></span><span className="cb-track" /><span className="cb-v t3">No trades</span></div>
        const v = val(c), n = metric === 'Resolved win rate' ? c.resolved : c.n, small = n < MIN_CELL
        const w = v == null ? 0 : (Math.abs(v) / max) * (signed ? 50 : 100)
        return <div role="listitem" key={c.key}>
          <button type="button" className={cx('cb-row', small && 'sparse')} onClick={() => open(`${title}: ${c.label}`, c.trades)} aria-label={`${c.label}: ${v == null ? 'unavailable' : metric === 'Net P&L' ? sfmt(v) : metric === 'Return on entry' ? spct(v, 1) : pct(v * 100, 0)}, ${count(n, metric === 'Resolved win rate' ? 'resolved trade' : 'trade')}${small ? ', too few to compare' : ''}. View trades`}>
            <span className="cb-l">{c.label}<small className="t3">{metric === 'Resolved win rate' ? `${c.resolved} of ${count(c.n, 'trade')}` : count(c.n, 'trade')}</small></span>
            <span className={cx('cb-track', signed && 'signed')}>
              {v != null && <i className={cx(signed && (v >= 0 ? 'pos' : 'neg'))} style={signed ? { width: `${w}%`, [v >= 0 ? 'left' : 'right']: '50%' } : { width: `${w}%` }} />}
            </span>
            <span className="cb-v tnum">{v == null ? <span className="t3">n/a</span> : metric === 'Net P&L' ? sfmt(v) : metric === 'Return on entry' ? spct(v, 1) : pct(v * 100, 0)}</span>
          </button>
        </div>
      })}
    </div>
  )
}

function CohortTable({ cs, dim }: { cs: Cohort[]; dim: string }) {
  return (
    <div className="dt-wrap"><table className="dt" aria-label={`Results by ${dim.toLowerCase()}`}>
      <thead><tr><th scope="col">{dim}</th><th scope="col" className="r">Trades</th><th scope="col" className="r">Resolved</th><th scope="col" className="r">Win rate</th><th scope="col" className="r">Net P&L</th><th scope="col" className="r">Fees</th><th scope="col" className="r">Return on entry</th></tr></thead>
      <tbody>{cs.map((c) => c.n === 0 ? <tr key={c.key}><th scope="row">{c.label}</th><td className="r tnum">0</td><td colSpan={5} className="t3">No trades</td></tr> : <tr key={c.key}><th scope="row">{c.label}</th><td className="r tnum">{c.n}</td><td className="r tnum">{c.resolved}</td><td className="r tnum">{c.winRate == null ? '—' : pct(c.winRate * 100, 0)}</td>
        <td className={cx('r tnum', c.net > 0 ? 'gain' : c.net < 0 ? 'loss' : undefined)}>{sfmt(c.net)}</td><td className="r tnum t3">{fmt(c.fees, 2)}</td><td className="r tnum">{c.returnOnEntry == null ? '—' : spct(c.returnOnEntry, 1)}</td></tr>)}</tbody>
    </table></div>
  )
}

/** Cohort presets: common groupings with their own presentation; Custom is any attribute. */
export const COHORT_PRESETS = ['Entry price', 'YES/NO', 'Maker/Taker', 'Custom'] as const
export type CohortPreset = (typeof COHORT_PRESETS)[number]
const DISPLAYS = ['Chart', 'Table'] as const

export function EntryPriceView({ trades, open, lead }: { trades: ClosedTrade[]; open: Open; lead?: ReactNode }) {
  const [metric, setMetric] = useState<BarMetric>('Return on entry')
  const [display, setDisplay] = useState<(typeof DISPLAYS)[number]>('Chart')
  // All seven bands are listed; a band without trades says so instead of disappearing.
  const cs = useMemo(() => { const got = new Map(cohorts(trades, 'Entry price').map((c) => [c.key, c])); return ENTRY.map(([, , label], i) => got.get(String(i)) ?? emptyCohort(String(i), label)) }, [trades])
  return <div className="research-view">
    <div className="res-tools">{lead}{display === 'Chart' && <Seg label="Entry price metric" options={BAR_METRICS} value={metric} onChange={setMetric} />}<Seg label="Cohort display" options={DISPLAYS} value={display} onChange={setDisplay} /></div>
    {!trades.length ? <div className="empty"><p>No trades closed in this period.</p></div> : <div className="card-b">
      <p className="t3 comp-denom">Seven bands of the price you paid per contract, lower bound included. A band’s result describes your past trades, not the chance of a future outcome.</p>
      {display === 'Chart' ? <CohortBars cs={cs} metric={metric} open={open} title="Entry price" /> : <CohortTable cs={cs} dim="Entry price" />}
    </div>}
  </div>
}

export function SideView({ trades, open, lead }: { trades: ClosedTrade[]; open: Open; lead?: ReactNode }) {
  const [metric, setMetric] = useState<BarMetric>('Return on entry')
  const cs = useMemo(() => cohorts(trades, 'Side'), [trades])
  // Matched bands: only entry-price bands where both YES and NO have trades, so the two sides are compared like for like.
  const bySide = useMemo(() => {
    const per = cs.map((c) => ({ side: c, bands: cohorts(c.trades, 'Entry price') }))
    const both = per.length > 1 ? per.map((x) => new Set(x.bands.map((b) => b.key))).reduce((a, b) => new Set([...a].filter((k) => b.has(k)))) : new Set<string>()
    return per.map((x) => ({ ...x, bands: x.bands.filter((b) => both.has(b.key)) }))
  }, [cs])
  return <div className="research-view">
    <div className="res-tools">{lead}<Seg label="Side metric" options={BAR_METRICS} value={metric} onChange={setMetric} /></div>
    {!trades.length ? <div className="empty"><p>No trades closed in this period.</p></div> : <div className="card-b">
      <p className="t3 comp-denom">YES and NO trades compared directly. Each side is a separate population; a NO contract bought at 0.30 is a 0.30 entry, not a 0.70 YES.</p>
      <CohortBars cs={cs} metric={metric} open={open} title="Side" />
      <h4 className="comp-h">Matched entry-price bands</h4>
      {bySide.every((x) => x.bands.length === 0) ? <p className="t3">No entry-price band has both YES and NO trades.</p> : <p className="t3 comp-denom">Only bands where both sides have trades.</p>}
      <div className="side-grid">{bySide.map(({ side, bands }) => <div key={side.key}><h5 className="caps">{side.label}</h5><CohortBars cs={bands} metric={metric} open={(t, ts) => open(`${side.label}, ${t}`, ts)} title="Entry price" /></div>)}</div>
    </div>}
  </div>
}

export function LiquidityRoleView({ trades, open, lead }: { trades: ClosedTrade[]; open: Open; lead?: ReactNode }) {
  const [metric, setMetric] = useState<BarMetric>('Return on entry')
  const [display, setDisplay] = useState<(typeof DISPLAYS)[number]>('Chart')
  const cs = useMemo(() => cohorts(trades, 'Liquidity role'), [trades])
  const unknown = cs.find((c) => c.key === 'unknown')?.n ?? 0
  return <div className="research-view">
    <div className="res-tools">{lead}{display === 'Chart' && <Seg label="Liquidity role metric" options={BAR_METRICS} value={metric} onChange={setMetric} />}<Seg label="Cohort display" options={DISPLAYS} value={display} onChange={setDisplay} /></div>
    {!trades.length ? <div className="empty"><p>No trades closed in this period.</p></div> : <div className="card-b">
      <p className="t3 comp-denom">Whether the opening fill added liquidity (maker, a resting order) or took it (taker), as the venue reported it. {unknown ? `${count(unknown, 'trade')} without a reported role ${unknown === 1 ? 'is' : 'are'} kept separate, never assigned.` : ''}</p>
      {display === 'Chart' ? <CohortBars cs={cs} metric={metric} open={open} title="Liquidity role" /> : <CohortTable cs={cs} dim="Liquidity role" />}
    </div>}
  </div>
}
