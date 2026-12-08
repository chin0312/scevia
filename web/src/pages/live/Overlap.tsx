/* Overlap Explorer for a backend portfolio, on the shared Overlap shell.
   - Within portfolio: repeated exposure from the backend's own allocation weights (one dimension, one denominator, the
     known marked value). The frontend only selects which backend groups repeat (an instrument in several accounts, an
     event or category with several positions) and adds their weights; unmapped holdings stay outside every group.
   - Compare events and markets: the backend's instrument metadata; a missing value is unknown and never shared.
   - Compare portfolios: POST /analytics/overlap, the backend's Σ min(wL, wR) on one basis and cutoff.
   - Relationships: the backend's reviewed relationships between held events (event detail).
   - Correlation: the backend's aligned reference history and pairwise coefficients. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Chip, Seg } from '../../components/ui'
import { DonutLegend, PairedBars, stableColors, type LegendSlice } from '../../components/research/charts'
import { AttributeTable, CompareItems, ExposureMatrix, MultiPicker, OverlapDonuts, OverlapExplorer, OverlapLevels, RelationshipsView, RepeatedView, type MatrixMeasure, type OverlapLevel, type RelRow, type RepeatedModel } from '../risk/overlap'
import { Heatmap } from '../../components/research/charts'
import { useReporting } from '../../lib/reporting'
import { readLiveEvent, readLiveMarket } from '../../data/live/marketDetail'
import { gridFloor, readLiveAligned, type AlignedResult, type AlignedTransformation } from '../../data/live/aligned'
import type { RelClass } from '../../data/types'
import { comparableKey } from '../../lib/classification'
import { horizonOf } from '../../lib/classification'
import { pct } from '../../lib/format'
import { count } from '../../lib/text'
import type { Exposure, InstrumentRow } from '../../data/live/contracts'
import { readLiveOverlap, type LiveOverlapBasis, type LiveOverlapDimension, type OverlapResult, type OverlapSelection } from '../../data/live/overlap'
import { LiveDetail, positionKey, positionTitle, type LiveOpen } from './PositionDetail'
import { marketTitle, native, num, venueName } from './common'

const LEVELS = ['instrument', 'event', 'category'] as const
type Level = (typeof LEVELS)[number]
const LEVEL_LABEL: Record<Level, string> = { instrument: 'Instrument', event: 'Event', category: 'Category' }
const p1 = (w: number | null) => (w == null ? 'Unavailable' : pct(w * 100))

/** A position of this asset that the portfolio held earlier (quantity now zero), with its catalog market. */
export interface ClosedRef { instrument: string; market: string; venue: string }
export function LiveOverlap({ exp, asset, portfolioId, asOf, portfolios, closed = [], assetControl }: { exp: Exposure | null; asset: string; portfolioId: string; asOf: string; portfolios?: ComparablePortfolio[]; closed?: ClosedRef[]; assetControl?: ReactNode }) {
  const [deep, setDeep] = useState<LiveOpen | null>(null)
  if (!exp) return <OverlapExplorer right={assetControl} sub={`Open positions, ${asset}`} render={() => <p className="unavailable">Needs the backend’s exposure result.</p>} />
  const onPosition = (id: string) => setDeep({ kind: 'position', id })
  return <>
    <OverlapExplorer right={assetControl} sub={`Open positions, ${asset}, by the backend’s known marked value`} render={(v) =>
      v === 'Within portfolio' ? <Within exp={exp} asset={asset} onOpen={setDeep} />
      : v === 'Compare events and markets' ? <CompareLive exp={exp} />
      : v === 'Compare portfolios' ? <ComparePortfolios exp={exp} asset={asset} portfolioId={portfolioId} asOf={asOf} portfolios={portfolios ?? []} />
      : v === 'Relationships' ? <LiveRelationships exp={exp} onPosition={onPosition} />
      : <LiveCorrelation exp={exp} asOf={asOf} closed={closed} />} />
    {deep && <LiveDetail open={deep} exp={exp} asset={asset} onClose={() => setDeep(null)} />}
  </>
}

const titleOf = (exp: Exposure, level: Level | 'market', id: string) => {
  if (level === 'category') return id
  const i = exp.instruments.find((x) => (level === 'event' ? x.event : level === 'market' ? x.market : x.instrument) === id)
  return i ? (level === 'instrument' ? positionTitle(i) : marketTitle(i.title) ?? 'Unnamed') : 'Unmapped'
}

