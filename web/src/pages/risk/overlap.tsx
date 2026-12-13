/* Overlap Explorer (Risk). Five views, each answering one question:
   - Within portfolio: how much of this portfolio repeats the same exposure, at one level at a time.
   - Compare events and markets: which recorded attributes do the chosen items share (unknowns are never shared).
   - Compare portfolios: how much of A's composition B also holds, O(A, B) = Σ min(wA, wB) on one dimension and basis.
   - Relationships: recorded settlement logic between held events, with direction and provenance.
   - Correlation: co-movement of mark changes, which is not a settlement relationship.
   Overlap levels are separate facts about the same holdings, so their amounts are never added together. The shell and
   presentational parts are shared with the backend portfolio, which supplies its own figures; `SampleOverlap` reads
   every figure from finance.ts. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Card, CardHeader, Chip, Seg, Tabs, Tile, cx } from '../../components/ui'
import { InfoTip } from '../../components/overlays'
import { DonutLegend, Heatmap, PairedBars, Venn, stableColors, type LegendSlice, type VennRegion } from '../../components/research/charts'
import { colorAt } from '../../components/research/Treemap'
import { RankedBars, type CompositionViewRow } from '../../components/Composition'
import { useDetails } from '../../components/details'
import { useFinance } from '../../lib/financeContext'
import { CORRELATION_MIN, OVERLAP_BY, REPEAT_LEVELS, fmtDate, type OverlapBasis, type OverlapBy, type OverlapSource, type PlatformFilter, type RelClass, type RepeatLevel } from '../../lib/finance'
import { DIMENSION_LABEL } from '../../lib/classification'
import { fmt, pct } from '../../lib/format'
import { count } from '../../lib/text'
import { venueName } from '../../data/venues'
import { REL_TEXT, PROVENANCE_TEXT, type RelProvenance } from '../../data/relations'

export const OVERLAP_VIEWS = ['Within portfolio', 'Compare events and markets', 'Compare portfolios', 'Relationships', 'Correlation'] as const
export type OverlapView = (typeof OVERLAP_VIEWS)[number]

export interface OverlapLevel { id: string; title: string; help: string; empty: string; rows: { key: string; label: ReactNode; detail: ReactNode; amount?: ReactNode; onOpen?: () => void }[]; unavailable?: string | null }

/** Card shell with the views as tabs. Each view's content is supplied by the page. */
export function OverlapExplorer({ sub, render, right, relationshipAnchor, views = OVERLAP_VIEWS }: { sub?: string; render: (v: OverlapView) => ReactNode; right?: ReactNode; relationshipAnchor?: boolean; views?: readonly OverlapView[] }) {
  const [view, setView] = useState<OverlapView>(relationshipAnchor && location.hash === '#rel' ? 'Relationships' : 'Within portfolio')
  useEffect(() => {
    if (!relationshipAnchor) return
    const follow = () => { if (location.hash === '#rel') setView('Relationships') }
    window.addEventListener('hashchange', follow)
    return () => window.removeEventListener('hashchange', follow)
  }, [relationshipAnchor])
  return (
    <Card id="overlap">
      {relationshipAnchor && <span id="rel" className="anchor" onFocus={() => setView('Relationships')} />}
      <CardHeader title={views === OVERLAP_VIEWS ? "Overlap and relationships" : "Exposure overlap"} sub={sub} right={right} info="Each view answers a different question. A position can appear in several overlap levels, so their amounts are never added together." />
      <div className="card-b overlap">
        <Tabs label="Overlap views" options={views} value={view} onChange={setView} />
        <div className="ov-body">{render(view)}</div>
      </div>
    </Card>
  )
}

