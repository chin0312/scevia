/* Scenario Lab parts bound to the backend: result views, the saved-scenario list (open, rename, duplicate, rebase or
   reference refresh, Paper conversion, delete), multi-asset bundles and underlying stress. Every figure is the backend's;
   these components only show it. */
import { useEffect, useState } from 'react'
import { Button, Callout, Card, CardHeader, Seg, Tile, cx } from '../../components/ui'
import { Menu, Modal, useToast } from '../../components/overlays'
import { Icon } from '../../components/Icon'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { operationId } from '../../data/live/records'
import { count } from '../../lib/text'
import { useReporting } from '../../lib/reporting'
import { BackendError, FAILURE_TEXT, failureKind } from '../../data/liveWorkspace'
import {
  compareBundles, compareScenarios, confirmRebase, confirmScenarioPaper, deleteBundle, deleteScenario, duplicateBundle, duplicateScenario, evaluateSaved,
  listBundles, listScenarios, previewRebase, previewScenarioPaper, readBundle, refreshScenarioReferences, renameBundle, renameScenario, runUnderlyingStress, previewBundleRebase, confirmBundleRebase,
  type BundleComparison, type Comparison, type DenominationResult, type Evaluation, type PaperConversionPreview, type RebasePreview, type SavedScenario,
  type ScenarioRoot, type StressResult,
} from '../../data/live/scenarios'
import { BundleCompare } from './BundleCompare'
import { contract, instant, native, num, pricePlaces } from './common'

/** A backend ratio (decimal string) as a signed percentage; unavailable stays unavailable. */
export const pct = (d: string | null) => { const n = num(d); return n == null ? '—' : `${n > 0 ? '+' : ''}${(n * 100).toFixed(2)}%` }
export function errorText(e: unknown) {
  const code = e instanceof BackendError ? e.code : ''
  if (/baseline_preview_(expired|unavailable)/.test(code)) return 'The frozen baseline expired. Recapture it to continue.'
  if (code === 'demo_instrument_scope_mismatch') return 'Sample markets stay in the Sample portfolio, and other markets can’t be added to it. Use Build from scratch for catalog markets.'
  if (e instanceof BackendError && e.status === 409) return 'This scenario changed since it was loaded. Reload the list and try again.'
  if (e instanceof BackendError && e.status === 422) return `This request couldn’t be completed (${code.replaceAll('_', ' ')}).`
  return FAILURE_TEXT[failureKind(e)]
}