function Within({ exp, asset, onOpen }: { exp: Exposure; asset: string; onOpen: (o: LiveOpen) => void }) {
  const [level, setLevel] = useState<Level>('event')
  const [across, setAcross] = useState<'Platform' | 'Account'>('Platform')
  const [measure, setMeasure] = useState<MatrixMeasure>('column')
  // A group key: unmapped, unclassified, "multiple" or "none" values are opaque and never form a repeated group.
  const keyOf = (i: InstrumentRow) => { const k = level === 'event' ? i.event : level === 'category' ? i.category : i.instrument; return k && comparableKey(k) ? k : null }
  const alloc = exp.allocations[level === 'event' ? 'byEvent' : level === 'category' ? 'byCategory' : 'byInstrument'] ?? null
  const groups = new Map<string, InstrumentRow[]>()
  for (const i of exp.instruments) { const k = keyOf(i); if (k) groups.set(k, [...(groups.get(k) ?? []), i]) }
  const repeats = (g: InstrumentRow[]) => (level === 'instrument' ? new Set(g.map((i) => `${i.venue}|${i.account}`)).size > 1 : g.length > 1)
  const rows = alloc?.rows ?? []
  const weightOf = (id: string) => rows.find((r) => r.id === id)?.weight?.value ?? null
  const rep = [...groups.entries()].filter(([, g]) => repeats(g)).map(([id, g]) => ({ id, g, w: weightOf(id) }))
  const complete = !!alloc && alloc.availability !== 'unavailable' && rows.every((r) => r.weight != null)
  const repShare = complete ? rep.reduce((s, r) => s + (r.w ?? 0), 0) : null
  const mapped = complete ? rows.filter((r) => comparableKey(r.id)).reduce((s, r) => s + (r.weight?.value ?? 0), 0) : null
  const affected = rep.flatMap((r) => r.g)
  const unmapped = alloc?.coverage.unmappedHoldings ?? 0
  const partial = !!alloc && (alloc.availability === 'known_subset' || unmapped > 0 || (exp.unmarkedPositions ?? 0) > 0)
  const openGroup = (id: string, g: InstrumentRow[], sub: string) => (g.length === 1 ? onOpen({ kind: 'position', id: positionKey(g[0]) })
    : onOpen({ kind: 'group', title: titleOf(exp, level, id), sub, ids: g.map(positionKey) }))
  const m: RepeatedModel = {
    share: repShare, groups: rep.length, affected: affected.length, positions: exp.instruments.length,
    accounts: new Set(affected.map((i) => `${i.venue}|${i.account}`)).size, venues: new Set(affected.map((i) => i.venue)).size,
    split: { repeated: repShare, single: mapped == null || repShare == null ? null : Math.max(0, mapped - repShare), unclassified: mapped == null ? null : Math.max(0, 1 - mapped) < 5e-4 ? 0 : 1 - mapped },
    counts: { repeated: affected.length, unclassified: exp.instruments.filter((i) => !keyOf(i)).length, single: exp.instruments.filter((i) => keyOf(i) && !affected.includes(i)).length },
    rows: rep.sort((a, b) => (b.w ?? 0) - (a.w ?? 0)).map((r) => ({ key: r.id, label: titleOf(exp, level, r.id), amount: native(rows.find((x) => x.id === r.id)?.knownValue ?? null, asset), weight: r.w, count: r.g.length,
      sub: `${count(r.g.length, 'position')}, ${count(new Set(r.g.map((i) => i.venue)).size, 'platform')}${new Set(r.g.map((i) => i.outcome)).size > 1 ? ', opposing outcomes' : ''}` })),
    onOpen: (k) => { const g = groups.get(k); if (g) openGroup(k, g, `Repeated ${LEVEL_LABEL[level].toLowerCase()} exposure`) },
  }
  // Matrix: by default each column is its own denominator, the backend's known marked value of that platform or
  // account (byVenue / byAccount allocation). "Of portfolio" uses the allocation's portfolio denominator instead.
  const colKey = (i: InstrumentRow) => (across === 'Platform' ? i.venue : JSON.stringify([i.venue, i.account]))
  const colAlloc = exp.allocations[across === 'Platform' ? 'byVenue' : 'byAccount']
  const colDenom = (c: string) => (measure === 'portfolio' ? num(alloc?.denominator ?? exp.byEvent.denominator) : num(colAlloc?.rows.find((r) => r.id === c)?.knownValue ?? null))
  const cols = [...new Map(exp.instruments.map((i) => [colKey(i), { key: colKey(i), label: across === 'Platform' ? venueName(i.venue) : `${i.account.slice(0, 8)} (${venueName(i.venue)})` }])).values()]
    .map((c) => ({ ...c, denominator: (() => { const d = colDenom(c.key); return d == null ? null : native(String(d), asset) })() }))
  const multiAccount = new Set(exp.instruments.map((i) => `${i.venue}|${i.account}`)).size > new Set(exp.instruments.map((i) => i.venue)).size
  const cell = (r: string, c: string) => {
    const xs = (groups.get(r) ?? []).filter((i) => colKey(i) === c)
    if (!xs.length) return null
    const vals = xs.map((i) => num(i.knownMarketValue))
    const amount = vals.some((v) => v == null) ? null : vals.reduce<number>((s, v) => s + v!, 0)
    const d = colDenom(c)
    return { weight: amount == null || !d ? null : amount / d, amount: amount == null ? null : native(String(amount), asset), n: xs.length }
  }
  return <>
    <div className="comp-bar"><Seg label="Overlap level" options={['instrument', 'event', 'underlying', 'category'] as const} value={level} onChange={(l) => l !== 'underlying' && setLevel(l)} render={(o) => (o === 'underlying' ? 'Underlying' : LEVEL_LABEL[o])}
      disabled={(o) => (o === 'underlying' ? 'Needs the backend’s reviewed underlying mapping for these markets' : null)} /></div>
    {!alloc ? <p className="unavailable">The backend didn’t return a {LEVEL_LABEL[level].toLowerCase()} allocation.</p>
      : <RepeatedView level={level} m={m} basis="known marked value" noun="this portfolio" />}
    {partial && <p className="stale comp-denom">Known subset: {count(unmapped, 'holding')} without {LEVEL_LABEL[level].toLowerCase()} metadata ({native(alloc!.coverage.unmappedKnownValue, asset)}){exp.unmarkedPositions ? ` and ${count(exp.unmarkedPositions, 'unpriced position')}` : ''} stay outside every group and are never counted as repeated, so the repeated share is of the known marked value only.</p>}
    <ExposureMatrix rowHead={LEVEL_LABEL[level]} basis="known marked value" across={across} onAcross={setAcross} accountsAvailable={multiAccount}
      measure={measure} onMeasure={setMeasure} coverage={partial ? 'Unpriced and unmapped holdings aren’t in any cell.' : null}
      rows={[...groups.keys()].map((k) => ({ key: k, label: titleOf(exp, level, k) }))} cols={cols} cell={cell}
      onCell={(r, c) => { const xs = (groups.get(r) ?? []).filter((i) => colKey(i) === c); if (xs.length) openGroup(r, xs, cols.find((x) => x.key === c)?.label ?? '') }} />
    <OverlapLevels levels={liveLevels(exp, asset, (id) => onOpen({ kind: 'position', id }))} />
  </>
}