/** Overlap levels as evidence: one collapsible section per level with its own count. */
export function OverlapLevels({ levels, open }: { levels: OverlapLevel[]; open?: boolean }) {
  return (
    <details className="ov-evidence" open={open}>
      <summary><b>Evidence by level</b> <span className="t3">{levels.filter((l) => !l.unavailable).map((l) => `${l.title.toLowerCase()} ${l.rows.length}`).join(', ')}</span></summary>
      {levels.map((l) => (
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
      ))}
    </details>
  )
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

/** Attribute comparison matrix: rows are attributes, columns the chosen items. A row is marked shared only when the
 *  caller says every item has the same KNOWN value; unknown values are shown as such and never highlighted. */
export function AttributeTable({ cols, rows, label }: { cols: { key: string; label: string; onOpen?: () => void }[]; rows: { label: string; shared: boolean; values: ReactNode[] }[]; label: string }) {
  return (
    <div className="dt-wrap"><table className="dt attr-t" aria-label={label}>
      <thead><tr><th scope="col">Attribute</th>{cols.map((c) => <th key={c.key} scope="col">{c.onOpen ? <button type="button" className="link" onClick={c.onOpen}>{c.label}</button> : c.label}</th>)}</tr></thead>
      <tbody>{rows.map((r) => <tr key={r.label} className={cx(r.shared && 'shared')}><th scope="row">{r.label}{r.shared && <> <Chip tone="accent">Shared</Chip></>}</th>{r.values.map((v, i) => <td key={i}>{v}</td>)}</tr>)}</tbody>
    </table></div>
  )
}

/** Picker plus attribute matrix for events or markets: one place to compare either. */
export function CompareItems({ mode, onMode, items, chosen, onChoose, children, disabled }: {
  mode: 'Events' | 'Markets'; onMode: (m: 'Events' | 'Markets') => void; items: { key: string; label: string; sub?: string }[]; chosen: string[]; onChoose: (k: string[]) => void; children: ReactNode; disabled?: (m: 'Events' | 'Markets') => string | null
}) {
  return <>
    <div className="comp-bar"><Seg label="Compare" options={['Events', 'Markets'] as const} value={mode} onChange={onMode} disabled={disabled} />
      <span className="t3">A row is marked shared only when every chosen {mode === 'Events' ? 'event' : 'market'} has the same recorded value. Unknown values are never shared.</span></div>
    <div className="ov-compare">
      <MultiPicker label={mode} items={items} chosen={chosen} onChange={onChoose} />
      <div>{chosen.length < 2 ? <p className="unavailable">Choose at least two {mode.toLowerCase()}.</p> : children}</div>
    </div>
  </>
}

/* ───────────── Within portfolio: repeated exposure, visual first ───────────── */
export interface RepeatedModel {
  /** Share of the scope's denominator in repeated groups; null when the denominator is incomplete. */
  share: number | null
  groups: number; affected: number; positions: number; accounts: number; venues: number
  /** Repeated, single and opaque parts of one denominator. */
  split: { repeated: number | null; single: number | null; unclassified: number | null }
  /** Positions in each part of the split. */
  counts: { repeated: number; single: number; unclassified: number }
  /** Label of the positions outside every comparable group (default: unclassified or several values). */
  otherLabel?: string
  rows: CompositionViewRow[]
  onOpen?: (key: string) => void
}
const LEVEL_LABEL: Record<RepeatLevel, string> = { instrument: 'Instrument', event: 'Event', underlying: 'Underlying', category: 'Category' }
const LEVEL_HELP: Record<RepeatLevel, string> = {
  instrument: 'The same contract and side held in two or more accounts.',
  event: 'Two or more positions that settle on the same event.',
  underlying: 'Two or more positions on the same recorded underlying. Unclassified and multi-underlying positions are never counted as repeated.',
  category: 'Two or more positions in one category. A shared theme is the weakest level and isn’t economic equivalence.',
}
export function RepeatedView({ level, m, basis, noun }: { level: RepeatLevel; m: RepeatedModel; basis: string; noun: string }) {
  const p1 = (w: number | null) => (w == null ? 'Unavailable' : pct(w * 100))
  const slices: LegendSlice[] = [
    { key: 'repeated', label: `Repeated ${LEVEL_LABEL[level].toLowerCase()} exposure`, value: m.split.repeated ?? 0, display: count(m.counts.repeated, 'position'), share: m.split.repeated, color: colorAt(0) },
    { key: 'single', label: 'Held once', value: m.split.single ?? 0, display: count(m.counts.single, 'position'), share: m.split.single, color: 'var(--color-border-strong)' },
    ...(m.split.unclassified ? [{ key: 'unclassified', label: m.otherLabel ?? 'Unclassified or no single value', value: m.split.unclassified, display: count(m.counts.unclassified, 'position'), share: m.split.unclassified, color: 'var(--color-warn-fg)' }] : []),
  ]
  return <>
    <div className="tiles ov-tiles">
      <Tile label="Repeated exposure" info={`${LEVEL_HELP[level]} Share of ${basis} in ${noun}.`} value={p1(m.share)} />
      <Tile label={`Repeated ${LEVEL_LABEL[level].toLowerCase()} groups`} value={m.groups} />
      <Tile label="Positions affected" value={`${m.affected} of ${m.positions}`} />
      <Tile label="Accounts affected" value={m.groups ? m.accounts : 'None'} foot={m.groups ? `on ${count(m.venues, 'platform')}` : undefined} />
    </div>
    <div className="ov-split">
      <div><h4 className="comp-h">Repeated and single exposure</h4>
        {m.split.repeated == null ? <p className="unavailable">Some positions have no {basis}, so shares are unavailable.</p>
          : <DonutLegend variant="compact" label="Repeated and single exposure" slices={slices} center={<><b>{p1(m.share)}</b><small className="t3">repeated</small></>} />}</div>
      <div><h4 className="comp-h">Most repeated {LEVEL_LABEL[level].toLowerCase()} groups</h4>
        {m.rows.length === 0 ? <p className="t3">No {LEVEL_LABEL[level].toLowerCase()} is repeated in {noun}.</p> : <RankedBars rows={m.rows} onOpen={m.onOpen} label="Repeated groups" />}</div>
    </div>
  </>
}

/** Exposure matrix: rows are the level's groups, columns platforms or accounts. By default each cell is the group's
 *  share of its own column (each column its own denominator); "Of portfolio" is a separate, explicit measure with one
 *  denominator for every cell. Column headers carry their denominator, and `coverage` qualifies a known subset. */
export type MatrixMeasure = 'column' | 'portfolio'
export function ExposureMatrix({ rows, cols, cell, onCell, rowHead, across, onAcross, basis, accountsAvailable = true, measure, onMeasure, coverage }: {
  rows: { key: string; label: string }[]; cols: { key: string; label: string; denominator?: string | null }[]; rowHead: string; basis: string
  cell: (r: string, c: string) => { weight: number | null; amount: string | null; n: number } | null; onCell?: (r: string, c: string) => void
  across: 'Platform' | 'Account'; onAcross: (a: 'Platform' | 'Account') => void; accountsAvailable?: boolean
  measure: MatrixMeasure; onMeasure: (m: MatrixMeasure) => void; coverage?: string | null
}) {
  const unit = across.toLowerCase()
  return (
    <section className="report-sec" aria-labelledby="ov-matrix">
      <div className="report-h"><h3 id="ov-matrix">Exposure matrix <InfoTip text={measure === 'column' ? `Each cell is the group’s share of that ${unit}’s ${basis}. Each column is its own denominator, so columns aren’t added together.` : `Each cell is the group’s share of the whole portfolio’s ${basis}, one denominator for every cell.`} label="About the exposure matrix" /></h3>
        <div className="row mx-controls">
          <Seg label="Cell share" options={['column', 'portfolio'] as const} value={measure} onChange={onMeasure} render={(o) => (o === 'column' ? `Of ${unit}` : 'Of portfolio')} />
          <Seg label="Columns" options={['Platform', 'Account'] as const} value={across} onChange={onAcross} disabled={(o) => (o === 'Account' && !accountsAvailable ? 'Needs more than one account on a platform' : null)} />
        </div></div>
      <Heatmap label={`${rowHead} weight by ${unit}`} rowHead={rowHead} valueLabel={measure === 'column' ? `share of ${unit}` : 'share of portfolio'} scale="sequential" minN={1} empty="Not held" unit="positions"
        rows={rows} cols={cols.map((c) => ({ key: c.key, label: c.denominator === undefined ? c.label : `${c.label} (${c.denominator ?? 'unavailable'})` }))}
        cell={(r, c) => { const x = cell(r, c); return x ? { value: x.weight, n: x.n, display: x.weight == null ? 'Unavailable' : pct(x.weight * 100), sub: x.amount ?? 'Unavailable' } : null }}
        onCell={onCell} />
      <p className="t3 comp-denom">{measure === 'column' ? `Denominator: each ${unit}’s ${basis}, shown in its column header.` : `Denominator: the portfolio’s ${basis}.`}{coverage ? ` ${coverage}` : ''}</p>
    </section>
  )
}

/* ───────────── Compare portfolios: weighted overlap ───────────── */
export interface OverlapRow { key: string; label: string; a: number | null; b: number | null; shared: number | null }
/** Two donuts, each on its own side's denominator: the coloured slices are the shared part of each group, min(wA, wB),
 *  identical on both sides and adding to O; the grey slice is that side's weight the other doesn't match (1 − O).
 *  Percentages from the two sides are never put in one pie. */
export function OverlapDonuts({ rows, overlap, a, b, selected, onSelect }: { rows: OverlapRow[]; overlap: number; a: string; b: string; selected?: string | null; onSelect?: (k: string) => void }) {
  const shared = rows.filter((r) => (r.shared ?? 0) > 0).sort((x, y) => (y.shared ?? 0) - (x.shared ?? 0))
  const colorOf = stableColors(rows.map((r) => r.key))
  // Legend: the group's own weight on this side, then the part both sides hold.
  const slices = (s: 'a' | 'b'): LegendSlice[] => [
    ...shared.map((r) => ({ key: r.key, label: r.label, value: r.shared!, display: `holds ${p1(r[s])}`, share: r.shared, color: colorOf.get(r.key) })),
    { key: '_rest', label: `Not matched by ${s === 'a' ? 'B' : 'A'}`, value: Math.max(0, 1 - overlap), display: '', share: Math.max(0, 1 - overlap), color: 'var(--color-border-strong)' },
  ]
  return <div className="ov-donuts">{[a, b].map((s, i) => <div key={i}><h4 className="comp-h">{i ? 'B' : 'A'}: {s}</h4>
    <DonutLegend variant="comparison" label={`${s}: shared and unmatched weight`} slices={slices(i ? 'b' : 'a')} selected={selected} onSelect={(k) => k !== '_rest' && onSelect?.(k)} center={<><b>{pct(overlap * 100)}</b><small className="t3">in common</small></>} />
  </div>)}</div>
}

/* ───────────── Relationships: adaptive and directional ───────────── */
export interface RelRow { a: string; b: string; aLabel: string; bLabel: string; cls: RelClass; provenance: RelProvenance; note?: string | null; onOpen?: () => void }
const RELATION_ORDER: RelClass[] = ['equivalent', 'complementary', 'mutex', 'implies', 'related', 'unknown']
const arrow = (cls: RelClass) => (cls === 'implies' ? '→' : '↔')
/** Compact rows when there are few relationships; a matrix when there are many. Implication is directional: the row
 *  event implies the column event, and the mirrored cell reads "implied by". Symmetric classes fill one triangle. */
export function RelationshipsView({ rels, events, onEvent, unclassifiedPairs }: { rels: RelRow[]; events: { id: string; label: string }[]; onEvent?: (id: string) => void; unclassifiedPairs: number }) {
  const linked = events.filter((e) => rels.some((r) => r.a === e.id || r.b === e.id))
  const by = (c: RelClass) => rels.filter((r) => r.cls === c).length
  const [view, setView] = useState<'Matrix' | 'List'>('Matrix')
  const [pick, setPick] = useState<string | null>(null)
  const keyOf = (r: RelRow) => `${r.a}|${r.b}`
  const selected = rels.find((r) => keyOf(r) === pick) ?? null
  const cellOf = (a: string, b: string) => {
    const r = rels.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a))
    if (!r) return null
    // Implication is directional: the row event implies the column event, and the mirrored cell reads "implied by".
    if (r.cls === 'implies') return { r, text: r.a === a ? 'Implies →' : '← Implied by' }
    return { r, text: REL_TEXT[r.cls].short }
  }
  const pairLabel = (r: RelRow) => <><b>{r.aLabel}</b> <span aria-label={r.cls === 'implies' ? 'implies' : 'and'} className="rel-arrow">{arrow(r.cls)}</span> <b>{r.bLabel}</b></>
  const size = linked.length <= 3 ? 'rel-m-s' : linked.length <= 6 ? 'rel-m-m' : 'rel-m-l'
  return <>
    <div className="report-h rel-head">
      <div className="rel-sum">{RELATION_ORDER.filter(by).map((c) => <Chip key={c} tone={REL_TEXT[c].tone}>{by(c)} {REL_TEXT[c].short.toLowerCase()}</Chip>)}<Chip>{count(unclassifiedPairs, 'other pair')} with no recorded relationship</Chip></div>
      {rels.length > 0 && <Seg label="Relationship view" options={['Matrix', 'List'] as const} value={view} onChange={setView} />}
    </div>
    <p className="t3 comp-denom">Only reviewed settlement relationships can constrain outcomes. Blank cells have no recorded relationship.</p>
    {rels.length === 0 ? <p className="t3">No relationship is recorded between held events.</p> : <div className="rel-layout"><div className="rel-main">{
      view === 'List' ? <div role="list" className="rel-rows">{rels.map((r) => (
        <div role="listitem" key={keyOf(r)}><button type="button" className={cx('list-btn list-row', pick === keyOf(r) && 'on')} aria-pressed={pick === keyOf(r)} onClick={() => setPick((x) => (x === keyOf(r) ? null : keyOf(r)))}>
          <span className="rel-pair">{pairLabel(r)}{r.note && <small className="t3" style={{ display: 'block' }}>{r.note}</small>}</span>
          <span className="r row"><Chip tone={REL_TEXT[r.cls].tone}>{REL_TEXT[r.cls].label}</Chip><small className="t3">{PROVENANCE_TEXT[r.provenance]}</small></span>
        </button></div>))}</div>
      : <div className={cx('rel-matrix', size)}><div className="dt-wrap"><table className="matrix-t rel-m" aria-label="Relationship matrix">
        <thead><tr><th scope="col">Event</th>{linked.map((e) => <th key={e.id} scope="col" title={e.label}><span className="rel-h">{e.label}</span></th>)}</tr></thead>
        <tbody>{linked.map((a, i) => <tr key={a.id}><th scope="row">{onEvent ? <button type="button" className="link" onClick={() => onEvent(a.id)}>{a.label}</button> : a.label}</th>
          {linked.map((b, j) => {
            const c = i === j ? null : cellOf(a.id, b.id)
            // Symmetric classes are drawn once, below the diagonal; implication shows its direction on both sides.
            const show = c && (c.r.cls === 'implies' || j < i)
            return <td key={b.id} className={cx('rel-c', i === j && 'self', j > i && c?.r.cls !== 'implies' && 'upper')}>
              {show ? <button type="button" className={cx('rel-cell', pick === keyOf(c.r) && 'on')} aria-pressed={pick === keyOf(c.r)} onClick={() => setPick((x) => (x === keyOf(c.r) ? null : keyOf(c.r)))}
                aria-label={`${a.label} and ${b.label}: ${REL_TEXT[c.r.cls].label}. Show evidence`}><Chip tone={REL_TEXT[c.r.cls].tone}>{c.text}</Chip></button>
                : i === j || (c && !show) ? '' : <span className="t3" title="No recorded relationship. This isn’t independence.">·</span>}
            </td>
          })}</tr>)}</tbody>
      </table></div></div>}</div>
    {/* Evidence beside the matrix: the selected pair, or what each recorded class means until one is chosen. */}
    {selected ? <div className="rel-evidence" role="region" aria-label="Relationship evidence">
      <h4 className="comp-h">Evidence</h4>
      <div className="rel-pair">{pairLabel(selected)}</div>
      <div className="row"><Chip tone={REL_TEXT[selected.cls].tone}>{REL_TEXT[selected.cls].label}</Chip><small className="t3">{PROVENANCE_TEXT[selected.provenance]}</small></div>
      <p className="t2">{REL_TEXT[selected.cls].help ?? ''}{selected.cls === 'implies' ? ` Direction: ${selected.aLabel} resolving YES means ${selected.bLabel} resolves YES; not the reverse.` : ''}</p>
      {selected.note && <p className="t3">{selected.note}</p>}
      {selected.onOpen && <button type="button" className="link" onClick={selected.onOpen}>Show affected positions</button>}
    </div> : <div className="rel-evidence rel-guide" role="region" aria-label="Relationship classes">
      <h4 className="comp-h">Recorded classes</h4>
      <ul className="plain-list">{RELATION_ORDER.filter(by).map((c) => <li key={c}><span className="row"><Chip tone={REL_TEXT[c].tone}>{REL_TEXT[c].label}</Chip><b className="tnum">{count(by(c), 'pair')}</b></span>{REL_TEXT[c].help && <p className="t3">{REL_TEXT[c].help}</p>}</li>)}</ul>
      <p className="t3">Select a relationship to see its evidence and the positions it affects.</p>
    </div>}
    </div>}
  </>
}

