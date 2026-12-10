/* Backend trading research: the same five views and cohort presets as the Sample portfolio, over the backend's exit fills (sales) after
   the period opening. Groups, bands and counts are the backend's (`groupBy`, `secondaryGroupBy`); bands are kept as the
   backend defines them (four price bands, lower bound included) and never re-derived. Maker/Taker uses the fill role the
   venue reported and says so when no exit in the period has one. Calibration uses the backend's resolved-positions bands. */
import { ReliabilityChart, type ReliabilityBin } from '../../components/research/Reliability'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, Callout, Card, CardHeader, Chip, Seg, Tabs, Tile, cx } from '../../components/ui'
import { Heatmap } from '../../components/research/charts'
import { count } from '../../lib/text'
import { FAILURE_TEXT, failureKind } from '../../data/liveWorkspace'
import { RESEARCH_GROUPS, readResolved, readTradeResearch, type CalibrationBand, type CalibrationSet, type ResolvedSummary, type ExitFill, type ResearchGroup, type TradeResearch } from '../../data/live/research'
import { day, native, num, venueName } from './common'
import { COHORT_PRESETS, type CohortPreset } from '../analytics/researchViews'
// Maker/Taker groups exits by the fill role the venue reported. With no reported role in the period it shows that the
// evidence is missing, never a guessed split.
const PRESETS = COHORT_PRESETS

export const RESEARCH_VIEWS = ['Cohorts', 'Scatter', 'Matrix', 'Calibration', 'Trade results'] as const
export type ResearchView = (typeof RESEARCH_VIEWS)[number]
const PAGE = 25
const MIN = 5
export const GROUP_LABEL: Record<ResearchGroup, string> = { liquidityRole: 'Liquidity role', venue: 'Venue', market: 'Market', event: 'Event', category: 'Category', outcome: 'Outcome', entryBasisBand: 'Entry basis (with fees)', entryExecutionPriceBand: 'Entry price', exitQuantityBand: 'Exit size', preExitPositionSizeBand: 'Position before exit', holdingDurationBand: 'Holding period', region: 'Region', subcategory: 'Subcategory', contractType: 'Contract type', account: 'Account' }
const BAND: Record<string, string> = { '0_to_0.25': 'Below 0.25', '0.25_to_0.50': '0.25 to 0.50', '0.50_to_0.75': '0.50 to 0.75', '0.75_or_more': '0.75 or more', under_10: 'Under 10 contracts', '10_to_100': '10 to 100', '100_to_1000': '100 to 1,000', '1000_or_more': '1,000 or more',
  under_1_day: 'Under 1 day', '1_to_7_days': '1 to 7 days', '7_to_30_days': '7 to 30 days', '30_days_or_more': '30 days or more' }
const BASIS: Record<string, string> = { verified: 'Reported amount', user_declared: 'Declared amount', quantity_times_price: 'Quantity × price' }
const pct = (d: string | null) => { const x = num(d); return x == null ? 'Unavailable' : `${(x * 100).toFixed(1)}%` }

function useRead<T>(key: string, read: () => Promise<T>, enabled = true) {
  const [st, setSt] = useState<{ key: string; v: T | null; error: string | null } | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => { if (!enabled) return; let on = true; read().then((v) => on && setSt({ key: key + tick, v, error: null }), (e) => on && setSt({ key: key + tick, v: null, error: FAILURE_TEXT[failureKind(e)] })); return () => { on = false } }, [key, tick, enabled]) // eslint-disable-line react-hooks/exhaustive-deps
  return { cur: st && st.key === key + tick ? st : null, retry: () => setTick((t) => t + 1) }
}

/** `asset: null` is the whole portfolio: grouped results come in `currency` (the backend converts each exit at its
 *  own cutoff); each fill keeps its own native amounts. `unit` is what grouped amounts are shown in. */
interface Q { portfolioId: string; asset: string | null; currency: string | null; venue?: string | null; unit: string; asOf: string; from: string }
/** One backend read for a grouping; keyed by everything that scopes the result. */
function useResearch(q: Q, group: ResearchGroup, second: ResearchGroup | '', page = 0, limit = PAGE) {
  const key = JSON.stringify([q.portfolioId, q.asset, q.currency, q.venue, q.asOf, q.from, group, second, page, limit])
  return useRead<TradeResearch>(key, () => readTradeResearch(q.portfolioId, { asset: q.asset, currency: q.currency, ...(q.venue ? { venue: q.venue } : {}), asOf: q.asOf, from: q.from, groupBy: group, ...(second ? { secondaryGroupBy: second } : {}), offset: page * limit, limit }))
}