function liveLevels(exp: Exposure, asset: string, onPosition: (id: string) => void): OverlapLevel[] {
  const vals = (g: InstrumentRow[]) => g.map((i) => native(i.knownMarketValue, asset)).join(', ')
  const byInst = new Map<string, InstrumentRow[]>(), byEvent = new Map<string, InstrumentRow[]>()
  for (const i of exp.instruments) {
    byInst.set(i.instrument, [...(byInst.get(i.instrument) ?? []), i])
    if (i.event) byEvent.set(i.event, [...(byEvent.get(i.event) ?? []), i])
  }
  const exact = [...byInst.values()].filter((g) => new Set(g.map((i) => `${i.venue}|${i.account}`)).size > 1)
  const events = [...byEvent.entries()].filter(([, g]) => new Set(g.map((i) => i.instrument)).size > 1)
  return [
    { id: 'exact', title: 'Same instrument in several accounts', help: 'The same canonical instrument held in two or more accounts. Identity is account + instrument.', empty: 'No instrument is held in more than one account.',
      rows: exact.map((g) => ({ key: g[0].instrument, label: positionTitle(g[0]), detail: `${count(g.length, 'account')}: ${vals(g)}` })) },
    { id: 'event', title: 'Several positions on one event', help: 'Two or more instruments that settle on the same event.', empty: 'Every event has a single position.',
      rows: events.map(([id, g]) => ({ key: id, label: marketTitle(g[0].title) ?? 'Event', detail: <>{count(new Set(g.map((i) => i.instrument)).size, 'instrument')}{new Set(g.map((i) => i.outcome)).size > 1 && <>, <Chip tone="warn">opposing outcomes</Chip></>}: {vals(g)}</> })) },
    { id: 'verified', title: 'Verified relationships', help: 'Settlement rules reviewed independently by the backend.', empty: '', rows: [],
      unavailable: exp.settlement.status === 'exact' ? 'Reviewed relationships between held events are listed in the Relationships view.' : `No verified settlement rule covers these holdings (${count(exp.settlement.unsupported, 'market')} unsupported).` },
    { id: 'positions', title: 'Positions', help: 'Every open position, to open its detail.', empty: 'No open positions.',
      rows: exp.instruments.map((i) => ({ key: positionKey(i), label: positionTitle(i), detail: venueName(i.venue), amount: native(i.knownMarketValue, asset), onOpen: () => onPosition(positionKey(i)) })) },
  ]
}

