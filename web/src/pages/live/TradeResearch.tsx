/* Backend trading research: the same five views and cohort presets as the Sample portfolio, over the backend's exit fills (sales) after
   the period opening. Groups, bands and counts are the backend's (`groupBy`, `secondaryGroupBy`); bands are kept as the
   backend defines them (four price bands, lower bound included) and never re-derived. Maker/Taker and the Liquidity role
   grouping appear only when an exit in the selected scope and period has a reported fill role; roles are never inferred.
   Calibration uses the backend's resolved-positions bands. */
import { ReliabilityChart, type ReliabilityBin } from '../../components/research/Reliability'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, Callout, CardHeader, Chip, Seg, Tabs, Tile, cx } from '../../components/ui'
import { Heatmap } from '../../components/research/charts'
import { count } from '../../lib/text'
import { FAILURE_TEXT, failureKind } from '../../data/liveWorkspace'
import { RESEARCH_GROUPS, readResolved, readTradeResearch, type CalibrationBand, type CalibrationSet, type ResolvedSummary, type ExitFill, type ResearchGroup, type TradeResearch } from '../../data/live/research'
import { day, native, num, useApproachingSection, venueName } from './common'
import { COHORT_PRESETS, type CohortPreset } from '../analytics/researchViews'
/** Presets offered for this scope and period: Maker/Taker only when the backend reports at least one maker or taker exit. */
export const cohortPresets = (roleSupported: boolean): readonly CohortPreset[] => COHORT_PRESETS.filter((p) => roleSupported || p !== 'Maker/Taker')
/** Grouping options for Custom cohorts and the matrix; the liquidity role joins them only with reported role evidence. */
export const groupOptions = (roleSupported: boolean): ResearchGroup[] => [...RESEARCH_GROUPS, ...(roleSupported ? ['liquidityRole' as const] : [])]

export const RESEARCH_VIEWS = ['Trade results', 'Cohorts', 'Scatter', 'Matrix', 'Calibration'] as const
export type ResearchView = (typeof RESEARCH_VIEWS)[number]
const PAGE = 25
const MIN = 5
export const GROUP_LABEL: Record<ResearchGroup, string> = { liquidityRole: 'Liquidity role', venue: 'Venue', market: 'Market', event: 'Event', category: 'Category', outcome: 'Outcome', entryBasisBand: 'Entry basis (with fees)', entryExecutionPriceBand: 'Entry price', exitQuantityBand: 'Exit size', preExitPositionSizeBand: 'Position before exit', holdingDurationBand: 'Holding period', region: 'Region', subcategory: 'Subcategory', contractType: 'Contract type', account: 'Account' }
const BAND: Record<string, string> = { '0_to_0.25': 'Below 0.25', '0.25_to_0.50': '0.25 to 0.50', '0.50_to_0.75': '0.50 to 0.75', '0.75_or_more': '0.75 or more', under_10: 'Under 10 contracts', '10_to_100': '10 to 100', '100_to_1000': '100 to 1,000', '1000_or_more': '1,000 or more',
  under_1_day: 'Under 1 day', '1_to_7_days': '1 to 7 days', '7_to_30_days': '7 to 30 days', '30_days_or_more': '30 days or more' }
const BAND_ORDER = Object.keys(BAND)
/** Band groups in ascending order (as defined above); any other grouping keeps the backend's order. */
export function bandOrder<T>(items: T[], id: (x: T) => unknown): T[] {
  const at = (x: T) => BAND_ORDER.indexOf(String(id(x)))
  return items.every((x) => at(x) >= 0) ? [...items].sort((a, b) => at(a) - at(b)) : items
}
const BASIS: Record<string, string> = { unavailable: 'No verified amount', hypothetical: 'Simulated execution', verified: 'Reported amount', user_declared: 'Declared amount', quantity_times_price: 'Quantity × price' }
const pct = (d: string | null) => { const x = num(d); return x == null ? 'Unavailable' : `${(x * 100).toFixed(1)}%` }

