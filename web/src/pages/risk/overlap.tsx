/* Overlap Explorer (Risk). Six views: within the portfolio, compare events, compare markets, compare portfolios
   (venues, accounts), relationships and correlation. Overlap levels are separate facts about the same holdings, so their
   amounts are never added together. O(A, B) = Σ min(wA, wB) is only computed for two sides on the same dimension,
   basis and cutoff. The shell (`OverlapExplorer`, `OverlapLevels`) is shared with the backend portfolio, which supplies
   its own views; `SampleOverlap` reads every figure from finance.ts. */
import { useMemo, useState, type ReactNode } from 'react'
import { Card, CardHeader, Chip, Seg, Tabs, cx } from '../../components/ui'
import { InfoTip } from '../../components/overlays'
import { DonutLegend, Heatmap, PairedBars, Venn, type VennRegion } from '../../components/research/charts'
import { colorAt } from '../../components/research/Treemap'
import { useDetails } from '../../components/details'
import { useFinance } from '../../lib/financeContext'
import { CORRELATION_MIN, fmtDate, type OverlapBasis, type OverlapBy, type OverlapSource, type PlatformFilter } from '../../lib/finance'
import { fmt, pct } from '../../lib/format'
import { count } from '../../lib/text'
import { venueName } from '../../data/venues'
import { REL_TEXT, PROVENANCE_TEXT } from '../../data/relations'

export const OVERLAP_VIEWS = ['Within portfolio', 'Compare events', 'Compare markets', 'Compare portfolios', 'Relationships', 'Correlation'] as const
export type OverlapView = (typeof OVERLAP_VIEWS)[number]

export interface OverlapLevel { id: string; title: string; help: string; empty: string; rows: { key: string; label: ReactNode; detail: ReactNode; amount?: ReactNode; onOpen?: () => void }[]; unavailable?: string | null }

/** Card shell with the six views as tabs. Each view's content is supplied by the page. */
export function OverlapExplorer({ sub, render }: { sub?: string; render: (v: OverlapView) => ReactNode }) {
  const [view, setView] = useState<OverlapView>('Within portfolio')
  return (
    <Card id="overlap">
      <CardHeader title="Overlap and relationships" sub={sub} info="Each view answers a different question. A position can appear in several overlap levels, so their amounts are never added together." />
      <div className="card-b overlap">
        <Tabs label="Overlap views" options={OVERLAP_VIEWS} value={view} onChange={setView} />
        <div className="ov-body">{render(view)}</div>
      </div>
    </Card>
  )
}

/** Overlap levels as separate sections with their own counts. */
export function OverlapLevels({ levels }: { levels: OverlapLevel[] }) {
  return <>{levels.map((l) => (
    <section key={l.id} className="report-sec" aria-labelledby={`ov-${l.id}`}>
      <div className="report-h"><h3 id={`ov-${l.id}`}>{l.title} <InfoTip text={l.help} label={`About ${l.title}`} /></h3>{!l.unavailable && <Chip>{l.rows.length}</Chip>}</div>
      {l.unavailable ? <p className="unavailable">{l.unavailable}</p> : l.rows.length === 0 ? <p className="t3">{l.empty}</p> : (
        <div role="list">
          {l.rows.map((r) => {
            const body = <><span><b>{r.label}</b><small className="t3" style={{ display: 'block' }}>{r.detail}</small></span>{r.amount != null && <span className="r tnum">{r.amount}</span>}</>
            return r.onOpen
              ? <div role="listitem" key={r.key}><button type="button" className="list-btn list-row" onClick={r.onOpen}>{body}</button></div>
              : <div role="listitem" className="list-row" key={r.key}>{body}</div>
          })}
        </div>
      )}
    </section>
  ))}</>
}

