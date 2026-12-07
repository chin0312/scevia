/* Overlap Explorer for a backend portfolio, on the shared Overlap shell.
   - Within portfolio: repeated exposure from the backend's own allocation weights (one dimension, one denominator, the
     known marked value). The frontend only selects which backend groups repeat (an instrument in several accounts, an
     event or category with several positions) and adds their weights; unmapped holdings stay outside every group.
   - Compare events and markets: the backend's instrument metadata; a missing value is unknown and never shared.
   - Compare portfolios: POST /analytics/overlap, the backend's Σ min(wL, wR) on one basis and cutoff.
   - Relationships and correlation: the backend doesn't return them for this portfolio yet, and the views say so. */
import { useEffect, useMemo, useState } from 'react'
import { Chip, Seg } from '../../components/ui'
import { DonutLegend, PairedBars, type LegendSlice } from '../../components/research/charts'
import { colorAt } from '../../components/research/Treemap'
import { AttributeTable, CompareItems, ExposureMatrix, OverlapDonuts, OverlapExplorer, OverlapLevels, RepeatedView, type OverlapLevel, type RepeatedModel } from '../risk/overlap'
import { horizonOf } from '../../lib/classification'
import { pct } from '../../lib/format'
import { count } from '../../lib/text'
import type { Exposure, InstrumentRow } from '../../data/live/contracts'
import { readLiveOverlap, type LiveOverlapBasis, type LiveOverlapDimension, type OverlapResult, type OverlapSelection } from '../../data/live/overlap'
import { LivePositionDetail, positionKey, positionTitle } from './PositionDetail'
import { native, num, venueName } from './common'

const LEVELS = ['instrument', 'event', 'category'] as const
type Level = (typeof LEVELS)[number]
const LEVEL_LABEL: Record<Level, string> = { instrument: 'Instrument', event: 'Event', category: 'Category' }
const p1 = (w: number | null) => (w == null ? 'Unavailable' : pct(w * 100))

export function LiveOverlap({ exp, asset, portfolioId, asOf }: { exp: Exposure | null; asset: string; portfolioId: string; asOf: string }) {
  const [deep, setDeep] = useState<string | null>(null)
  if (!exp) return <OverlapExplorer sub={`Open positions, ${asset}`} render={() => <p className="unavailable">Needs the backend’s exposure result.</p>} />
  return <>
    <OverlapExplorer sub={`Open positions, ${asset}, by the backend’s known marked value`} render={(v) =>
      v === 'Within portfolio' ? <Within exp={exp} asset={asset} onPosition={setDeep} />
      : v === 'Compare events and markets' ? <CompareLive exp={exp} />
      : v === 'Compare portfolios' ? <ComparePortfolios exp={exp} asset={asset} portfolioId={portfolioId} asOf={asOf} />
      : v === 'Relationships' ? <p className="unavailable">{exp.settlement.status === 'exact' ? 'The backend’s reviewed settlement rules cover these holdings, but it doesn’t return the relationships between events as a list yet. A missing relationship isn’t independence.' : `No verified settlement rule covers these holdings (${count(exp.settlement.unsupported, 'market')} unsupported). Relationships between events aren’t returned yet, and a missing relationship isn’t independence.`}</p>
      : <p className="unavailable">Correlation needs aligned mark changes per instrument at common timestamps, with no carry-forward. The backend doesn’t return them for this portfolio yet.</p>} />
    {deep && <LivePositionDetail id={deep} exp={exp} asset={asset} onClose={() => setDeep(null)} />}
  </>
}

const titleOf = (exp: Exposure, level: Level | 'market', id: string) => {
  if (level === 'category') return id
  const i = exp.instruments.find((x) => (level === 'event' ? x.event : level === 'market' ? x.market : x.instrument) === id)
  return i ? (level === 'instrument' ? positionTitle(i) : i.title ?? 'Unnamed') : 'Unmapped'
}