function labeler(r: TradeResearch | null | undefined) {
  return (dim: ResearchGroup, id: string | null) => (id == null ? (dim === 'preExitPositionSizeBand' || dim === 'holdingDurationBand' ? 'Not established' : dim === 'category' ? 'No category' : 'Not mapped')
    : dim === 'liquidityRole' ? (id === 'maker' ? 'Maker (added liquidity)' : id === 'taker' ? 'Taker (took liquidity)' : 'Role not reported')
    : dim === 'venue' ? venueName(id) : dim === 'outcome' ? id.toUpperCase()
    : dim === 'market' ? r?.items.find((i) => i.market === id)?.title ?? 'Market' : dim === 'event' ? r?.items.find((i) => i.event === id)?.title ?? 'Event'
    : dim === 'account' ? 'Account' : dim === 'category' || dim === 'region' ? id : dim === 'subcategory' || dim === 'contractType' ? (id.charAt(0).toUpperCase() + id.slice(1)).replaceAll('_', ' ') : BAND[id] ?? id)
}

function Loading({ cur, retry, children }: { cur: { v: TradeResearch | null; error: string | null } | null; retry: () => void; children: (r: TradeResearch) => ReactNode }) {
  if (!cur) return <div className="card-b"><div className="skeleton" style={{ height: 160 }} /></div>
  if (cur.error || !cur.v) return <div className="card-b"><Callout tone="warn" icon="alert">Trade results couldn’t be loaded. {cur.error} <button type="button" className="link" onClick={retry}>Try again</button></Callout></div>
  if (cur.v.sampleCount === 0) return <div className="card-b"><div className="empty"><p>No exit fills in this period. Trade results start with the first sale.</p></div></div>
  return <>{children(cur.v)}</>
}

export function TradeResearchCard({ portfolioId, asset, venue, currency, asOf, from }: { portfolioId: string; asset: string | null; venue?: string | null; currency: string; asOf: string; from: string | null }) {
  const [view, setView] = useState<ResearchView>('Cohorts')
  const [preset, setPreset] = useState<CohortPreset>('Entry price')
  if (!from) return <Card id="research"><CardHeader title="Trading research" /><div className="card-b"><p className="unavailable">Trade research needs an eligible period opening{asset ? ` for ${asset}` : ''}.</p></div></Card>
  const q: Q = { portfolioId, asset, currency: asset ? null : currency, venue, unit: asset ?? currency, asOf, from }
  const unit = q.unit
  return (
    <Card id="research" flush>
      <CardHeader title="Trading research" sub={`Exit fills (sales) ${asset ? `in ${asset}` : `in every settlement asset, results in ${currency}`} since ${day(from)}, from the backend’s posted ledger`} info="Exit fills only. Results of positions held to settlement are a separate population and aren’t mixed in. Win rate counts fills with a known net result; the rest are shown as excluded." />
      <div className="card-b res-tabs"><Tabs label="Trading research view" options={RESEARCH_VIEWS} value={view} onChange={setView} /></div>
      {view === 'Cohorts' && <>
        <div className="card-b res-tools res-presets"><span className="tool">Cohorts<Seg label="Cohort preset" options={PRESETS} value={preset} onChange={setPreset} /></span></div>
        {preset === 'Custom' && <Cohorts key="custom" q={q} />}
        {preset === 'Entry price' && <Cohorts key="entry" q={q} fixed={['entryExecutionPriceBand', 'entryBasisBand']} note="The backend’s four bands of the average price paid per contract, lower bound included. Entry price excludes fees; entry basis includes them." />}
        {preset === 'Maker/Taker' && <Cohorts key="role" q={q} fixed={['liquidityRole']} needsRole note="Exit fills grouped by the fill role the venue reported: maker (a resting order was filled) or taker (the order filled against a resting one). Exits without a reported role are their own group." />}
        {preset === 'YES/NO' && <><Cohorts key="side" q={q} fixed={['outcome']} note="YES and NO exit fills compared directly; each outcome is its own population." /><h4 className="card-b comp-h">Matched entry-price bands</h4><Matrix q={q} asset={unit} fixed={['outcome', 'entryExecutionPriceBand']} /></>}
      </>}
      {view === 'Scatter' && <Scatter q={q} asset={unit} />}
      {view === 'Matrix' && <Matrix q={q} asset={unit} />}
      {view === 'Calibration' && <Calibration q={q} />}
      {view === 'Trade results' && <Results q={q} asset={unit} />}
    </Card>
  )
}

