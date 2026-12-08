/* Scenario Lab parts bound to the backend: result views, the saved-scenario list (open, rename, duplicate, rebase or
   reference refresh, Paper conversion, delete), multi-asset bundles and underlying stress. Every figure is the backend's;
   these components only show it. */
import { useEffect, useState } from 'react'
import { Button, Callout, Card, CardHeader, Chip, Seg, Tile, cx } from '../../components/ui'
import { Modal, useToast } from '../../components/overlays'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { operationId } from '../../data/live/records'
import { count } from '../../lib/text'
import { BackendError, FAILURE_TEXT, failureKind } from '../../data/liveWorkspace'
import {
  compareBundles, compareScenarios, confirmRebase, confirmScenarioPaper, deleteBundle, deleteScenario, duplicateBundle, duplicateScenario, evaluateSaved,
  listBundles, listScenarios, previewRebase, previewScenarioPaper, readBundle, refreshScenarioReferences, renameScenario, runUnderlyingStress,
  type BundleComparison, type Comparison, type DenominationResult, type Evaluation, type PaperConversionPreview, type RebasePreview, type SavedScenario,
  type ScenarioRoot, type StressResult,
} from '../../data/live/scenarios'
import { PairBars, RangeRows, StackBars, Waterfall, type Step } from '../lab/charts'
import { contract, instant, native, num, pricePlaces, venueName } from './common'

/** A backend ratio (decimal string) as a signed percentage; unavailable stays unavailable. */
export const pct = (d: string | null) => { const n = num(d); return n == null ? 'Unavailable' : `${n > 0 ? '+' : ''}${(n * 100).toFixed(2)}%` }
export function errorText(e: unknown) {
  const code = e instanceof BackendError ? e.code : ''
  if (/baseline_preview_(expired|unavailable)/.test(code)) return 'The frozen baseline expired. Recapture it to continue.'
  if (code === 'demo_instrument_scope_mismatch') return 'Sample markets stay in the Sample portfolio, and other markets can’t be added to it. Use Build from scratch for catalog markets.'
  if (e instanceof BackendError && e.status === 409) return 'This scenario changed since it was loaded. Reload the list and try again.'
  if (e instanceof BackendError && e.status === 422) return `The backend refused this request (${code.replaceAll('_', ' ')}).`
  return FAILURE_TEXT[failureKind(e)]
}

const SERIES = ['var(--color-data-1)', 'var(--color-data-2)', 'var(--color-data-3)', 'var(--color-data-4)']
const money = (asset: string) => (value: number) => native(String(value), asset)
const line = (label: string, value: string | null, asset: string) =>
  <div className="bs-line" key={label}><span>{label}</span><strong className="r">{native(value, asset)}</strong></div>

export function ScenarioCashSummary({ result, asset, bucketLabel, onAnalyze, onPreview, disabled, busy, error }: {
  result: Evaluation | null; asset: string; bucketLabel: (id: string) => string; onAnalyze: () => void
  onPreview: () => void; disabled: boolean; busy: boolean; error?: string | null
}) {
  return <Card id="build-summary" className="build-summary">
    <CardHeader title="Cash & value" sub="At frozen reference marks" />
    <div className="card-b bs">
      {result ? <>
        {line('Starting value', result.bridge.startingValue, asset)}
        {line('Ending value', result.bridge.endingValue, asset)}
        {line('Fees', result.bridge.fees, asset)}
        {result.funding.map((f) => line(`Cash · ${bucketLabel(f.bucket)}`, f.endingCash, asset))}
        {result.status === 'underfunded' && line('Funding required', result.knownAdditionalCapitalRequired, asset)}
      </> : <p className="t3">{busy ? 'Calculating this draft…' : 'Preview cash and value for this draft.'}</p>}
      {error && <Callout tone="warn">{error}</Callout>}
      {!result && <Button size="sm" disabled={disabled} onClick={onPreview}>Preview cash &amp; value</Button>}
      <Button size="sm" icon="compare" disabled={disabled} onClick={onAnalyze}>Analyze this scenario</Button>
    </div>
  </Card>
}

function deployment(label: string, rows: Evaluation['allocation']['after']['venue']) {
  const segs = rows.flatMap((row, i) => { const value = num(row.value)
    return value == null || value < 0 ? [] : [{ key: row.id, label: venueName(row.id), value, color: SERIES[i % SERIES.length] }]
  })
  return { key: label, label, segs: rows.length ? segs : null, total: rows.length ? segs.reduce((sum, row) => sum + row.value, 0) : null }
}