/** Searchable multi-select of items, with the chosen ones as removable chips. */
export function MultiPicker({ items, chosen, onChange, label, max = 6 }: { items: { key: string; label: string; sub?: string }[]; chosen: string[]; onChange: (keys: string[]) => void; label: string; max?: number }) {
  const [q, setQ] = useState('')
  const shown = items.filter((i) => !q.trim() || i.label.toLowerCase().includes(q.trim().toLowerCase()))
  const toggle = (k: string) => onChange(chosen.includes(k) ? chosen.filter((x) => x !== k) : chosen.length >= max ? chosen : [...chosen, k])
  return (
    <div className="mp">
      <input className="text-input" type="search" maxLength={100} placeholder={`Search ${label.toLowerCase()}`} aria-label={`Search ${label.toLowerCase()}`} value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="mp-chosen" aria-live="polite">{chosen.length === 0 ? <span className="t3">Choose two or more to compare (up to {max}).</span>
        : chosen.map((k) => <button type="button" key={k} className="mp-chip" onClick={() => toggle(k)} aria-label={`Remove ${items.find((i) => i.key === k)?.label}`}>{items.find((i) => i.key === k)?.label} <span aria-hidden="true">×</span></button>)}</div>
      <fieldset className="mp-list"><legend className="sr-only">{label}</legend>
        {shown.length === 0 ? <p className="t3">Nothing matches.</p> : shown.map((i) => (
          <label key={i.key} className={cx('mp-opt', chosen.includes(i.key) && 'on')}>
            <input type="checkbox" checked={chosen.includes(i.key)} disabled={!chosen.includes(i.key) && chosen.length >= max} onChange={() => toggle(i.key)} />
            <span>{i.label}{i.sub && <small className="t3"> {i.sub}</small>}</span>
          </label>))}
      </fieldset>
    </div>
  )
}

/** Attribute comparison table: rows are attributes, columns the chosen items; equal attributes are marked shared. */
export function AttributeTable({ cols, rows, label }: { cols: { key: string; label: string; onOpen?: () => void }[]; rows: { label: string; shared: boolean; values: ReactNode[] }[]; label: string }) {
  return (
    <div className="dt-wrap"><table className="dt attr-t" aria-label={label}>
      <thead><tr><th scope="col">Attribute</th>{cols.map((c) => <th key={c.key} scope="col">{c.onOpen ? <button type="button" className="link" onClick={c.onOpen}>{c.label}</button> : c.label}</th>)}</tr></thead>
      <tbody>{rows.map((r) => <tr key={r.label} className={cx(r.shared && 'shared')}><th scope="row">{r.label}{r.shared && <> <Chip tone="accent">Shared</Chip></>}</th>{r.values.map((v, i) => <td key={i}>{v}</td>)}</tr>)}</tbody>
    </table></div>
  )
}

/* ───────────── Sample portfolio ───────────── */
const BASES = ['Market value', 'Cost basis'] as const
const basisOf = (b: (typeof BASES)[number]): OverlapBasis => (b === 'Cost basis' ? 'cost' : 'value')
const DIMS = ['Event', 'Market', 'Category'] as const
const dimOf = (d: (typeof DIMS)[number]): OverlapBy => d.toLowerCase() as OverlapBy
const p1 = (w: number | null) => (w == null ? 'Unavailable' : pct(w * 100))

export function SampleOverlap() {
  const { ACCOUNTS, positionsFor } = useFinance()
  const venues = useMemo(() => [...new Set(positionsFor('all').map((p) => p.platform))], [positionsFor])
  const sources: { id: string; label: string; src: OverlapSource }[] = useMemo(() => [
    { id: 'all', label: 'Whole portfolio', src: { kind: 'all', id: 'all' } },
    ...venues.map((v) => ({ id: `venue:${v}`, label: venueName(v), src: { kind: 'venue', id: v } as OverlapSource })),
    ...ACCOUNTS.filter((a) => positionsFor('all').some((p) => p.accountId === a.id)).map((a) => ({ id: `account:${a.id}`, label: `${a.label} (${venueName(a.venue)})`, src: { kind: 'account', id: a.id } as OverlapSource })),
  ], [ACCOUNTS, venues, positionsFor])
  return <OverlapExplorer sub="Open positions" render={(v) =>
    v === 'Within portfolio' ? <Within venues={venues} />
    : v === 'Compare events' ? <CompareEvents />
    : v === 'Compare markets' ? <CompareMarkets />
    : v === 'Compare portfolios' ? <ComparePortfolios sources={sources} />
    : v === 'Relationships' ? <Relationships />
    : <Correlation venues={venues} />} />
}

