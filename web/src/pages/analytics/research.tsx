/* Trading research: one area with five views over the same closed trades in the page's scope. One filter (side,
   venue or category), applied before grouping, is shared by every view.
   - Cohorts: presets (entry-price bands, YES/NO with matched bands, maker/taker) or any one attribute, shown as a chart
     or a table of the same cohort result.
   - Calibration: resolved trades only, average entry price against the share settled in your favour.
   - Trade results: largest results, by market, the return distribution and monthly activity.
   - Trade scatter: each closed trade as a point (entry price or holding period against return on entry), colored by
     gain or loss. Trades that land on the same spot are drawn as one larger point with their count; selecting a point
     opens its trade or trades.
   - Cohort matrix: two attributes with a chosen result metric. Every cell shows the metric's own sample (resolved trades
     for win rate, trades otherwise); a cell with no trades, a metric with no eligible trades and a real zero are shown
     differently, and cells whose sample is under the minimum aren't colored.
   Entry prices are per-share prices in each contract's own asset, so they carry no currency symbol. */
import { useMemo, useState, type ReactNode } from 'react'
import { venueName } from '../../data/venues'
import { useWidth } from '../../components/charts'
import { Card, CardHeader, Chip, Seg, Tabs, cx } from '../../components/ui'
import type { ClosedTrade } from '../../data/types'
import { CALIBRATION_MIN, calibration, holdingDays, notionalOf } from '../../lib/analytics'
import { fmtDate, tradeNet } from '../../lib/finance'
import { pct, sfmt } from '../../lib/format'
import { HELP } from '../../lib/help'
import { count } from '../../lib/text'
import { niceTicks } from '../../lib/timescale'
import { PatternExplorer, TradeResults } from './sections'
import { COHORT_PRESETS, EntryPriceView, LiquidityRoleView, ResearchMatrix, SideView, type CohortPreset } from './researchViews'