function bridgeSteps(r: Evaluation): Step[] | null {
  const b = r.bridge
  if (num(b.unexplained) !== 0) return null
  const values: [string, string | null, Step['kind']][] = [
    ['Start', b.startingValue, 'total'], ['Added capital', b.addedCapital, 'step'],
    ['Withdrawals', num(b.withdrawnCapital) == null ? null : String(-num(b.withdrawnCapital)!), 'step'],
    ['Price vs. mark', b.executionEffect, 'step'], ['Mark changes', b.remarkEffect, 'step'],
    ['Fees', b.fees, 'step'], ['Scenario', b.endingValue, 'total'],
  ]
  if (values.some(([, v]) => num(v) == null)) return null
  return values.flatMap(([label, v, kind]) => kind === 'step' && num(v) === 0 ? [] : [{ label, value: num(v)!, kind }])
}
const coverage = (r: Evaluation['settlement']['verified']) => r.coverage?.replaceAll('_', ' ')
const eligibleRange = (r: Evaluation['settlement']['verified']) => num(r.worst) != null && num(r.best) != null

export function ResultView({ r, asset, name, eventName, bucketLabel = (id) => id }: {
  r: Evaluation; asset: string; name: (id: string) => string; eventName?: (id: string) => string | undefined; bucketLabel?: (id: string) => string
}) {
  const b = r.bridge, fmt = money(asset), steps = bridgeSteps(r)
  const ranges = [['Reviewed rules', r.settlement.verified], ['Outcome assumptions', r.settlement.conditional]] as const
  const rangeRows = ranges.filter(([, range]) => eligibleRange(range))
  const venueRows = [deployment('Before', r.allocation.before.venue), deployment('After', r.allocation.after.venue)]
  const positions = r.positions.map((p) => ({ ...p, key: p.bucket + '|' + p.instrument, label: name(p.instrument), before: num(p.initialValue), after: num(p.value) }))
  const events = [...new Set([...r.allocation.before.event, ...r.allocation.after.event].map((row) => row.id))].flatMap((id) => {
    const label = eventName?.(id)
    return label ? [{ key: id, label, before: num(r.allocation.before.event.find((row) => row.id === id)?.value),
      after: num(r.allocation.after.event.find((row) => row.id === id)?.value) }] : []
  })
  const resolutions = positions.filter((p) => p.resolvesAt && (num(p.quantity) ?? 0) > 0).sort((a, b) => a.resolvesAt!.localeCompare(b.resolvesAt!))
  return <div className="section-stack">
    {r.status === 'underfunded' && <Callout tone="warn">This draft needs {native(r.knownAdditionalCapitalRequired, asset)} more funding. Its percentage change is unavailable.</Callout>}
    {r.status === 'partial' && <Callout icon="info">Some results need more price, fee or funding evidence.</Callout>}
    <section className="an-summary" aria-label="Portfolio impact">
      <div className="an-primary">
        <div className="an-big"><div className="l">Ending value at reference marks</div><div className="v">{native(b.endingValue, asset)}</div>
          <div className="f">Starting value {native(b.startingValue, asset)} · {pct(b.normalizedChange)}</div></div>
        {eligibleRange(r.settlement.verified) && <div className="an-big"><div className="l">Cash-inclusive settlement range</div>
          <div className="v">{native(r.settlement.verified.worst, asset)} – {native(r.settlement.verified.best, asset)}</div>
          <div className="f">{coverage(r.settlement.verified)}</div></div>}
      </div>
      <div className="an-secondary">
        <div className="an-mini"><div className="l">Fees</div><div className="v">{b.fees == null ? 'Unknown' : native(b.fees, asset)}</div></div>
        <div className="an-mini"><div className="l">Funding required</div><div className="v">{native(r.additionalCapitalRequired, asset)}</div></div>
      </div>
    </section>
    {steps && <section className="report-sec"><div className="report-h"><h3>Value bridge</h3></div>
      <Waterfall steps={steps.length === 2 ? [steps[0], { label: 'No change', value: 0, kind: 'step' }, steps[1]] : steps} label="Value bridge" fmt={fmt} /></section>}
    {venueRows.some((row) => row.segs?.length) && <section className="report-sec"><div className="report-h"><div><h3>Allocation by venue</h3><p>Open-position value at reference marks</p></div></div>
      <StackBars label="Before and after allocation" rows={venueRows} /></section>}
    {r.funding.length > 0 && <section className="report-sec"><div className="report-h"><h3>Funding and cash impact</h3></div>
      <PairBars label="Cash by funding bucket" fmtV={fmt} rows={r.funding.map((f) => ({ key: f.bucket, label: bucketLabel(f.bucket), before: num(f.startingCash), after: num(f.endingCash),
        tag: num(f.shortfall) && num(f.shortfall)! > 0 ? <Chip tone="warn">Needs {native(f.shortfall, asset)}</Chip> : undefined }))} /></section>}
    {rangeRows.length > 0 && <section className="report-sec"><div className="report-h"><div><h3>Settlement range</h3><p>Cash-inclusive ranges where the settlement evidence supports them</p></div></div>
      <RangeRows label="Settlement range" fmt={fmt} rows={rangeRows.map(([label, range], i) => ({ key: label, label, text: coverage(range) ?? label, lo: num(range.worst), hi: num(range.best), color: SERIES[i] }))} /></section>}
    {events.length > 0 && <section className="report-sec"><div className="report-h"><h3>Event exposure</h3></div>
      <PairBars label="Identified event exposure before and after" fmtV={fmt} rows={events} /></section>}
    {positions.some((p) => p.before != null || p.after != null) && <section className="report-sec"><div className="report-h"><h3>Position value changes</h3></div>
      <PairBars label="Position value before and after" fmtV={fmt} rows={positions} /></section>}
    {resolutions.length > 0 && <section className="report-sec"><div className="report-h"><h3>Scheduled resolutions</h3></div>
      <ul className="plain">{resolutions.map((p) => <li className="bs-line" key={p.key}><span>{p.label}</span><span>{instant(p.resolvesAt!)}</span></li>)}</ul></section>}
    {positions.length > 0 && <section className="report-sec flush"><div className="report-h"><h3>Positions in detail</h3></div><div className="dt-wrap"><table className="dt">
      <thead><tr><th scope="col">Position</th><th scope="col" className="r">Before</th><th scope="col" className="r">After</th><th scope="col" className="r">Mark</th><th scope="col" className="r">Value</th><th scope="col" className="r">Unrealized</th></tr></thead>
      <tbody>{positions.map((p) => <tr key={p.key}><td>{p.label}</td><td className="r tnum">{p.initialQuantity ?? '—'}</td><td className="r tnum">{p.quantity ?? 'Unknown'}</td>
        <td className="r">{p.mark == null ? 'No mark' : contract(p.mark, pricePlaces(p.mark), asset)}</td><td className="r">{native(p.value, asset)}</td><td className="r">{native(p.unrealized, asset)}</td></tr>)}</tbody>
    </table></div></section>}
  </div>
}
const STATUS: Record<string, string> = { calculated: 'Calculated', partial: 'Partly available', underfunded: 'Not enough cash' }
const COMPAT: [string, string][] = [['sameAsset', 'Same asset'], ['sameFinancialBaseline', 'Same financial baseline'], ['sameAccountScope', 'Same accounts'], ['sameValuationAssumptions', 'Same valuation assumptions'], ['sameCapitalBudget', 'Same capital budget'], ['sameFeeMethodology', 'Same fee method'], ['sameSettlementScope', 'Same settlement scope']]
function CompareView({ c }: { c: Comparison }) {
  const differ = COMPAT.filter(([k]) => c.compatibility[k] === false)
  const sameAsset = new Set(c.items.map((i) => i.result.asset)).size === 1
  const asset = c.items[0]?.result.asset ?? 'USD'
  const ranges = c.items.filter((i) => eligibleRange(i.result.settlement.verified))
  const rows = c.items.map((i) => deployment(i.name, i.result.allocation.after.venue))
  return <div className="report cmp-report">
    <section className="report-sec">
      {differ.length > 0 && <Callout tone="warn">These scenarios differ in: {differ.map(([, label]) => label.toLowerCase()).join(', ')}.</Callout>}
      <p className="caps cmp-keys-h">Ending value at reference marks</p>
      <dl className="cmp-keys">{c.items.map((i, j) => <div key={i.id}><dt><i className="sw" style={{ background: SERIES[j % SERIES.length] }} />{i.name}</dt>
        <dd>{native(i.result.bridge.endingValue, i.result.asset)}</dd></div>)}</dl>
    </section>
    {(sameAsset && ranges.length > 0 || rows.some((row) => row.segs?.length)) && <div className="report-split">
      {sameAsset && ranges.length > 0 && <section className="report-sec"><div className="report-h"><h3>Settlement range</h3></div>
        <RangeRows label="Settlement range by scenario" fmt={money(asset)} rows={ranges.map((i, j) => ({ key: i.id, label: i.name, text: i.name,
          lo: num(i.result.settlement.verified.worst), hi: num(i.result.settlement.verified.best), ref: num(i.result.bridge.endingValue), color: SERIES[j % SERIES.length] }))} /></section>}
      {rows.some((row) => row.segs?.length) && <section className="report-sec"><div className="report-h"><h3>Allocation by venue</h3></div>
        <StackBars label="Allocation by scenario" rows={rows} /></section>}
    </div>}
    <section className="report-sec flush"><div className="report-h"><h3>Detailed comparison</h3></div><div className="dt-wrap"><table className="dt cmp-table">
      <thead><tr><th scope="col">Scenario</th><th scope="col">Status</th><th scope="col" className="r">Change</th><th scope="col" className="r">Fees</th><th scope="col" className="r">Funding required</th></tr></thead>
      <tbody>{c.items.map((i) => <tr key={i.id}><td>{i.name}</td><td>{STATUS[i.result.status] ?? i.result.status}</td><td className="r">{pct(i.result.bridge.normalizedChange)}</td>
        <td className="r">{i.result.bridge.fees == null ? 'Unknown' : native(i.result.bridge.fees, i.result.asset)}</td><td className="r">{native(i.result.additionalCapitalRequired, i.result.asset)}</td></tr>)}</tbody>
    </table></div></section>
  </div>
}