/* ───────────── Sample portfolio ───────────── */
const BASES = ['Market value', 'Cost basis'] as const
const basisOf = (b: (typeof BASES)[number]): OverlapBasis => (b === 'Cost basis' ? 'cost' : 'value')
const p1 = (w: number | null) => (w == null ? 'Unavailable' : pct(w * 100))
const BY_LABEL: Record<OverlapBy, string> = { category: 'Category', underlying: 'Underlying', event: 'Event', market: 'Market' }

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
    : v === 'Compare events and markets' ? <CompareSample />
    : v === 'Compare portfolios' ? <ComparePortfolios sources={sources} />
    : v === 'Relationships' ? <Relationships />
    : <Correlation venues={venues} />} />
}

function Within({ venues }: { venues: string[] }) {
  const { overlapOf, repeatedExposure, exposureMatrix, ACCOUNTS } = useFinance()
  const details = useDetails()
  const scopes = ['All platforms', ...venues.map(venueName)]
  const [scope, setScope] = useState('All platforms')
  const [level, setLevel] = useState<RepeatLevel>('event')
  const [basisL, setBasisL] = useState<(typeof BASES)[number]>('Market value')
  const [across, setAcross] = useState<'Platform' | 'Account'>('Platform')
  const [measure, setMeasure] = useState<MatrixMeasure>('column')
  const f: PlatformFilter = scope === 'All platforms' ? 'all' : venues.find((v) => venueName(v) === scope)!
  const basis = basisOf(basisL)
  const ov = useMemo(() => overlapOf(f, basis), [overlapOf, f, basis])
  const rep = useMemo(() => repeatedExposure(f, level, basis), [repeatedExposure, f, level, basis])
  const multiAccount = ACCOUNTS.some((a) => ACCOUNTS.filter((b) => b.venue === a.venue).length > 1)
  const mx = useMemo(() => exposureMatrix(level, across === 'Account' && multiAccount ? 'account' : 'venue', basis, measure), [exposureMatrix, level, across, multiAccount, basis, measure])
  const amt = (v: { value: number; missing: number }) => (v.missing ? 'Unavailable' : fmt(v.value))
  const openEvent = (id: string) => details.open({ kind: 'event', id, scope: f })
  const openGroup = (key: string) => { const g = rep.groups.find((x) => x.key === key); if (g) details.open({ kind: 'group', title: g.label, sub: `Repeated ${LEVEL_LABEL[level].toLowerCase()} exposure`, ids: g.ids }) }
  const m: RepeatedModel = {
    share: rep.split.repeated, groups: rep.groups.length, affected: rep.affected, positions: rep.positions, accounts: rep.accounts, venues: rep.venues, split: rep.split,
    counts: { repeated: rep.affected, unclassified: rep.unclassified, single: rep.positions - rep.affected - rep.unclassified },
    rows: rep.groups.map((g) => ({ key: g.key, label: g.label, amount: g.amount.missing ? null : fmt(g.amount.value), weight: g.share, count: g.positions,
      sub: `${count(g.positions, 'position')}${level === 'instrument' ? ` in ${count(g.accounts, 'account')}` : `, ${count(g.venues, 'platform')}`}${g.opposing ? ', opposing sides' : ''}` })),
    onOpen: openGroup,
  }
  return <>
    <div className="comp-bar">
      <Seg label="Overlap level" options={REPEAT_LEVELS} value={level} onChange={setLevel} render={(o) => LEVEL_LABEL[o]} />
      <Seg label="Scope" options={scopes} value={scope} onChange={setScope} />
      <Seg label="Overlap basis" options={BASES} value={basisL} onChange={setBasisL} />
    </div>
    <p className="t3 comp-denom">{LEVEL_HELP[level]}</p>
    <RepeatedView level={level} m={m} basis={basisL.toLowerCase()} noun={scope === 'All platforms' ? 'all platforms' : scope} />
    <ExposureMatrix rowHead={LEVEL_LABEL[level]} basis={basisL.toLowerCase()} across={across} onAcross={setAcross} accountsAvailable={multiAccount}
      measure={measure} onMeasure={setMeasure} coverage={mx.complete ? null : `Some positions have no ${basisL.toLowerCase()}: amounts are a known subset.`}
      rows={mx.rows} cols={mx.cols.map((c) => ({ ...c, denominator: (() => { const d = mx.denominator(c.key); return d == null ? null : fmt(d) })() }))}
      cell={(r, c) => { const x = mx.cell(r, c); return x ? { weight: x.weight, amount: x.amount == null ? null : fmt(x.amount), n: x.n } : null }}
      onCell={(r, c) => { const x = mx.cell(r, c); if (x?.ids.length) details.open({ kind: 'group', title: mx.rows.find((y) => y.key === r)?.label ?? LEVEL_LABEL[level], sub: mx.cols.find((y) => y.key === c)?.label ?? '', ids: x.ids }) }} />
    {!multiAccount && <p className="t3 comp-denom">Account columns need more than one account on a platform. This portfolio has one account per platform.</p>}
    <OverlapLevels levels={[
      { id: 'exact', title: 'Same instrument in several accounts', help: LEVEL_HELP.instrument, empty: 'No instrument is held in more than one account.',
        rows: ov.exact.map((x) => ({ key: x.key, label: x.label, detail: `${count(x.accounts, 'account')}, ${count(x.ids.length, 'position')}`, amount: amt(x.value), onOpen: () => details.open({ kind: 'group', title: x.label, sub: 'Same instrument in several accounts', ids: x.ids }) })) },
      { id: 'event', title: 'Several positions on one event', help: LEVEL_HELP.event, empty: 'Every event has a single position.',
        rows: ov.event.map((x) => ({ key: x.key, label: x.label, detail: <>{count(x.markets, 'market')} on {count(x.venues, 'platform')}{x.opposing && <>, <Chip tone="warn">opposing sides</Chip></>}</>, amount: amt(x.value), onOpen: () => openEvent(x.key) })) },
      { id: 'verified', title: 'Verified relationships', help: 'Two held events linked by a source fact (settlement rules). Annotations and scenario assumptions aren’t included.', empty: 'No verified relationship between held events.',
        rows: ov.verified.map((x) => ({ key: `${x.a}|${x.b}`, label: <>{x.aLabel} {arrow(x.cls)} {x.bLabel}</>, detail: `${REL_TEXT[x.cls].label}${x.note ? `: ${x.note}` : ''}`, onOpen: () => details.open({ kind: 'group', title: `${x.aLabel} and ${x.bLabel}`, sub: 'Verified relationship', ids: x.ids }) })) },
      { id: 'pairs', title: 'Platform comparison', help: `Overlap of two platforms’ event compositions by ${basisL.toLowerCase()}: Σ min(weight on A, weight on B). 0% means no event in common; 100% means identical weights.`, empty: 'Needs open positions on two platforms.',
        rows: ov.pairs.map((x) => ({ key: `${x.a}|${x.b}`, label: <>{venueName(x.a)} and {venueName(x.b)}</>, detail: x.overlap ? `${count(x.overlap.shared.length, 'shared event')}${x.overlap.shared[0] ? `, largest ${x.overlap.shared[0].label}` : ''}` : 'Unavailable: a position on one platform has no value', amount: x.overlap ? p1(x.overlap.value) : 'Unavailable' })) },
    ]} />
  </>
}