const COVERAGE: Record<string, string> = { complete_selected_model: 'every position covered', supported_subset: 'positions with reviewed rules only', confirmed_no_open_exposure: 'no open positions', unavailable_or_supported_subset: 'some positions have no reviewed settlement rule' }
const range = (w: string | null, b: string | null, asset: string) => (w == null || b == null ? '—' : `${native(w, asset)} to ${native(b, asset)}`)
export function ResultView({ r, asset, name }: { r: Evaluation; asset: string; name: (id: string) => string }) {
  const b = r.bridge, short = r.funding.filter((f) => f.shortfall && f.shortfall !== '0')
  const cond = r.settlement.conditional, ver = r.settlement.verified
  return (<>
    {r.status === 'underfunded' && <Callout tone="warn" icon="alert">Not enough cash for this draft{r.knownAdditionalCapitalRequired && r.knownAdditionalCapitalRequired !== '0' ? `: at least ${native(r.knownAdditionalCapitalRequired, asset)} more is needed` : ''}. Its percentage change is unavailable.</Callout>}
    {r.status === 'partial' && <Callout icon="info">Part of this result is unavailable ({Object.entries(r.availability).filter(([, v]) => typeof v === 'string' && v !== 'available' && v !== 'complete').map(([k]) => k.replace(/([A-Z])/g, ' $1').toLowerCase()).join(', ') || 'see below'}).</Callout>}
    <div className="tiles">
      <Tile label="Starting value" value={native(b.startingValue, asset)} />
      <Tile label="Ending value" value={native(b.endingValue, asset)} foot={b.endingValue == null ? 'Needs every fee and mark' : undefined} />
      <Tile label="Fees" value={b.fees == null ? 'Not set' : native(b.fees, asset)} />
      <Tile label="Change" value={pct(b.normalizedChange)} foot={b.normalizedChange == null ? 'Needs a funded draft with known values' : undefined} />
    </div>
    <dl className="kv">
      <div><dt>Execution versus reference</dt><dd>{native(b.executionEffect, asset)}</dd></div>
      <div><dt>Mark changes assumed</dt><dd>{native(b.remarkEffect, asset)}</dd></div>
      <div><dt>Capital added</dt><dd>{native(b.addedCapital, asset)}</dd></div>
      <div><dt>Settlement payout, reviewed rules</dt><dd>{range(ver.payoutWorst, ver.payoutBest, asset)}{ver.coverage ? ` (${COVERAGE[ver.coverage] ?? ver.coverage.replaceAll('_', ' ')})` : ''}</dd></div>
      <div><dt>Settlement payout, with your outcome assumptions</dt><dd>{range(cond.payoutWorst, cond.payoutBest, asset)}</dd></div>
      <div><dt>Cash plus settlement, reviewed rules</dt><dd>{range(ver.worst, ver.best, asset)}</dd></div>
    </dl>
    {short.length > 0 && <p className="t2">Shortfall: {short.map((f) => native(f.shortfall, asset)).join(', ')}</p>}
    {r.positions.length > 0 && <div className="dt-wrap"><table className="dt">
      <thead><tr><th scope="col">Position</th><th scope="col" className="r">Before</th><th scope="col" className="r">After</th><th scope="col" className="r">Mark</th><th scope="col" className="r">Value</th><th scope="col" className="r">Unrealized</th></tr></thead>
      <tbody>{r.positions.map((p) => <tr key={p.bucket + p.instrument}><td>{name(p.instrument)}</td><td className="r tnum">{p.initialQuantity == null ? '—' : num(p.initialQuantity)}</td><td className="r tnum">{p.quantity == null ? '—' : num(p.quantity)}</td>
        <td className="r">{p.mark == null ? 'No mark' : contract(p.mark, pricePlaces(p.mark), asset)}</td><td className="r">{native(p.value, asset)}</td><td className="r">{native(p.unrealized, asset)}</td></tr>)}</tbody>
    </table></div>}
  </>)
}

const STATUS: Record<string, string> = { calculated: 'Calculated', partial: 'Partly available', underfunded: 'Not enough cash' }
const COMPAT: [string, string][] = [['sameAsset', 'Same asset'], ['sameFinancialBaseline', 'Same financial baseline'], ['sameAccountScope', 'Same accounts'], ['sameValuationAssumptions', 'Same valuation assumptions'], ['sameCapitalBudget', 'Same capital budget'], ['sameFeeMethodology', 'Same fee method'], ['sameSettlementScope', 'Same settlement scope']]
function CompareView({ c }: { c: Comparison }) {
  const differ = COMPAT.filter(([k]) => c.compatibility[k] === false)
  return (<>
    {differ.length > 0 ? <Callout tone="warn" icon="alert">These scenarios differ in: {differ.map(([, l]) => l.toLowerCase()).join(', ')}. Compare their figures with that in mind.</Callout> : <Callout icon="info">These scenarios share their asset, baseline and assumptions.</Callout>}
    <div className="dt-wrap"><table className="dt">
      <thead><tr><th scope="col">Scenario</th><th scope="col">Status</th><th scope="col" className="r">Ending value</th><th scope="col" className="r">Fees</th><th scope="col" className="r">Change</th></tr></thead>
      <tbody>{c.items.map((i) => <tr key={i.id}><td>{i.name}</td><td className="t2">{STATUS[i.result.status] ?? i.result.status}</td><td className="r">{native(i.result.bridge.endingValue, i.result.asset)}</td><td className="r">{i.result.bridge.fees == null ? 'Not set' : native(i.result.bridge.fees, i.result.asset)}</td>
        <td className="r">{pct(i.result.bridge.normalizedChange)}</td></tr>)}</tbody>
    </table></div>
  </>)
}