export function DenominationView({ d }: { d: DenominationResult }) {
  const cur = d.currency
  return (<>
    <div className="tiles">
      <Tile label={`Starting value (${cur})`} value={native(d.startingValue, cur)} />
      <Tile label={`Ending value (${cur})`} value={native(d.endingValue, cur)} />
      <Tile label="Investment gain" value={native(d.investmentGain, cur)} />
      <Tile label="Fees" value={d.fees == null ? 'Unknown' : native(d.fees, cur)} />
    </div>
    <div className="dt-wrap"><table className="dt">
      <thead><tr><th scope="col">Asset</th><th scope="col">Status</th><th scope="col" className="r">Ending value (native)</th><th scope="col" className="r">Rate to {cur}</th></tr></thead>
      <tbody>{d.components.map((c) => { const r = d.rates.find((x) => x.asset === c.asset)
        return <tr key={c.asset}><td>{c.asset}</td><td className="t2">{STATUS[c.status] ?? c.status}</td><td className="r">{native(c.bridge.endingValue, c.asset)}</td><td className="r tnum">{r?.rate ?? 'Unavailable'}</td></tr> })}</tbody>
    </table></div>
    <p className="t3">Each asset is calculated in its own currency and converted at the reference rates shown. {d.jointSettlement ? 'A joint settlement range across assets isn’t available; see each asset’s own scenario.' : ''}</p>
  </>)
}