function useRead<T>(key: string, read: () => Promise<T>, enabled = true) {
  const [st, setSt] = useState<{ key: string; v: T | null; error: string | null } | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => { if (!enabled) return; let on = true; read().then((v) => on && setSt({ key: key + tick, v, error: null }), (e) => on && setSt({ key: key + tick, v: null, error: FAILURE_TEXT[failureKind(e)] })); return () => { on = false } }, [key, tick, enabled]) // eslint-disable-line react-hooks/exhaustive-deps
  return { cur: st && st.key === key + tick ? st : null, retry: () => setTick((t) => t + 1) }
}

/** `asset: null` is the whole portfolio: grouped results come in `currency` (the backend converts each exit at its
 *  own cutoff); each fill keeps its own native amounts. `unit` is what grouped amounts are shown in. */
interface Q { revision?: string; fxAsOf?: string; portfolioId: string; asset: string | null; currency: string | null; venue?: string | null; unit: string; asOf: string; from: string }
/** One backend read for a grouping; keyed by everything that scopes the result. */
function useResearch(q: Q, group: ResearchGroup, second: ResearchGroup | '', page = 0, limit = PAGE, enabled = true) {
  const key = JSON.stringify([q.portfolioId, q.revision, q.fxAsOf, q.asset, q.currency, q.venue, q.asOf, q.from, group, second, page, limit])
  return useRead<TradeResearch>(key, () => readTradeResearch(q.portfolioId, { asset: q.asset, currency: q.currency, translation: 'cutoff', rateEvidenceMode: 'retrospective', fxAsOf: q.fxAsOf, ...(q.venue ? { venue: q.venue } : {}), asOf: q.asOf, from: q.from, groupBy: group, ...(second ? { secondaryGroupBy: second } : {}), offset: page * limit, limit }), enabled)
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

export function TradeResearchCard({ revision, fxAsOf, portfolioId, asset, venue, currency, asOf, from }: { revision?: string; fxAsOf?: string; portfolioId: string; asset: string | null; venue?: string | null; currency: string; asOf: string; from: string | null }) {
  const { ref, ready } = useApproachingSection()
  if (!from) return null
  return <section id="research" ref={ref} className="card anchor">
    <TradeResearchViews ready={ready} q={{ revision, fxAsOf, portfolioId, asset, currency: asset ? null : currency, venue, unit: asset ?? currency, asOf, from }} />
  </section>
}

function TradeResearchViews({ q, ready }: { q: Q; ready: boolean }) {
  const [view, setView] = useState<ResearchView>('Trade results')
  const [preset, setPreset] = useState<CohortPreset>('Entry price')
  // The first page of exits (Trade results, the default view) also carries the period's role coverage, so applicability
  // needs no extra request. Until it arrives, and when it reports no role, Maker/Taker isn't offered.
  const firstPage = useResearch(q, 'venue', '', 0, PAGE, ready)
  const roles = firstPage.cur?.v?.liquidityRoleCoverage
  const roleSupported = !!roles && roles.maker + roles.taker > 0
  const presets = cohortPresets(roleSupported)
  const activePreset = presets.includes(preset) ? preset : 'Entry price'
  const unit = q.unit
  return (
    <>
      <CardHeader title="Trading research" info="Exit win rate counts individual sales with a known net result. Position win rate counts completed position cycles." />
      <div className="card-b res-tabs"><Tabs label="Trading research view" options={RESEARCH_VIEWS} value={view} onChange={setView} /></div>
      {view === 'Cohorts' && <>
        <div className="card-b res-tools res-presets"><span className="tool">Cohorts<Seg label="Cohort preset" options={presets} value={activePreset} onChange={setPreset} /></span></div>
        {activePreset === 'Custom' && <Cohorts key={`custom-${roleSupported}`} q={q} roleSupported={roleSupported} />}
        {activePreset === 'Entry price' && <Cohorts key="entry" q={q} fixed={['entryExecutionPriceBand', 'entryBasisBand']} note="Four bands of the average price paid per contract, lower bound included. Entry price excludes fees; entry basis includes them." />}
        {activePreset === 'Maker/Taker' && <Cohorts key="role" q={q} fixed={['liquidityRole']} note="Exits grouped by the fill role the venue reported: maker (a resting order was filled) or taker (the order took a resting one). Exits without a reported role form their own group." />}
        {activePreset === 'YES/NO' && <><Cohorts key="side" q={q} fixed={['outcome']} note="YES and NO exit fills compared directly; each outcome is its own population." /><h4 className="card-b comp-h">Matched entry-price bands</h4><Matrix q={q} asset={unit} fixed={['outcome', 'entryExecutionPriceBand']} /></>}
      </>}
      {view === 'Scatter' && <Scatter q={q} asset={unit} />}
      {view === 'Matrix' && <Matrix key={`matrix-${roleSupported}`} q={q} asset={unit} roleSupported={roleSupported} />}
      {view === 'Calibration' && <Calibration q={q} />}
      {view === 'Trade results' && <Results q={q} asset={unit} firstPage={firstPage} />}
    </>
  )
}

function Cohorts({ q, fixed, note, roleSupported = false }: { q: Q; fixed?: ResearchGroup[]; note?: string; roleSupported?: boolean }) {
  const options = fixed ?? groupOptions(roleSupported).filter((g) => g !== 'entryBasisBand' && g !== 'entryExecutionPriceBand')
  const [group, setGroup] = useState<ResearchGroup>(options[0])
  const [metric, setMetric] = useState<'Win rate' | 'Net realized on recorded exits'>('Win rate')
  const [display, setDisplay] = useState<'Chart' | 'Table'>('Chart')
  const { cur, retry } = useResearch(q, group, '')
  const label = labeler(cur?.v)
  return <>
    <div className="card-b res-tools">
      {options.length > 1 && (fixed ? <Seg label="Band basis" options={options.map((g) => GROUP_LABEL[g])} value={GROUP_LABEL[group]} onChange={(l) => setGroup(options.find((g) => GROUP_LABEL[g] === l)!)} />
        : <label className="tool">Group by<select className="select" aria-label="Group by" value={group} onChange={(e) => setGroup(e.target.value as ResearchGroup)}>{options.map((g) => <option key={g} value={g}>{GROUP_LABEL[g]}</option>)}</select></label>)}
      {display === 'Chart' && <Seg label="Cohort metric" options={['Win rate', 'Net realized on recorded exits'] as const} value={metric} onChange={setMetric} />}
      <Seg label="Cohort display" options={['Chart', 'Table'] as const} value={display} onChange={setDisplay} />
    </div>
    {note && <p className="card-b t3 comp-denom">{note}</p>}
    <Loading cur={cur} retry={retry}>{(r) => {
      const val = (g: TradeResearch['groups'][number]) => num(metric === 'Win rate' ? g.winRate : g.knownNetRealized)
      const groups = bandOrder(r.groups, (g) => g.id)
      const max = Math.max(1e-9, ...groups.map((g) => Math.abs(val(g) ?? 0)))
      const signed = metric !== 'Win rate'
      return display === 'Chart'
        ? <div className="card-b"><div role="list" aria-label={`${GROUP_LABEL[group]} cohorts`} className="cb">{groups.map((g) => { const v = val(g), small = g.eligibleCount < MIN, w = v == null ? 0 : (Math.abs(v) / max) * (signed ? 50 : 100)
          return <div role="listitem" key={String(g.id)} className={cx('cb-row', small && 'sparse')}>
            <span className="cb-l">{label(group, g.id)}<small className="t3">{g.eligibleCount} of {count(g.sampleCount, 'fill')} with a known result</small></span>
            <span className={cx('cb-track', signed && 'signed')}>{v != null && <i className={cx(signed && (v >= 0 ? 'pos' : 'neg'))} style={signed ? { width: `${w}%`, [v >= 0 ? 'left' : 'right']: '50%' } : { width: `${w}%` }} />}</span>
            <span className="cb-v tnum">{metric === 'Win rate' ? pct(g.winRate) : native(g.knownNetRealized, q.unit)}{small && v != null ? <> <Chip>small sample</Chip></> : null}</span>
          </div> })}</div></div>
        : <div className="dt-wrap"><table className="dt" aria-label="Trade results by group">
          <thead><tr><th scope="col">{GROUP_LABEL[group]}</th><th scope="col" className="r">Fills</th><th scope="col" className="r">With known result</th><th scope="col" className="r">Win rate</th><th scope="col" className="r">Known net realized</th></tr></thead>
          <tbody>{groups.map((g) => <tr key={String(g.id)}><td>{label(group, g.id)}</td><td className="r tnum">{g.sampleCount}</td><td className="r tnum">{g.eligibleCount}{g.excludedCount ? <small className="t3"> ({g.excludedCount} excluded)</small> : null}</td>
            <td className="r">{g.eligibleCount < MIN && g.winRate != null ? <span title={`Fewer than ${MIN} fills with a known result`}>{pct(g.winRate)} <Chip>small sample</Chip></span> : pct(g.winRate)}</td><td className="r">{native(g.knownNetRealized, q.unit)}</td></tr>)}</tbody>
        </table></div>
    }}</Loading>
  </>
}

const MATRIX_METRICS = ['Win rate', 'Known net realized', 'Fills'] as const
function Matrix({ q, asset, fixed, roleSupported = false }: { q: Q; asset: string; fixed?: [ResearchGroup, ResearchGroup]; roleSupported?: boolean }) {
  const groups = groupOptions(roleSupported)
  const [rowsG, setRowsG] = useState<ResearchGroup>(fixed?.[0] ?? 'entryExecutionPriceBand')
  const [colsG, setColsG] = useState<ResearchGroup>(fixed?.[1] ?? 'holdingDurationBand')
  const [metric, setMetric] = useState<(typeof MATRIX_METRICS)[number]>('Win rate')
  const { cur, retry } = useResearch(q, rowsG, colsG)
  const label = labeler(cur?.v)
  return <>
    <div className="card-b res-tools">
      {!fixed && <>
        <label className="tool">Rows<select className="select" aria-label="Rows" value={rowsG} onChange={(e) => setRowsG(e.target.value as ResearchGroup)}>{groups.filter((g) => g !== colsG).map((g) => <option key={g} value={g}>{GROUP_LABEL[g]}</option>)}</select></label>
        <label className="tool">Columns<select className="select" aria-label="Columns" value={colsG} onChange={(e) => setColsG(e.target.value as ResearchGroup)}>{groups.filter((g) => g !== rowsG).map((g) => <option key={g} value={g}>{GROUP_LABEL[g]}</option>)}</select></label>
      </>}
      <Seg label="Matrix metric" options={MATRIX_METRICS} value={metric} onChange={setMetric} />
    </div>
    <Loading cur={cur} retry={retry}>{(r) => {
      const rows = bandOrder([...new Map(r.groups.map((g) => [String(g.id), { key: String(g.id), label: label(rowsG, g.id) }])).values()], (x) => x.key)
      const cols = bandOrder([...new Map(r.groups.map((g) => [String(g.secondaryId), { key: String(g.secondaryId), label: label(colsG, g.secondaryId) }])).values()], (x) => x.key)
      return <div className="card-b"><Heatmap label={`${GROUP_LABEL[rowsG]} by ${GROUP_LABEL[colsG]}`} rowHead={`${GROUP_LABEL[rowsG]} \\ ${GROUP_LABEL[colsG]}`} valueLabel={metric.toLowerCase()}
        scale={metric === 'Known net realized' ? 'diverging' : 'sequential'} minN={MIN} empty="No fills" unit={metric === 'Fills' ? 'fills' : 'fills with a known result'}
        rows={rows} cols={cols}
        cell={(rk, ck) => { const g = r.groups.find((x) => String(x.id) === rk && String(x.secondaryId) === ck); if (!g) return null
          const v = metric === 'Fills' ? g.sampleCount : num(metric === 'Win rate' ? g.winRate : g.knownNetRealized)
          return { value: v, n: metric === 'Fills' ? g.sampleCount : g.eligibleCount, display: v == null ? 'n/a' : metric === 'Fills' ? String(v) : metric === 'Win rate' ? pct(g.winRate) : native(g.knownNetRealized, asset), sub: `${g.eligibleCount} of ${count(g.sampleCount, 'fill')}` } }} />
        <p className="t3 comp-denom">{r.cohortBoundaries === 'inclusive_lower_exclusive_upper' ? 'Band boundaries include the lower bound.' : ''}</p></div>
    }}</Loading>
  </>
}

function Scatter({ q, asset }: { q: Q; asset: string }) {
  const [x, setX] = useState<'Entry price' | 'Holding period'>('Entry price')
  const { cur, retry } = useResearch(q, 'venue', '', 0, 100)
  return <>
    <div className="card-b res-tools"><Seg label="Scatter axis" options={['Entry price', 'Holding period'] as const} value={x} onChange={setX} /></div>
    <Loading cur={cur} retry={retry}>{(r) => {
      const pts = r.items.map((i) => ({ i, x: x === 'Entry price' ? num(q.currency ? i.reportingAmounts?.entry : i.averageEntryExecutionPrice) : (num(i.meanAcquisitionAgeMs) ?? NaN) / 86_400_000, y: num(i.realizedReturn) }))
      const ok = pts.filter((p): p is { i: ExitFill; x: number; y: number } => p.x != null && Number.isFinite(p.x) && p.y != null)
      return <div className="card-b"><ScatterPlot pts={ok} xLabel={x === 'Entry price' ? 'Average entry price per contract' : 'Holding period, days'} asset={asset} consolidated={!!q.currency} />
        <p className="t3 comp-denom">The {count(r.items.length, 'most recent exit fill')} of {r.total}. {r.items.length - ok.length ? `${count(r.items.length - ok.length, 'fill')} without a known ${x === 'Entry price' ? 'entry price' : 'holding period'} or result aren’t plotted.` : ''}</p></div>
    }}</Loading>
  </>
}

function ScatterPlot({ pts, xLabel, asset, consolidated }: { pts: { i: ExitFill; x: number; y: number }[]; xLabel: string; asset: string; consolidated: boolean }) {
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
        aria-label={`${p.i.title ?? 'Unnamed instrument'}: return ${(p.y * 100).toFixed(1)}%, ${xLabel.toLowerCase()} ${p.x.toFixed(2)}, net ${native(consolidated ? p.i.reportingNet : p.i.realized, consolidated ? asset : p.i.asset ?? asset)}`} onPointerEnter={() => setHot(k)} onPointerLeave={() => setHot(null)} onFocus={() => setHot(k)} onBlur={() => setHot(null)} />)}
    </svg>
    <div className="t3 tm-readout" aria-live="polite">{hot != null ? `${pts[hot].i.title ?? 'Unnamed instrument'}, ${day(pts[hot].i.at)}: return ${(pts[hot].y * 100).toFixed(1)}%, net ${native(consolidated ? pts[hot].i.reportingNet : pts[hot].i.realized, consolidated ? asset : pts[hot].i.asset ?? asset)}` : 'Hover or focus a point for its fill.'}</div>
  </div>
}