function Within({ venues }: { venues: string[] }) {
  const { overlapOf } = useFinance()
  const details = useDetails()
  const scopes = ['All platforms', ...venues.map(venueName)]
  const [scope, setScope] = useState('All platforms')
  const [basisL, setBasisL] = useState<(typeof BASES)[number]>('Market value')
  const f: PlatformFilter = scope === 'All platforms' ? 'all' : venues.find((v) => venueName(v) === scope)!
  const basis = basisOf(basisL)
  const ov = useMemo(() => overlapOf(f, basis), [overlapOf, f, basis])
  const amt = (v: { value: number; missing: number }) => (v.missing ? 'Unavailable' : fmt(v.value))
  const openEvent = (id: string) => details.open({ kind: 'event', id, scope: f })
  const scopeText = scope === 'All platforms' ? 'all platforms' : scope
  const F = Object.fromEntries(ov.findings.map((x) => [x.id, x]))
  const statement = (id: string): ReactNode => {
    const x = F[id]
    const share = x.share == null ? '' : `, ${p1(x.share)} of ${basisL.toLowerCase()} in ${scopeText}`
    if (id === 'event') return x.count ? <>{count(x.count, 'event')} {x.count === 1 ? 'is' : 'are'} held through more than one position{share}.{x.largest && <> The most repeated is <button type="button" className="link" onClick={() => openEvent(x.largest!.key)}>{x.largest.label}</button> ({count(x.largest.count, 'position')}).</>}</> : <>Every event in {scopeText} is held through a single position.</>
    if (id === 'opposing') return x.count ? <>{count(x.count, 'event')} {x.count === 1 ? 'has' : 'have'} positions on opposing sides{share}; those holdings partly offset at settlement.</> : <>No event is held on both sides.</>
    if (id === 'exact') return x.count ? <>{count(x.count, 'instrument')} {x.count === 1 ? 'is' : 'are'} held in more than one account{share}.</> : <>No instrument is held in more than one account.</>
    return x.count ? <>{count(x.count, 'verified relationship')} {x.count === 1 ? 'links' : 'link'} held events{share}. Settlement of one constrains the other.</> : <>No verified relationship links two held events.</>
  }
  return <>
    <div className="comp-bar"><Seg label="Scope" options={scopes} value={scope} onChange={setScope} /><Seg label="Overlap basis" options={BASES} value={basisL} onChange={setBasisL} /></div>
    <ul className="ov-findings" aria-label="Repeated exposure">{['event', 'opposing', 'exact', 'verified'].map((id) => <li key={id}>{statement(id)}</li>)}</ul>
    {!ov.complete && <p className="stale">Some positions have no {basisL.toLowerCase()}; shares are unavailable.</p>}
    <OverlapLevels levels={[
      { id: 'exact', title: 'Same instrument in several accounts', help: 'The same contract and side held in two or more accounts. Identity is account + instrument, so these are separate holdings of one exposure.', empty: 'No instrument is held in more than one account.',
        rows: ov.exact.map((x) => ({ key: x.key, label: x.label, detail: `${count(x.accounts, 'account')}, ${count(x.ids.length, 'position')}`, amount: amt(x.value), onOpen: () => details.open({ kind: 'group', title: x.label, sub: 'Same instrument in several accounts', ids: x.ids }) })) },
      { id: 'event', title: 'Several positions on one event', help: 'Two or more positions that settle on the same event: different markets, venues or opposing sides.', empty: 'Every event has a single position.',
        rows: ov.event.map((x) => ({ key: x.key, label: x.label, detail: <>{count(x.markets, 'market')} on {count(x.venues, 'venue')}{x.opposing && <>, <Chip tone="warn">opposing sides</Chip></>}</>, amount: amt(x.value), onOpen: () => openEvent(x.key) })) },
      { id: 'verified', title: 'Verified relationships', help: 'Two held events linked by a source fact (settlement rules). Annotations and scenario assumptions aren’t included.', empty: 'No verified relationship between held events.',
        rows: ov.verified.map((x) => ({ key: `${x.a}|${x.b}`, label: <>{x.aLabel} and {x.bLabel}</>, detail: `${REL_TEXT[x.cls].label}${x.note ? `: ${x.note}` : ''}`, onOpen: () => details.open({ kind: 'group', title: `${x.aLabel} and ${x.bLabel}`, sub: 'Verified relationship', ids: x.ids }) })) },
      { id: 'thematic', title: 'Thematic (category)', help: `Share of ${basisL.toLowerCase()} by category. A shared theme isn’t a settlement link.`, empty: 'No open positions.',
        rows: ov.thematic.rows.map((r) => ({ key: r.key, label: r.label, detail: count(r.ids.length, 'position'), amount: p1(r.weight), onOpen: () => details.open({ kind: 'group', title: r.label, sub: 'Thematic group', ids: r.ids }) })) },
      { id: 'venues', title: 'Venue comparison', help: `Overlap of two venues’ event compositions by ${basisL.toLowerCase()}: Σ min(weight on A, weight on B). 0% means no event in common; 100% means identical weights.`, empty: 'Needs open positions on two venues.',
        rows: ov.pairs.map((x) => ({ key: `${x.a}|${x.b}`, label: <>{venueName(x.a)} and {venueName(x.b)}</>, detail: x.overlap ? `${count(x.overlap.shared.length, 'shared event')}${x.overlap.shared[0] ? `, largest ${x.overlap.shared[0].label}` : ''}` : 'Unavailable: a position on one venue has no value', amount: x.overlap ? p1(x.overlap.value) : 'Unavailable' })) },
    ]} />
  </>
}