/* ── Saved scenarios and bundles ── */
type Kind = 'Scenarios' | 'Multi-asset'
type View = { kind: 'one'; id: string; v: Evaluation | null; error: string | null } | { kind: 'bundle'; id: string; v: DenominationResult | null; error: string | null }
  | { kind: 'compare'; v: Comparison | null; error: string | null } | { kind: 'bundles'; v: BundleComparison | null; error: string | null }
type Dialog = { kind: 'rename' | 'duplicate' | 'delete' | 'paper' | 'rebase'; s: SavedScenario; bundle: boolean }

export function SavedScenarios({ root, scratch, tick, name, onChanged }: { root: ScenarioRoot; scratch: boolean; tick: number; name: (id: string) => string; onChanged: () => void }) {
  const [tab, setTab] = useState<Kind>('Scenarios')
  const bundle = tab === 'Multi-asset'
  const [list, setList] = useState<{ key: string; v: SavedScenario[] | null; error: string | null } | null>(null)
  const [reload, setReload] = useState(0)
  const key = JSON.stringify([root, tab, tick, reload])
  useEffect(() => {
    let on = true
    ;(bundle ? listBundles(root) : listScenarios(root)).then((v) => on && setList({ key, v, error: null }), (e) => on && setList({ key, v: null, error: errorText(e) }))
    return () => { on = false }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const cur = list?.key === key ? list : null
  const [picked, setPicked] = useState<string[]>([])
  const [view, setView] = useState<View | null>(null)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const toast = useToast()
  const done = (text: string) => { toast(text); setDialog(null); setReload((r) => r + 1); onChanged() }
  const open = async (s: SavedScenario) => {
    if (bundle) {
      setView({ kind: 'bundle', id: s.id, v: null, error: null })
      try { const r = await readBundle(root, s.id); setView((x) => (x?.kind === 'bundle' && x.id === s.id ? { ...x, v: r.result } : x)) }
      catch (e) { setView((x) => (x?.kind === 'bundle' && x.id === s.id ? { ...x, error: errorText(e) } : x)) }
      return
    }
    setView({ kind: 'one', id: s.id, v: null, error: null })
    try { const v = await evaluateSaved(root, s.id); setView((x) => (x?.kind === 'one' && x.id === s.id ? { ...x, v } : x)) }
    catch (e) { setView((x) => (x?.kind === 'one' && x.id === s.id ? { ...x, error: errorText(e) } : x)) }
  }
  const compare = async () => {
    if (bundle) {
      setView({ kind: 'bundles', v: null, error: null })
      try { const v = await compareBundles(root, picked); setView((x) => (x?.kind === 'bundles' ? { ...x, v } : x)) } catch (e) { setView((x) => (x?.kind === 'bundles' ? { ...x, error: errorText(e) } : x)) }
      return
    }
    setView({ kind: 'compare', v: null, error: null })
    try { const v = await compareScenarios(root, picked); setView((x) => (x?.kind === 'compare' ? { ...x, v } : x)) } catch (e) { setView((x) => (x?.kind === 'compare' ? { ...x, error: errorText(e) } : x)) }
  }
  const refresh = async (s: SavedScenario) => {
    try { await refreshScenarioReferences(root, s.id, s.revision, new Date().toISOString()); done(`Updated references for ${s.name}`) } catch (e) { toast(`Not updated. ${errorText(e)}`) }
  }
  const switchTab = (t: Kind) => { setTab(t); setPicked([]); setView(null) }
  const max = bundle ? 4 : 8
  return (
    <Card id="saved" flush>
      <CardHeader title="Saved scenarios" sub="Each keeps its own frozen baseline; reopening it doesn’t use newer prices."
        right={<span className="row">{!scratch && <Seg label="Saved kind" options={['Scenarios', 'Multi-asset'] as const} value={tab} onChange={switchTab} />}
          <Button size="sm" variant="ghost" disabled={picked.length < 2 || picked.length > max} onClick={() => void compare()}>Compare{picked.length >= 2 ? ` ${picked.length}` : ''}</Button></span>} />
      <div className="dt-wrap">
        <table className="dt">
          <thead><tr><th scope="col"><span className="sr-only">Compare</span></th><th scope="col">Name</th><th scope="col">Updated</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {!cur && <tr><td colSpan={4}><div className="skeleton tx-skel" /></td></tr>}
            {cur?.error && <tr><td colSpan={4}><div className="empty" role="status"><p>Saved scenarios couldn’t be loaded. {cur.error}</p><button type="button" className="link" onClick={() => setReload((r) => r + 1)}>Try again</button></div></td></tr>}
            {cur?.v?.length === 0 && <tr><td colSpan={4}><div className="empty"><p>{bundle ? 'No saved multi-asset scenarios yet.' : 'No saved scenarios yet.'}</p></div></td></tr>}
            {cur?.v?.map((s) => <tr key={s.id} className={cx(view && 'id' in view && view.id === s.id && 'on')}>
              <td><input type="checkbox" aria-label={`Compare ${s.name}`} checked={picked.includes(s.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, s.id] : p.filter((x) => x !== s.id)))} /></td>
              <td>{s.name}</td><td className="t2">{s.updatedAt ? instant(s.updatedAt) : '—'}</td>
              <td className="r"><span className="row" style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                <Button size="sm" variant="ghost" onClick={() => void open(s)}>Open</Button>
                {!bundle && <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'rename', s, bundle })}>Rename</Button>}
                <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'duplicate', s, bundle })}>Duplicate</Button>
                {!bundle && (scratch ? <Button size="sm" variant="ghost" onClick={() => void refresh(s)}>Update references</Button>
                  : <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'rebase', s, bundle })}>Rebase…</Button>)}
                <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'paper', s, bundle })}>Create paper portfolio…</Button>
                <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'delete', s, bundle })}>Delete…</Button>
              </span></td></tr>)}
          </tbody>
        </table>
      </div>
      {view && <div className="card-b" aria-live="polite">
        {!view.v && !view.error && <div className="skeleton" style={{ height: 100 }} />}
        {view.error && <Callout tone="warn" icon="alert">{view.kind === 'compare' || view.kind === 'bundles' ? 'Not compared.' : 'Not opened.'} {view.error}</Callout>}
        {view.kind === 'one' && view.v && <ResultView r={view.v} asset={view.v.asset} name={name} />}
        {view.kind === 'bundle' && view.v && <DenominationView d={view.v} />}
        {view.kind === 'compare' && view.v && <CompareView c={view.v} />}
        {view.kind === 'bundles' && view.v && <>
          {!view.v.compatibleAssets || !view.v.sameReporting ? <Callout tone="warn" icon="alert">These multi-asset scenarios differ in {!view.v.compatibleAssets ? 'their assets' : 'their reporting assumptions'}. Compare with that in mind.</Callout> : null}
          <div className="dt-wrap"><table className="dt"><thead><tr><th scope="col">Scenario</th><th scope="col" className="r">Ending value</th><th scope="col" className="r">Investment gain</th></tr></thead>
            <tbody>{view.v.items.map((i) => <tr key={i.id}><td>{i.name}</td><td className="r">{native(i.result.endingValue, i.result.currency)}</td><td className="r">{native(i.result.investmentGain, i.result.currency)}</td></tr>)}</tbody></table></div></>}
      </div>}
      {dialog?.kind === 'rename' && <NameDialog title="Rename scenario" action="Rename" initial={dialog.s.name} onClose={() => setDialog(null)}
        run={async (n) => { await renameScenario(root, dialog.s.id, dialog.s.revision, n); done(`Renamed to ${n}`) }} />}
      {dialog?.kind === 'duplicate' && <NameDialog title="Duplicate scenario" action="Duplicate" initial={`${dialog.s.name} (copy)`.slice(0, 120)} onClose={() => setDialog(null)}
        run={async (n) => { await (dialog.bundle ? duplicateBundle : duplicateScenario)(root, dialog.s.id, n); done(`Saved ${n}`) }} />}
      {dialog?.kind === 'delete' && <DeleteDialog s={dialog.s} onClose={() => setDialog(null)}
        run={async () => { await (dialog.bundle ? deleteBundle : deleteScenario)(root, dialog.s.id, dialog.s.revision); setView(null); setPicked((p) => p.filter((x) => x !== dialog.s.id)); done(`Deleted ${dialog.s.name}`) }} />}
      {dialog?.kind === 'rebase' && <RebaseDialog root={root} s={dialog.s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'paper' && <ScenarioToPaper root={root} scenario={dialog.s} bundle={dialog.bundle} onClose={() => setDialog(null)} />}
    </Card>
  )
}

