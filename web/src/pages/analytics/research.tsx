/* Trading research: one area with three views over the same closed trades in the page's scope.
   - Cohorts: one attribute at a time (PatternExplorer), chart and table from one cohort result.
   - Entry price vs. return: each closed trade as a point (entry price or holding period against return on entry),
     colored by gain or loss; selecting a point opens that trade.
   - Two-way: a matrix of two attributes with a chosen result metric. Every cell shows its trade count; a cell with no
     trades, a metric with no eligible trades and a real zero are shown differently, and sparse cells aren't colored. */
import { useMemo, useState } from 'react'
import { useWidth } from '../../components/charts'
import { Card, CardHeader, Chip, Seg, Tabs, cx } from '../../components/ui'
import type { ClosedTrade } from '../../data/types'
import { cohorts, holdingDays, notionalOf, type Cohort, type CohortDim } from '../../lib/analytics'
import { fmtDate, tradeNet } from '../../lib/finance'
import { fmt, pct, sfmt } from '../../lib/format'
import { HELP } from '../../lib/help'
import { count } from '../../lib/text'
import { niceTicks } from '../../lib/timescale'
import { PatternExplorer } from './sections'

type Open = (title: string, trades: ClosedTrade[]) => void
const spct = (v: number, d = 0) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${pct(Math.abs(v) * 100, d)}`
const VIEWS = ['Cohorts', 'Entry price vs. return', 'Two-way'] as const
type View = (typeof VIEWS)[number]

export function TradingResearch({ trades, open, openOne, scope }: { trades: ClosedTrade[]; open: Open; openOne: (t: ClosedTrade) => void; scope: string }) {
  const [view, setView] = useState<View>('Cohorts')
  return (
    <Card id="patterns" flush>
      <CardHeader pad title="Trading research" info={HELP.patterns} right={<Tabs label="Trading research view" options={VIEWS} value={view} onChange={setView} />} />
      {view === 'Cohorts' && <PatternExplorer trades={trades} open={open} scope={scope} />}
      {view === 'Entry price vs. return' && <TradeScatter trades={trades} openOne={openOne} />}
      {view === 'Two-way' && <CohortMatrix trades={trades} open={open} />}
    </Card>
  )
}

const X_AXES = ['Entry price', 'Holding period'] as const
function TradeScatter({ trades, openOne }: { trades: ClosedTrade[]; openOne: (t: ClosedTrade) => void }) {
  const [xAxis, setX] = useState<(typeof X_AXES)[number]>('Entry price')
  const [wrap, w] = useWidth<HTMLDivElement>(720)
  const h = 300, P = { l: 56, r: 12, t: 12, b: 34 }
  // Only trades with the needed fields: unknown dates or no entry notional are counted, not placed at zero.
  const pts = trades.flatMap((t) => {
    const x = xAxis === 'Entry price' ? t.entry : holdingDays(t), n = notionalOf(t)
    return x == null || !(n > 0) ? [] : [{ t, x, y: tradeNet(t) / n }]
  })
  const excluded = trades.length - pts.length
  if (!pts.length) return <div className="research-view"><div className="empty"><p>No closed trades with {xAxis === 'Entry price' ? 'an entry price' : 'known dates'} in this period.</p></div></div>
  const xs = xAxis === 'Entry price' ? { ticks: [0, 0.25, 0.5, 0.75, 1], lo: 0, hi: 1 } : niceTicks(0, Math.max(1, ...pts.map((p) => p.x)), 5)
  const ys = niceTicks(Math.min(0, ...pts.map((p) => p.y)), Math.max(0, ...pts.map((p) => p.y)), 5)
  const sx = (v: number) => P.l + ((v - xs.lo) / (xs.hi - xs.lo)) * (w - P.l - P.r)
  const sy = (v: number) => P.t + (1 - (v - ys.lo) / (ys.hi - ys.lo)) * (h - P.t - P.b)
  return (
    <div className="research-view">
      <div className="res-tools"><span className="t3">Return on entry by</span><Seg label="Horizontal axis" options={X_AXES} value={xAxis} onChange={setX} /></div>
      <div className="card-b">
        <div className="chart scatter" ref={wrap}>
          <svg role="img" aria-label={`Return on entry against ${xAxis.toLowerCase()} for ${count(pts.length, 'closed trade')}`} viewBox={`0 0 ${w} ${h}`} width="100%">
            <g className="axis">
              {ys.ticks.map((t) => <g key={t}><line className={t === 0 ? 'zero' : 'grid-l'} x1={P.l} x2={w - P.r} y1={sy(t)} y2={sy(t)} strokeDasharray={t === 0 ? undefined : '2 4'} /><text x={P.l - 8} y={sy(t) + 4} textAnchor="end">{spct(t)}</text></g>)}
              {xs.ticks.map((t) => <text key={t} x={sx(t)} y={h - 14} textAnchor="middle">{xAxis === 'Entry price' ? `$${t.toFixed(2)}` : `${t}d`}</text>)}
              <text x={(P.l + w - P.r) / 2} y={h - 1} textAnchor="middle">{xAxis === 'Entry price' ? 'Entry price' : 'Days held'}</text>
            </g>
            {pts.map(({ t, x, y }) => (
              <circle key={t.id} className={cx('sc-pt', y >= 0 ? 'gain' : 'loss')} cx={sx(x)} cy={sy(y)} r={5} tabIndex={0} role="button"
                aria-label={`${t.market}: entry $${t.entry.toFixed(2)}, ${spct(y)} return, ${sfmt(tradeNet(t), 2)}. Open trade`}
                onClick={() => openOne(t)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openOne(t) } }}>
                <title>{`${t.market}, closed ${fmtDate(t.closed)}: ${spct(y)}`}</title>
              </circle>))}
          </svg>
        </div>
        <div className="perf-legend t3"><span><i className="dot gain" />Gain</span><span><i className="dot loss" />Loss</span>{excluded > 0 && <span>{count(excluded, 'trade')} without {xAxis === 'Entry price' ? 'an entry notional' : 'known dates'} not shown</span>}</div>
      </div>
    </div>
  )
}

const MATRIX_DIMS: CohortDim[] = ['Entry price', 'Holding period', 'Category', 'Side', 'Platform', 'Exit type']
const MATRIX_METRICS = ['Net P&L', 'Return on entry', 'Resolved win rate', 'Trades'] as const
type MatrixMetric = (typeof MATRIX_METRICS)[number]
const MIN_CELL = 5
const metricOf = (c: Cohort, m: MatrixMetric) => (m === 'Net P&L' ? c.net : m === 'Return on entry' ? c.returnOnEntry : m === 'Resolved win rate' ? c.winRate : c.n)
const fmtM = (v: number, m: MatrixMetric) => (m === 'Net P&L' ? sfmt(v) : m === 'Return on entry' ? spct(v) : m === 'Resolved win rate' ? pct(v * 100, 0) : String(v))

function CohortMatrix({ trades, open }: { trades: ClosedTrade[]; open: Open }) {
  const [rowDim, setRow] = useState<CohortDim>('Entry price')
  const [colDim, setCol] = useState<CohortDim>('Holding period')
  const [metric, setMetric] = useState<MatrixMetric>('Net P&L')
  const cols = useMemo(() => cohorts(trades, colDim), [trades, colDim])
  const rows = useMemo(() => cohorts(trades, rowDim).map((r) => ({ r, cells: new Map(cohorts(r.trades, colDim).map((c) => [c.key, c])) })), [trades, rowDim, colDim])
  const vals = rows.flatMap(({ cells }) => [...cells.values()].filter((c) => c.n >= MIN_CELL).map((c) => metricOf(c, metric)).filter((v): v is number => v != null))
  const maxAbs = Math.max(1e-9, ...vals.map(Math.abs))
  const signed = metric === 'Net P&L' || metric === 'Return on entry'
  if (!trades.length) return <div className="research-view"><div className="empty"><p>No trades closed in this period.</p></div></div>
  return (
    <div className="research-view">
      <div className="res-tools">
        <select className="select" aria-label="Rows" value={rowDim} onChange={(e) => setRow(e.target.value as CohortDim)}>{MATRIX_DIMS.filter((d) => d !== colDim).map((d) => <option key={d}>{d}</option>)}</select>
        <span className="t3">by</span>
        <select className="select" aria-label="Columns" value={colDim} onChange={(e) => setCol(e.target.value as CohortDim)}>{MATRIX_DIMS.filter((d) => d !== rowDim).map((d) => <option key={d}>{d}</option>)}</select>
        <Seg label="Matrix metric" options={MATRIX_METRICS} value={metric} onChange={setMetric} />
      </div>
      <div className="dt-wrap"><table className="dt matrix-t">
        <thead><tr><th scope="col">{rowDim} \ {colDim}</th>{cols.map((c) => <th key={c.key} scope="col" className="r">{c.label}</th>)}</tr></thead>
        <tbody>{rows.map(({ r, cells }) => (
          <tr key={r.key}><th scope="row">{r.label}</th>{cols.map((c) => {
            const cell = cells.get(c.key), v = cell ? metricOf(cell, metric) : null
            if (!cell) return <td key={c.key} className="r mx-empty" aria-label="No trades">—</td>
            const sparse = cell.n < MIN_CELL
            const tone = sparse || v == null || !signed ? null : v > 0 ? 'gain' : v < 0 ? 'loss' : null
            return (
              <td key={c.key} className={cx('r mx-cell', sparse && 'sparse')}>
                <button type="button" className="mx-btn" onClick={() => open(`${rowDim}: ${r.label}, ${colDim}: ${c.label}`, cell.trades)}
                  aria-label={`${r.label}, ${c.label}: ${v == null ? 'no eligible trades for this metric' : fmtM(v, metric)}, ${count(cell.n, 'trade')}${sparse ? ', too few to compare' : ''}. View trades`}>
                  {tone && <i className={cx('mx-fill', tone)} style={{ opacity: 0.25 + 0.75 * Math.min(1, Math.abs(v as number) / maxAbs) }} />}
                  <b className={cx(tone)}>{v == null ? 'n/a' : fmtM(v, metric)}</b><small className="t3">{count(cell.n, 'trade')}</small>
                </button>
              </td>)
          })}</tr>))}</tbody>
      </table></div>
      <div className="foot"><span>{sparse(rows) ? <Chip tone="warn">{`Cells under ${MIN_CELL} trades aren’t colored`}</Chip> : null}</span><span className="t3">{fmt(trades.reduce((a, t) => a + tradeNet(t), 0))} across {count(trades.length, 'trade')}</span></div>
    </div>
  )
}
const sparse = (rows: { cells: Map<string, Cohort> }[]) => rows.some(({ cells }) => [...cells.values()].some((c) => c.n < MIN_CELL))
