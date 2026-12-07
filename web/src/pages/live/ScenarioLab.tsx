/* Scenario Lab for a backend portfolio. The backend freezes a baseline of this portfolio's current holdings, basis,
   marks and cash for one asset, and calculates every scenario result; this page edits a draft of explicit operations
   and shows the backend's result. Nothing here computes a financial effect.
   - Each operation states its price (prefilled from the frozen mark, editable) and its fee (unknown by default: a fee
     is never assumed to be zero).
   - A hand-off from another page (`?add=instrument:<id>`) is shown for confirmation before it changes the draft.
   - Saved scenarios re-evaluate against their own frozen baseline; comparison reports the backend's compatibility.
   - Historical replay runs on the backend's independent simulations (Replay.tsx). */
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { SectionRail, useHashScroll, type RailSection } from '../../components/shell'
import { Button, Callout, Card, CardHeader, Chip, PageHead, Tile, cx } from '../../components/ui'
import { Modal, useToast } from '../../components/overlays'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { operationId } from '../../data/live/records'
import { readHandoff } from '../../lib/handoff'
import { parseDecimal } from '../../lib/decimal'
import { count } from '../../lib/text'
import { BackendError, FAILURE_TEXT, failureKind } from '../../data/liveWorkspace'
import { describeInstruments, type InstrumentInfo } from '../../data/live/instruments'
import { compareScenarios, confirmScenarioPaper, previewScenarioPaper, type PaperConversionPreview, emptyInput, evaluateDraft, evaluateSaved, listScenarios, previewBaseline, saveScenario, type Baseline, type Comparison, type Evaluation, type Fee, type OpKind, type Operation, type SavedScenario } from '../../data/live/scenarios'
import { ReplayCard } from './Replay'
import { LiveNotices, contract, instant, native, num, pricePlaces, useAsset, useLive, venueName } from './common'

const RAIL: RailSection[] = [
  { id: 'draft', label: 'Draft', icon: 'edit' },
  { id: 'result', label: 'Result', icon: 'bars' },
  { id: 'saved', label: 'Saved scenarios', icon: 'list' },
  { id: 'replay', label: 'Historical replay', icon: 'trend' },
]
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Action = 'keep' | OpKind
const ACTION_LABEL: Record<Action, string> = { keep: 'Keep', exit: 'Exit', target_quantity: 'Target quantity', buy: 'Buy contracts', sell: 'Sell contracts', buy_notional: 'Buy amount' }
type FeeChoice = 'unavailable' | 'excluded' | 'fixed' | 'rate'
interface Row { key: string; bucket: string; instrument: string; action: Action; amount: string; price: string; fee: FeeChoice; feeValue: string }