function NameDialog({ title, action, initial, run, onClose }: { title: string; action: string; initial: string; run: (name: string) => Promise<void>; onClose: () => void }) {
  const [v, setV] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async () => { if (!v.trim() || busy) return; setBusy(true); setError(null); try { await run(v.trim()) } catch (e) { setError(errorText(e)) } finally { setBusy(false) } }
  return <Modal title={title} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={!v.trim() || busy} onClick={() => void go()}>{busy ? 'Saving…' : action}</Button></>}>
    <label className="add-field"><span className="l">Name</span><input className="text-input" maxLength={120} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void go() }} /></label>
    {error && <Callout tone="warn" icon="alert">{error}</Callout>}
  </Modal>
}

function DeleteDialog({ s, run, onClose }: { s: SavedScenario; run: () => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async () => { setBusy(true); setError(null); try { await run() } catch (e) { setError(errorText(e)) } finally { setBusy(false) } }
  return <Modal title="Delete this scenario?" sub={s.name} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => void go()}>{busy ? 'Deleting…' : 'Delete scenario'}</Button></>}>
    <p>The saved scenario and its frozen baseline are removed. Portfolios, paper portfolios created from it and other scenarios don’t change. This can’t be undone.</p>
    {error && <Callout tone="warn" icon="alert">{error}</Callout>}
  </Modal>
}