export function DenominationView({ d }: { d: DenominationResult }) {
  const cur = d.currency
  return (<>
    <div className="tiles">
      <Tile label={`Starting value (${cur})`} value={native(d.startingValue, cur)} />
      <Tile label={`Ending value (${cur})`} value={native(d.endingValue, cur)} />
      <Tile label="Investment gain" value={native(d.investmentGain, cur)} />
      <Tile label="Fees" value={d.fees == null ? 'Not set' : native(d.fees, cur)} />
    </div>
    <div className="dt-wrap"><table className="dt">
      <thead><tr><th scope="col">Asset</th><th scope="col">Status</th><th scope="col" className="r">Ending value (native)</th><th scope="col" className="r">Rate to {cur}</th></tr></thead>
      <tbody>{d.components.map((c) => { const r = d.rates.find((x) => x.asset === c.asset)
        return <tr key={c.asset}><td>{c.asset}</td><td className="t2">{STATUS[c.status] ?? c.status}</td><td className="r">{native(c.bridge.endingValue, c.asset)}</td><td className="r tnum">{r?.rate ?? '—'}</td></tr> })}</tbody>
    </table></div>
    <p className="t3">Each asset is calculated in its own currency and converted at the reference rates shown. {d.jointSettlement ? 'A joint settlement range across assets isn’t available; see each asset’s own scenario.' : ''}</p>
  </>)
}

/* ── Saved scenarios and bundles ── */
type Kind = 'Scenarios' | 'Multi-asset'
type View = { kind: 'one'; id: string; v: Evaluation | null; error: string | null } | { kind: 'bundle'; id: string; v: DenominationResult | null; error: string | null }
  | { kind: 'compare'; v: Comparison | null; error: string | null } | { kind: 'bundles'; v: BundleComparison | null; error: string | null }
type Dialog = { kind: 'rename' | 'duplicate' | 'delete' | 'paper' | 'rebase'; s: SavedScenario; bundle: boolean }