function Cohorts({ q, fixed, note, needsRole }: { q: Q; fixed?: ResearchGroup[]; note?: string; needsRole?: boolean }) {
  const options = fixed ?? RESEARCH_GROUPS.filter((g) => g !== 'entryBasisBand' && g !== 'entryExecutionPriceBand')
  const [group, setGroup] = useState<ResearchGroup>(options[0])
  const [metric, setMetric] = useState<'Win rate' | 'Known net realized'>('Win rate')
  const [display, setDisplay] = useState<'Chart' | 'Table'>('Chart')
  const { cur, retry } = useResearch(q, group, '')
  const label = labeler(cur?.v)
  return <>
    <div className="card-b res-tools">
      {options.length > 1 && (fixed ? <Seg label="Band basis" options={options.map((g) => GROUP_LABEL[g])} value={GROUP_LABEL[group]} onChange={(l) => setGroup(options.find((g) => GROUP_LABEL[g] === l)!)} />
        : <label className="tool">Group by<select className="select" aria-label="Group by" value={group} onChange={(e) => setGroup(e.target.value as ResearchGroup)}>{options.map((g) => <option key={g} value={g}>{GROUP_LABEL[g]}</option>)}</select></label>)}
      {display === 'Chart' && <Seg label="Cohort metric" options={['Win rate', 'Known net realized'] as const} value={metric} onChange={setMetric} />}
      <Seg label="Cohort display" options={['Chart', 'Table'] as const} value={display} onChange={setDisplay} />
    </div>
    {note && <p className="card-b t3 comp-denom">{note}</p>}
    <Loading cur={cur} retry={retry}>{(r) => {
      if (needsRole && !((r.liquidityRoleCoverage?.maker ?? 0) + (r.liquidityRoleCoverage?.taker ?? 0))) return <div className="card-b"><p className="unavailable" role="status">No exit in this period has a reported maker or taker role, so there is no Maker/Taker split. {count(r.sampleCount, 'exit fill')} without a reported role.</p></div>
      const val = (g: TradeResearch['groups'][number]) => num(metric === 'Win rate' ? g.winRate : g.knownNetRealized)
      const max = Math.max(1e-9, ...r.groups.map((g) => Math.abs(val(g) ?? 0)))
      const signed = metric !== 'Win rate'
      return display === 'Chart'
        ? <div className="card-b"><div role="list" aria-label={`${GROUP_LABEL[group]} cohorts`} className="cb">{r.groups.map((g) => { const v = val(g), small = g.eligibleCount < MIN, w = v == null ? 0 : (Math.abs(v) / max) * (signed ? 50 : 100)
          return <div role="listitem" key={String(g.id)} className={cx('cb-row', small && 'sparse')}>
            <span className="cb-l">{label(group, g.id)}<small className="t3">{g.eligibleCount} of {count(g.sampleCount, 'fill')} with a known result</small></span>
            <span className={cx('cb-track', signed && 'signed')}>{v != null && <i className={cx(signed && (v >= 0 ? 'pos' : 'neg'))} style={signed ? { width: `${w}%`, [v >= 0 ? 'left' : 'right']: '50%' } : { width: `${w}%` }} />}</span>
            <span className="cb-v tnum">{metric === 'Win rate' ? pct(g.winRate) : native(g.knownNetRealized, q.unit)}{small && v != null ? <> <Chip>small sample</Chip></> : null}</span>
          </div> })}</div></div>
        : <div className="dt-wrap"><table className="dt" aria-label="Trade results by group">
          <thead><tr><th scope="col">{GROUP_LABEL[group]}</th><th scope="col" className="r">Fills</th><th scope="col" className="r">With known result</th><th scope="col" className="r">Win rate</th><th scope="col" className="r">Known net realized</th></tr></thead>
          <tbody>{r.groups.map((g) => <tr key={String(g.id)}><td>{label(group, g.id)}</td><td className="r tnum">{g.sampleCount}</td><td className="r tnum">{g.eligibleCount}{g.excludedCount ? <small className="t3"> ({g.excludedCount} excluded)</small> : null}</td>
            <td className="r">{g.eligibleCount < MIN && g.winRate != null ? <span title={`Fewer than ${MIN} fills with a known result`}>{pct(g.winRate)} <Chip>small sample</Chip></span> : pct(g.winRate)}</td><td className="r">{native(g.knownNetRealized, q.unit)}</td></tr>)}</tbody>
        </table></div>
    }}</Loading>
  </>
}

