/* Scenario Lab › Compare for backend scenarios, on the Fixture's layout (pages/lab/Compare.tsx): scenarios to compare,
   comparison charts and the detailed comparison. Every scenario is the backend's evaluation: the current draft (no need
   to save it first), each saved scenario re-evaluated against its own frozen baseline, and the current portfolio (the
   draft's start with no changes). Each scenario is measured against its own starting point, so a larger absolute value
   can simply mean more starting capital; normalized views use the backend's own normalized change. Nothing here prices,
   fees or settles, and a missing figure stays unavailable. */
import { useEffect, useMemo, useState } from 'react'
import { InfoTip } from '../../components/overlays'
import { Button, Callout, Seg, cx } from '../../components/ui'
import { count } from '../../lib/text'
import { useReporting } from '../../lib/reporting'
import { compareBundles, listBundles, readBundle, type Evaluation, type SavedScenario, type ScenarioRoot } from '../../data/live/scenarios'
import { RangeRows, StackBars, type StackSeg } from '../lab/charts'
import { COLORS } from '../lab/model'
import { day, native, num, outcomeTitle, venueName } from './common'
import { readLiveMarket } from '../../data/live/marketDetail'
import { mergeEvaluation } from './labMulti'
import { marketIndex, metrics, compareGap, compareBases, onBasis, type Metrics } from './labModel'
import { errorText } from './scenarioParts'
import type { Info } from './labViews'

type Basis = 'Absolute' | 'Change from start' | '% of own start'
const MAX_PICK = 5
const DRAFT = 'draft'
const DATA = ['var(--color-data-1)', 'var(--color-data-2)', 'var(--color-data-3)', 'var(--color-data-4)', 'var(--color-data-5)', 'var(--color-data-6)']
/** Saved scenarios' colors: distinct from the draft's accent. */
const SAVED = ['var(--color-data-2)', 'var(--color-data-3)', 'var(--color-data-4)', 'var(--color-data-5)', 'var(--color-data-6)']

interface Col { key: string; name: string; color: string; M: Metrics; ev: Evaluation; actual?: boolean; entry?: Entry }
interface Entry { key: string; name: string; color: string; ev: Evaluation; M: Metrics; saved: SavedScenario | null; sub: string; changes: number }
type Load = { currency: string; v: Evaluation | null; error: string | null; changes: number; instruments: { id: string; market: string | null; event: string | null; outcome: string | null }[] }

/** The rows of the detailed comparison: the Fixture's metrics, read from the backend's figures. */
const ROWS: { key: string; label: string; tone: 'up' | 'down' | 'neutral'; info: string; get: (M: Metrics, side: 'A' | 'B') => number | null }[] = [
  { key: 'cash', label: 'Cash', tone: 'neutral', info: 'Buying spends cash and selling returns it: a transfer, not a gain. Includes any added capital.', get: (M, s) => M[s].cash },
  { key: 'positionsValue', label: 'Positions at mark', tone: 'neutral', info: 'Shares × frozen reference price. Not shown unless every position has a reference price.', get: (M, s) => M[s].positionsValue },
  { key: 'total', label: 'Value at mark', tone: 'up', info: 'Cash + positions at mark. A trade at your assumed price changes this only by the gap to the mark, plus fees.', get: (M, s) => M[s].total },
  { key: 'committed', label: 'Capital committed', tone: 'neutral', info: 'Cost basis of open positions, including acquisition fees.', get: (M, s) => M[s].committed },
  { key: 'events', label: 'Events held', tone: 'neutral', info: 'Distinct events with open positions.', get: (M, s) => M[s].events },
  { key: 'realized', label: 'Locked-in from sales', tone: 'up', info: 'Realized P&L of hypothetical sales after their fees. Purchases never create realized P&L.', get: (M, s) => (s === 'A' ? M.realized : 0) },
  { key: 'fees', label: 'Est. fees on these trades', tone: 'down', info: 'Estimated fees on this scenario’s hypothetical trades under its fee setting. Fees already paid on existing positions aren’t included.', get: (M, s) => (s === 'A' ? M.fees : 0) },
  { key: 'shortfall', label: 'Funding shortfall', tone: 'down', info: 'Cash the purchases need beyond each venue’s cash (and any added capital). Cash isn’t moved between venues.', get: (M, s) => (s === 'A' ? M.shortfall : 0) },
  { key: 'worst', label: 'Value if worst feasible outcome', tone: 'up', info: 'Cash plus each winning contract’s payout in the worst joint outcome the reviewed rules allow.', get: (M, s) => M[s].worst },
  { key: 'best', label: 'Value if best feasible outcome', tone: 'up', info: 'Cash plus each winning contract’s payout in the best joint outcome the reviewed rules allow.', get: (M, s) => M[s].best },
  { key: 'largestEventLoss', label: 'Worst single-event outcome', tone: 'up', info: 'The worst settlement P&L of any single event, as a signed outcome (−5,000 → −3,000 is an improvement). Positions on opposite outcomes of an event offset.', get: (M, s) => M[s].largestEventLoss },
]