export function SavedScenarios({ root, scratch, tick, name, onChanged, onOpen, activeId, comparedElsewhere = false, title = 'Saved scenarios', id = 'saved', readOnly = false }: { root: ScenarioRoot; title?: string; id?: string; readOnly?: boolean; scratch: boolean; tick: number; name: (id: string) => string; onChanged: () => void
  /** Reopens a saved multi-asset scenario in Build (its own frozen baseline). */ onOpen?: (s: SavedScenario) => void; activeId?: string | null
  /** Multi-asset scenarios are compared in the Lab's own Compare view; this list then only manages them. */ comparedElsewhere?: boolean }) {
  const [tab, setTab] = useState<Kind>('Multi-asset')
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
  const { currency } = useReporting()
  const done = (text: string) => { toast(text); setDialog(null); setReload((r) => r + 1); onChanged() }
  const open = async (s: SavedScenario) => {
    if (bundle && onOpen) { onOpen(s); return }
    if (bundle) {
      setView({ kind: 'bundle', id: s.id, v: null, error: null })
      try { const r = await readBundle(root, s.id, currency); setView((x) => (x?.kind === 'bundle' && x.id === s.id ? { ...x, v: r.result } : x)) }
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
  const pick = !(bundle && comparedElsewhere), cols = pick ? 4 : 3
  return (
    <Card id={id} flush>
      <CardHeader title={title} sub="Each keeps its own frozen baseline; reopening it doesn’t use newer prices."
        right={<span className="row"><Seg label="Saved kind" options={['Scenarios', 'Multi-asset'] as const} value={tab} onChange={switchTab} />
          {pick && <Button size="sm" variant="ghost" disabled={picked.length < 2 || picked.length > max} onClick={() => void compare()}>Compare{picked.length >= 2 ? ` ${picked.length}` : ''}</Button>}</span>} />
      <div className="dt-wrap">
        <table className="dt">
          <thead><tr>{pick && <th scope="col"><span className="sr-only">Compare</span></th>}<th scope="col">Name</th><th scope="col">Updated</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {!cur && <tr><td colSpan={cols}><div className="skeleton tx-skel" /></td></tr>}
            {cur?.error && <tr><td colSpan={cols}><div className="empty" role="status"><p>Saved scenarios couldn’t be loaded. {cur.error}</p><button type="button" className="link" onClick={() => setReload((r) => r + 1)}>Try again</button></div></td></tr>}
            {cur?.v?.length === 0 && <tr><td colSpan={cols}><div className="empty"><p>{bundle ? 'No saved multi-asset scenarios yet.' : 'No saved scenarios yet.'}</p></div></td></tr>}
            {cur?.v?.map((s) => <tr key={s.id} className={cx(view && 'id' in view && view.id === s.id && 'on')}>
              {pick && <td><input type="checkbox" aria-label={`Compare ${s.name}`} checked={picked.includes(s.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, s.id] : p.filter((x) => x !== s.id)))} /></td>}
              <td>{s.name}</td><td className="t2">{s.updatedAt ? instant(s.updatedAt) : '—'}</td>
              <td className="r"><span className="row" style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                <Button size="sm" variant="ghost" disabled={bundle && !!onOpen && activeId === s.id} onClick={() => void open(s)}>{bundle && onOpen ? (activeId === s.id ? 'Open now' : 'Open in Build') : 'Open'}</Button>
                {!readOnly && <Menu label={`More actions for ${s.name}`} width={240} trigger={(t) => <button type="button" className="btn btn-sm btn-ghost" aria-label={`More actions for ${s.name}`} {...t}><Icon name="more" size={15} /></button>}>
                  {(close) => <>
                    <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); setDialog({ kind: 'rename', s, bundle }) }}>Rename</button>
                    <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); setDialog({ kind: 'duplicate', s, bundle }) }}>Duplicate</button>
                    {bundle ? (!scratch && <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); setDialog({ kind: 'rebase', s, bundle }) }}>Rebase…</button>)
                      : scratch ? <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); void refresh(s) }}>Update references</button>
                      : <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); setDialog({ kind: 'rebase', s, bundle }) }}>Rebase…</button>}
                    <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); setDialog({ kind: 'paper', s, bundle }) }}>Create paper portfolio…</button>
                    <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); setDialog({ kind: 'delete', s, bundle }) }}>Delete…</button>
                  </>}
                </Menu>}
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
        {view.kind === 'bundles' && view.v && <BundleCompare comparison={view.v} />}
      </div>}
      {dialog?.kind === 'rename' && <NameDialog title="Rename scenario" action="Rename" initial={dialog.s.name} onClose={() => setDialog(null)}
        run={async (n) => { await (dialog.bundle ? renameBundle : renameScenario)(root, dialog.s.id, dialog.s.revision, n); done(`Renamed to ${n}`) }} />}
      {dialog?.kind === 'duplicate' && <NameDialog title="Duplicate scenario" action="Duplicate" initial={`${dialog.s.name} (copy)`.slice(0, 120)} onClose={() => setDialog(null)}
        run={async (n) => { await (dialog.bundle ? duplicateBundle : duplicateScenario)(root, dialog.s.id, n); done(`Saved ${n}`) }} />}
      {dialog?.kind === 'delete' && <DeleteDialog s={dialog.s} onClose={() => setDialog(null)}
        run={async () => { await (dialog.bundle ? deleteBundle : deleteScenario)(root, dialog.s.id, dialog.s.revision); setView(null); setPicked((p) => p.filter((x) => x !== dialog.s.id)); done(`Deleted ${dialog.s.name}`) }} />}
      {dialog?.kind === 'rebase' && (dialog.bundle ? <BundleRebaseDialog root={root} s={dialog.s} onClose={() => setDialog(null)} onDone={done} />
        : <RebaseDialog root={root} s={dialog.s} onClose={() => setDialog(null)} onDone={done} />)}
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

/** Rebase of a saved multi-asset scenario: the backend recaptures every asset's baseline at the current cutoff with the
 *  same changes, previews the result, and confirm replaces the saved scenario with exactly that preview. */