/** Rebase: the backend previews the same changes against the portfolio's scope at the current cutoff (conflicts listed),
 *  and confirm applies exactly that preview, replacing this scenario or saving a copy. */
function RebaseDialog({ root, s, onClose, onDone }: { root: ScenarioRoot; s: SavedScenario; onClose: () => void; onDone: (t: string) => void }) {
  const [asOf] = useState(() => new Date().toISOString())
  const [pv, setPv] = useState<{ v?: RebasePreview; error?: string } | null>(null)
  const [copy, setCopy] = useState(true)
  const [busy, setBusy] = useState(false)
  const [again, setAgain] = useState(0)
  useEffect(() => { let on = true; setPv(null); previewRebase(root, s.id, s.revision, asOf).then((v) => on && setPv({ v }), (e) => on && setPv({ error: errorText(e) })); return () => { on = false } }, [root.kind, root.id, s.id, s.revision, asOf, again]) // eslint-disable-line react-hooks/exhaustive-deps
  const confirm = async () => {
    if (!pv?.v || busy) return
    setBusy(true)
    try { await confirmRebase(root, s.id, s.revision, asOf, pv.v.token, copy ? `${s.name} (rebased)`.slice(0, 120) : undefined); onDone(copy ? `Saved ${s.name} (rebased)` : `Rebased ${s.name}`) }
    catch (e) { setPv({ error: errorText(e) }) } finally { setBusy(false) }
  }
  const v = pv?.v
  return <Modal title="Rebase onto the current portfolio" sub={s.name} width={600} onClose={onClose}
    footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={!v || busy || v.conflicts.length > 0} onClick={() => void confirm()}>{busy ? 'Rebasing…' : copy ? 'Save rebased copy' : 'Replace with rebased'}</Button></>}>
    <p className="t2">The scenario’s changes are applied to this portfolio’s holdings, cash and marks at {instant(asOf)}.</p>
    {!pv && <div className="skeleton" style={{ height: 80 }} />}
    {pv?.error && <Callout tone="warn" icon="alert">Not rebased. {pv.error} <button type="button" className="link" onClick={() => setAgain((n) => n + 1)}>Preview again</button></Callout>}
    {v && <>
      {!v.changed && <Callout icon="info">Nothing changed in the portfolio since this scenario’s baseline.</Callout>}
      {v.conflicts.length > 0 && <Callout tone="warn" icon="alert">{count(v.conflicts.length, 'change')} no longer apply: {v.conflicts.map((c) => c.reason.replaceAll('_', ' ')).join(', ')}. Edit the scenario before rebasing.</Callout>}
      {v.limitation && <p className="t3">{v.limitation.replaceAll('_', ' ')}</p>}
      {v.result && <dl className="kv"><div><dt>Ending value after rebase</dt><dd>{native(v.result.bridge.endingValue, v.result.asset)}</dd></div><div><dt>Change</dt><dd>{pct(v.result.bridge.normalizedChange)}</dd></div></dl>}
      <label className="check"><input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} />Keep the original and save the rebased scenario as a copy</label>
    </>}
  </Modal>
}