const MATRIX_METRICS = ['Win rate', 'Known net realized', 'Fills'] as const
function Matrix({ q, asset, fixed }: { q: Q; asset: string; fixed?: [ResearchGroup, ResearchGroup] }) {
  const [rowsG, setRowsG] = useState<ResearchGroup>(fixed?.[0] ?? 'entryExecutionPriceBand')
  const [colsG, setColsG] = useState<ResearchGroup>(fixed?.[1] ?? 'holdingDurationBand')
  const [metric, setMetric] = useState<(typeof MATRIX_METRICS)[number]>('Win rate')
  const { cur, retry } = useResearch(q, rowsG, colsG)
  const label = labeler(cur?.v)
  return <>
    <div className="card-b res-tools">
      {!fixed && <>
        <label className="tool">Rows<select className="select" aria-label="Rows" value={rowsG} onChange={(e) => setRowsG(e.target.value as ResearchGroup)}>{RESEARCH_GROUPS.filter((g) => g !== colsG).map((g) => <option key={g} value={g}>{GROUP_LABEL[g]}</option>)}</select></label>
        <label className="tool">Columns<select className="select" aria-label="Columns" value={colsG} onChange={(e) => setColsG(e.target.value as ResearchGroup)}>{RESEARCH_GROUPS.filter((g) => g !== rowsG).map((g) => <option key={g} value={g}>{GROUP_LABEL[g]}</option>)}</select></label>
      </>}
      <Seg label="Matrix metric" options={MATRIX_METRICS} value={metric} onChange={setMetric} />
    </div>
    <Loading cur={cur} retry={retry}>{(r) => {
      const rows = [...new Map(r.groups.map((g) => [String(g.id), { key: String(g.id), label: label(rowsG, g.id) }])).values()]
      const cols = [...new Map(r.groups.map((g) => [String(g.secondaryId), { key: String(g.secondaryId), label: label(colsG, g.secondaryId) }])).values()]
      return <div className="card-b"><Heatmap label={`${GROUP_LABEL[rowsG]} by ${GROUP_LABEL[colsG]}`} rowHead={`${GROUP_LABEL[rowsG]} \\ ${GROUP_LABEL[colsG]}`} valueLabel={metric.toLowerCase()}
        scale={metric === 'Known net realized' ? 'diverging' : 'sequential'} minN={MIN} empty="No fills" unit={metric === 'Fills' ? 'fills' : 'fills with a known result'}
        rows={rows} cols={cols}
        cell={(rk, ck) => { const g = r.groups.find((x) => String(x.id) === rk && String(x.secondaryId) === ck); if (!g) return null
          const v = metric === 'Fills' ? g.sampleCount : num(metric === 'Win rate' ? g.winRate : g.knownNetRealized)
          return { value: v, n: metric === 'Fills' ? g.sampleCount : g.eligibleCount, display: v == null ? 'n/a' : metric === 'Fills' ? String(v) : metric === 'Win rate' ? pct(g.winRate) : native(g.knownNetRealized, asset), sub: `${g.eligibleCount} of ${count(g.sampleCount, 'fill')}` } }} />
        <p className="t3 comp-denom">Groups and counts are the backend’s. {r.cohortBoundaries === 'inclusive_lower_exclusive_upper' ? 'Band boundaries include the lower bound.' : ''}</p></div>
    }}</Loading>
  </>
}