export default function LiveScenarioLab() {
  useHashScroll()
  const live = useLive()
  const { scope, control } = useAsset(live)
  const asset = scope?.asset ?? ''
  const accounts = useMemo(() => [...new Set(live.valuation.cash.filter((c) => c.asset === asset).map((c) => c.account))], [live, asset])
  const [params, setParams] = useSearchParams()
  const offered = (readHandoff(params)?.ids ?? []).map((k) => k.replace(/^instrument:/, '')).filter((id) => UUID.test(id))
  const [added, setAdded] = useState<string[]>([])
  const catalog = useMemo(() => added.filter((id) => !live.valuation.holdings.some((h) => h.instrument === id)), [added, live])
  const [tick, setTick] = useState(0)
  const key = JSON.stringify([live.portfolioId, live.valuation.revision, asset, catalog, tick])
  const [b, setB] = useState<{ key: string; v: Baseline | null; error: string | null } | null>(null)
  useEffect(() => {
    if (!asset || !accounts.length) return
    let on = true
    previewBaseline(live.portfolioId, { mode: 'actual', asset, asOf: live.valuation.asOf, accounts, catalog, publicOutcomes: [], local: [] })
      .then((v) => on && setB({ key, v, error: null }), (e) => on && setB({ key, v: null, error: errorText(e) }))
    return () => { on = false }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const base = b && b.key === key ? b : null
  const baseline = base?.v ?? null
  const ids = useMemo(() => (baseline ? [...new Set([...baseline.holdings.map((h) => h.instrument), ...baseline.instruments.map((i) => i.id), ...offered])] : offered), [baseline, offered.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  const [titles, setTitles] = useState<Map<string, InstrumentInfo>>(new Map())
  useEffect(() => { let on = true; describeInstruments(ids).then((m) => on && setTitles(m), () => undefined); return () => { on = false } }, [ids.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  const name = (id: string) => titles.get(id)?.title ?? 'Unnamed instrument'
  const side = (id: string) => titles.get(id)?.outcome ?? baseline?.instruments.find((i) => i.id === id)?.outcome ?? null

  // Draft rows: one per held position, plus each confirmed added instrument (in the only bucket, or one chosen).
  const [edits, setEdits] = useState<Record<string, Partial<Row>>>({})
  const rows: Row[] = useMemo(() => {
    if (!baseline) return []
    const mark = (id: string) => baseline.holdings.find((h) => h.instrument === id)?.mark ?? baseline.instruments.find((i) => i.id === id)?.mark ?? ''
    const held = baseline.holdings.filter((h) => h.quantity !== '0').map((h) => ({ key: h.bucket + '|' + h.instrument, bucket: h.bucket, instrument: h.instrument }))
    const fresh = catalog.filter((id) => !held.some((h) => h.instrument === id)).map((id) => ({ key: '+|' + id, bucket: baseline.buckets[0]?.id ?? '', instrument: id }))
    return [...held, ...fresh].map((r) => ({ action: 'keep' as Action, amount: '', price: mark(r.instrument) ?? '', fee: 'unavailable' as FeeChoice, feeValue: '', ...r, ...edits[r.key] }))
  }, [baseline, catalog, edits])
  const edit = (k: string, patch: Partial<Row>) => setEdits((e) => ({ ...e, [k]: { ...e[k], ...patch } }))
  const problems = rows.filter((r) => r.action !== 'keep').flatMap((r) => {
    const out: string[] = []
    if (!parseDecimal(r.price).ok) out.push(`${name(r.instrument)}: enter the price`)
    if (r.action !== 'exit' && !parseDecimal(r.amount).ok) out.push(`${name(r.instrument)}: enter the ${r.action === 'buy_notional' ? 'amount' : 'quantity'}`)
    if ((r.fee === 'fixed' || r.fee === 'rate') && !parseDecimal(r.feeValue).ok) out.push(`${name(r.instrument)}: enter the fee`)
    if (r.fee === 'rate' && parseDecimal(r.feeValue).ok && Number(r.feeValue) > 1) out.push(`${name(r.instrument)}: a fee rate is a fraction (0.02 for 2%)`)
    if (!r.bucket) out.push(`${name(r.instrument)}: choose the account`)
    return out
  })
  const input = useMemo(() => ({ ...emptyInput(), operations: rows.filter((r) => r.action !== 'keep').map((r): Operation => ({
    bucket: r.bucket, instrument: r.instrument, kind: r.action as OpKind, price: parseDecimal(r.price).ok ? (parseDecimal(r.price) as { text: string }).text : r.price,
    ...(r.action === 'exit' ? {} : { amount: parseDecimal(r.amount).ok ? (parseDecimal(r.amount) as { text: string }).text : r.amount }),
    fee: r.fee === 'fixed' || r.fee === 'rate' ? { mode: r.fee, value: (parseDecimal(r.feeValue) as { text: string }).text } as Fee : { mode: r.fee } as Fee,
  })) }), [rows])
  const draftKey = JSON.stringify([baseline?.token, input])
  const [res, setRes] = useState<{ key: string; v: Evaluation | null; error: string | null; expired?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const calculate = async () => {
    if (!baseline || problems.length || busy) return
    setBusy(true)
    try { setRes({ key: draftKey, v: await evaluateDraft(live.portfolioId, baseline.token, input), error: null }) }
    catch (e) { setRes({ key: draftKey, v: null, error: errorText(e), expired: e instanceof BackendError && /baseline_preview_(expired|unavailable)/.test(e.code) }) }
    finally { setBusy(false) }
  }
  const result = res && res.key === draftKey ? res : null

  const [saved, setSaved] = useState<{ v: SavedScenario[] | null; error: string | null; tick: number }>({ v: null, error: null, tick: 0 })
  const [savedTick, setSavedTick] = useState(0)
  useEffect(() => { let on = true; listScenarios(live.portfolioId).then((v) => on && setSaved({ v, error: null, tick: savedTick }), (e) => on && setSaved({ v: null, error: errorText(e), tick: savedTick })); return () => { on = false } }, [live.portfolioId, savedTick])
  const [title, setTitle] = useState('')
  const [saving, setSaving] = useState<string | null>(null)
  const toast = useToast()
  const save = async () => {
    if (!baseline || !result?.v || !title.trim() || saving === 'saving') return
    setSaving('saving')
    try { const s = await saveScenario(live.portfolioId, title.trim(), baseline, input); toast(`Saved scenario ${s.name}`); setTitle(''); setSaving(null); setSavedTick((t) => t + 1) }
    catch (e) { setSaving(errorText(e)) }
  }
  const [picked, setPicked] = useState<string[]>([])
  const [view, setView] = useState<{ kind: 'one'; id: string; v: Evaluation | null; error: string | null } | { kind: 'compare'; v: Comparison | null; error: string | null } | null>(null)
  const [toPaper, setToPaper] = useState<SavedScenario | null>(null)
  const open = async (s: SavedScenario) => {
    setView({ kind: 'one', id: s.id, v: null, error: null })
    try { const v = await evaluateSaved(live.portfolioId, s.id); setView((x) => (x?.kind === 'one' && x.id === s.id ? { ...x, v } : x)) }
    catch (e) { setView((x) => (x?.kind === 'one' && x.id === s.id ? { ...x, error: errorText(e) } : x)) }
  }
  const compare = async () => {
    setView({ kind: 'compare', v: null, error: null })
    try { const v = await compareScenarios(live.portfolioId, picked); setView((x) => (x?.kind === 'compare' ? { ...x, v } : x)) }
    catch (e) { setView((x) => (x?.kind === 'compare' ? { ...x, error: errorText(e) } : x)) }
  }
  const dismiss = () => { const p = new URLSearchParams(params); for (const k of ['add', 'from', 'req', 'addEvent']) p.delete(k); setParams(p, { replace: true }) }
  const pending = offered.filter((id) => !added.includes(id))

  return (
    <div className="shell">
      <SectionRail title="Scenario Lab" sections={RAIL} />
      <main>
        <PageHead title="Scenario Lab" caption={`${asset} · baseline frozen ${baseline ? instant(baseline.asOf) : '…'}`} actions={control} />
        <LiveNotices live={live} scope={scope} />
        {pending.length > 0 && <Callout icon="info">Add {pending.length === 1 ? name(pending[0]) + (side(pending[0]) ? ` (${side(pending[0])})` : '') : count(pending.length, 'instrument')} to this draft?{' '}
          <Button size="sm" onClick={() => { setAdded((a) => [...new Set([...a, ...pending])]); dismiss() }}>Add to draft</Button> <Button size="sm" variant="ghost" onClick={dismiss}>Dismiss</Button></Callout>}
        {!accounts.length && <Callout icon="info">This portfolio has no {asset || 'asset'} accounts with a valuation, so there is no baseline to start from.</Callout>}

        <Card id="draft" flush>
          <CardHeader title="Draft" sub="Each change states its price and fee. Fees left unknown keep the affected results unavailable." right={<Button size="sm" variant="ghost" onClick={() => { setEdits({}); setTick((t) => t + 1) }}>Recapture baseline</Button>} />
          {!base && accounts.length > 0 && <div className="card-b"><div className="skeleton" style={{ height: 120 }} /></div>}
          {base?.error && <div className="card-b"><Callout tone="warn" icon="alert">The baseline couldn’t be captured. {base.error} <button type="button" className="link" onClick={() => setTick((t) => t + 1)}>Try again</button></Callout></div>}
          {baseline && <>
            <div className="card-b row" style={{ flexWrap: 'wrap', gap: 'var(--space-4)' }}>
              {baseline.buckets.map((bk) => <span key={bk.id} className="t2">Cash on {venueName(bk.venue)}: <b>{native(bk.cash, asset)}</b>{bk.pending && bk.pending !== '0' ? `, pending ${native(bk.pending, asset)}` : ''}{bk.inventoryComplete === false ? ' · holdings incomplete' : ''}</span>)}
            </div>
            {rows.length === 0 ? <div className="card-b"><div className="empty"><p>No open positions in {asset}. Add a market from Market discovery or a holding’s menu to build a scenario.</p></div></div> : (
              <div className="dt-wrap"><table className="dt">
                <thead><tr><th scope="col">Market and outcome</th><th scope="col" className="r">Held</th><th scope="col">Change</th><th scope="col">Quantity or amount</th><th scope="col">Price</th><th scope="col">Fee</th></tr></thead>
                <tbody>{rows.map((r) => {
                  const h = baseline.holdings.find((x) => x.bucket === r.bucket && x.instrument === r.instrument)
                  const actions: Action[] = h ? ['keep', 'exit', 'target_quantity', 'buy', 'sell', 'buy_notional'] : ['keep', 'buy', 'buy_notional']
                  return (
                    <tr key={r.key}>
                      <td className="mkt"><b>{name(r.instrument)}</b>{side(r.instrument) && <> <Chip tone={side(r.instrument) === 'YES' ? 'yes' : 'no'}>{side(r.instrument)}</Chip></>}{!h && <small className="t3" style={{ display: 'block' }}>Added to this draft</small>}</td>
                      <td className="r tnum">{h ? (h.quantityKnown ? num(h.quantity) : 'Unknown') : '—'}</td>
                      <td><select className="select" aria-label={`Change for ${name(r.instrument)}`} value={r.action} onChange={(e) => edit(r.key, { action: e.target.value as Action })}>{actions.map((a) => <option key={a} value={a}>{ACTION_LABEL[a]}</option>)}</select></td>
                      <td>{r.action === 'keep' || r.action === 'exit' ? <span className="t3">—</span> : <input className="num-input" inputMode="decimal" aria-label={`${r.action === 'buy_notional' ? 'Amount' : 'Quantity'} for ${name(r.instrument)}`} value={r.amount} onChange={(e) => edit(r.key, { amount: e.target.value })} />}</td>
                      <td>{r.action === 'keep' ? <span className="t3">{h?.mark ? contract(h.mark, pricePlaces(h.mark), asset) : 'No mark'}</span> : <input className="num-input" inputMode="decimal" aria-label={`Price for ${name(r.instrument)}`} value={r.price} onChange={(e) => edit(r.key, { price: e.target.value })} />}</td>
                      <td>{r.action === 'keep' ? <span className="t3">—</span> : <span className="row">
                        <select className="select" aria-label={`Fee for ${name(r.instrument)}`} value={r.fee} onChange={(e) => edit(r.key, { fee: e.target.value as FeeChoice })}><option value="unavailable">Unknown</option><option value="excluded">No fee</option><option value="fixed">Fixed amount</option><option value="rate">Rate of notional</option></select>
                        {(r.fee === 'fixed' || r.fee === 'rate') && <input className="num-input" inputMode="decimal" aria-label={`Fee ${r.fee === 'rate' ? 'rate' : 'amount'} for ${name(r.instrument)}`} placeholder={r.fee === 'rate' ? '0.02' : '0.00'} value={r.feeValue} onChange={(e) => edit(r.key, { feeValue: e.target.value })} />}</span>}</td>
                    </tr>
                  )
                })}</tbody>
              </table></div>)}
            <div className="foot"><span className="t3" role="status">{problems.length ? problems[0] + (problems.length > 1 ? ` (and ${problems.length - 1} more)` : '') : input.operations.length ? `${count(input.operations.length, 'change')} in this draft` : 'No changes yet: the result is the frozen baseline.'}</span>
              <Button disabled={!!problems.length || busy} onClick={() => void calculate()}>{busy ? 'Calculating…' : 'Calculate'}</Button></div>
          </>}
        </Card>

        <Card id="result">
          <CardHeader title="Result" sub={result?.v ? `Calculated by the backend from the frozen baseline (${result.v.baselineAsOf ? instant(result.v.baselineAsOf) : 'unknown time'})` : 'Calculate the draft to see its effect.'} />
          <div className="card-b" aria-live="polite">
            {!result && <p className="t3">{res && !result ? 'The draft changed since the last calculation.' : 'No result yet.'}</p>}
            {result?.error && <Callout tone="warn" icon="alert">Not calculated. {result.error}{result.expired && <> <button type="button" className="link" onClick={() => setTick((t) => t + 1)}>Recapture baseline</button></>}</Callout>}
            {result?.v && <ResultView r={result.v} asset={asset} name={name} />}
            {result?.v && <form className="row" style={{ marginTop: 'var(--space-4)' }} onSubmit={(e) => { e.preventDefault(); void save() }}>
              <input className="text-input" aria-label="Scenario name" placeholder="Scenario name" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
              <Button type="submit" disabled={!title.trim() || saving === 'saving'}>{saving === 'saving' ? 'Saving…' : 'Save scenario'}</Button>
              {saving && saving !== 'saving' && <small className="t3 warn-t" role="status">Not saved. {saving}</small>}
            </form>}
          </div>
        </Card>

        {toPaper && <ScenarioToPaper portfolioId={live.portfolioId} scenario={toPaper} onClose={() => setToPaper(null)} />}
        <Card id="saved" flush>
          <CardHeader title="Saved scenarios" sub="Each keeps its own frozen baseline; reopening it doesn’t use newer prices." right={<Button size="sm" variant="ghost" disabled={picked.length < 2 || picked.length > 8} onClick={() => void compare()}>Compare {picked.length >= 2 ? picked.length : ''}</Button>} />
          <div className="dt-wrap">
            <table className="dt">
              <thead><tr><th scope="col"><span className="sr-only">Compare</span></th><th scope="col">Name</th><th scope="col">Updated</th><th scope="col"><span className="sr-only">Open</span></th></tr></thead>
              <tbody>
                {!saved.v && !saved.error && <tr><td colSpan={4}><div className="skeleton tx-skel" /></td></tr>}
                {saved.error && <tr><td colSpan={4}><div className="empty" role="status"><p>Saved scenarios couldn’t be loaded. {saved.error}</p><button type="button" className="link" onClick={() => setSavedTick((t) => t + 1)}>Try again</button></div></td></tr>}
                {saved.v?.length === 0 && <tr><td colSpan={4}><div className="empty"><p>No saved scenarios yet.</p></div></td></tr>}
                {saved.v?.map((s) => <tr key={s.id} className={cx(view?.kind === 'one' && view.id === s.id && 'on')}>
                  <td><input type="checkbox" aria-label={`Compare ${s.name}`} checked={picked.includes(s.id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, s.id] : p.filter((x) => x !== s.id)))} /></td>
                  <td>{s.name}</td><td className="t2">{s.updatedAt ? instant(s.updatedAt) : '—'}</td>
                  <td className="r"><span className="row" style={{ justifyContent: 'flex-end' }}><Button size="sm" variant="ghost" onClick={() => void open(s)}>Open</Button>
                    <Button size="sm" variant="ghost" onClick={() => setToPaper(s)}>Create paper portfolio…</Button></span></td></tr>)}
              </tbody>
            </table>
          </div>
          {view && <div className="card-b" aria-live="polite">
            {!view.v && !view.error && <div className="skeleton" style={{ height: 100 }} />}
            {view.error && <Callout tone="warn" icon="alert">{view.kind === 'compare' ? 'Not compared.' : 'Not opened.'} {view.error}</Callout>}
            {view.kind === 'one' && view.v && <ResultView r={view.v} asset={asset} name={name} />}
            {view.kind === 'compare' && view.v && <CompareView c={view.v} asset={asset} />}
          </div>}
        </Card>

        <ReplayCard holdings={live.valuation.holdings} asset={asset} asOf={live.valuation.asOf} names={name} markets={scope?.exposure.ok ? new Map(scope.exposure.value.instruments.flatMap((i) => (i.market ? [[i.instrument, i.market] as const] : []))) : undefined} />
      </main>
    </div>
  )
}

function ResultView({ r, asset, name }: { r: Evaluation; asset: string; name: (id: string) => string }) {
  const b = r.bridge, short = r.funding.filter((f) => f.shortfall && f.shortfall !== '0')
  return (<>
    {r.status === 'underfunded' && <Callout tone="warn" icon="alert">Not enough cash for this draft{r.knownAdditionalCapitalRequired && r.knownAdditionalCapitalRequired !== '0' ? `: at least ${native(r.knownAdditionalCapitalRequired, asset)} more is needed` : ''}. Its percentage change is unavailable.</Callout>}
    {r.status === 'partial' && <Callout icon="info">Part of this result is unavailable ({Object.entries(r.availability).filter(([, v]) => typeof v === 'string' && v !== 'available' && v !== 'complete').map(([k]) => k).join(', ') || 'see below'}).</Callout>}
    <div className="tiles">
      <Tile label="Starting value" value={native(b.startingValue, asset)} />
      <Tile label="Ending value" value={native(b.endingValue, asset)} />
      <Tile label="Fees" value={b.fees == null ? 'Unknown' : native(b.fees, asset)} />
      <Tile label="Change" value={pct(b.normalizedChange)} foot={b.normalizedChange == null ? 'Needs a funded draft with known values' : undefined} />
    </div>
    <dl className="kv">
      <div><dt>Execution versus reference</dt><dd>{native(b.executionEffect, asset)}</dd></div>
      <div><dt>Mark changes assumed</dt><dd>{native(b.remarkEffect, asset)}</dd></div>
      <div><dt>Capital added</dt><dd>{native(b.addedCapital, asset)}</dd></div>
      <div><dt>Verified settlement range</dt><dd>{r.settlement.verified.worst != null ? `${native(r.settlement.verified.worst, asset)} to ${native(r.settlement.verified.best, asset)}` : 'Unavailable'}{r.settlement.verified.coverage ? ` (${r.settlement.verified.coverage.replaceAll('_', ' ')})` : ''}</dd></div>
    </dl>
    {short.length > 0 && <p className="t2">Shortfall: {short.map((f) => native(f.shortfall, asset)).join(', ')}</p>}
    {r.positions.length > 0 && <div className="dt-wrap"><table className="dt">
      <thead><tr><th scope="col">Position</th><th scope="col" className="r">Before</th><th scope="col" className="r">After</th><th scope="col" className="r">Mark</th><th scope="col" className="r">Value</th><th scope="col" className="r">Unrealized</th></tr></thead>
      <tbody>{r.positions.map((p) => <tr key={p.bucket + p.instrument}><td>{name(p.instrument)}</td><td className="r tnum">{p.initialQuantity == null ? '—' : num(p.initialQuantity)}</td><td className="r tnum">{p.quantity == null ? 'Unknown' : num(p.quantity)}</td>
        <td className="r">{p.mark == null ? 'No mark' : contract(p.mark, pricePlaces(p.mark), asset)}</td><td className="r">{native(p.value, asset)}</td><td className="r">{native(p.unrealized, asset)}</td></tr>)}</tbody>
    </table></div>}
  </>)
}

const STATUS: Record<string, string> = { calculated: 'Calculated', partial: 'Partly available', underfunded: 'Not enough cash' }
const COMPAT: [string, string][] = [['sameAsset', 'Same asset'], ['sameFinancialBaseline', 'Same financial baseline'], ['sameAccountScope', 'Same accounts'], ['sameValuationAssumptions', 'Same valuation assumptions'], ['sameCapitalBudget', 'Same capital budget'], ['sameFeeMethodology', 'Same fee method'], ['sameSettlementScope', 'Same settlement scope']]
function CompareView({ c, asset }: { c: Comparison; asset: string }) {
  const differ = COMPAT.filter(([k]) => c.compatibility[k] === false)
  return (<>
    {differ.length > 0 ? <Callout tone="warn" icon="alert">These scenarios differ in: {differ.map(([, l]) => l.toLowerCase()).join(', ')}. Compare their figures with that in mind.</Callout> : <Callout icon="info">These scenarios share their asset, baseline and assumptions.</Callout>}
    <div className="dt-wrap"><table className="dt">
      <thead><tr><th scope="col">Scenario</th><th scope="col">Status</th><th scope="col" className="r">Ending value</th><th scope="col" className="r">Fees</th><th scope="col" className="r">Change</th></tr></thead>
      <tbody>{c.items.map((i) => <tr key={i.id}><td>{i.name}</td><td className="t2">{STATUS[i.result.status] ?? i.result.status}</td><td className="r">{native(i.result.bridge.endingValue, asset)}</td><td className="r">{i.result.bridge.fees == null ? 'Unknown' : native(i.result.bridge.fees, asset)}</td>
        <td className="r">{pct(i.result.bridge.normalizedChange)}</td></tr>)}</tbody>
    </table></div>
  </>)
}

/** A backend ratio (decimal string) as a signed percentage; unavailable stays unavailable. */
const pct = (d: string | null) => { const n = num(d); return n == null ? 'Unavailable' : `${n > 0 ? '+' : ''}${(n * 100).toFixed(2)}%` }
function errorText(e: unknown) {
  if (e instanceof BackendError && /baseline_preview_(expired|unavailable)/.test(e.code)) return 'The frozen baseline expired. Recapture it to continue.'
  if (e instanceof BackendError && e.status === 422) return `The backend refused this draft (${e.code.replaceAll('_', ' ')}).`
  return FAILURE_TEXT[failureKind(e)]
}

/** A saved scenario's result as a new paper portfolio: the backend previews the opening (funding and positions at an
 *  inception, from the scenario's eligible frozen references or, if chosen, fresh venue quotes), and confirm creates
 *  exactly that preview. The source scenario and this portfolio don't change. */
function ScenarioToPaper({ portfolioId, scenario, onClose }: { portfolioId: string; scenario: SavedScenario; onClose: () => void }) {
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
    try { setPv({ key, v: await previewScenarioPaper(portfolioId, scenario.id, req) }) } catch (e) { setPv({ key, error: paperError(e) }) }
  }
  const confirm = async () => {
    if (!cur?.v || busy) return
    setBusy(true)
    try { const p = await confirmScenarioPaper(portfolioId, scenario.id, { ...req, inception: cur.v.inception, previewDigest: cur.v.digest }); await refresh(); select(p.id); onClose() }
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
    : code === 'paper_conversion_refresh_scope_unsupported' ? 'Fresh quotes work for up to 12 positions on Polymarket, Kalshi, Jupiter or Hyperliquid catalog markets.'
    : e instanceof BackendError && e.status === 409 ? 'The scenario changed since this preview. Preview again.'
    : FAILURE_TEXT[failureKind(e)]
}