const dateText = (d: string | null) => (d ? fmtDate(d, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Unavailable')
function CompareEvents() {
  const { EVENTS, positionsFor, eventAttributes } = useFinance()
  const details = useDetails()
  const held = useMemo(() => EVENTS.filter((e) => positionsFor('all').some((p) => p.eventId === e.id)), [EVENTS, positionsFor])
  const [chosen, setChosen] = useState<string[]>(() => held.slice(0, 2).map((e) => e.id))
  const a = useMemo(() => eventAttributes(chosen), [eventAttributes, chosen])
  return <div className="ov-compare">
    <MultiPicker label="Events" items={held.map((e) => ({ key: e.id, label: e.name }))} chosen={chosen} onChange={setChosen} />
    <div>{a.rows.length < 2 ? <p className="unavailable">Choose at least two events.</p> : <>
      <AttributeTable label="Event comparison" cols={a.rows.map((r) => ({ key: r.id, label: r.label, onOpen: () => details.open({ kind: 'event', id: r.id }) }))} rows={[
        { label: 'Category', shared: a.shared.category, values: a.rows.map((r) => r.category ?? 'Unavailable') },
        { label: 'Resolves', shared: a.shared.resolves, values: a.rows.map((r) => dateText(r.resolves)) },
        { label: 'Venues', shared: a.shared.venues, values: a.rows.map((r) => r.venues.map(venueName).join(', ')) },
        { label: 'Sides held', shared: a.shared.sides, values: a.rows.map((r) => r.sides.join(' and ')) },
        { label: 'Positions', shared: false, values: a.rows.map((r) => r.positions) },
        { label: 'Market value', shared: false, values: a.rows.map((r) => (r.value.missing ? 'Unavailable' : fmt(r.value.value))) },
        { label: 'Capital committed', shared: false, values: a.rows.map((r) => fmt(r.cost)) },
      ]} />
      <h4 className="comp-h">Relationships between the chosen events</h4>
      {a.links.length === 0 ? <p className="t3">No relationship is recorded between them; every combination of their outcomes is treated as possible.</p>
        : <ul className="plain-list">{a.links.map((l) => <li key={`${l.a}|${l.b}`}>{a.rows.find((r) => r.id === l.a)?.label} and {a.rows.find((r) => r.id === l.b)?.label}: <Chip tone={REL_TEXT[l.cls].tone}>{REL_TEXT[l.cls].label}</Chip> <small className="t3">{PROVENANCE_TEXT[l.provenance]}</small></li>)}</ul>}
    </>}</div>
  </div>
}

function CompareMarkets() {
  const { positionsFor, marketAttributes } = useFinance()
  const details = useDetails()
  const markets = useMemo(() => [...new Map(positionsFor('all').map((p) => [`${p.platform}:${p.marketId}`, { key: `${p.platform}:${p.marketId}`, label: p.market, sub: venueName(p.platform) }])).values()], [positionsFor])
  const [chosen, setChosen] = useState<string[]>(() => markets.slice(0, 2).map((m) => m.key))
  const a = useMemo(() => marketAttributes(chosen), [marketAttributes, chosen])
  return <div className="ov-compare">
    <MultiPicker label="Markets" items={markets} chosen={chosen} onChange={setChosen} />
    <div>{a.rows.length < 2 ? <p className="unavailable">Choose at least two markets.</p> :
      <AttributeTable label="Market comparison" cols={a.rows.map((r) => ({ key: r.key, label: r.label, onOpen: r.ids.length ? () => details.open({ kind: 'group', title: r.label, sub: 'Positions in this market', ids: r.ids }) : undefined }))} rows={[
        { label: 'Venue', shared: a.shared.venue, values: a.rows.map((r) => r.venue ?? 'Unavailable') },
        { label: 'Event', shared: a.shared.event, values: a.rows.map((r) => r.event ?? 'Unavailable') },
        { label: 'Category', shared: a.shared.category, values: a.rows.map((r) => r.category ?? 'Unavailable') },
        { label: 'Resolves', shared: a.shared.resolves, values: a.rows.map((r) => dateText(r.resolves)) },
        { label: 'Sides held', shared: false, values: a.rows.map((r) => r.sides.join(' and ')) },
        { label: 'Latest mark', shared: false, values: a.rows.map((r) => (r.mark == null ? 'Unavailable' : r.mark.toFixed(2))) },
        { label: 'Accounts', shared: false, values: a.rows.map((r) => r.accounts) },
        { label: 'Market value', shared: false, values: a.rows.map((r) => (r.value.missing ? 'Unavailable' : fmt(r.value.value))) },
      ]} />}
      {a.rows.length >= 2 && a.shared.event && <p className="t3 comp-denom">These markets settle on the same event, so their outcomes are linked by the event itself.</p>}
    </div>
  </div>
}

function ComparePortfolios({ sources }: { sources: { id: string; label: string; src: OverlapSource }[] }) {
  const { compareSources, exposureMatrix } = useFinance()
  const details = useDetails()
  const [aId, setA] = useState(sources[1]?.id ?? 'all')
  const [bId, setB] = useState(sources[2]?.id ?? 'all')
  const [dimL, setDimL] = useState<(typeof DIMS)[number]>('Event')
  const [basisL, setBasisL] = useState<(typeof BASES)[number]>('Market value')
  const [bars, setBars] = useState<'Side by side' | 'Difference'>('Side by side')
  const [region, setRegion] = useState<VennRegion | null>(null)
  const [hot, setHot] = useState<string | null>(null)
  const [across, setAcross] = useState<'Venue' | 'Account'>('Venue')
  const A = sources.find((s) => s.id === aId)!, B = sources.find((s) => s.id === bId)!
  const by = dimOf(dimL), basis = basisOf(basisL)
  const c = useMemo(() => compareSources(A.src, B.src, by, basis), [compareSources, A, B, by, basis])
  const mx = useMemo(() => exposureMatrix(by, across === 'Venue' ? 'venue' : 'account', basis), [exposureMatrix, by, across, basis])
  const rows = region ? c.rows.filter((r) => c.regions[region].keys.includes(r.key)) : c.rows
  const noun = dimL.toLowerCase()
  // Linked donuts: a key has the same colour on both sides, and selecting it in one highlights it in the other.
  const colorOf = new Map(c.rows.map((r, i) => [r.key, colorAt(i)]))
  const slices = (side: 'a' | 'b') => (side === 'a' ? c.a : c.b).rows.map((r) => ({ key: r.key, label: r.label, value: r.amount ?? 0, display: r.amount == null ? 'Unavailable' : fmt(r.amount), share: r.weight, color: colorOf.get(r.key) }))
  const open = (key: string) => { const r = c.rows.find((x) => x.key === key); if (r?.ids.length) details.open({ kind: 'group', title: r.label, sub: `${A.label} and ${B.label}`, ids: r.ids }) }
  return <>
    <div className="comp-bar">
      <label className="ov-src"><span className="t3">A</span><select className="select" aria-label="Source A" value={aId} onChange={(e) => { setA(e.target.value); setRegion(null) }}>{sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
      <label className="ov-src"><span className="t3">B</span><select className="select" aria-label="Source B" value={bId} onChange={(e) => { setB(e.target.value); setRegion(null) }}>{sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
      <Seg label="Compare by" options={DIMS} value={dimL} onChange={(d) => { setDimL(d); setRegion(null) }} />
      <Seg label="Comparison basis" options={BASES} value={basisL} onChange={setBasisL} />
    </div>
    {c.sameSource ? <p className="unavailable">A and B are the same source. Choose two different ones.</p> : <>
      <div className="ov-score">
        <div><span className="t3">Weight overlap O(A, B)</span><b className="ov-big">{c.overlap ? p1(c.overlap.value) : 'Unavailable'}</b>
          <small className="t3">{c.overlap ? `Σ min(weight in A, weight in B) over every ${noun}, ${basisL.toLowerCase()}` : `A side has a position without a ${basisL.toLowerCase()}, or holds nothing.`}</small></div>
        <Venn a={A.label} b={B.label} selected={region} onSelect={(r) => setRegion((x) => (x === r ? null : r))} values={{
          a: { count: c.regions.a.count, detail: `${count(c.regions.a.count, noun)} only in A` },
          both: { count: c.regions.both.count, detail: `${count(c.regions.both.count, noun)} in both${c.overlap ? `, overlapping ${p1(c.overlap.value)}` : ''}` },
          b: { count: c.regions.b.count, detail: `${count(c.regions.b.count, noun)} only in B` } }} />
      </div>
      <div className="ov-donuts">
        {(['a', 'b'] as const).map((s) => <div key={s}><h4 className="comp-h">{s === 'a' ? `A: ${A.label}` : `B: ${B.label}`}</h4>
          {(s === 'a' ? c.a : c.b).rows.length === 0 ? <p className="unavailable">No open positions.</p>
            : <DonutLegend label={`${s.toUpperCase()} by ${noun}`} slices={slices(s)} selected={hot} onSelect={(k) => setHot((x) => (x === k ? null : k))} center={<><b>{(s === 'a' ? c.a : c.b).rows.length}</b><small className="t3">{(s === 'a' ? c.a : c.b).rows.length === 1 ? noun : `${noun === 'category' ? 'categories' : `${noun}s`}`}</small></>} />}
        </div>)}
      </div>
      <div className="comp-bar"><h4 className="comp-h" style={{ margin: 0 }}>{region ? `${region === 'both' ? 'In both' : region === 'a' ? 'Only in A' : 'Only in B'} (${rows.length})` : `Every ${noun} (${rows.length})`}</h4>
        <Seg label="Bars" options={['Side by side', 'Difference'] as const} value={bars} onChange={setBars} />{region && <button type="button" className="link" onClick={() => setRegion(null)}>Show all</button>}</div>
      <PairedBars mode={bars === 'Side by side' ? 'paired' : 'diverging'} a={`A: ${A.label}`} b={`B: ${B.label}`} rows={rows.map((r) => ({ key: r.key, label: r.label, a: r.a, b: r.b }))} onRow={open} />
    </>}
    <section className="report-sec" aria-labelledby="ov-matrix">
      <div className="report-h"><h3 id="ov-matrix">Exposure matrix <InfoTip text={`Each column is its own denominator: a cell is the ${noun}’s share of that ${across.toLowerCase()}’s ${basisL.toLowerCase()}. Columns aren’t added together.`} label="About the exposure matrix" /></h3>
        <Seg label="Columns" options={['Venue', 'Account'] as const} value={across} onChange={setAcross} /></div>
      <Heatmap label={`${dimL} weight by ${across.toLowerCase()}`} rowHead={dimL} valueLabel="weight" scale="sequential" minN={1} empty="Not held" unit="positions"
        rows={mx.rows} cols={mx.cols}
        cell={(r, col) => { const x = mx.cell(r, col); return x ? { value: x.weight, n: x.n, display: p1(x.weight), sub: x.amount == null ? 'Unavailable' : fmt(x.amount) } : null }}
        onCell={(r, col) => { const x = mx.cell(r, col); if (x?.ids.length) details.open({ kind: 'group', title: mx.rows.find((y) => y.key === r)?.label ?? dimL, sub: mx.cols.find((y) => y.key === col)?.label ?? '', ids: x.ids }) }} />
    </section>
  </>
}

function Relationships() {
  const { EVENTS, positionsFor, sourceRelations } = useFinance()
  const details = useDetails()
  const held = useMemo(() => EVENTS.filter((e) => positionsFor('all').some((p) => p.eventId === e.id)), [EVENTS, positionsFor])
  const rels = sourceRelations().filter((r) => held.some((e) => e.id === r.a) && held.some((e) => e.id === r.b))
  const linked = held.filter((e) => rels.some((r) => r.a === e.id || r.b === e.id))
  const relOf = (a: string, b: string) => rels.find((r) => (r.a === a && r.b === b) || (r.a === b && r.b === a))
  return <>
    <p className="t3 comp-denom">Recorded settlement relationships between held events. Only verified relationships constrain outcomes in Risk; others are shown with their provenance. A shared category isn’t a relationship.</p>
    {rels.length === 0 ? <p className="t3">No relationship is recorded between held events.</p> : <>
      <div className="dt-wrap"><table className="matrix-t rel-m" aria-label="Relationship matrix">
        <thead><tr><th scope="col">Event</th>{linked.map((e) => <th key={e.id} scope="col" title={e.name}><span className="rel-h">{e.name}</span></th>)}</tr></thead>
        <tbody>{linked.map((a) => <tr key={a.id}><th scope="row"><button type="button" className="link" onClick={() => details.open({ kind: 'event', id: a.id })}>{a.name}</button></th>
          {linked.map((b) => { const r = a.id === b.id ? null : relOf(a.id, b.id); return <td key={b.id} className={cx('rel-c', a.id === b.id && 'self')}>{r ? <Chip tone={REL_TEXT[r.cls].tone}>{REL_TEXT[r.cls].short}</Chip> : a.id === b.id ? '' : <span className="t3">—</span>}</td> })}</tr>)}</tbody>
      </table></div>
      <h4 className="comp-h">Each relationship</h4>
      <div role="list">{rels.map((r) => <div role="listitem" className="list-row" key={`${r.a}|${r.b}`}><span><b>{held.find((e) => e.id === r.a)?.name} and {held.find((e) => e.id === r.b)?.name}</b>{r.note && <small className="t3" style={{ display: 'block' }}>{r.note}</small>}</span>
        <span className="r row"><Chip tone={REL_TEXT[r.cls].tone}>{REL_TEXT[r.cls].label}</Chip><small className="t3">{PROVENANCE_TEXT[r.provenance]}</small></span></div>)}</div>
    </>}
  </>
}

function Correlation({ venues }: { venues: string[] }) {
  const { markCorrelation } = useFinance()
  const scopes = ['All platforms', ...venues.map(venueName)]
  const [scope, setScope] = useState('All platforms')
  const f: PlatformFilter = scope === 'All platforms' ? 'all' : venues.find((v) => venueName(v) === scope)!
  const c = useMemo(() => markCorrelation(f), [markCorrelation, f])
  const [pair, setPair] = useState<[number, number] | null>(null)
  const idx = (k: string) => Number(k)
  const rowsAx = c.items.map((x, i) => ({ key: String(i), label: `${i + 1}. ${x.label}` }))
  const colsAx = c.items.map((_, i) => ({ key: String(i), label: String(i + 1) }))
  const sel = pair && c.cell(pair[0], pair[1])
  return <>
    <div className="comp-bar"><Seg label="Correlation scope" options={scopes} value={scope} onChange={(s) => { setScope(s); setPair(null) }} /></div>
    <p className="t3 comp-denom">Correlation of weekly mark changes between open positions. A pair uses only weeks where both were held at the start and end of the week; nothing is carried forward across a gap. Pairs with fewer than {CORRELATION_MIN} common weeks are unavailable. Correlation of marks isn’t a settlement relationship.</p>
    {c.items.length < 2 ? <p className="unavailable">Needs at least two open positions.</p> :
      <Heatmap label="Mark-change correlation" rowHead="Position" valueLabel="correlation" scale="diverging" minN={CORRELATION_MIN} empty="" unit="common weeks" compact
        rows={rowsAx} cols={colsAx}
        cell={(r, col) => { const x = c.cell(idx(r), idx(col)); return x ? { value: x.value, n: x.n, display: x.value == null ? '—' : x.value.toFixed(2), sub: `${x.n} wk` } : null }}
        onCell={(r, col) => setPair([idx(r), idx(col)])} />}
    {sel && pair && <PairScatter xs={sel.xs} ys={sel.ys} a={c.items[pair[0]].label} b={c.items[pair[1]].label} value={sel.value} n={sel.n} onClose={() => setPair(null)} />}
  </>
}

function PairScatter({ xs, ys, a, b, value, n, onClose }: { xs: number[]; ys: number[]; a: string; b: string; value: number | null; n: number; onClose: () => void }) {
  const W = 320, H = 220, P = 28
  const mx = Math.max(1e-6, ...xs.map(Math.abs)), my = Math.max(1e-6, ...ys.map(Math.abs))
  const x = (v: number) => P + ((v / mx + 1) / 2) * (W - 2 * P), y = (v: number) => H - P - ((v / my + 1) / 2) * (H - 2 * P)
  return (
    <section className="report-sec" aria-labelledby="ov-pair">
      <div className="report-h"><h3 id="ov-pair">{a} and {b}</h3><button type="button" className="link" onClick={onClose}>Close</button></div>
      <div className="pair-sc">
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W }} role="img" aria-label={`Weekly mark changes of ${a} against ${b}, ${n} common weeks`}>
          <line x1={P} x2={W - P} y1={y(0)} y2={y(0)} className="pair-ax" /><line x1={x(0)} x2={x(0)} y1={P} y2={H - P} className="pair-ax" />
          {xs.map((v, i) => <circle key={i} cx={x(v)} cy={y(ys[i])} r={3.5} className="pair-pt" />)}
          <text x={W - P} y={y(0) - 6} textAnchor="end" className="venn-s">{a.length > 28 ? `${a.slice(0, 27)}…` : a}</text>
          <text x={x(0) + 6} y={P - 8} className="venn-s">{b.length > 28 ? `${b.slice(0, 27)}…` : b}</text>
        </svg>
        <dl className="conc-stats"><div><dt>Correlation</dt><dd>{value == null ? 'Unavailable' : value.toFixed(2)}</dd></div><div><dt>Common weeks</dt><dd>{n}</dd></div></dl>
      </div>
    </section>
  )
}