function Scatter({ q, asset }: { q: Q; asset: string }) {
  const [x, setX] = useState<'Entry price' | 'Holding period'>('Entry price')
  const { cur, retry } = useResearch(q, 'venue', '', 0, 100)
  return <>
    <div className="card-b res-tools"><Seg label="Scatter axis" options={['Entry price', 'Holding period'] as const} value={x} onChange={setX} /></div>
    <Loading cur={cur} retry={retry}>{(r) => {
      const pts = r.items.map((i) => ({ i, x: x === 'Entry price' ? num(i.averageEntryExecutionPrice) : (num(i.meanAcquisitionAgeMs) ?? NaN) / 86_400_000, y: num(i.realizedReturn) }))
      const ok = pts.filter((p): p is { i: ExitFill; x: number; y: number } => p.x != null && Number.isFinite(p.x) && p.y != null)
      return <div className="card-b"><ScatterPlot pts={ok} xLabel={x === 'Entry price' ? 'Average entry price per contract' : 'Holding period, days'} asset={asset} />
        <p className="t3 comp-denom">The {count(r.items.length, 'most recent exit fill')} of {r.total}. {r.items.length - ok.length ? `${count(r.items.length - ok.length, 'fill')} without a known ${x === 'Entry price' ? 'entry price' : 'holding period'} or result aren’t plotted.` : ''}</p></div>
    }}</Loading>
  </>
}

function ScatterPlot({ pts, xLabel, asset }: { pts: { i: ExitFill; x: number; y: number }[]; xLabel: string; asset: string }) {
  const W = 640, H = 260, P = { l: 48, r: 12, t: 10, b: 30 }
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y)
  const x0 = Math.min(0, ...xs), x1 = Math.max(1e-9, ...xs), y0 = Math.min(-0.1, ...ys), y1 = Math.max(0.1, ...ys)
  const X = (v: number) => P.l + ((v - x0) / (x1 - x0 || 1)) * (W - P.l - P.r), Y = (v: number) => P.t + (1 - (v - y0) / (y1 - y0 || 1)) * (H - P.t - P.b)
  const [hot, setHot] = useState<number | null>(null)
  if (!pts.length) return <p className="unavailable">No fill has both values to plot.</p>
  return <div className="chart scatter">
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="group" aria-label={`Realized return against ${xLabel.toLowerCase()}`}>
      <g className="axis"><line className="zero" x1={P.l} x2={W - P.r} y1={Y(0)} y2={Y(0)} /><text x={P.l - 8} y={Y(0) + 4} textAnchor="end">0%</text>
        <text x={P.l - 8} y={Y(y1) + 4} textAnchor="end">{(y1 * 100).toFixed(0)}%</text><text x={P.l - 8} y={Y(y0) + 4} textAnchor="end">{(y0 * 100).toFixed(0)}%</text>
        <text x={P.l} y={H - 8}>{x0.toFixed(2)}</text><text x={W - P.r} y={H - 8} textAnchor="end">{x1.toFixed(2)}</text><text x={(W + P.l) / 2} y={H - 8} textAnchor="middle">{xLabel}</text></g>
      {pts.map((p, k) => <circle key={p.i.id} cx={X(p.x)} cy={Y(p.y)} r={hot === k ? 6 : 4} className={cx('sc-pt', p.y >= 0 ? 'gain' : 'loss')} tabIndex={0} role="img"
        aria-label={`${p.i.title ?? 'Unnamed instrument'}: return ${(p.y * 100).toFixed(1)}%, ${xLabel.toLowerCase()} ${p.x.toFixed(2)}, net ${native(p.i.realized, p.i.asset ?? asset)}`} onPointerEnter={() => setHot(k)} onPointerLeave={() => setHot(null)} onFocus={() => setHot(k)} onBlur={() => setHot(null)} />)}
    </svg>
    <div className="t3 tm-readout" aria-live="polite">{hot != null ? `${pts[hot].i.title ?? 'Unnamed instrument'}, ${day(pts[hot].i.at)}: return ${(pts[hot].y * 100).toFixed(1)}%, net ${native(pts[hot].i.realized, pts[hot].i.asset ?? asset)}` : 'Hover or focus a point for its fill.'}</div>
  </div>
}