const CHANGE_LABEL: Record<string, string> = { holdings: 'holding', cash: 'cash balance', instruments: 'reference', rules: 'settlement rule', constraintsChanged: 'relationship set', aliasesChanged: 'identity set' }
function BundleRebaseDialog({ root, s, onClose, onDone }: { root: ScenarioRoot; s: SavedScenario; onClose: () => void; onDone: (t: string) => void }) {
  const [asOf] = useState(() => new Date().toISOString())
  const [pv, setPv] = useState<{ v?: Awaited<ReturnType<typeof previewBundleRebase>>; error?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [again, setAgain] = useState(0)
  useEffect(() => { let on = true; setPv(null); previewBundleRebase(root, s.id, s.revision, asOf).then((v) => on && setPv({ v }), (e) => on && setPv({ error: errorText(e) })); return () => { on = false } }, [root.kind, root.id, s.id, s.revision, asOf, again]) // eslint-disable-line react-hooks/exhaustive-deps
  const v = pv?.v, changes = v?.changes.flatMap((c) => Object.entries(c.counts).map(([k, n]) => `${count(n, CHANGE_LABEL[k] ?? k)} (${c.asset})`)) ?? []
  const confirm = async () => {
    if (!v?.token || busy) return
    setBusy(true)
    try { await confirmBundleRebase(root, s.id, s.revision, v.token); onDone(`Rebased ${s.name}`) } catch (e) { setPv({ error: errorText(e) }) } finally { setBusy(false) }
  }
  return <Modal title="Rebase onto the current portfolio" sub={s.name} width={600} onClose={onClose}
    footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={!v?.token || busy} onClick={() => void confirm()}>{busy ? 'Rebasing…' : 'Replace with rebased'}</Button></>}>
    <p className="t2">The scenario’s changes are applied to this portfolio’s holdings, cash and marks at {instant(asOf)}. The saved scenario is replaced only when you confirm. Duplicate it first to keep the original.</p>
    {!pv && <div className="skeleton" style={{ height: 80 }} />}
    {pv?.error && <Callout tone="warn" icon="alert">Not rebased. {pv.error} <button type="button" className="link" onClick={() => setAgain((n) => n + 1)}>Preview again</button></Callout>}
    {v && <>
      {v.conflict && <Callout tone="warn" icon="alert">The changes no longer apply to the current portfolio ({v.conflict.replaceAll('_', ' ')}). Edit the scenario before rebasing.</Callout>}
      <p className="t3">{changes.length ? `Changed since the scenario’s baseline: ${changes.join(', ')}.` : 'Nothing changed in the portfolio since this scenario’s baseline.'}</p>
      {v.result && <dl className="kv"><div><dt>Value at reference marks after rebase</dt><dd>{native(v.result.endingValue, v.result.currency)}</dd></div><div><dt>Investment change</dt><dd>{native(v.result.investmentGain, v.result.currency)}</dd></div></dl>}
    </>}
  </Modal>
}

/** A saved scenario's (or multi-asset scenario's) result as a new paper portfolio: the backend previews the opening, and
 *  confirm creates exactly that preview. The source scenario and portfolio don't change. */
function ScenarioToPaper({ root, scenario, bundle, onClose }: { root: ScenarioRoot; scenario: SavedScenario; bundle: boolean; onClose: () => void }) {
  const { select } = useActiveWorkspace()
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
    try { const p = await confirmScenarioPaper(root, scenario.id, { ...req, inception: cur.v.inception, previewDigest: cur.v.digest }, bundle); onClose(); select(p.id) }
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
                <tbody>{res.v.scenarios.map((c) => <tr key={c.label}><td>{c.label}{res.prices?.[c.label] ? ` (${native(res.prices[c.label], 'USD', 0)})` : ''}{c.incomplete.length > 0 && <small className="t3" style={{ display: 'block' }}>Incomplete for {count(c.incomplete.length, 'position')}</small>}</td>
                  <td className="r">{native(c.worst, c.currency)}</td><td className="r">{native(c.best, c.currency)}</td><td className="r">{native(c.worstNetOfBasis, c.currency)}</td><td className="r">{native(c.bestNetOfBasis, c.currency)}</td></tr>)}</tbody>
              </table></div>}
          </>}
        </div>
      </div>
    </Card>
  )
}