export function CompareView({ root, others = [], draft, actual, info, onOpen, onEditDraft, variants = [], onOpenVariant, onSections, variantFailed, onRetryVariants }: {
  variants?: { key: string; name: string; ev: Evaluation }[] | null
  variantFailed?: boolean
  onRetryVariants?: () => void
  onSections?: (sections: number) => void
  onOpenVariant?: (key: string) => void
  root: ScenarioRoot | null
  /** Other origins whose saved scenarios can be compared too (independent scenarios, or the portfolio's). */
  others?: { root: ScenarioRoot; label: string }[]
  /** The scenario being edited, evaluated as it stands (null while it's calculating or incomplete). */
  draft: { name: string; ev: Evaluation | null; savedId: string | null; changes: number; scratch: boolean } | null
  /** The current portfolio as it is (no changes), when the draft starts from it. */
  actual: Evaluation | null
  info: (id: string) => Info | undefined; onOpen: (s: SavedScenario, at: ScenarioRoot) => void; onEditDraft: () => void
}) {
  type Listed = SavedScenario & { at: ScenarioRoot; origin: string | null }
  const [list, setList] = useState<{ v: Listed[] | null; error: string | null } | null>(null)
  const [again, setAgain] = useState(0)
  const othersKey = others.map((o) => `${o.root.kind}:${o.root.id}`).join(',')
  useEffect(() => {
    if (!root) return
    let on = true; setList(null)
    // This origin's scenarios must load; another origin's are added when they can be read.
    Promise.all([listBundles(root).then((v) => v.map((x) => ({ ...x, at: root, origin: null }))),
      ...others.map((o) => listBundles(o.root).then((v) => v.map((x) => ({ ...x, at: o.root, origin: o.label })), () => []))])
      .then((xs) => on && setList({ v: xs.flat(), error: null }), (e) => on && setList({ v: null, error: errorText(e) }))
    return () => { on = false }
  }, [root?.kind, root?.id, othersKey, again]) // eslint-disable-line react-hooks/exhaustive-deps
  const saved = (list?.v ?? []).filter((s) => s.id !== draft?.savedId)
  const [picked, setPicked] = useState<string[] | null>(null)
  const pickedKeys = picked ?? [...(draft ? [DRAFT] : []), ...(variants?.length ? variants.slice(0, 2).map((v) => v.key) : saved.slice(0, 2).map((s) => s.id))]
  const [withActual, setWithActual] = useState(true)
  const [preferredBasis, setBasis] = useState<Basis>('Absolute')
  // Saved scenarios are re-evaluated against their own frozen baselines, once each per reporting currency: the
  // backend re-expresses each in the current currency at its own frozen cutoff, so every column shares it.
  const { currency } = useReporting()
  const [allLoads, setLoads] = useState<Record<string, Load>>({})
  const loads = useMemo(() => Object.fromEntries(Object.entries(allLoads).filter(([, l]) => l.currency === currency)), [allLoads, currency])
  useEffect(() => {
    if (!root) return
    for (const id of pickedKeys) {
      if (id === DRAFT || id.startsWith('variant:') || loads[id]) continue
      const at = saved.find((x) => x.id === id)?.at
      if (!at) continue
      setLoads((m) => ({ ...m, [id]: { currency, v: null, error: null, changes: 0, instruments: [] } }))
      readBundle(at, id, currency).then((r) => setLoads((m) => (m[id]?.currency !== currency ? m : { ...m, [id]: { currency, v: mergeEvaluation(r.result), error: null, changes: r.inputs.reduce((t, x) => t + x.operations.length, 0), instruments: r.instruments } })),
        (e) => setLoads((m) => (m[id]?.currency !== currency ? m : { ...m, [id]: { currency, v: null, error: errorText(e), changes: 0, instruments: [] } })))
    }
  }, [root?.id, pickedKeys.join(','), list, currency]) // eslint-disable-line react-hooks/exhaustive-deps
  // The backend's compatibility check for saved scenarios of this origin compared together (assets and reporting
  // assumptions). Scenarios from another origin start from a different portfolio, which the setup note says.
  const savedPicked = pickedKeys.filter((k) => k !== DRAFT && saved.some((x) => x.id === k && x.at.id === root?.id && x.at.kind === root.kind))
  const [compat, setCompat] = useState<{ key: string; ok: boolean } | null>(null)
  useEffect(() => {
    if (!root || savedPicked.length < 2) return
    let on = true; const key = savedPicked.join(',')
    compareBundles(root, savedPicked).then((c) => on && setCompat({ key, ok: c.compatibleAssets && c.sameReporting }), () => on && setCompat(null))
    return () => { on = false }
  }, [root?.id, savedPicked.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps

  // Markets held only in saved scenarios: described from their own frozen baselines (market detail), not left unknown.
  const [extra, setExtra] = useState<Map<string, Info>>(new Map())
  const unknownIds = Object.values(loads).flatMap((l) => l.instruments).filter((i) => i.market && !info(i.id) && !extra.has(i.id))
  useEffect(() => {
    if (!unknownIds.length) return
    let on = true
    const byMarket = new Map<string, typeof unknownIds>()
    for (const i of unknownIds) byMarket.set(i.market!, [...(byMarket.get(i.market!) ?? []), i])
    Promise.all([...byMarket].map(([m, list]) => readLiveMarket(m).then((d) => list.map((i) => [i.id, { title: outcomeTitle(d.title, d.event.name, d.venue) ?? 'Unnamed market', outcome: i.outcome?.toUpperCase() ?? null, venue: d.venue,
      eventId: d.event.id, eventName: d.event.name, resolvesAt: d.expectedResolutionAt ?? d.event.resolvesAt, category: d.category }] as const), () => [])))
      .then((xs) => on && setExtra((m) => new Map([...m, ...xs.flat()])))
    return () => { on = false }
  }, [unknownIds.map((i) => i.id).join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  const infoAll = (id: string) => info(id) ?? extra.get(id)
  const eventOfFor = (ev: Evaluation) => { const idx = marketIndex(ev.settlement.before.payoffs, ev.settlement.verified.payoffs); return (i: string) => idx.get(i)?.event ?? infoAll(i)?.eventId ?? i }
  const entries: Entry[] = useMemo(() => {
    const out: Entry[] = []
    if (draft?.ev && pickedKeys.includes(DRAFT)) out.push({ key: DRAFT, name: draft.name, color: COLORS[0], ev: draft.ev, M: metrics(draft.ev, eventOfFor(draft.ev)), saved: null, sub: `${count(draft.changes, 'change')}, ${draft.savedId ? 'open in Build' : 'not saved'}`, changes: draft.changes })
    saved.forEach((s, i) => { const l = loads[s.id]; if (!pickedKeys.includes(s.id) || !l?.v) return
      out.push({ key: s.id, name: s.name, color: SAVED[i % SAVED.length], ev: l.v, M: metrics(l.v, eventOfFor(l.v)), saved: s, sub: `${count(l.changes, 'change')}, saved${s.origin ? `, ${s.origin}` : ''}`, changes: l.changes }) })
    variants?.forEach((v, i) => {
      if (pickedKeys.includes(v.key)) out.push({ ...v, color: SAVED[i % SAVED.length], M: metrics(v.ev, eventOfFor(v.ev)), saved: null, sub: 'Research variant', changes: 0 })
    })
    return out
  }, [draft, loads, list, pickedKeys.join(','), variants, extra, info]) // eslint-disable-line react-hooks/exhaustive-deps
  const actualM = actual ? metrics(actual, eventOfFor(actual)) : null
  const showActual = withActual && !!actualM
  const toggle = (k: string) => setPicked((p0) => { const p = p0 ?? pickedKeys; return p.includes(k) ? p.filter((x) => x !== k) : p.length >= MAX_PICK ? p : [...p, k] })
  const colorOf = (id: string) => SAVED[saved.findIndex((s) => s.id === id) % SAVED.length]

  const excluded = entries.filter((entry) => compareGap(entry.M))
  const eligible = entries.filter((entry) => !compareGap(entry.M))
  const bases = compareBases(eligible.map((entry) => ({
    M: entry.M, currency: entry.ev.asset,
    start: JSON.stringify([entry.M.budget, entry.ev.baselineAsOf, entry.ev.mode,
      entry.saved ? (entry.saved as Listed).at.id : root?.id]),
  })), savedPicked.length < 2 || (compat?.key === savedPicked.join(',') && compat.ok))
  const basis = bases.includes(preferredBasis) ? preferredBasis : bases[0] ?? 'Absolute'
  const norm = (value: number | null, M: Metrics, headline = false) =>
    basis === '% of own start' && headline ? (M.normalized == null ? null : M.normalized * 100) : onBasis(value, M, basis)
  const money = (v: number, asset: string) => native(String(v), asset, 0)
  const fmtN = (v: number, asset: string) => (basis === '% of own start' ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}%` : basis === 'Absolute' ? money(v, asset) : `${v > 0 ? '+' : v < 0 ? '−' : ''}${money(Math.abs(v), asset)}`)
  // The draft's start: its frozen starting portfolio with no changes (not the portfolio as it is now).
  const startName = actual ? `Start, ${actual.baselineAsOf ? day(actual.baselineAsOf) : 'frozen'}` : 'Start'
  const cols: Col[] = [
    ...(showActual && basis === 'Absolute' && !compareGap(actualM!) && eligible.every((e) => e.ev.asset === actual!.asset) ? [{ key: 'actual', name: startName, color: 'var(--color-text-tertiary)', M: { ...actualM!, B: actualM!.A }, ev: actual!, actual: true }] : []),
    ...eligible.map((x) => ({ key: x.key, name: x.name, color: x.color, M: x.M, ev: x.ev, entry: x })),
  ]
  const loadingPicked = pickedKeys.filter((k) => k !== DRAFT && loads[k] && !loads[k].v && !loads[k].error)
  const failed = pickedKeys.filter((k) => k !== DRAFT && loads[k]?.error)
  const visibleRows = ROWS.filter((r) => cols.every((c) => r.get(c.M, 'A') != null && (c.actual || r.get(c.M, 'B') != null)))
  const currencies = [...new Set(cols.map((x) => x.ev.asset))]
  const mixed = currencies.length > 1
  const showRange = cols.length > 0 && (!mixed || basis === '% of own start')
    && cols.every((x) => norm(x.M.A.worst, x.M) != null && norm(x.M.A.best, x.M) != null)
  const showDeployment = cols.length > 0 && cols.every(({ M }) => M.A.positionsValue != null && M.A.cash != null
    && M.A.positionsValue >= 0 && M.A.cash >= 0 && M.A.positionsValue + M.A.cash > 0)
  // Composition is offered whenever a scenario is compared; each dimension and scenario says on its own what it can't show.
  const showAllocation = cols.length > 0
  const sections = (showRange || showDeployment ? 1 : 0) | (cols.length ? 2 : 0) | (showAllocation ? 4 : 0)
  useEffect(() => { onSections?.(sections); return () => onSections?.(0) }, [onSections, sections])

  if (!root) return <div className="skeleton" style={{ height: 160 }} aria-busy="true" aria-label="Loading scenarios" />
  return (
    <div className="report cmp-report">
    <section className="report-sec anchor" id="c-pick" aria-labelledby="c-pick-h">
      <div className="report-h"><div><h3 id="c-pick-h">Scenarios to compare</h3><p>Pick up to {MAX_PICK}</p></div>
        {bases.length > 1 && <Seg label="Comparison basis" options={bases} value={basis} onChange={setBasis} />}</div>
      <div className="cmp-pick">
        {actual && bases.includes('Absolute') && <label className={cx('pick-chip', withActual && 'on')}><input type="checkbox" checked={withActual} onChange={(e) => setWithActual(e.target.checked)} aria-label={`Include ${startName} in the comparison`} /><i style={{ background: 'var(--color-text-tertiary)' }} />{startName} <small>frozen start, no changes</small></label>}
        {draft && <label className={cx('pick-chip', pickedKeys.includes(DRAFT) && 'on')}>
          <input type="checkbox" checked={pickedKeys.includes(DRAFT)} disabled={!pickedKeys.includes(DRAFT) && pickedKeys.length >= MAX_PICK} onChange={() => toggle(DRAFT)} aria-label={`Include ${draft.name} in the comparison`} />
          <i style={{ background: COLORS[0] }} />{draft.name}<small>{draft.ev ? `${count(draft.changes, 'change')}, ${draft.savedId ? 'open in Build' : 'not saved'}` : 'valuation pending'}</small></label>}
        {variants?.map((variant, i) => <label key={variant.key} className={cx('pick-chip', pickedKeys.includes(variant.key) && 'on')}>
          <input type="checkbox" checked={pickedKeys.includes(variant.key)} disabled={!pickedKeys.includes(variant.key) && pickedKeys.length >= MAX_PICK}
            onChange={() => toggle(variant.key)} aria-label={`Include ${variant.name} in the comparison`} />
          <i style={{ background: SAVED[i % SAVED.length] }} />{variant.name}</label>)}
        {saved.map((s) => { const on = pickedKeys.includes(s.id), l = loads[s.id]
          return <label key={s.id} className={cx('pick-chip', on && 'on')} title={!on && pickedKeys.length >= MAX_PICK ? `Up to ${MAX_PICK} at a time` : undefined}>
            <input type="checkbox" checked={on} disabled={!on && pickedKeys.length >= MAX_PICK} onChange={() => toggle(s.id)} aria-label={`Include ${s.name} in the comparison`} />
            <i style={{ background: colorOf(s.id) }} />{s.name}<small>{s.origin ? `${s.origin}, ` : ''}{l?.error ? 'couldn’t be loaded' : l?.v ? `${count(l.changes, 'change')}, saved ${s.updatedAt ? day(s.updatedAt) : ''}` : on ? 'loading…' : 'saved'}</small></label> })}
      </div>
      {list?.error && <Callout tone="warn" icon="alert">Saved scenarios couldn’t be loaded. {list.error} <button type="button" className="link" onClick={() => setAgain((n) => n + 1)}>Try again</button></Callout>}
      {failed.length > 0 && <Callout tone="warn" icon="alert">{count(failed.length, 'saved scenario')} couldn’t be evaluated and {failed.length === 1 ? 'is' : 'are'} left out. {loads[failed[0]].error}</Callout>}
      {!draft?.ev && draft && pickedKeys.includes(DRAFT) && <Callout icon="info">Finish the scenario valuation in Build to compare its results. <button type="button" className="link" onClick={onEditDraft}>Back to Build</button></Callout>}
      {saved.length === 0 && list?.v && !draft && <div className="empty"><p>No scenarios yet. Build one to compare it with your current portfolio.</p></div>}
      {variantFailed ? <Callout tone="warn">The research variants couldn’t be calculated. <button type="button" className="link" onClick={onRetryVariants}>Try again</button></Callout> : variants === null && <p role="status">Calculating research variants…</p>}
      {excluded.length > 0 && <Callout icon="info">{excluded.map((x) => x.name).join(', ')} need funding or valuation inputs before comparison. <button type="button" className="link" onClick={onEditDraft}>Back to Build</button></Callout>}
      {eligible.length > 1 && bases.length === 0 && <p>Choose scenarios with a shared reporting currency or a calculated change percentage.</p>}
      {cols.length > 0 && bases.length > 0 && <><p className="caps cmp-keys-h">{basis === 'Absolute' ? 'Value at reference marks' : basis === 'Change from start' ? 'Value change from own start' : 'Value change, % of own start'}</p>
        <dl className="cmp-keys" aria-label={`Value at reference marks, ${basis.toLowerCase()}`}>
          {cols.map((x) => { const v = x.actual ? (basis === 'Absolute' ? x.M.A.total : null) : norm(x.M.A.total, x.M, true)
            return <div key={x.key}><dt><i className="sw" style={{ background: x.color }} /><span title={x.name}>{x.name}</span></dt><dd>{v == null ? <span className="t3">—</span> : fmtN(v, x.ev.asset)}</dd></div> })}
          {loadingPicked.map((k) => <div key={k}><dt><span className="t3">Loading…</span></dt><dd><span className="skeleton" style={{ display: 'inline-block', width: 80, height: 18 }} /></dd></div>)}
        </dl></>}
    </section>

    {cols.length > 0 && <>
    {(showRange || showDeployment) && <div className="report-split anchor" id="c-charts">
      {showRange && <section className="report-sec" id="c-range" aria-labelledby="c-range-h">
        <div className="report-h"><div><h3 id="c-range-h">Settlement range <InfoTip text="Worst to best feasible value under reviewed settlement rules: cash plus each winning contract’s payout. Not a forecast: no outcome is weighted by likelihood." /></h3><p>{basis === 'Absolute' ? 'Range from worst to best value. The tick is the value at reference prices' : basis === 'Change from start' ? 'Worst → best feasible value minus each scenario’s own starting value' : 'Worst → best feasible value as a change in % of each scenario’s own starting value'}</p></div></div>
        <div>
          <RangeRows label="Settlement range by scenario" formatValue={(v) => fmtN(v, currencies[0]!)} rows={cols.flatMap((x) => {
            const lo = x.actual ? (basis === 'Absolute' ? x.M.A.worst : null) : norm(x.M.A.worst, x.M), hi = x.actual ? (basis === 'Absolute' ? x.M.A.best : null) : norm(x.M.A.best, x.M), ref = x.actual ? (basis === 'Absolute' ? x.M.A.total : null) : norm(x.M.A.total, x.M)
            if (lo == null || hi == null) return []
            return [{ key: x.key, label: <tspan><tspan style={{ fill: x.color }}>● </tspan>{x.name.length > 30 ? `${x.name.slice(0, 29)}…` : x.name}<title>{x.name}</title></tspan>, text: `${x.name}: ${fmtN(lo, x.ev.asset)} to ${fmtN(hi, x.ev.asset)}`, lo, hi, ref, color: x.color }]
          })} />
        </div>
      </section>}
      {showDeployment && <section className="report-sec" id="c-deploy" aria-labelledby="c-deploy-h">
        <div className="report-h"><div><h3 id="c-deploy-h">Capital deployment</h3><p>Share of each scenario’s value at reference marks: positions vs. cash</p></div></div>
        <div>
          <StackBars label="Positions and cash by scenario" rows={cols.map((x) => {
            const pv = x.M.A.positionsValue, cash = x.M.A.cash
            const segs: StackSeg[] | null = pv == null || cash == null ? null : [{ key: 'pos', label: 'Positions', value: pv, color: x.color }, { key: 'cash', label: 'Cash', value: cash, color: 'var(--color-border-strong)' }]
            return { key: x.key, label: <span className="row"><i className="sw" style={{ background: x.color }} />{x.name}</span>, segs, total: segs ? pv! + cash! : null,
              note: x.M.shortfall ? <span className="stale">needs {money(x.M.shortfall, x.ev.asset)} funding</span> : x.M.fees ? `fees ${native(String(x.M.fees), x.ev.asset)}` : undefined }
          })} />
        </div>
      </section>}
    </div>}
    {showAllocation && <CompositionSection cols={cols} info={infoAll} />}

    <section className="report-sec flush anchor" id="c-table" aria-labelledby="c-table-h">
      <div className="report-h"><div><h3 id="c-table-h">Detailed comparison <InfoTip text="Each scenario against its own start: the same frozen portfolio plus any capital added for it, before its trades. Values are at each scenario’s frozen reference marks." /></h3><p>Change from each scenario’s own start</p></div></div>
      <div className="dt-wrap">
        <table className="dt cmp-table">
          <thead><tr>
            <th scope="col" className="sticky">Metric</th>
            {cols.map((x) => <th scope="col" key={x.key} className={cx('r', x.key === DRAFT && 'is-active')}>
              {x.actual ? <>{startName}<small>frozen start</small></> : <>
                <button type="button" className="col-btn" aria-pressed={x.key === DRAFT} onClick={() => (x.key === DRAFT ? onEditDraft() : x.entry?.saved ? onOpen(x.entry.saved, (x.entry.saved as Listed).at) : onOpenVariant?.(x.key))}><i style={{ background: x.color }} />{x.name}</button>
                <small>{x.entry?.sub}</small></>}
            </th>)}
          </tr></thead>
          <tbody>
            <Meta label="Starts from" cols={cols} cell={(x) => (x.ev.mode === 'scratch' ? 'Empty portfolio' : `Portfolio as of ${x.ev.baselineAsOf ? day(x.ev.baselineAsOf) : 'its cutoff'}`)} />
            {mixed && <Meta label="Reporting currency" cols={cols} cell={(x) => x.ev.asset} />}
            <Meta label="Prices frozen" cols={cols} cell={(x) => (x.ev.baselineAsOf ? day(x.ev.baselineAsOf) : '—')} />
            <Meta label="Added capital" cols={cols} cell={(x) => (x.actual ? '—' : x.M.added == null ? '—' : x.M.added ? native(String(x.M.added), x.ev.asset) : 'None')} />
            <Meta label="Starting value" cols={cols} cell={(x) => (x.M.B.total == null ? '—' : native(String(x.M.B.total), x.ev.asset))} />
            {visibleRows.map((r) => (
              <tr key={r.key}>
                <th scope="row" className="sticky" style={{ fontWeight: 'var(--font-weight-regular)' }}>{r.label} <InfoTip text={r.info} /></th>
                {cols.map((x) => {
                  const a = r.get(x.M, 'A'), b = r.get(x.M, 'B'), d = a == null || b == null ? null : a - b
                  const good = d == null || Math.abs(d) < 0.5 || r.tone === 'neutral' ? null : r.tone === 'up' ? d > 0 : d < 0
                  return <td key={x.key} className={cx('r', x.key === DRAFT && 'is-active', x.actual && 't2')}>
                    <span style={x.key === DRAFT ? { fontWeight: 'var(--font-weight-semibold)' } : undefined}>{show(r.key, a, x.ev.asset)}</span>
                    {!x.actual && <small className={cx(d == null || Math.abs(d) < 0.5 || good == null ? 't3' : good ? 'gain' : 'loss')}>{d == null ? '' : Math.abs(d) < 0.5 ? 'no change' : `${r.key === 'events' ? `${d > 0 ? '+' : '−'}${Math.abs(d)}` : `${d > 0 ? '+' : '−'}${native(String(Math.abs(d)), x.ev.asset)}`} vs. start`}</small>}
                  </td>
                })}
              </tr>
            ))}
            {cols.every((x) => x.actual || x.M.normalized != null) && cols.some((x) => !x.actual) && <tr><th scope="row" className="sticky" style={{ fontWeight: 'var(--font-weight-regular)' }}>Value change, % of own start <InfoTip text="Normalized change: ending value against the starting value plus added capital. Shown only when every scenario is funded and has a positive starting value." /></th>
              {cols.map((x) => <td key={x.key} className={cx('r', x.key === DRAFT && 'is-active')}>{x.actual || x.M.normalized == null ? <span className="t3" aria-label="Not applicable to the start">—</span> : `${x.M.normalized > 0 ? '+' : x.M.normalized < 0 ? '−' : ''}${Math.abs(x.M.normalized * 100).toFixed(2)}%`}</td>)}</tr>}
          </tbody>
        </table>
      </div>
      <div className="foot"><span>{draft && <Button size="sm" variant="ghost" icon="edit" onClick={onEditDraft}>Edit {draft.name}</Button>}</span><span>{count(cols.length, 'column')} shown</span></div>
    </section>
    </>}
    </div>
  )
}

function Meta({ label, cols, cell }: { label: string; cols: Col[]; cell: (x: Col) => string }) {
  return <tr className="cmp-setup"><th scope="row" className="sticky">{label}</th>{cols.map((x) => <td key={x.key} className={cx('r', x.key === DRAFT && 'is-active', x.actual && 't2')}>{cell(x)}</td>)}</tr>
}

function show(key: string, v: number | null, asset: string) {
  if (v == null) return '—'
  if (key === 'events') return String(v)
  if (key === 'largestEventLoss' || key === 'realized') return Math.abs(v) < 0.005 ? native('0', asset) : `${v > 0 ? '+' : '−'}${native(String(Math.abs(v)), asset)}`
  if (key === 'shortfall') return v < 0.005 ? 'None' : native(String(v), asset)
  return native(String(v), asset)
}

const COMPOSITION = ['Category', 'Platform', 'Event'] as const
type CompositionBy = (typeof COMPOSITION)[number]
type CompCol = { key: string; name: string; color: string; ev: Evaluation }
/** Open-position value at each scenario's reference marks, grouped by one dimension. Values are the backend
 *  evaluation's; only the grouping happens here. A scenario with an unpriced open position has no bar (never a partial
 *  share); a cash-only scenario says so. Positions without a listed category or event keep their own group, so shares
 *  always add up to the whole. */
export function compositionGroups(ev: Evaluation, by: CompositionBy, info: (id: string) => Info | undefined): { status: 'ok'; groups: Map<string, { label: string; value: number }> } | { status: 'cash_only' } | { status: 'unpriced'; missing: number } {
  const open = ev.positions.filter((p) => p.quantity != null && Number(p.quantity) > 0)
  if (!open.length) return { status: 'cash_only' }
  const missing = open.filter((p) => num(p.value) == null).length
  if (missing) return { status: 'unpriced', missing }
  const groups = new Map<string, { label: string; value: number }>()
  for (const p of open) {
    const i = info(p.instrument)
    const [key, label] = by === 'Category' ? (i?.category ? [`c:${i.category}`, i.category] : ['c:', 'No category'])
      : by === 'Platform' ? (i?.venue ? [`v:${i.venue}`, venueName(i.venue)] : ['v:', 'Other platforms'])
      : i?.eventId ? [`e:${i.eventId}`, i.eventName ?? i.title] : [`m:${p.instrument}`, i?.title ?? 'Market']
    const g = groups.get(key) ?? { label, value: 0 }
    g.value += num(p.value)!
    groups.set(key, g)
  }
  return { status: 'ok', groups }
}

function CompositionSection({ cols, info }: { cols: CompCol[]; info: (id: string) => Info | undefined }) {
  const [by, setBy] = useState<CompositionBy>('Category')
  const results = cols.map((x) => compositionGroups(x.ev, by, info))
  // The palette has six distinct colors: the five largest groups across scenarios keep their own, the rest are "Other".
  const totals = new Map<string, { label: string; share: number }>()
  for (const r of results) {
    if (r.status !== 'ok') continue
    const total = [...r.groups.values()].reduce((t, g) => t + g.value, 0)
    if (total > 0) for (const [k, g] of r.groups) totals.set(k, { label: g.label, share: (totals.get(k)?.share ?? 0) + g.value / total })
  }
  const ranked = [...totals].sort((a, b) => b[1].share - a[1].share)
  const own = ranked.length > DATA.length ? ranked.slice(0, DATA.length - 1) : ranked
  const colors = new Map(own.map(([k], i) => [k, DATA[i]] as const))
  const other = ranked.length - own.length
  const rows = cols.map((x, i) => {
    const r = results[i]
    const label = <span className="row"><i className="sw" style={{ background: x.color }} />{x.name}</span>
    if (r.status === 'cash_only') return { key: x.key, label, segs: [], total: 0, note: 'Cash only, no open positions' }
    if (r.status === 'unpriced') return { key: x.key, label, segs: null, total: null, note: `${count(r.missing, 'open position')} without a reference price` }
    const segs: StackSeg[] = own.flatMap(([k, g]) => { const v = r.groups.get(k)?.value; return v ? [{ key: k, label: g.label, value: v, color: colors.get(k)! }] : [] })
    const rest = [...r.groups].filter(([k]) => !colors.has(k)).reduce((t, [, g]) => t + g.value, 0)
    if (rest) segs.push({ key: 'other', label: 'Other', value: rest, color: DATA[DATA.length - 1] })
    return { key: x.key, label, segs, total: segs.reduce((t, sg) => t + sg.value, 0) }
  })
  return <section className="report-sec anchor" id="c-alloc" aria-labelledby="c-alloc-h">
    <div className="report-h"><div><h3 id="c-alloc-h">Composition</h3><p>Share of open-position value at reference marks</p></div>
      <Seg label="Composition by" options={COMPOSITION} value={by} onChange={setBy} /></div>
    <div>
      <StackBars label={`${by} composition by scenario`} rows={rows} />
      {own.length > 0 && <div className="legend chart-note">{own.map(([k, g]) => <span key={k}><i style={{ background: colors.get(k) }} />{g.label}</span>)}{other > 0 && <span><i style={{ background: DATA[DATA.length - 1] }} />Other ({other})</span>}</div>}
    </div>
  </section>
}