function Results({ q, asset }: { q: Q; asset: string }) {
  const [page, setPage] = useState(0)
  const { cur, retry } = useResearch(q, 'venue', '', page)
  const pages = cur?.v ? Math.max(1, Math.ceil(cur.v.total / PAGE)) : 1
  const act = useMemo(() => cur?.v?.dailyExitActivity ?? [], [cur])
  const top = Math.max(1, ...act.map((a) => a.exits))
  const list = (xs: ExitFill[]) => <ol className="plain-list res-top">{xs.map((i) => <li key={i.id}>{i.title ?? 'Unnamed instrument'}{i.outcome && <small className="t3"> {i.outcome.toUpperCase()}</small>} <span className={cx('tnum', (num(i.realized) ?? 0) >= 0 ? 'gain' : 'loss')}>{native(i.realized, i.asset ?? asset)}</span> <small className="t3">{day(i.at)}</small></li>)}</ol>
  const activity = cur?.v?.executionActivity ?? []
  const showBuyVolume = activity.some((row) => row.buys > row.missingBuyNotional)
  const showSellVolume = activity.some((row) => row.sells > row.missingSellNotional)
  return <>
    {activity.length > 0 && <div className="card-b">
      <h4 className="comp-h">Recorded executions</h4>
      <p className="t3">Posted buys and sells in the selected period. {showBuyVolume || showSellVolume
        ? 'Volume includes only verified notionals and stays in the settlement asset.'
        : 'The recorded executions have no verified notionals for volume.'}</p>
      <div className="dt-wrap"><table className="dt" aria-label="Recorded executions">
        <thead><tr><th scope="col">Asset</th><th scope="col" className="r">Buys</th><th scope="col" className="r">Sells</th>{showBuyVolume && <th scope="col" className="r">Verified buy volume</th>}{showSellVolume && <th scope="col" className="r">Verified sell volume</th>}<th scope="col" className="r">Executions excluded from volume</th></tr></thead>
        <tbody>{activity.map((row) => <tr key={row.asset}>
          <th scope="row">{row.asset}</th><td className="r">{row.buys}</td><td className="r">{row.sells}</td>
          {showBuyVolume && <td className="r">{(row.buys === 0 || row.missingBuyNotional < row.buys) ? native(row.verifiedBuyVolume, row.asset) : '—'}</td>}
          {showSellVolume && <td className="r">{(row.sells === 0 || row.missingSellNotional < row.sells) ? native(row.verifiedSellVolume, row.asset) : '—'}</td>}
          <td className="r">{row.missingBuyNotional + row.missingSellNotional}</td>
        </tr>)}</tbody>
      </table></div>
      {cur?.v?.availability === 'work_limit' && <p role="status" className="t3">The backend read covers only part of this period.</p>}
    </div>}
    <Loading cur={cur} retry={retry}>{(r) => <>
    <div className="card-b">
      <div className="tiles">
        <Tile label="Exit fills" value={String(r.sampleCount)} foot={`${r.postedCount} posted to the ledger`} />
        <Tile label="Missing cost basis" value={String(r.missingBasis)} foot="Excluded from win rate and results" />
        <Tile label="Missing fee" value={String(r.missingFee)} foot="Net results unavailable for these" />
      </div>
      {r.availability === 'work_limit' && <Callout tone="warn" icon="alert">The backend reached its work limit, so these results cover part of the period.</Callout>}
      {r.distribution ? <dl className="conc-stats res-counts"><div><dt>Gains</dt><dd>{r.distribution.gains}</dd></div><div><dt>Losses</dt><dd>{r.distribution.losses}</dd></div><div><dt>Break-even</dt><dd>{r.distribution.breakeven}</dd></div><div><dt>Result unavailable</dt><dd>{r.distribution.unavailable}</dd></div></dl>
        : <p className="t3">The backend didn’t return the distribution of results.</p>}
      <div className="side-grid">
        <div><h4 className="comp-h">Largest gains</h4>{r.largestGains.length ? list(r.largestGains) : <p className="t3">No gains in this period.</p>}</div>
        <div><h4 className="comp-h">Largest losses</h4>{r.largestLosses.length ? list(r.largestLosses) : <p className="t3">No losses in this period.</p>}</div>
      </div>
      {act.length > 0 && <><h4 className="comp-h">Exits per day</h4>
        <div className="hist months" role="list" aria-label="Exits per day">{act.map((a) => <div role="listitem" key={a.day} className="hist-c"><span className="hist-b seq" role="img" style={{ height: `${(a.exits / top) * 100}%` }} aria-label={`${day(a.day)}: ${count(a.exits, 'exit')}`} /><small className="t3">{act.length <= 14 ? day(a.day).replace(/, \d{4}$/, '') : ''}</small></div>)}</div></>}
      {r.categoryCoverage && r.categoryCoverage.unlabeled > 0 && <p className="t3 comp-denom">{count(r.categoryCoverage.unlabeled, 'fill')} without a market category.</p>}
    </div>
    <div className="dt-wrap"><table className="dt rec-table" aria-label="Exit fills">
      <thead><tr><th scope="col">Date</th><th scope="col">Market and outcome</th><th scope="col" className="r">Quantity</th><th scope="col" className="r">Proceeds</th><th scope="col" className="r">Entry (avg. execution)</th><th scope="col" className="r">Fee</th><th scope="col" className="r">Gross realized</th><th scope="col" className="r">Net realized</th></tr></thead>
      <tbody>{r.items.map((i) => <tr key={i.id}><td className="tnum">{day(i.at)}</td><td className="mkt">{i.title ?? 'Unnamed instrument'}{i.outcome && <small className="t3"> {i.outcome.toUpperCase()}</small>}<small className="t3" style={{ display: 'block' }}>{venueName(i.venue)}{i.positionSizeBeforeExit != null ? `, held ${num(i.positionSizeBeforeExit)} before exit` : ''}</small></td>
        <td className="r tnum">{num(i.quantity) ?? <span className="t3">Unavailable</span>}</td><td className="r">{native(i.executionNotional, i.asset ?? asset)}<small className="t3" style={{ display: 'block' }}>{BASIS[i.notionalBasis ?? ''] ?? 'Basis not stated'}</small></td>
        <td className="r">{i.averageEntryExecutionPrice == null ? <span className="t3">Unknown</span> : native(i.averageEntryExecutionPrice, i.asset ?? asset)}{i.costBasis != null && <small className="t3" style={{ display: 'block' }}>basis {native(i.costBasis, asset)} incl. fees</small>}</td>
        <td className="r">{i.fee == null ? <span className="t3">not reported</span> : native(i.fee, i.asset ?? asset)}</td>
        <td className="r">{i.grossRealized == null ? <span className="t3">Unavailable</span> : native(i.grossRealized, i.asset ?? asset)}</td>
        <td className="r">{i.realized == null ? <span className="t3">Unavailable</span> : <>{native(i.realized, i.asset ?? asset)}{i.realizedReturn && <small className="t3" style={{ display: 'block' }}>{pct(i.realizedReturn)}</small>}</>}</td></tr>)}</tbody>
    </table></div>
    <div className="foot"><span>{count(r.total, 'exit fill')}, page {page + 1} of {pages}</span>
      <span className="row"><Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</Button><Button size="sm" variant="ghost" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)}>Next</Button></span></div>
  </>}</Loading>
  </>
}