function Results({ q, asset, firstPage }: { q: Q; asset: string; firstPage: ReturnType<typeof useResearch> }) {
  const [page, setPage] = useState(0)
  const subsequent = useResearch(q, 'venue', '', page, PAGE, page > 0)
  const { cur, retry } = page === 0 ? firstPage : subsequent
  const pages = cur?.v ? Math.max(1, Math.ceil(cur.v.total / PAGE)) : 1
  const act = useMemo(() => cur?.v?.dailyExitActivity ?? [], [cur])
  const top = Math.max(1, ...act.map((a) => a.exits))
  const net = (i: ExitFill) => q.currency ? i.reportingNet : i.realized
  const money = (i: ExitFill, value: string | null | undefined) => native(value, q.currency ?? i.asset ?? asset)
  const list = (xs: ExitFill[]) => <ol className="plain-list res-top">{xs.map((i) => <li key={i.id}>{i.title ?? 'Unnamed instrument'}{i.outcome && <small className="t3"> {i.outcome.toUpperCase()}</small>} <span className={cx('tnum', (num(net(i)) ?? 0) >= 0 ? 'gain' : 'loss')}>{money(i, net(i))}</span> <small className="t3">{day(i.at)}</small></li>)}</ol>
  return <>
    <Loading cur={cur} retry={retry}>{(r) => <>
    <div className="card-b">
      <div className="tiles">
        <Tile label="Recorded exits" value={String(r.postedCount)} />
        {r.distribution?.winRate != null &&
          <Tile label="Exit win rate" value={pct(r.distribution.winRate)}
            foot={count(r.distribution.gains + r.distribution.losses + r.distribution.breakeven, 'exit with a result')} />}
      </div>
      {r.availability === 'work_limit' && <Callout tone="warn" icon="alert">Choose a shorter period to include all recorded exits in the analysis.</Callout>}
      {r.distribution ? <dl className="conc-stats res-counts"><div><dt>Gains</dt><dd>{r.distribution.gains}</dd></div><div><dt>Losses</dt><dd>{r.distribution.losses}</dd></div><div><dt>Break-even</dt><dd>{r.distribution.breakeven}</dd></div></dl>
        : null}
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
        <td className="r tnum">{num(i.quantity) ?? <span className="t3">Unavailable</span>}</td><td className="r">{money(i, q.currency ? i.reportingAmounts?.execution : i.executionNotional)}<small className="t3" style={{ display: 'block' }}>{BASIS[i.notionalBasis ?? ''] ?? 'Basis not stated'}</small></td>
        <td className="r">{money(i, q.currency ? i.reportingAmounts?.entry : i.averageEntryExecutionPrice)}{(q.currency ? i.reportingAmounts?.basis : i.costBasis) != null && <small className="t3" style={{ display: 'block' }}>basis {money(i, q.currency ? i.reportingAmounts?.basis : i.costBasis)} incl. fees</small>}</td>
        <td className="r">{money(i, q.currency ? i.reportingAmounts?.fee : i.fee)}</td>
        <td className="r">{money(i, q.currency ? i.reportingAmounts?.gross : i.grossRealized)}</td>
        <td className="r">{net(i) == null ? <span className="t3">—</span> : <>{money(i, net(i))}{i.realizedReturn && <small className="t3" style={{ display: 'block' }}>{pct(i.realizedReturn)}</small>}</>}</td></tr>)}</tbody>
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
        {([['All settled', all], ['YES held to settlement', yes], ['NO held to settlement', no]] as const).filter(([, summary]) => summary.winRate !== null).map(([l, s]) =>
          <Tile key={l} label={l} value={rate(s)} foot={`${s.wins} of ${count(s.eligibleCount, 'verified settlement')}${s.eligibleCount < MIN && s.eligibleCount ? ', small sample' : ''}`} />)}
      </div>
      {all.excludedCount > 0 && <p className="t3 comp-denom">{count(all.excludedCount, 'settlement')} without a verified outcome or posted record {all.excludedCount === 1 ? 'is' : 'are'} excluded, not counted as losses.</p>}
      {!cal || !shown?.n ? null : <>
        <div className="comp-bar"><Seg label="Calibration view" options={views} value={views.includes(view) ? view : 'All'} onChange={setView} />
          {shown && <span className="t3">Brier score {shown.brier.map((b) => `${b.label === 'All' || b.label === 'Distinct' ? '' : b.label + ' '}${b.v == null ? 'unavailable' : b.v.toFixed(3)}`).join(', ')}</span>}</div>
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