function CompareLive({ exp }: { exp: Exposure }) {
  const [mode, setMode] = useState<'Events' | 'Markets'>('Events')
  const events = [...new Map(exp.instruments.filter((i) => i.event).map((i) => [i.event!, { key: i.event!, label: marketTitle(i.title) ?? 'Event' }])).values()]
  const markets = [...new Map(exp.instruments.filter((i) => i.market).map((i) => [i.market!, { key: i.market!, label: marketTitle(i.title) ?? 'Market', sub: venueName(i.venue) }])).values()]
  const [evs, setEvs] = useState<string[]>(() => events.slice(0, 2).map((e) => e.key))
  const [mks, setMks] = useState<string[]>(() => markets.slice(0, 2).map((m) => m.key))
  const ids = mode === 'Events' ? evs : mks, key = mode === 'Events' ? 'event' : 'market'
  const dim = mode === 'Events' ? 'byEvent' : 'byMarket'
  // Shared only when every item has the same known value; unknown values never match.
  const same = (xs: (string | null)[]) => xs.length > 1 && xs.every((x) => x != null && x === xs[0])
  const a = ids.map((id) => { const g = exp.instruments.filter((i) => i[key] === id)
    return { id, label: marketTitle(g[0]?.title) ?? 'Unnamed', category: g[0]?.category ?? null, resolves: g[0]?.resolvesAt?.slice(0, 10) ?? null, horizon: g[0]?.resolvesAt ? horizonOf(g[0].resolvesAt, exp.asOf).label : null,
      venues: g.length ? [...new Set(g.map((i) => venueName(i.venue)))].sort().join(', ') : null, outcomes: g.every((i) => i.outcome) && g.length ? [...new Set(g.map((i) => i.outcome!.toUpperCase()))].sort().join(' and ') : null,
      n: g.length, event: g[0]?.event ?? null, row: exp.allocations[dim]?.rows.find((r) => r.id === id) ?? null } })
  return <CompareItems mode={mode} onMode={setMode} items={mode === 'Events' ? events : markets} chosen={ids} onChoose={mode === 'Events' ? setEvs : setMks}>
    <AttributeTable label={`${mode.slice(0, -1)} comparison`} cols={a.map((r) => ({ key: r.id, label: r.label }))} rows={[
      { label: 'Category', shared: same(a.map((r) => r.category)), values: a.map((r) => r.category ?? 'Unclassified') },
      ...(mode === 'Markets' ? [{ label: 'Event', shared: same(a.map((r) => r.event)), values: a.map((r) => (r.event ? titleOf(exp, 'event', r.event) : 'Unmapped')) }] : []),
      { label: 'Resolves', shared: same(a.map((r) => r.resolves)), values: a.map((r) => r.resolves ?? 'Unavailable') },
      { label: 'Resolution horizon', shared: same(a.map((r) => r.horizon)), values: a.map((r) => r.horizon ?? 'No scheduled date') },
      { label: 'Platforms', shared: same(a.map((r) => r.venues)), values: a.map((r) => r.venues ?? 'Unavailable') },
      { label: 'Outcomes held', shared: same(a.map((r) => r.outcomes)), values: a.map((r) => r.outcomes ?? 'Unavailable') },
      { label: 'Subcategory, underlying, region and country', shared: false, values: a.map(() => 'Needs backend classification') },
      { label: 'Positions', shared: false, values: a.map((r) => r.n) },
      { label: 'Weight', shared: false, values: a.map((r) => p1(r.row?.weight?.value ?? null)) },
    ]} />
  </CompareItems>
}

/* Compare portfolios: the backend's weighted overlap between two selections. A side is this portfolio (whole, one
   platform or one account) or another owned portfolio (Actual, Paper or the Sample). Selections in different native
   assets are compared in a reporting currency with the backend's FX; scenarios aren't a source this endpoint accepts. */