type Open = (title: string, trades: ClosedTrade[]) => void
const spct = (v: number, d = 0) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${pct(Math.abs(v) * 100, d)}`
const VIEWS = ['Cohorts', 'Scatter', 'Matrix', 'Calibration', 'Trade results'] as const
type View = (typeof VIEWS)[number]
const price = (v: number) => v.toFixed(2)

export function TradingResearch({ trades, open, openOne, scope }: { trades: ClosedTrade[]; open: Open; openOne: (t: ClosedTrade) => void; scope: string }) {
  const [view, setView] = useState<View>('Cohorts')
  const [preset, setPreset] = useState<CohortPreset>('Entry price')
  const [filter, setFilter] = useState('all')
  // One optional filter, applied before grouping and shared by every view. Options come from the trades in scope.
  const options = useMemo(() => [
    ...[...new Set(trades.map((t) => t.side))].map((v) => [`side:${v}`, `${v} trades`]),
    ...[...new Set(trades.map((t) => t.platform))].map((v) => [`platform:${v}`, venueName(v)]),
    ...[...new Set(trades.map((t) => t.category))].sort().map((v) => [`category:${v}`, v]),
  ], [trades])
  const active = options.some(([k]) => k === filter) ? filter : 'all'
  const filtered = useMemo(() => {
    if (active === 'all') return trades
    const i = active.indexOf(':'), k = active.slice(0, i), v = active.slice(i + 1)
    return trades.filter((t) => (k === 'side' ? t.side : k === 'platform' ? t.platform : t.category) === v)
  }, [trades, active])
  const fLabel = options.find(([k]) => k === active)?.[1]
  const openF: Open = (title, ts) => open(fLabel ? `${title}, ${fLabel}` : title, ts)
  // The trade filter shares the view's own toolbar row, so the card has one line of controls, not two.
  const lead = (
    <span className="tool">
      <label className="tool">Include<select className="select" value={active} onChange={(e) => setFilter(e.target.value)}><option value="all">All trades</option>{options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      {fLabel && <span className="t3 tool-n">{filtered.length} of {count(trades.length, 'trade')}</span>}
    </span>
  )
  const presetLead = <>{lead}<span className="tool">Cohorts<Seg label="Cohort preset" options={COHORT_PRESETS} value={preset} onChange={setPreset} /></span></>
  return (
    <Card id="patterns" flush>
      <CardHeader title="Trading research" info={HELP.patterns} right={<Tabs label="Trading research view" options={VIEWS} value={view} onChange={setView} />} />
      {view === 'Cohorts' && (preset === 'Custom' ? <PatternExplorer trades={filtered} open={open} scope={scope} filterLabel={fLabel} lead={presetLead} />
        : preset === 'Entry price' ? <EntryPriceView trades={filtered} open={openF} lead={presetLead} />
        : preset === 'YES/NO' ? <SideView trades={filtered} open={openF} lead={presetLead} />
        : <LiquidityRoleView trades={filtered} open={openF} lead={presetLead} />)}
      {view === 'Scatter' && <TradeScatter trades={filtered} openOne={openOne} open={openF} lead={lead} />}
      {view === 'Matrix' && <ResearchMatrix trades={filtered} open={openF} lead={lead} />}
      {view === 'Calibration' && <Calibration trades={filtered} open={openF} lead={lead} />}
      {view === 'Trade results' && <TradeResults trades={filtered} open={openF} openOne={openOne} lead={lead} />}
    </Card>
  )
}

const X_AXES = ['Entry price', 'Holding period'] as const
function TradeScatter({ trades, openOne, open, lead }: { trades: ClosedTrade[]; openOne: (t: ClosedTrade) => void; open: Open; lead?: ReactNode }) {
  const [xAxis, setX] = useState<(typeof X_AXES)[number]>('Entry price')
  const [wrap, w] = useWidth<HTMLDivElement>(720)
  const h = 300, P = { l: 56, r: 12, t: 12, b: 34 }
  // Only trades with the needed fields: unknown dates or no entry notional are counted, not placed at zero.
  const pts = trades.flatMap((t) => {
    const x = xAxis === 'Entry price' ? t.entry : holdingDays(t), n = notionalOf(t)
    return x == null || !(n > 0) ? [] : [{ t, x, y: tradeNet(t) / n }]
  })
  const excluded = trades.length - pts.length
  if (!pts.length) return <div className="research-view">{lead && <div className="res-tools">{lead}</div>}<div className="empty"><p>No closed trades with {xAxis === 'Entry price' ? 'an entry price' : 'known dates'} in this period.</p></div></div>
  const xs = xAxis === 'Entry price' ? { ticks: [0, 0.25, 0.5, 0.75, 1], lo: 0, hi: 1 } : niceTicks(0, Math.max(1, ...pts.map((p) => p.x)), 5)
  const ys = niceTicks(Math.min(0, ...pts.map((p) => p.y)), Math.max(0, ...pts.map((p) => p.y)), 5)
  const sx = (v: number) => P.l + ((v - xs.lo) / (xs.hi - xs.lo)) * (w - P.l - P.r)
  const sy = (v: number) => P.t + (1 - (v - ys.lo) / (ys.hi - ys.lo)) * (h - P.t - P.b)
  // Trades within a few pixels of each other share one point (sized by count), so none hides another.
  const groups = new Map<string, { x: number; y: number; ts: { t: ClosedTrade; y: number }[] }>()
  for (const p of pts) {
    const k = `${Math.round(sx(p.x) / 6)}:${Math.round(sy(p.y) / 6)}`
    const g = groups.get(k)
    if (g) g.ts.push({ t: p.t, y: p.y }); else groups.set(k, { x: p.x, y: p.y, ts: [{ t: p.t, y: p.y }] })
  }
  return (
    <div className="research-view">
      <div className="res-tools">{lead}<span className="tool">Return on entry by<Seg label="Horizontal axis" options={X_AXES} value={xAxis} onChange={setX} /></span></div>
      <div className="card-b">
        <div className="chart scatter" ref={wrap}>
          <svg role="img" aria-label={`Return on entry against ${xAxis.toLowerCase()} for ${count(pts.length, 'closed trade')}`} viewBox={`0 0 ${w} ${h}`} width="100%">
            <g className="axis">
              {ys.ticks.map((t) => <g key={t}><line className={t === 0 ? 'zero' : 'grid-l'} x1={P.l} x2={w - P.r} y1={sy(t)} y2={sy(t)} strokeDasharray={t === 0 ? undefined : '2 4'} /><text x={P.l - 8} y={sy(t) + 4} textAnchor="end">{spct(t)}</text></g>)}
              {xs.ticks.map((t) => <text key={t} x={sx(t)} y={h - 14} textAnchor="middle">{xAxis === 'Entry price' ? price(t) : `${t}d`}</text>)}
              <text x={(P.l + w - P.r) / 2} y={h - 1} textAnchor="middle">{xAxis === 'Entry price' ? 'Entry price' : 'Days held'}</text>
            </g>
            {[...groups.values()].map(({ x, y, ts }) => {
              const one = ts.length === 1 ? ts[0].t : null
              const gain = ts.filter((g) => g.y >= 0).length, mixed = gain > 0 && gain < ts.length
              const act = () => (one ? openOne(one) : open(`${count(ts.length, 'trade')} at ${xAxis === 'Entry price' ? `entry ${price(x)}` : `${Math.round(x)} days`}, about ${spct(y)}`, ts.map((g) => g.t)))
              return (
                <g key={ts[0].t.id} className="sc-g">
                  <circle className={cx('sc-pt', mixed ? 'mixed' : ts[0].y >= 0 ? 'gain' : 'loss')} cx={sx(x)} cy={sy(y)} r={one ? 5 : Math.min(11, 5 + 2 * Math.sqrt(ts.length))} tabIndex={0} role="button"
                    aria-label={one ? `${one.market}: entry ${price(one.entry)}, ${spct(ts[0].y)} return, ${sfmt(tradeNet(one), 2)}. Open trade`
                      : `${count(ts.length, 'trade')} at the same spot: entry about ${xAxis === 'Entry price' ? price(x) : `${Math.round(x)} days`}, about ${spct(y)} return. View trades`}
                    onClick={act} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act() } }}>
                    <title>{one ? `${one.market}, closed ${fmtDate(one.closed)}: ${spct(ts[0].y)}` : `${count(ts.length, 'trade')}: ${ts.slice(0, 4).map((g) => g.t.market).join('; ')}${ts.length > 4 ? '; …' : ''}`}</title>
                  </circle>
                  {!one && <text className="sc-n" x={sx(x)} y={sy(y) + 3.5} textAnchor="middle" pointerEvents="none">{ts.length}</text>}
                </g>) })}
          </svg>
        </div>
        <div className="perf-legend t3"><span><i className="dot gain" />Gain</span><span><i className="dot loss" />Loss</span>{groups.size < pts.length && <span>Numbered points hold several trades</span>}{excluded > 0 && <span>{count(excluded, 'trade')} without {xAxis === 'Entry price' ? 'an entry notional' : 'known dates'} not shown</span>}</div>
      </div>
    </div>
  )
}

/** Reliability of your own resolved trades: in each entry-price band, the average price you paid against how often the
 *  outcome you bought settled in your favour. Exits before resolution are a separate population and never enter. The
 *  market price is a price, not a probability Scevia estimates; a gap describes the past, not an edge. */
function Calibration({ trades, open, lead }: { trades: ClosedTrade[]; open: Open; lead?: ReactNode }) {
  const [bySide, setBySide] = useState<'Both sides' | 'YES and NO'>('Both sides')
  const bins = useMemo(() => calibration(trades, bySide === 'YES and NO'), [trades, bySide])
  const resolved = bins.reduce((a, b) => a + b.n, 0)
  const pts = bins.filter((b) => b.n > 0 && b.avgEntry != null && b.observed != null)
  const W = 260, P = 28
  const sx = (v: number) => P + v * (W - 2 * P), sy = (v: number) => W - P - v * (W - 2 * P)
  return (
    <div className="research-view">
      <div className="res-tools">{lead}<span className="tool">Bins<Seg label="Sides" options={['Both sides', 'YES and NO'] as const} value={bySide} onChange={setBySide} /></span></div>
      {resolved === 0 ? <p className="unavailable">No resolved trades in scope. Calibration uses trades held to settlement only.</p> : <div className="calib">
        <svg viewBox={`0 0 ${W} ${W}`} role="img" aria-label={`Average entry price against share settled in your favour, ${count(resolved, 'resolved trade')}`} className="calib-plot">
          <line x1={sx(0)} y1={sy(0)} x2={sx(1)} y2={sy(1)} className="calib-diag" />
          <line x1={sx(0)} y1={sy(0)} x2={sx(1)} y2={sy(0)} className="calib-axis" /><line x1={sx(0)} y1={sy(0)} x2={sx(0)} y2={sy(1)} className="calib-axis" />
          {[0, 0.5, 1].map((v) => <g key={v}><text x={sx(v)} y={W - 8} textAnchor="middle" className="calib-t">{v.toFixed(1)}</text><text x={8} y={sy(v) + 3} className="calib-t">{v.toFixed(1)}</text></g>)}
          {pts.map((b) => <circle key={b.key} cx={sx(b.avgEntry!)} cy={sy(b.observed!)} r={Math.max(3, Math.min(10, Math.sqrt(b.n) * 2))} className={cx('calib-pt', b.side === 'NO' && 'no', b.limited && 'limited')}><title>{`${b.side === 'All' ? '' : b.side + ' '}${b.label}: avg. entry ${b.avgEntry!.toFixed(2)}, settled in your favour ${pct(b.observed! * 100, 0)}, ${count(b.n, 'trade')}`}</title></circle>)}
        </svg>
        <div className="dt-wrap"><table className="dt compact" aria-label="Calibration by entry price"><thead><tr>{bySide !== 'Both sides' && <th scope="col">Side</th>}<th scope="col">Entry price</th><th scope="col" className="r">Resolved</th><th scope="col" className="r">Avg. entry</th><th scope="col" className="r">In your favour</th><th scope="col" className="r">Gap</th></tr></thead>
          <tbody>{bins.map((b) => <tr key={b.key} className={b.n ? 'clickable' : undefined} tabIndex={b.n ? 0 : undefined} onClick={b.n ? () => open(`Resolved trades entered ${b.label}${b.side === 'All' ? '' : `, ${b.side}`}`, trades.filter((t) => t.outcome !== 'Closed early' && (b.side === 'All' || t.side === b.side) && t.entry >= b.lo && t.entry < b.hi)) : undefined}
            onKeyDown={b.n ? (e) => { if (e.key === 'Enter') (e.currentTarget as HTMLElement).click() } : undefined}>
            {bySide !== 'Both sides' && <td>{b.side}</td>}<td>{b.label}</td><td className="r tnum">{b.n}{b.n > 0 && b.limited && <> <Chip>limited</Chip></>}</td>
            <td className="r tnum">{b.avgEntry == null ? '—' : price(b.avgEntry)}</td><td className="r tnum">{b.observed == null ? '—' : pct(b.observed * 100, 0)}</td>
            <td className="r tnum">{b.gap == null ? '—' : `${b.gap >= 0 ? '+' : '−'}${Math.abs(b.gap * 100).toFixed(0)} pts`}</td></tr>)}</tbody></table></div>
      </div>}
      <p className="t3">Resolved trades only ({count(resolved, 'trade')}); exits before resolution are excluded. Bands under {CALIBRATION_MIN} trades are a limited sample. The entry price is the market’s price when you traded, not a forecast, and a past gap isn’t an edge.</p>
    </div>
  )
}