/** A saved scenario's (or multi-asset scenario's) result as a new paper portfolio: the backend previews the opening, and
 *  confirm creates exactly that preview. The source scenario and portfolio don't change. */
export function ScenarioToPaper({ root, scenario, bundle, onClose }: { root: ScenarioRoot; scenario: SavedScenario; bundle: boolean; onClose: () => void }) {
  const { select, refresh } = useActiveWorkspace()
  const [name, setName] = useState(`${scenario.name} (paper)`.slice(0, 120))
  const [fresh, setFresh] = useState(false)
  const [clientId] = useState(operationId)
  const [inception] = useState(() => new Date().toISOString())
  const [pv, setPv] = useState<{ key: string; v?: PaperConversionPreview; error?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const req = { name: name.trim(), inception, clientId, revision: scenario.revision, ...(fresh ? { refreshReferences: true } : {}) }
  const key = JSON.stringify(req)
  const cur = pv?.key === key ? pv : null
  const preview = async () => {
    setPv({ key })
    try { setPv({ key, v: await previewScenarioPaper(root, scenario.id, req, bundle) }) } catch (e) { setPv({ key, error: paperError(e) }) }
  }
  const confirm = async () => {
    if (!cur?.v || busy) return
    setBusy(true)
    try { const p = await confirmScenarioPaper(root, scenario.id, { ...req, inception: cur.v.inception, previewDigest: cur.v.digest }, bundle); await refresh(); select(p.id); onClose() }
    catch (e) { setPv({ key, error: paperError(e) }) } finally { setBusy(false) }
  }
  return <Modal title="Create a paper portfolio from this scenario" sub={scenario.name} onClose={onClose}
    footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button>{cur?.v ? <Button disabled={busy} onClick={() => void confirm()}>{busy ? 'Creating…' : 'Create paper portfolio'}</Button> : <Button disabled={!req.name || (!!cur && !cur.error)} onClick={() => void preview()}>{cur && !cur.error ? 'Previewing…' : 'Preview'}</Button>}</>}>
    <label className="add-field"><span className="l">Paper portfolio name</span><input className="text-input" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></label>
    <label className="check"><input type="checkbox" checked={fresh} onChange={(e) => setFresh(e.target.checked)} />Use fresh venue quotes at a new inception (otherwise the scenario’s eligible frozen references)</label>
    {cur?.error && <Callout tone="warn" icon="alert">{cur.error}</Callout>}
    {cur?.v && <dl className="conc-stats">
      <div><dt>Inception</dt><dd>{instant(cur.v.inception)}</dd></div>
      <div><dt>Opening positions</dt><dd>{count(cur.v.holdings, 'position')}</dd></div>
      {cur.v.totals.map((t) => <div key={t.asset}><dt>{t.asset}</dt><dd>{native(t.value, t.asset)}<small className="t3" style={{ display: 'block' }}>cash {native(t.cash, t.asset)}, positions {native(t.positions, t.asset)} at cost</small></dd></div>)}
    </dl>}
    <p className="t3">The new portfolio is hypothetical (paper). Its opening uses {fresh ? 'fresh eligible quotes' : 'eligible frozen references'}; positions without an eligible reference aren’t opened.</p>
  </Modal>
}
const paperError = (e: unknown) => {
  const code = e instanceof BackendError ? e.code : ''
  return code === 'paper_conversion_refresh_unavailable' ? 'Fresh quotes aren’t available from this server. Use the frozen references instead.'
    : code === 'paper_conversion_refresh_scope_unsupported' ? 'Fresh quotes work for up to 12 positions on Polymarket, Kalshi, Jupiter or Hyperliquid catalog markets (not Sample markets).'
    : code === 'paper_conversion_inception_reference_unavailable' ? 'A position has no eligible opening reference: frozen references must be current (within 2 minutes on Hyperliquid, 6 minutes elsewhere) and every position open with a known quantity. Use fresh quotes, or update the scenario’s references and convert right away.'
    : code === 'paper_conversion_funding_unavailable' ? 'The scenario’s ending cash isn’t fully known or is short. Set every fee and fund each account, then save again.'
    : code === 'paper_conversion_pending_entitlements' ? 'The scenario still has pending payouts, so its opening cash isn’t final.'
    : e instanceof BackendError && e.status === 409 ? 'The scenario changed since this preview. Preview again.'
    : FAILURE_TEXT[failureKind(e)]
}