function Within({ exp, asset, onPosition }: { exp: Exposure; asset: string; onPosition: (id: string) => void }) {
  const [level, setLevel] = useState<Level>('event')
  const [across, setAcross] = useState<'Platform' | 'Account'>('Platform')
  const keyOf = (i: InstrumentRow) => (level === 'event' ? i.event : level === 'category' ? i.category : i.instrument)
  const alloc = exp.allocations[level === 'event' ? 'byEvent' : level === 'category' ? 'byCategory' : 'byInstrument'] ?? null
  const groups = new Map<string, InstrumentRow[]>()
  for (const i of exp.instruments) { const k = keyOf(i); if (k) groups.set(k, [...(groups.get(k) ?? []), i]) }
  const repeats = (g: InstrumentRow[]) => (level === 'instrument' ? new Set(g.map((i) => `${i.venue}|${i.account}`)).size > 1 : g.length > 1)
  const rows = alloc?.rows ?? []
  const weightOf = (id: string) => rows.find((r) => r.id === id)?.weight?.value ?? null
  const rep = [...groups.entries()].filter(([, g]) => repeats(g)).map(([id, g]) => ({ id, g, w: weightOf(id) }))
  const complete = !!alloc && alloc.availability !== 'unavailable' && rows.every((r) => r.weight != null)
  const repShare = complete ? rep.reduce((s, r) => s + (r.w ?? 0), 0) : null
  const mapped = complete ? rows.reduce((s, r) => s + (r.weight?.value ?? 0), 0) : null
  const affected = rep.flatMap((r) => r.g)
  const m: RepeatedModel = {
    share: repShare, groups: rep.length, affected: affected.length, positions: exp.instruments.length,
    accounts: new Set(affected.map((i) => `${i.venue}|${i.account}`)).size, venues: new Set(affected.map((i) => i.venue)).size,
    split: { repeated: repShare, single: mapped == null || repShare == null ? null : Math.max(0, mapped - repShare), unclassified: mapped == null ? null : Math.max(0, 1 - mapped) < 5e-4 ? 0 : 1 - mapped },
    counts: { repeated: affected.length, unclassified: exp.instruments.filter((i) => !keyOf(i)).length, single: exp.instruments.filter((i) => keyOf(i) && !affected.includes(i)).length },
    rows: rep.sort((a, b) => (b.w ?? 0) - (a.w ?? 0)).map((r) => ({ key: r.id, label: titleOf(exp, level, r.id), amount: native(rows.find((x) => x.id === r.id)?.knownValue ?? null, asset), weight: r.w, count: r.g.length,
      sub: `${count(r.g.length, 'position')}, ${count(new Set(r.g.map((i) => i.venue)).size, 'platform')}${new Set(r.g.map((i) => i.outcome)).size > 1 ? ', opposing outcomes' : ''}`, openable: r.g.length === 1 })),
    onOpen: (k) => { const g = groups.get(k); if (g?.length === 1) onPosition(positionKey(g[0])) },
  }
  // Matrix cells: share of the portfolio's known marked value (one denominator for every cell), from the backend's
  // instrument values and allocation denominator. Rows are the level's groups, columns platforms or accounts.
  const denom = num(alloc?.denominator ?? exp.byEvent.denominator)
  const colKey = (i: InstrumentRow) => (across === 'Platform' ? i.venue : `${i.venue}|${i.account}`)
  const cols = [...new Map(exp.instruments.map((i) => [colKey(i), { key: colKey(i), label: across === 'Platform' ? venueName(i.venue) : `${i.account} (${venueName(i.venue)})` }])).values()]
  const multiAccount = new Set(exp.instruments.map((i) => `${i.venue}|${i.account}`)).size > new Set(exp.instruments.map((i) => i.venue)).size
  const cell = (r: string, c: string) => {
    const xs = (groups.get(r) ?? []).filter((i) => colKey(i) === c)
    if (!xs.length) return null
    const vals = xs.map((i) => num(i.knownMarketValue))
    const amount = vals.some((v) => v == null) ? null : vals.reduce<number>((s, v) => s + v!, 0)
    return { weight: amount == null || !denom ? null : amount / denom, amount: amount == null ? null : native(String(amount), asset), n: xs.length }
  }
  const unmapped = alloc?.coverage.unmappedHoldings ?? 0
  return <>
    <div className="comp-bar"><Seg label="Overlap level" options={['instrument', 'event', 'underlying', 'category'] as const} value={level} onChange={(l) => l !== 'underlying' && setLevel(l)} render={(o) => (o === 'underlying' ? 'Underlying' : LEVEL_LABEL[o])}
      disabled={(o) => (o === 'underlying' ? 'Needs the backend’s underlying classification per position' : null)} /></div>
    {!alloc ? <p className="unavailable">The backend didn’t return a {LEVEL_LABEL[level].toLowerCase()} allocation.</p>
      : <RepeatedView level={level} m={m} basis="known marked value" noun="this portfolio" />}
    {unmapped > 0 && <p className="t3 comp-denom">{count(unmapped, 'holding')} without {LEVEL_LABEL[level].toLowerCase()} metadata ({native(alloc!.coverage.unmappedKnownValue, asset)}) stay outside every group and are never counted as repeated.</p>}
    <ExposureMatrix rowHead={LEVEL_LABEL[level]} basis="known marked value" across={across} onAcross={setAcross} accountsAvailable={multiAccount}
      rows={[...groups.keys()].map((k) => ({ key: k, label: titleOf(exp, level, k) }))} cols={cols} cell={cell}
      onCell={(r, c) => { const xs = (groups.get(r) ?? []).filter((i) => colKey(i) === c); if (xs.length === 1) onPosition(positionKey(xs[0])) }} />
    <p className="t3 comp-denom">Cells share one denominator here, the portfolio’s known marked value.</p>
    <OverlapLevels levels={liveLevels(exp, asset, onPosition)} />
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
      rows: events.map(([id, g]) => ({ key: id, label: g[0].title ?? 'Event', detail: <>{count(new Set(g.map((i) => i.instrument)).size, 'instrument')}{new Set(g.map((i) => i.outcome)).size > 1 && <>, <Chip tone="warn">opposing outcomes</Chip></>}: {vals(g)}</> })) },
    { id: 'verified', title: 'Verified relationships', help: 'Settlement rules reviewed independently by the backend.', empty: '', rows: [],
      unavailable: exp.settlement.status === 'exact' ? 'The backend doesn’t list relationships between events yet.' : `No verified settlement rule covers these holdings (${count(exp.settlement.unsupported, 'market')} unsupported).` },
    { id: 'positions', title: 'Positions', help: 'Every open position, to open its detail.', empty: 'No open positions.',
      rows: exp.instruments.map((i) => ({ key: positionKey(i), label: positionTitle(i), detail: venueName(i.venue), amount: native(i.knownMarketValue, asset), onOpen: () => onPosition(positionKey(i)) })) },
  ]
}