const dateText = (d: string | null) => (d ? fmtDate(d, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Unavailable')
const CLASS_ROWS = ['category', 'subcategory', 'underlying', 'region', 'contract', 'horizon', 'settlement'] as const
function CompareSample() {
  const { EVENTS, positionsFor, eventAttributes, marketAttributes } = useFinance()
  const details = useDetails()
  const [mode, setMode] = useState<'Events' | 'Markets'>('Events')
  const held = useMemo(() => EVENTS.filter((e) => positionsFor('all').some((p) => p.eventId === e.id)), [EVENTS, positionsFor])
  const markets = useMemo(() => [...new Map(positionsFor('all').map((p) => [`${p.platform}:${p.marketId}`, { key: `${p.platform}:${p.marketId}`, label: p.market, sub: venueName(p.platform) }])).values()], [positionsFor])
  const [evs, setEvs] = useState<string[]>(() => held.slice(0, 2).map((e) => e.id))
  const [mks, setMks] = useState<string[]>(() => markets.slice(0, 2).map((m) => m.key))
  const ea = useMemo(() => eventAttributes(evs), [eventAttributes, evs])
  const ma = useMemo(() => marketAttributes(mks), [marketAttributes, mks])
  const a = mode === 'Events' ? ea : ma
  const classRows = CLASS_ROWS.map((d) => ({ label: DIMENSION_LABEL[d], shared: a.shared[d], values: a.rows.map((r) => r.classes[d]?.[1] ?? 'Unavailable') }))
  return <CompareItems mode={mode} onMode={setMode} items={mode === 'Events' ? held.map((e) => ({ key: e.id, label: e.name })) : markets} chosen={mode === 'Events' ? evs : mks} onChoose={mode === 'Events' ? setEvs : setMks}>
    {mode === 'Events' ? <>
      <AttributeTable label="Event comparison" cols={ea.rows.map((r) => ({ key: r.id, label: r.label, onOpen: () => details.open({ kind: 'event', id: r.id }) }))} rows={[
        ...classRows,
        { label: 'Resolves', shared: ea.shared.resolves, values: ea.rows.map((r) => dateText(r.resolves)) },
        { label: 'Platforms', shared: ea.shared.venues, values: ea.rows.map((r) => r.venues.map(venueName).join(', ')) },
        { label: 'Sides held', shared: ea.shared.sides, values: ea.rows.map((r) => r.sides.join(' and ')) },
        { label: 'Positions', shared: false, values: ea.rows.map((r) => r.positions) },
        { label: 'Market value', shared: false, values: ea.rows.map((r) => (r.value.missing ? 'Unavailable' : fmt(r.value.value))) },
        { label: 'Capital committed', shared: false, values: ea.rows.map((r) => fmt(r.cost)) },
      ]} />
      <h4 className="comp-h">Relationships between the chosen events</h4>
      {ea.links.length === 0 ? <p className="t3">No relationship is recorded between them. That isn’t independence: every combination of their outcomes stays possible.</p>
        : <ul className="plain-list">{ea.links.map((l) => <li key={`${l.a}|${l.b}`}>{ea.rows.find((r) => r.id === l.a)?.label} {arrow(l.cls)} {ea.rows.find((r) => r.id === l.b)?.label}: <Chip tone={REL_TEXT[l.cls].tone}>{REL_TEXT[l.cls].label}</Chip> <small className="t3">{PROVENANCE_TEXT[l.provenance]}</small></li>)}</ul>}
    </> : <>
      <AttributeTable label="Market comparison" cols={ma.rows.map((r) => ({ key: r.key, label: r.label, onOpen: r.ids.length ? () => details.open({ kind: 'group', title: r.label, sub: 'Positions in this market', ids: r.ids }) : undefined }))} rows={[
        { label: 'Platform', shared: ma.shared.venue, values: ma.rows.map((r) => r.venue ?? 'Unavailable') },
        { label: 'Event', shared: ma.shared.event, values: ma.rows.map((r) => r.event ?? 'Unavailable') },
        ...classRows,
        { label: 'Resolves', shared: ma.shared.resolves, values: ma.rows.map((r) => dateText(r.resolves)) },
        { label: 'Sides held', shared: false, values: ma.rows.map((r) => r.sides.join(' and ')) },
        { label: 'Latest mark', shared: false, values: ma.rows.map((r) => (r.mark == null ? 'Unavailable' : r.mark.toFixed(2))) },
        { label: 'Accounts', shared: false, values: ma.rows.map((r) => r.accounts) },
        { label: 'Market value', shared: false, values: ma.rows.map((r) => (r.value.missing ? 'Unavailable' : fmt(r.value.value))) },
      ]} />
      {ma.rows.length >= 2 && ma.shared.event && <p className="t3 comp-denom">These markets settle on the same event, so their outcomes are linked by the event itself.</p>}
    </>}
  </CompareItems>
}

const COMPARE_VIEWS = ['Overlap', 'Composition', 'Exposure difference'] as const
function ComparePortfolios({ sources }: { sources: { id: string; label: string; src: OverlapSource }[] }) {
  const { compareSources } = useFinance()
  const details = useDetails()
  const [aId, setA] = useState(sources[1]?.id ?? 'all')
  const [bId, setB] = useState(sources[2]?.id ?? 'all')
  const [by, setBy] = useState<OverlapBy>('event')
  const [basisL, setBasisL] = useState<(typeof BASES)[number]>('Market value')
  const [view, setView] = useState<(typeof COMPARE_VIEWS)[number]>('Overlap')
  const [region, setRegion] = useState<VennRegion | null>(null)
  const [hot, setHot] = useState<string | null>(null)
  const A = sources.find((s) => s.id === aId)!, B = sources.find((s) => s.id === bId)!
  const basis = basisOf(basisL)
  const c = useMemo(() => compareSources(A.src, B.src, by, basis), [compareSources, A, B, by, basis])
  const rows = region ? c.rows.filter((r) => c.regions[region].keys.includes(r.key)) : c.rows
  const noun = BY_LABEL[by].toLowerCase()
  const plural = (n: number) => (n === 1 ? noun : by === 'category' ? 'categories' : `${noun}s`)
  const colorOf = stableColors(c.rows.map((r) => r.key))
  const slices = (side: 'a' | 'b') => (side === 'a' ? c.a : c.b).rows.map((r) => ({ key: r.key, label: r.label, value: r.amount ?? 0, display: r.amount == null ? 'Unavailable' : fmt(r.amount), share: r.weight, color: colorOf.get(r.key) }))
  const open = (key: string) => { const r = c.rows.find((x) => x.key === key); if (r?.ids.length) details.open({ kind: 'group', title: r.label, sub: `${A.label} and ${B.label}`, ids: r.ids }) }
  const opaque = c.rows.filter((r) => !r.comparable && r.a && r.b).length
  return <>
    <div className="comp-bar">
      <label className="ov-src"><span className="t3">A</span><select className="select" aria-label="Source A" value={aId} onChange={(e) => { setA(e.target.value); setRegion(null) }}>{sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
      <label className="ov-src"><span className="t3">B</span><select className="select" aria-label="Source B" value={bId} onChange={(e) => { setB(e.target.value); setRegion(null) }}>{sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
      <Seg label="Compare by" options={OVERLAP_BY} value={by} onChange={(d) => { setBy(d); setRegion(null) }} render={(o) => BY_LABEL[o]} />
      <Seg label="Comparison basis" options={BASES} value={basisL} onChange={setBasisL} />
    </div>
    {c.sameSource ? <p className="unavailable">A and B are the same source. Choose two different ones.</p> : <>
      <div className="ov-score">
        <div><span className="t3">Weight overlap O(A, B)</span><b className="ov-big">{c.overlap ? p1(c.overlap.value) : 'Unavailable'}</b>
          <small className="t3">{c.overlap ? `Σ min(weight in A, weight in B) over every ${noun}, ${basisL.toLowerCase()}` : `A side has a position without a ${basisL.toLowerCase()}, or holds nothing.`}</small>
          {opaque > 0 && <small className="t3">Unclassified or multi-valued groups on both sides aren’t counted as shared.</small>}</div>
        <Venn a={A.label} b={B.label} selected={region} onSelect={(r) => setRegion((x) => (x === r ? null : r))} values={{
          a: { count: c.regions.a.count, detail: `${count(c.regions.a.count, noun)} only in A` },
          both: { count: c.regions.both.count, detail: `${count(c.regions.both.count, noun)} in both${c.overlap ? `, overlapping ${p1(c.overlap.value)}` : ''}` },
          b: { count: c.regions.b.count, detail: `${count(c.regions.b.count, noun)} only in B` } }} />
      </div>
      <div className="comp-bar"><Seg label="Comparison view" options={COMPARE_VIEWS} value={view} onChange={setView} />{region && <button type="button" className="link" onClick={() => setRegion(null)}>Show every {noun}</button>}</div>
      {view === 'Overlap' ? (c.overlap ? <OverlapDonuts rows={c.rows} overlap={c.overlap.value} a={A.label} b={B.label} selected={hot} onSelect={(k) => { setHot((x) => (x === k ? null : k)); open(k) }} /> : <p className="unavailable">The weighted overlap needs a known {basisL.toLowerCase()} for every position on both sides.</p>)
        : view === 'Composition' ? <div className="ov-donuts">
          {(['a', 'b'] as const).map((s) => <div key={s}><h4 className="comp-h">{s === 'a' ? `A: ${A.label}` : `B: ${B.label}`}</h4>
            {(s === 'a' ? c.a : c.b).rows.length === 0 ? <p className="unavailable">No open positions.</p>
              : <DonutLegend variant="comparison" label={`${s.toUpperCase()} by ${noun}`} slices={slices(s)} selected={hot} onSelect={(k) => setHot((x) => (x === k ? null : k))} center={<><b>{(s === 'a' ? c.a : c.b).rows.length}</b><small className="t3">{plural((s === 'a' ? c.a : c.b).rows.length)}</small></>} />}
          </div>)}
        </div>
        : <PairedBars mode="diverging" a={`A: ${A.label}`} b={`B: ${B.label}`} rows={rows.map((r) => ({ key: r.key, label: r.label, a: r.a, b: r.b }))} onRow={open} />}
    </>}
  </>
}

function Relationships() {
  const { EVENTS, positionsFor, sourceRelations } = useFinance()
  const details = useDetails()
  const held = useMemo(() => EVENTS.filter((e) => positionsFor('all').some((p) => p.eventId === e.id)), [EVENTS, positionsFor])
  const name = (id: string) => held.find((e) => e.id === id)?.name ?? 'Event'
  const rels = sourceRelations().filter((r) => held.some((e) => e.id === r.a) && held.some((e) => e.id === r.b))
  const pairs = (held.length * (held.length - 1)) / 2
  const classified = new Set(rels.filter((r) => r.cls !== 'unknown').map((r) => [r.a, r.b].sort().join('|'))).size
  return <RelationshipsView events={held.map((e) => ({ id: e.id, label: e.name }))} unclassifiedPairs={Math.max(0, pairs - classified)} onEvent={(id) => details.open({ kind: 'event', id })}
    rels={rels.map((r) => ({ a: r.a, b: r.b, aLabel: name(r.a), bLabel: name(r.b), cls: r.cls, provenance: r.provenance, note: r.note,
      onOpen: () => details.open({ kind: 'group', title: `${name(r.a)} and ${name(r.b)}`, sub: REL_TEXT[r.cls].label, ids: positionsFor('all').filter((p) => p.eventId === r.a || p.eventId === r.b).map((p) => p.id) }) }))} />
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
  // Strongest qualified pairs, each counted once (i < j).
  const strongest = c.items.flatMap((_, i) => c.items.map((_, j) => j).filter((j) => j > i).map((j) => ({ i, j, x: c.cell(i, j)! })))
    .filter((p) => p.x.value != null).sort((a, b) => Math.abs(b.x.value!) - Math.abs(a.x.value!)).slice(0, 5)
  const qualified = c.items.flatMap((_, i) => c.items.map((_, j) => j).filter((j) => j > i).map((j) => c.cell(i, j)!)).filter((x) => x.value != null).length
  const total = (c.items.length * (c.items.length - 1)) / 2
  return <>
    <div className="comp-bar"><Seg label="Correlation scope" options={scopes} value={scope} onChange={(s) => { setScope(s); setPair(null) }} />
      <span className="t3">{qualified} of {count(total, 'pair')} with at least {CORRELATION_MIN} common weeks</span></div>
    <p className="t3 comp-denom">Correlation of weekly mark changes, not price levels. A pair uses only weeks where both were held at the start and end of the week; nothing is carried forward or interpolated across a gap. Co-movement isn’t a settlement relationship.</p>
    {c.items.length < 2 ? <p className="unavailable">Needs at least two open positions.</p> : <div className="ov-corr">
      <Heatmap label="Mark-change correlation" rowHead="Position" valueLabel="correlation" scale="diverging" minN={CORRELATION_MIN} empty="" unit="common weeks" compact
        rows={rowsAx} cols={colsAx}
        cell={(r, col) => { const x = c.cell(idx(r), idx(col)); return x ? { value: x.value, n: x.n, display: x.value == null ? '·' : x.value.toFixed(2), sub: `${x.n} wk` } : null }}
        onCell={(r, col) => setPair([idx(r), idx(col)])} />
      <div><h4 className="comp-h">Strongest co-movement</h4>
        {strongest.length === 0 ? <p className="t3">No pair has {CORRELATION_MIN} common weeks yet.</p>
          : <div role="list">{strongest.map((p) => <div role="listitem" key={`${p.i}|${p.j}`}><button type="button" className="list-btn list-row" onClick={() => setPair([p.i, p.j])}>
            <span><b>{c.items[p.i].label}</b><small className="t3" style={{ display: 'block' }}>with {c.items[p.j].label}, {p.x.n} common weeks</small></span><span className="r tnum">{p.x.value!.toFixed(2)}</span></button></div>)}</div>}
      </div>
    </div>}
    {sel && pair && <PairScatter xs={sel.xs} ys={sel.ys} a={c.items[pair[0]].label} b={c.items[pair[1]].label} value={sel.value} n={sel.n} onClose={() => setPair(null)} />}
  </>
}

/** Size of a box that stretches to its grid row (the chart inside is absolutely placed, so it never feeds back). */
function useBoxSize(minW: number, minH: number) {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: minW, h: minH })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      setSize({ w: Math.max(minW, Math.round(r.width)), h: Math.max(minH, Math.round(r.height)) })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [minW, minH])
  return [ref, size] as const
}

/** The scatter takes the height of the stats beside it, so both columns share top and bottom edges. */
function PairScatter({ xs, ys, a, b, value, n, onClose }: { xs: number[]; ys: number[]; a: string; b: string; value: number | null; n: number; onClose: () => void }) {
  const [box, { w: W, h: H }] = useBoxSize(240, 200)
  const P = 28
  const mx = Math.max(1e-6, ...xs.map(Math.abs)), my = Math.max(1e-6, ...ys.map(Math.abs))
  const x = (v: number) => P + ((v / mx + 1) / 2) * (W - 2 * P), y = (v: number) => H - P - ((v / my + 1) / 2) * (H - 2 * P)
  return (
    <section className="report-sec" aria-labelledby="ov-pair">
      <div className="report-h"><h3 id="ov-pair">{a} and {b}</h3><button type="button" className="link" onClick={onClose}>Close</button></div>
      <div className="pair-sc">
        <div className="pair-plot" ref={box}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={`Weekly mark changes of ${a} against ${b}, ${n} common weeks`}>
          <line x1={P} x2={W - P} y1={y(0)} y2={y(0)} className="pair-ax" /><line x1={x(0)} x2={x(0)} y1={P} y2={H - P} className="pair-ax" />
          {xs.map((v, i) => <circle key={i} cx={x(v)} cy={y(ys[i])} r={3.5} className="pair-pt" />)}
          <text x={W - P} y={y(0) - 6} textAnchor="end" className="venn-s">{a.length > 28 ? `${a.slice(0, 27)}…` : a}</text>
          <text x={x(0) + 6} y={P - 8} className="venn-s">{b.length > 28 ? `${b.slice(0, 27)}…` : b}</text>
        </svg>
        </div>
        <div className="pair-side">
          <dl className="pair-stats"><div><dt>Correlation</dt><dd>{value == null ? `Unavailable, fewer than ${CORRELATION_MIN} common weeks` : value.toFixed(2)}</dd></div><div><dt>Common weeks</dt><dd>{n}</dd></div></dl>
          <dl className="pair-axes"><div><dt>Across</dt><dd>{a}</dd></div><div><dt>Up</dt><dd>{b}</dd></div></dl>
          <p className="t3">Each point is one week both were held: its weekly mark change across, and the other’s up. Points along a rising diagonal moved together. Co-movement isn’t a settlement relationship.</p>
        </div>
      </div>
    </section>
  )
}