/* ── Underlying stress ── */
const UNDERLYINGS = ['bitcoin', 'ethereum', 'solana', 'hyperliquid'] as const
const UNDERLYING_LABEL: Record<string, string> = { bitcoin: 'Bitcoin', ethereum: 'Ether', solana: 'Solana', hyperliquid: 'HYPE' }
/** Contractual payoff of this portfolio's reviewed underlying-mapped markets if the underlying ends at stated prices.
 *  The prices are the user's assumptions; nothing here is a forecast. */
export function StressCard({ portfolioId }: { portfolioId: string }) {
  const [u, setU] = useState<string>('bitcoin')
  const [rows, setRows] = useState([{ label: 'Down', terminal: '' }, { label: 'Up', terminal: '' }])
  const [res, setRes] = useState<{ v?: StressResult; error?: string; prices?: Record<string, string> } | null>(null)
  const [busy, setBusy] = useState(false)
  const valid = rows.filter((r) => r.label.trim() && /^\d+(\.\d+)?$/.test(r.terminal.trim()) && Number(r.terminal) > 0)
  const run = async () => {
    if (!valid.length || busy) return
    setBusy(true)
    const sent = valid.map((r) => ({ label: r.label.trim(), terminal: r.terminal.trim() }))
    try { setRes({ v: await runUnderlyingStress(portfolioId, u, sent), prices: Object.fromEntries(sent.map((x) => [x.label, x.terminal])) }) } catch (e) { setRes({ error: errorText(e) }) } finally { setBusy(false) }
  }
  return (
    <Card id="stress">
      <CardHeader title="Underlying price stress" sub="Payoff of this portfolio’s markets that settle on an underlying price, if it ends at the prices you enter. Your prices are assumptions, not forecasts." />
      <div className="card-b">
        <div className="row" style={{ flexWrap: 'wrap', gap: 'var(--space-3)' }}>
          <label className="add-field"><span className="l">Underlying</span><select className="select" value={u} onChange={(e) => { setU(e.target.value); setRes(null) }}>{UNDERLYINGS.map((x) => <option key={x} value={x}>{UNDERLYING_LABEL[x]}</option>)}</select></label>
          {rows.map((r, i) => <span key={i} className="row">
            <input className="text-input" aria-label={`Scenario ${i + 1} label`} maxLength={40} value={r.label} onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
            <input className="num-input" inputMode="decimal" aria-label={`Scenario ${i + 1} ending price (USD)`} placeholder="Ending price" value={r.terminal} onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, terminal: e.target.value } : x)))} />
            {rows.length > 1 && <Button size="sm" variant="ghost" aria-label={`Remove scenario ${i + 1}`} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>Remove</Button>}
          </span>)}
          {rows.length < 6 && <Button size="sm" variant="ghost" onClick={() => setRows((rs) => [...rs, { label: `Case ${rs.length + 1}`, terminal: '' }])}>Add price</Button>}
          <Button disabled={!valid.length || busy} onClick={() => void run()}>{busy ? 'Calculating…' : 'Calculate'}</Button>
        </div>
        <div aria-live="polite">
          {res?.error && <Callout tone="warn" icon="alert">Not calculated. {res.error}</Callout>}
          {res?.v && <>
            <p className="t3">{count(res.v.mappings, 'mapped market')}. Reference spot {res.v.spot.rate ? native(res.v.spot.rate, 'USD') : 'unavailable'}{res.v.spot.observedAt ? ` at ${instant(res.v.spot.observedAt)}` : ''} (a reference, not a forecast).</p>
            {res.v.mappings === 0 ? <div className="empty"><p>No market in this portfolio settles on {UNDERLYING_LABEL[u]}’s price.</p></div> :
              <div className="dt-wrap"><table className="dt">
                <thead><tr><th scope="col">Ending price</th><th scope="col" className="r">Lowest payoff</th><th scope="col" className="r">Highest payoff</th><th scope="col" className="r">Lowest, net of cost</th><th scope="col" className="r">Highest, net of cost</th></tr></thead>
                <tbody>{res.v.scenarios.map((c) => <tr key={c.label}><td>{c.label}{res.prices?.[c.label] ? ` · ${native(res.prices[c.label], 'USD', 0)}` : ''}{c.incomplete.length > 0 && <small className="t3" style={{ display: 'block' }}>Incomplete for {count(c.incomplete.length, 'position')}</small>}</td>
                  <td className="r">{native(c.worst, c.currency)}</td><td className="r">{native(c.best, c.currency)}</td><td className="r">{native(c.worstNetOfBasis, c.currency)}</td><td className="r">{native(c.bestNetOfBasis, c.currency)}</td></tr>)}</tbody>
              </table></div>}
          </>}
        </div>
      </div>
    </Card>
  )
}