function CompareLive({ exp }: { exp: Exposure }) {
  const [mode, setMode] = useState<'Events' | 'Markets'>('Events')
  const events = [...new Map(exp.instruments.filter((i) => i.event).map((i) => [i.event!, { key: i.event!, label: i.title ?? 'Event' }])).values()]
  const markets = [...new Map(exp.instruments.filter((i) => i.market).map((i) => [i.market!, { key: i.market!, label: i.title ?? 'Market', sub: venueName(i.venue) }])).values()]
  const [evs, setEvs] = useState<string[]>(() => events.slice(0, 2).map((e) => e.key))
  const [mks, setMks] = useState<string[]>(() => markets.slice(0, 2).map((m) => m.key))
  const ids = mode === 'Events' ? evs : mks, key = mode === 'Events' ? 'event' : 'market'
  const dim = mode === 'Events' ? 'byEvent' : 'byMarket'
  // Shared only when every item has the same known value; unknown values never match.
  const same = (xs: (string | null)[]) => xs.length > 1 && xs.every((x) => x != null && x === xs[0])
  const a = ids.map((id) => { const g = exp.instruments.filter((i) => i[key] === id)
    return { id, label: g[0]?.title ?? 'Unnamed', category: g[0]?.category ?? null, resolves: g[0]?.resolvesAt?.slice(0, 10) ?? null, horizon: g[0]?.resolvesAt ? horizonOf(g[0].resolvesAt, exp.asOf).label : null,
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

/* Compare portfolios: the backend's weighted overlap between two selections. */
const DIMS: { id: LiveOverlapDimension; label: string }[] = [{ id: 'byCategory', label: 'Category' }, { id: 'byEvent', label: 'Event' }, { id: 'byMarket', label: 'Market' }, { id: 'byInstrument', label: 'Instrument' }]
const BASES: { id: LiveOverlapBasis; label: string }[] = [{ id: 'marked_value', label: 'Market value' }, { id: 'fee_inclusive_basis', label: 'Cost basis' }]
const VIEWS = ['Overlap', 'Composition', 'Exposure difference'] as const
function ComparePortfolios({ exp, asset, portfolioId, asOf }: { exp: Exposure; asset: string; portfolioId: string; asOf: string }) {
  const sources = useMemo(() => {
    const venues = [...new Set(exp.instruments.map((i) => i.venue))].sort()
    const accounts = [...new Map(exp.instruments.map((i) => [`${i.venue}|${i.account}`, i])).values()]
    return [
      { id: 'all', label: 'Whole portfolio', sel: {} as OverlapSelection },
      ...venues.map((v) => ({ id: `venue:${v}`, label: venueName(v), sel: { venue: v } })),
      ...(accounts.length > venues.length ? accounts.map((i) => ({ id: `account:${i.venue}|${i.account}`, label: `${i.account} (${venueName(i.venue)})`, sel: { venue: i.venue, accounts: i.account } })) : []),
    ]
  }, [exp])
  const [aId, setA] = useState(sources[1]?.id ?? 'all')
  const [bId, setB] = useState(sources[2]?.id ?? 'all')
  const [dim, setDim] = useState<LiveOverlapDimension>('byEvent')
  const [basis, setBasis] = useState<LiveOverlapBasis>('marked_value')
  const [view, setView] = useState<(typeof VIEWS)[number]>('Overlap')
  const [state, setState] = useState<{ key: string; r?: OverlapResult; error?: boolean } | null>(null)
  const A = sources.find((s) => s.id === aId) ?? sources[0], B = sources.find((s) => s.id === bId) ?? sources[0]
  const key = `${A.id}|${B.id}|${dim}|${basis}`
  useEffect(() => {
    if (A.id === B.id) return
    let live = true
    readLiveOverlap(portfolioId, { asset, asOf, dimension: dim, basis, left: A.sel, right: B.sel })
      .then((r) => live && setState({ key, r }), () => live && setState({ key, error: true }))
    return () => { live = false }
  }, [portfolioId, asset, asOf, dim, basis, A, B, key])
  const level = dim === 'byCategory' ? 'category' : dim === 'byEvent' ? 'event' : dim === 'byMarket' ? 'market' : 'instrument'
  const r = state?.key === key ? state.r : undefined
  const rows = (r?.rows ?? []).map((x) => ({ key: x.id, label: titleOf(exp, level, x.id), a: x.left, b: x.right, shared: x.shared }))
  const side = (s: 'a' | 'b'): LegendSlice[] => rows.filter((x) => x[s] > 0).sort((p, q) => q[s] - p[s]).map((x, i) => ({ key: x.key, label: x.label, value: x[s], display: p1(x[s]), share: x[s], color: colorAt(i) }))
  return <>
    <div className="comp-bar">
      <label className="ov-src"><span className="t3">A</span><select className="select" aria-label="Source A" value={A.id} onChange={(e) => setA(e.target.value)}>{sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
      <label className="ov-src"><span className="t3">B</span><select className="select" aria-label="Source B" value={B.id} onChange={(e) => setB(e.target.value)}>{sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
      <Seg label="Compare by" options={DIMS.map((d) => d.id)} value={dim} onChange={setDim} render={(o) => DIMS.find((d) => d.id === o)!.label} />
      <Seg label="Comparison basis" options={BASES.map((b) => b.id)} value={basis} onChange={setBasis} render={(o) => BASES.find((b) => b.id === o)!.label} />
    </div>
    {A.id === B.id ? <p className="unavailable">A and B are the same source. Choose two different ones.</p>
      : state?.key === key && state.error ? <p className="unavailable">The backend couldn’t compare these selections. Try again in a minute; this comparison is rate limited.</p>
      : !r ? <p className="t3" aria-busy="true">Comparing A and B…</p> : <>
        <div className="ov-score"><div><span className="t3">Weight overlap O(A, B)</span><b className="ov-big">{p1(r.ratio)}</b>
          <small className="t3">{r.ratio == null ? 'Unavailable: a side has no known amount on this basis.' : `Σ min(weight in A, weight in B), ${BASES.find((b) => b.id === basis)!.label.toLowerCase()}, from the backend`}</small>
          {r.coverage === 'comparable_known_subset' && <small className="stale">Known subset: {count(r.left.unmarked + r.right.unmarked, 'unpriced holding')} and {count(r.left.unmapped + r.right.unmapped, 'unmapped holding')} aren’t in any shared group.</small>}</div></div>
        <div className="comp-bar"><Seg label="Comparison view" options={VIEWS} value={view} onChange={setView} /></div>
        {r.ratio == null ? <p className="unavailable">The overlap is unavailable for these selections.</p>
          : view === 'Overlap' ? <OverlapDonuts rows={rows} overlap={r.ratio} a={A.label} b={B.label} />
          : view === 'Composition' ? <div className="ov-donuts">{(['a', 'b'] as const).map((s) => <div key={s}><h4 className="comp-h">{s === 'a' ? `A: ${A.label}` : `B: ${B.label}`}</h4>
            <DonutLegend label={`${s.toUpperCase()} composition`} slices={side(s)} center={<><b>{side(s).length}</b><small className="t3">groups</small></>} /></div>)}</div>
          : <PairedBars mode="diverging" a={`A: ${A.label}`} b={`B: ${B.label}`} rows={rows} />}
      </>}
  </>
}