/** Positions held to settlement, from the backend's resolved-positions population (never mixed with exit fills). The
 *  backend reports wins per side and its banded calibration: the weighted gross acquisition price against how often
 *  the held outcome occurred, in seven fixed bands, with a Brier score. Nothing is re-banded or re-derived here. */
const CAL_VIEWS = ['All', 'YES and NO', 'Matched markets', 'Distinct forecasts'] as const
const band = (b: CalibrationBand) => `${b.lower.toFixed(1)}–${b.upper.toFixed(1)}`
const toBins = (set: CalibrationSet, side?: string): ReliabilityBin[] => set.bins.map((b) => ({ key: `${side ?? 'all'}:${b.lower}`, label: band(b), side, n: b.n, avgEntry: b.meanReference, observed: b.frequency, gap: b.gap, limited: b.n > 0 && b.n < MIN }))
function Calibration({ q }: { q: Q }) {
  const read = () => Promise.all([readResolved(q.portfolioId, q), readResolved(q.portfolioId, { ...q, side: 'yes' }), readResolved(q.portfolioId, { ...q, side: 'no' })])
  const { cur, retry } = useRead<ResolvedSummary[]>(JSON.stringify(['resolved', q]), read)
  const [view, setView] = useState<(typeof CAL_VIEWS)[number]>('All')
  const rate = (s: ResolvedSummary) => (s.winRate == null ? 'Unavailable' : `${(s.winRate * 100).toFixed(0)}%`)
  if (!cur) return <div className="card-b"><div className="skeleton" style={{ height: 120 }} /></div>
  if (cur.error || !cur.v) return <div className="card-b"><Callout tone="warn" icon="alert">Resolved positions couldn’t be loaded. {cur.error} <button type="button" className="link" onClick={retry}>Try again</button></Callout></div>
  const [all, yes, no] = cur.v
  const cal = all.calibration ?? null
  const views = CAL_VIEWS.filter((v) => v === 'All' || (v === 'YES and NO' ? cal?.yes && cal.no : v === 'Matched markets' ? cal?.matched : cal?.distinct))
  const set = (): { bins: ReliabilityBin[]; n: number; brier: { label: string; v: number | null }[] } | null => {
    if (!cal) return null
    if (view === 'YES and NO' && cal.yes && cal.no) return { bins: [...toBins(cal.yes, 'YES'), ...toBins(cal.no, 'NO')], n: cal.yes.n + cal.no.n, brier: [{ label: 'YES', v: cal.yes.brier }, { label: 'NO', v: cal.no.brier }] }
    if (view === 'Matched markets' && cal.matched) return { bins: [...toBins(cal.matched.yes, 'YES'), ...toBins(cal.matched.no, 'NO')], n: cal.matched.yes.n + cal.matched.no.n, brier: [{ label: 'YES', v: cal.matched.yes.brier }, { label: 'NO', v: cal.matched.no.brier }] }
    if (view === 'Distinct forecasts' && cal.distinct) return { bins: toBins(cal.distinct), n: cal.distinct.n, brier: [{ label: 'Distinct', v: cal.distinct.brier }] }
    return { bins: toBins(cal.all), n: cal.all.n, brier: [{ label: 'All', v: cal.all.brier }] }
  }
  const shown = set()
  const sided = view === 'YES and NO' || view === 'Matched markets'
  return <div className="card-b">
    {all.sampleCount === 0 ? <div className="empty"><p>No position settled in this period.</p></div> : <>
      <div className="tiles">
        {([['All settled', all], ['YES held to settlement', yes], ['NO held to settlement', no]] as const).map(([l, s]) =>
          <Tile key={l} label={l} value={rate(s)} foot={`${s.wins} of ${count(s.eligibleCount, 'verified settlement')}${s.eligibleCount < MIN && s.eligibleCount ? ', small sample' : ''}`} />)}
      </div>
      {all.excludedCount > 0 && <p className="t3 comp-denom">{count(all.excludedCount, 'settlement')} without a verified outcome or posted record {all.excludedCount === 1 ? 'is' : 'are'} excluded, not counted as losses.</p>}
      {!cal ? <p className="unavailable">The backend didn’t return banded calibration for this scope.</p> : <>
        <div className="comp-bar"><Seg label="Calibration view" options={views} value={views.includes(view) ? view : 'All'} onChange={setView} />
          {shown && <span className="t3">Brier score {shown.brier.map((b) => `${b.label === 'All' || b.label === 'Distinct' ? '' : b.label + ' '}${b.v == null ? 'unavailable' : b.v.toFixed(3)}`).join(' · ')}</span>}</div>
        {shown && shown.n === 0 ? <p className="unavailable">No settlement in this view has a known acquisition price, so there is nothing to band.</p>
          : shown && <ReliabilityChart bins={shown.bins} showSide={sided} label="Calibration by acquisition price" bandLabel="Acquisition price" nLabel="Settled" xLabel="Avg. price" yLabel="Occurred" unit="settlement" />}
        <p className="t3 comp-denom">
          {view === 'Matched markets' ? 'Only markets where both YES and NO were held in this scope, so each side is compared on the same markets. '
            : view === 'Distinct forecasts' ? `One sample per market outcome, so repeated entries into the same outcome count once${cal.distinct?.repeatedPostings ? ` (${count(cal.distinct.repeatedPostings, 'repeated posting')} merged)` : ''}. `
            : 'One sample per settlement record. '}
          Price is the weighted gross acquisition price, never the fee-inclusive basis. {cal.excluded > 0 ? `${count(cal.excluded, 'settlement')} without a known acquisition price ${cal.excluded === 1 ? 'is' : 'are'} excluded. ` : ''}Bands under {MIN} settlements are marked limited.
        </p>
      </>}
    </>}
    <p className="t3 comp-denom">How often the held outcome occurred against the price paid, from verified settlements. A past rate isn’t a forecast.</p>
  </div>
}