export interface ComparablePortfolio { id: string; label: string; mode: string }
const DIMS: { id: LiveOverlapDimension; label: string }[] = [{ id: 'byCategory', label: 'Category' }, { id: 'byEvent', label: 'Event' }, { id: 'byMarket', label: 'Market' }, { id: 'byInstrument', label: 'Instrument' }, { id: 'byVenue', label: 'Platform' }]
const BASES: { id: LiveOverlapBasis; label: string }[] = [{ id: 'marked_value', label: 'Market value' }, { id: 'gross_acquisition_notional', label: 'Gross cost' }, { id: 'fee_inclusive_basis', label: 'Cost with fees' }]
const VIEWS = ['Overlap', 'Composition', 'Exposure difference'] as const
function ComparePortfolios({ exp, asset, portfolioId, asOf, portfolios }: { exp: Exposure; asset: string; portfolioId: string; asOf: string; portfolios: ComparablePortfolio[] }) {
  const { currency: reporting } = useReporting()
  const sources = useMemo((): { id: string; label: string; sel: OverlapSelection }[] => {
    const venues = [...new Set(exp.instruments.map((i) => i.venue))].sort()
    const accounts = [...new Map(exp.instruments.map((i) => [`${i.venue}|${i.account}`, i])).values()]
    return [
      { id: 'all', label: 'This portfolio', sel: {} as OverlapSelection },
      ...venues.map((v) => ({ id: `venue:${v}`, label: `This portfolio, ${venueName(v)}`, sel: { venue: v } })),
      ...(accounts.length > venues.length ? accounts.map((i) => ({ id: `account:${i.venue}|${i.account}`, label: `Account ${i.account.slice(0, 8)} (${venueName(i.venue)})`, sel: { venue: i.venue, accounts: i.account } })) : []),
      ...portfolios.filter((p) => p.id !== portfolioId).map((p) => ({ id: `portfolio:${p.id}`, label: `${p.label} (${p.mode === 'demo' ? 'Sample' : p.mode === 'paper' ? 'Paper' : 'Actual'})`, sel: { portfolioId: p.id } })),
    ]
  }, [exp, portfolios, portfolioId])
  const [aId, setA] = useState(sources[1]?.id ?? 'all')
  const [bId, setB] = useState(sources[2]?.id ?? 'all')
  const [dim, setDim] = useState<LiveOverlapDimension>('byEvent')
  const [basis, setBasis] = useState<LiveOverlapBasis>('marked_value')
  const [unit, setUnit] = useState<'native' | 'reporting'>('native')
  const [view, setView] = useState<(typeof VIEWS)[number]>('Overlap')
  const [state, setState] = useState<{ key: string; r?: OverlapResult; error?: string } | null>(null)
  const A = sources.find((s) => s.id === aId) ?? sources[0], B = sources.find((s) => s.id === bId) ?? sources[0]
  const crossPortfolio = !!(A.sel.portfolioId || B.sel.portfolioId)
  const key = `${A.id}|${B.id}|${dim}|${basis}|${unit}|${reporting}`
  useEffect(() => {
    if (A.id === B.id) return
    let live = true
    const q = { ...(unit === 'native' ? { asset } : { currency: reporting }), asOf, dimension: dim, basis, left: A.sel, right: B.sel }
    readLiveOverlap(portfolioId, q, fetch, exp.evidenceRevision)
      .then((r) => live && setState({ key, r }), (e: unknown) => live && setState({ key, error: e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : 'failed' }))
    return () => { live = false }
  }, [portfolioId, asset, asOf, dim, basis, unit, reporting, A, B, key, exp.evidenceRevision])
  const level = dim === 'byCategory' ? 'category' : dim === 'byEvent' ? 'event' : dim === 'byMarket' ? 'market' : 'instrument'
  const r = state?.key === key ? state.r : undefined
  const label = (id: string) => (dim === 'byVenue' ? venueName(id) : titleOf(exp, level, id) === 'Unmapped' && crossPortfolio ? `${DIMS.find((d) => d.id === dim)!.label} ${id.slice(0, 8)}` : titleOf(exp, level, id))
  const rows = (r?.rows ?? []).map((x) => ({ key: x.id, label: label(x.id), a: x.left, b: x.right, shared: x.shared }))
  // One colour per group across both sides, so the same group never gets two colours.
  const colorOf = stableColors([...rows].sort((p, q) => Math.max(q.a ?? 0, q.b ?? 0) - Math.max(p.a ?? 0, p.b ?? 0)).map((x) => x.key))
  const side = (s: 'a' | 'b'): LegendSlice[] => rows.filter((x) => (x[s] ?? 0) > 0).sort((p, q) => (q[s] ?? 0) - (p[s] ?? 0)).map((x) => ({ key: x.key, label: x.label, value: x[s]!, display: p1(x[s]), share: x[s], color: colorOf.get(x.key) }))
  const common = rows.filter((x) => (x.a ?? 0) > 0 && (x.b ?? 0) > 0).length
  const sideNote = (o: OverlapResult['left'], n: string) => {
    const parts = [o.unmarked ? count(o.unmarked, 'unpriced holding') : '', o.unmapped ? count(o.unmapped, 'unmapped holding') : '', o.missingFx ? count(o.missingFx, 'missing conversion') : ''].filter(Boolean)
    return parts.length ? `${n}: ${parts.join(', ')}` : ''
  }
  return <>
    <div className="comp-bar">
      <label className="ov-src"><span className="t3">A</span><select className="select" aria-label="Source A" value={A.id} onChange={(e) => setA(e.target.value)}>{sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
      <label className="ov-src"><span className="t3">B</span><select className="select" aria-label="Source B" value={B.id} onChange={(e) => setB(e.target.value)}>{sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
      <Seg label="Compare by" options={DIMS.map((d) => d.id)} value={dim} onChange={setDim} render={(o) => DIMS.find((d) => d.id === o)!.label} />
    </div>
    <div className="comp-bar">
      <Seg label="Comparison basis" options={BASES.map((b) => b.id)} value={basis} onChange={setBasis} render={(o) => BASES.find((b) => b.id === o)!.label} />
      <Seg label="Comparison currency" options={['native', 'reporting'] as const} value={unit} onChange={setUnit} render={(o) => (o === 'native' ? `${asset} only` : `All assets in ${reporting}`)} />
    </div>
    <p className="t3 comp-denom">Scenarios are compared in Scenario Lab, where the backend checks their funding, valuation and settlement compatibility; this comparison covers portfolios, platforms and accounts.</p>
    {A.id === B.id ? <p className="unavailable">A and B are the same source. Choose two different ones.</p>
      : state?.key === key && state.error ? <p className="unavailable">The backend couldn’t compare these selections ({state.error.replaceAll('_', ' ')}). This comparison is rate limited; try again in a minute.</p>
      : !r ? <p className="t3" aria-busy="true">Comparing A and B…</p> : <>
        <div className="ov-score"><div><span className="t3">Weight overlap O(A, B)</span><b className="ov-big">{p1(r.ratio)}</b>
          <small className="t3">{r.ratio == null ? 'Unavailable: a side has no known amount on this basis.' : `Σ min(weight in A, weight in B), ${BASES.find((b) => b.id === basis)!.label.toLowerCase()}${r.currency ? ` in ${r.currency}` : ` in ${asset}`}, from the backend`}</small>
          {r.coverage === 'comparable_known_subset' && <small className="stale">Known subset. {[sideNote(r.left, 'A'), sideNote(r.right, 'B')].filter(Boolean).join('; ')}. These aren’t in any shared group.</small>}</div>
          <div><span className="t3">Groups held by both</span><b className="ov-big">{common}</b><small className="t3">of {count(rows.length, 'group')}; a count, separate from the weighted overlap</small></div></div>
        <div className="comp-bar"><Seg label="Comparison view" options={VIEWS} value={view} onChange={setView} /></div>
        {r.ratio == null ? <p className="unavailable">The overlap is unavailable for these selections.</p>
          : view === 'Overlap' ? <OverlapDonuts rows={rows} overlap={r.ratio} a={A.label} b={B.label} />
          : view === 'Composition' ? <div className="ov-donuts">{(['a', 'b'] as const).map((s) => <div key={s}><h4 className="comp-h">{s === 'a' ? `A: ${A.label}` : `B: ${B.label}`}</h4>
            <DonutLegend variant="comparison" label={`${s.toUpperCase()} composition`} slices={side(s)} center={<><b>{side(s).length}</b><small className="t3">groups</small></>} /></div>)}</div>
          : <PairedBars mode="diverging" a={`A: ${A.label}`} b={`B: ${B.label}`} rows={rows} />}
      </>}
  </>
}

/* Relationships: the backend's maintainer-reviewed relationships between held events (event detail → relationships,
   confirmed only). Nothing is inferred from titles, and an event pair without a review is unknown, not independent. */
const BACKEND_REL: Record<string, RelClass> = { equivalent: 'equivalent', mutually_exclusive: 'mutex', related: 'related', unknown: 'unknown' }
function LiveRelationships({ exp, onPosition }: { exp: Exposure; onPosition: (id: string) => void }) {
  const events = useMemo(() => [...new Map(exp.instruments.filter((i) => i.event).map((i) => [i.event!, { id: i.event!, label: marketTitle(i.title) ?? 'Event' }])).values()], [exp])
  const [state, setState] = useState<{ rels: { a: string; b: string; cls: string }[]; failed: number } | null>(null)
  useEffect(() => {
    let live = true
    setState(null)
    Promise.allSettled(events.slice(0, 40).map((e) => readLiveEvent(e.id))).then((rs) => {
      if (!live) return
      const ok = rs.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
      const pairs = new Map<string, { a: string; b: string; cls: string }>()
      for (const d of ok) for (const r of d.relationships) if (r.review === 'confirmed') pairs.set([r.a, r.b].sort().join('|'), { a: r.a, b: r.b, cls: r.cls })
      setState({ rels: [...pairs.values()], failed: rs.length - ok.length })
    })
    return () => { live = false }
  }, [events])
  if (!state) return <div className="skeleton" style={{ height: 160 }} aria-busy="true" />
  const held = new Set(events.map((e) => e.id))
  const name = (id: string) => events.find((e) => e.id === id)?.label ?? 'Event'
  const rels: RelRow[] = state.rels.filter((r) => held.has(r.a) && held.has(r.b) && BACKEND_REL[r.cls]).map((r) => {
    const ids = exp.instruments.filter((i) => i.event === r.a || i.event === r.b)
    return { a: r.a, b: r.b, aLabel: name(r.a), bLabel: name(r.b), cls: BACKEND_REL[r.cls], provenance: 'verified' as const, note: 'Maintainer-reviewed by the backend.',
      onOpen: ids.length ? () => onPosition(positionKey(ids[0])) : undefined }
  })
  const pairs = (events.length * (events.length - 1)) / 2
  return <>
    {state.failed > 0 && <p className="stale comp-denom">{count(state.failed, 'event')} couldn’t be checked for reviewed relationships, so they’re unknown here.</p>}
    <RelationshipsView rels={rels} events={events} unclassifiedPairs={Math.max(0, pairs - rels.length)} />
    {exp.settlement.status !== 'exact' && <p className="t3 comp-denom">No verified settlement rule covers {count(exp.settlement.unsupported, 'market')}; Risk treats their combinations as unconstrained.</p>}
  </>
}

/* Correlation: the backend's aligned reference history (POST /market-references/aligned). Each held instrument is
   compared by its canonical market instrument (a Sample capture is an alias of one); missing samples stay missing. */
const CORR_RANGES = [{ id: '30d', days: 30, frequency: 'daily' as const }, { id: '90d', days: 90, frequency: 'daily' as const }, { id: '7d', days: 7, frequency: 'hourly' as const }, { id: 'custom', days: 0, frequency: 'hourly' as const }]
const CORR_MIN = 10
/** A coefficient to two places with a typographic minus, as every other signed figure. */
const coef = (c: number) => c.toFixed(2).replace('-', '−')
const HOUR = 3_600_000
/** A custom window in whole UTC hours: hourly up to 14 days, daily beyond (the backend's grid limits). */
const utcHour = (v: string) => { const t = Date.parse(v.length === 16 ? `${v}:00Z` : v); return Number.isFinite(t) ? new Date(Math.floor(t / HOUR) * HOUR).toISOString() : null }
function LiveCorrelation({ exp, asOf, closed }: { exp: Exposure; asOf: string; closed: ClosedRef[] }) {
  // Open positions and, explicitly labelled, positions this portfolio held earlier in the same asset.
  const held = useMemo(() => [
    ...[...new Map(exp.instruments.filter((i) => i.market).map((i) => [i.instrument, i])).values()].map((i) => ({ instrument: i.instrument, market: i.market!, venue: i.venue, label: positionTitle(i), closed: false })),
    ...closed.filter((c) => !exp.instruments.some((i) => i.instrument === c.instrument)).map((c) => ({ ...c, label: null as string | null, closed: true })),
  ], [exp, closed])
  const [canon, setCanon] = useState<Map<string, { canonical: string | null; label: string | null }> | null>(null)
  useEffect(() => {
    let live = true
    Promise.allSettled(held.map((i) => readLiveMarket(i.market))).then((rs) => {
      if (!live) return
      setCanon(new Map(held.map((i, k) => {
        const r = rs[k]
        if (r.status !== 'fulfilled') return [i.instrument, { canonical: null, label: null }]
        const d = r.value, o = d.outcomes.find((x) => x.id === i.instrument || x.canonicalInstrumentId === i.instrument)
        const label = d.title ? `${d.title}${o?.type ? ` (${o.type.toUpperCase()})` : ''}` : null
        if (d.identity.kind === 'canonical') return [i.instrument, { canonical: i.instrument, label }]
        return [i.instrument, { canonical: o?.canonicalInstrumentId ?? null, label }]
      })))
    })
    return () => { live = false }
  }, [held])
  const items = held.filter((i) => canon?.get(i.instrument)?.canonical).map((i) => ({ key: i.instrument, label: i.label ?? canon!.get(i.instrument)!.label ?? 'Unnamed instrument', sub: `${venueName(i.venue)}${i.closed ? ', closed position' : ''}`, canonical: canon!.get(i.instrument)!.canonical! }))
  const [chosen, setChosen] = useState<string[] | null>(null)
  const picked = (chosen ?? items.filter((x) => !x.sub.endsWith('closed position')).slice(0, 6).map((x) => x.key)).filter((k) => items.some((x) => x.key === k))
  const [range, setRange] = useState(CORR_RANGES[0].id)
  const [transformation, setTransformation] = useState<AlignedTransformation>('price_change')
  const [res, setRes] = useState<{ key: string; r?: AlignedResult; error?: string } | null>(null)
  const end = gridFloor(Math.min(Date.parse(asOf), Date.now()), 'hourly')
  const [custom, setCustom] = useState({ from: new Date(Date.parse(end) - 2 * 86_400_000).toISOString().slice(0, 16), through: end.slice(0, 16) })
  const cFrom = utcHour(custom.from), cThrough = utcHour(custom.through)
  const cSpan = cFrom && cThrough ? Date.parse(cThrough) - Date.parse(cFrom) : null
  const customIssue = range !== 'custom' ? null : cSpan == null ? 'Enter both times.' : cSpan < 2 * HOUR ? 'The window needs at least two hours.' : Date.parse(cThrough!) > Date.parse(end) ? 'The window can’t end after the valuation cutoff.' : null
  const R0 = CORR_RANGES.find((x) => x.id === range)!
  const R = range === 'custom' ? { ...R0, frequency: cSpan != null && cSpan > 14 * 86_400_000 ? 'daily' as const : 'hourly' as const } : R0
  const through = range === 'custom' ? gridFloor(Date.parse(cThrough ?? end), R.frequency) : gridFloor(Math.min(Date.parse(asOf), Date.now()), R.frequency)
  const from = range === 'custom' ? gridFloor(Date.parse(cFrom ?? end), R.frequency) : gridFloor(Date.parse(through) - R.days * 86_400_000, R.frequency)
  const ids = picked.map((k) => items.find((x) => x.key === k)!.canonical)
  const key = JSON.stringify([ids, from, through, R.frequency, transformation])
  const [attempt, setAttempt] = useState(0)
  // The aligned history is rate limited: a request waits until the choice settles, and a failure is retried on request.
  useEffect(() => {
    if (ids.length < 2 || new Set(ids).size !== ids.length || customIssue) return
    let live = true
    const t = setTimeout(() => readLiveAligned({ instruments: ids, from, through, frequency: R.frequency, method: 'historical_close', transformation })
      .then((r) => live && setRes({ key, r }), (e: unknown) => live && setRes({ key, error: e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : 'failed' })), 700)
    return () => { live = false; clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt])
  const r = res?.key === key ? res.r : undefined
  const byCanon = new Map(picked.map((k) => [items.find((x) => x.key === k)!.canonical, k]))
  const pair = (a: string, b: string) => r?.pairs.find((p) => (byCanon.get(p.left) === a && byCanon.get(p.right) === b) || (byCanon.get(p.left) === b && byCanon.get(p.right) === a)) ?? null
  const axis = picked.map((k, i) => ({ key: k, label: `${i + 1}. ${items.find((x) => x.key === k)!.label}` }))
  const strongest = (r?.pairs ?? []).filter((p) => p.coefficient != null).sort((a, b) => Math.abs(b.coefficient!) - Math.abs(a.coefficient!)).slice(0, 5)
  const unit = R.frequency === 'hourly' ? 'paired hourly changes' : 'paired daily changes'
  if (!canon) return <div className="skeleton" style={{ height: 160 }} aria-busy="true" />
  return <>
    <div className="comp-bar">
      <Seg label="Correlation window" options={CORR_RANGES.map((x) => x.id)} value={range} onChange={setRange} render={(o) => (o === '7d' ? '7 days, hourly' : o === '30d' ? '30 days, daily' : o === '90d' ? '90 days, daily' : 'Custom window')} />
      <Seg label="Series" options={['price_change', 'percentage_return'] as const} value={transformation} onChange={setTransformation} render={(o) => (o === 'price_change' ? 'Price changes' : 'Returns')} />
    </div>
    {range === 'custom' && <div className="comp-bar corr-window">
      <label>From (UTC)<input className="rp-in" type="datetime-local" step={3600} value={custom.from} max={custom.through} aria-invalid={!!customIssue} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} /></label>
      <label>Through (UTC)<input className="rp-in" type="datetime-local" step={3600} value={custom.through} max={end.slice(0, 16)} aria-invalid={!!customIssue} onChange={(e) => setCustom((c) => ({ ...c, through: e.target.value }))} /></label>
      <small className={customIssue ? 'stale' : 't3'} role={customIssue ? 'alert' : undefined}>{customIssue ?? `Whole UTC hours, ${R.frequency} grid.`}</small>
    </div>}
    <MultiPicker items={items} chosen={picked} onChange={setChosen} label="Instruments" max={8} />
    <p className="t3 comp-denom">Correlation of adjacent {transformation === 'price_change' ? 'reference price changes' : 'reference returns'} on a common {R.frequency} grid, from the backend’s recorded history. Each period uses its last actual observation; nothing is carried forward or interpolated. Co-movement isn’t a settlement relationship.{held.length > items.length ? ` ${count(held.length - items.length, 'holding')} without a canonical market instrument can’t be compared.` : ''}</p>
    {picked.length < 2 ? <p className="unavailable">Choose at least two instruments.</p>
      : customIssue ? <p className="unavailable">Correct the custom window to align history.</p>
      : res?.key === key && res.error ? <p className="unavailable">The backend couldn’t align these instruments ({res.error.replaceAll('_', ' ')}). This research is rate limited; try again in a minute. <button type="button" className="link" onClick={() => { setRes(null); setAttempt((n) => n + 1) }}>Try again</button></p>
      : !r ? <p className="t3" aria-busy="true">Aligning reference history…</p> : <div className="ov-corr">
        <Heatmap label="Reference-change correlation" rowHead="Instrument" valueLabel="correlation" scale="diverging" minN={CORR_MIN} empty="" unit={unit} compact
          rows={axis} cols={axis.map((a, i) => ({ key: a.key, label: String(i + 1) }))}
          cell={(a, b) => { if (a === b) return null; const p = pair(a, b); return p ? { value: p.coefficient, n: p.pairedChanges, display: p.coefficient == null ? '·' : coef(p.coefficient), sub: `${p.pairedChanges}`, nText: `${p.pairedChanges} ${unit}${p.reason ? `, ${p.reason.replaceAll('_', ' ')}` : ''}` } : null }} />
        <div><h4 className="comp-h">Strongest co-movement</h4>
          {strongest.length === 0 ? <p className="t3">No pair has a coefficient: the recorded history is too sparse or constant over this window.</p>
            : <div role="list">{strongest.map((p) => <div role="listitem" className="list-row" key={`${p.left}|${p.right}`}>
              <span><b>{items.find((x) => x.key === byCanon.get(p.left))?.label}</b><small className="t3" style={{ display: 'block' }}>with {items.find((x) => x.key === byCanon.get(p.right))?.label}, {p.pairedChanges} {unit}{p.coverage === 'missing_changes' ? ', gaps in the grid' : ''}</small></span><span className="r tnum">{coef(p.coefficient!)}</span></div>)}</div>}
          <p className="t3 comp-denom">{r.samples.length} of {r.total} grid samples shown. Pairs under {CORR_MIN} paired changes are faded.</p>
        </div>
      </div>}
  </>
}
