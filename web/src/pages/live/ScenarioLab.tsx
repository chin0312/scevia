/* Scenario Lab bound to the backend. The backend freezes a baseline and calculates every scenario result; this page
   edits a draft of explicit operations and shows the backend's result. Nothing here computes a financial effect.
   - Start from this portfolio (its holdings, basis, marks and cash for one asset; the portfolio's own scenarios) or
     Build from scratch (virtual capital per venue in one asset, in the owner's independent simulation collection; no
     real position needed).
   - Markets from the catalog extend the frozen baseline at its own cutoff. Each operation states its price (prefilled
     from the frozen mark) and its fee (unknown by default: a fee is never assumed to be zero).
   - Added capital and scenario-only accounts are scenario inputs: the portfolio's accounts never change.
   - Outcome assumptions apply to the conditional settlement view only; reviewed rules stay the verified view.
   - Several assets: each asset's draft joins a multi-asset view, converted by the backend at reference rates.
   - A hand-off from another page (`?add=instrument:<id>`) is shown for confirmation before it changes the draft. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { SectionRail, useHashScroll, type RailSection } from '../../components/shell'
import { Button, Callout, Card, CardHeader, Chip, PageHead, PlatformBadge, Seg, Tabs } from '../../components/ui'
import { Drawer, Modal, useToast } from '../../components/overlays'
import { MarketSearch, type Pick } from '../../components/MarketPicker'
import { readHandoff } from '../../lib/handoff'
import { parseDecimal } from '../../lib/decimal'
import { count } from '../../lib/text'
import { BackendError } from '../../data/liveWorkspace'
import { describeInstruments, type InstrumentInfo } from '../../data/live/instruments'
import { readLiveMarket } from '../../data/live/marketDetail'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { readStored, writeStored } from '../../lib/storage'
import { researchExample } from '../../data/live/onboardingExample'
import { ensureCollection } from '../../data/live/simulations'
import {
  emptyInput, evaluateDenominations, evaluateDraft, extendBaseline, previewBaseline, saveBundle, saveScenario,
  type Baseline, type DenominationResult, type Evaluation, type Fee, type HypotheticalBucket, type OpKind, type Operation, type ScenarioInput, type ScenarioRoot, type Source,
} from '../../data/live/scenarios'
import { LabHome } from './LabHome'
import { DenominationView, ResultView, SavedScenarios, ScenarioCashSummary, ScenarioToPaper, StressCard, errorText } from './scenarioParts'
import { LiveNotices, contract, marketTitle, instant, native, num, pricePlaces, reporting, useReportingValuation, useScope, useSectionAsset, venueName } from './common'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Start = 'This portfolio' | 'Build from scratch'
const VIEWS = ['Build', 'Analyze', 'Compare'] as const
type Stage = 'home' | (typeof VIEWS)[number]
type Action = 'keep' | OpKind
const ACTION_LABEL: Record<Action, string> = { keep: 'Keep', exit: 'Exit', target_quantity: 'Target quantity', buy: 'Buy contracts', sell: 'Sell contracts', buy_notional: 'Buy amount', target_weight: 'Target weight' }
type FeeChoice = 'unavailable' | 'excluded' | 'fixed' | 'rate'
interface Row { key: string; bucket: string; instrument: string; action: Action; amount: string; price: string; fee: FeeChoice; feeValue: string }
/** Native settlement assets and the venues that settle in each (virtual buckets must match the market's venue). */
const SCRATCH_ASSETS: Record<string, string[]> = { USDC: ['polymarket', 'hyperliquid'], USD: ['kalshi'], JUPUSD: ['jupiter'] }
interface VirtualBucket { id: string; venue: string; cash: string }
interface Draft {
  asset: string; buckets: VirtualBucket[]; added: string[]; edits: Record<string, Partial<Row>>
  picked: [string, { title: string; outcome: string }][]; funding: Record<string, string>; outcomes: Record<string, '' | 'yes' | 'no'>
}
const DRAFT_KEY = 'scevia-independent-scenario-draft-v1'
function readDraft(key: string) {
  return readStored<Draft | null>(key, null, (value) => {
    const d = value as Partial<Draft> | null
    return d?.asset && SCRATCH_ASSETS[d.asset] && Array.isArray(d.buckets) && d.buckets.every((b) => b && typeof b.id === 'string' && typeof b.cash === 'string' && typeof b.venue === 'string')
      && Array.isArray(d.added) && d.added.every((id) => typeof id === 'string' && UUID.test(id)) && Array.isArray(d.picked)
      && d.picked.every((p) => Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' && typeof p[1]?.title === 'string')
      && d.edits && d.funding && d.outcomes ? d as Draft : null
  })
}
const dec = (v: string) => { const p = parseDecimal(v); return p.ok ? (p as { text: string }).text : null }

export default function LiveScenarioLab() {
  useHashScroll()
  const { snapshot, access } = useActiveWorkspace()
  const live = access === 'authenticated' ? snapshot.live : undefined
  const authorized = access === 'authenticated'
  const portfolioId = live?.portfolioId
  const scopes = live?.scopes ?? []
  // A scenario baseline is frozen in one settlement asset; drafts of several assets join in "Several assets". The draft
  // starts in the page scope's asset (the busiest one for the whole portfolio) and the reader can draft another.
  const page = useScope(live)
  const initial = useSectionAsset(live, page.all, page.scope).scope
  const [draftAsset, setDraftAsset] = useState<string | null>(null)
  const scope = scopes.find((s) => s.asset === draftAsset) ?? initial
  const control = scopes.length > 1 ? <Seg label="Draft asset" options={scopes.map((s) => s.asset)} value={scope?.asset ?? ''} onChange={setDraftAsset} /> : null
  const [restored] = useState(() => readDraft(DRAFT_KEY))
  const [portfolioDraft] = useState(() => portfolioId ? readDraft(DRAFT_KEY + '-' + portfolioId) : null)
  const first = live ? portfolioDraft : restored
  const [draftInitialized, setDraftInitialized] = useState(() => !!first)
  const [start, setStart] = useState<Start>(() => live ? 'This portfolio' : 'Build from scratch')
  const scratch = start === 'Build from scratch'
  const [collection, setCollection] = useState<{ id: string | null; error: string | null } | null>(null)
  const [collectionRetry, retryCollection] = useState(0)
  useEffect(() => {
    if (!scratch || !authorized || collection?.id) return
    let on = true
    ensureCollection().then((id) => on && setCollection({ id, error: null }), (e) => on && setCollection({ id: null, error: errorText(e) }))
    return () => { on = false }
  }, [scratch, authorized, collection?.id, collectionRetry])
  // Stable identity: children key effects on the root, so a background re-render must not look like a new root.
  const root = useMemo((): ScenarioRoot | null => (scratch ? (collection?.id ? { kind: 'collection', id: collection.id } : null) : portfolioId ? { kind: 'portfolio', id: portfolioId } : null), [scratch, collection?.id, portfolioId])

  // Scratch setup: one asset, virtual starting cash per venue.
  const [sAsset, setSAsset] = useState(first?.asset ?? (live ? 'USDC' : 'USD'))
  const [vb, setVb] = useState<VirtualBucket[]>(first?.buckets ?? [{ id: 'v1', venue: live ? 'polymarket' : 'kalshi', cash: '1000' }])
  const vbOk = vb.length > 0 && vb.every((b) => dec(b.cash) != null && Number(b.cash) >= 0 && SCRATCH_ASSETS[sAsset].includes(b.venue))
  const asset = scratch ? sAsset : scope?.asset ?? ''
  const accounts = useMemo(() => [...new Set((live?.valuation.cash ?? []).filter((c) => c.asset === asset).map((c) => c.account))], [live, asset])
  const [hyp, setHyp] = useState<HypotheticalBucket[]>([])
  useEffect(() => { setHyp((h) => h.filter((x) => x.asset === asset)) }, [asset])

  const [params, setParams] = useSearchParams()
  const offered = (readHandoff(params)?.ids ?? []).map((k) => k.replace(/^instrument:/, '')).filter((id) => UUID.test(id))
  const [added, setAdded] = useState<string[]>(first?.added ?? [])
  const [tick, setTick] = useState(0)
  // The baseline is captured for a setup (start, asset, accounts or virtual buckets); markets added later extend it at
  // the same cutoff. Recapture takes a new cutoff and keeps the added markets.
  const setup = JSON.stringify([start, root?.id, asset, scratch ? null : live?.valuation.revision, scratch ? vb : accounts, tick])
  const [b, setB] = useState<{ key: string; v: Baseline | null; error: string | null } | null>(null)
  const capture = () => {
    if (!root || !asset || (scratch && !vbOk)) return
    const asOf = scratch || !live ? new Date().toISOString() : live.valuation.asOf
    const held = new Set(live?.valuation.holdings.map((h) => h.instrument))
    const catalog = scratch ? added : added.filter((id) => !held.has(id))
    const source: Source = scratch
      ? { mode: 'scratch', asset, asOf, buckets: vb.map((x) => ({ id: x.id, venue: x.venue, account: `virtual-${x.id}`, cash: dec(x.cash)! })), catalog }
      : { mode: 'actual', asset, asOf, accounts, catalog, publicOutcomes: [], local: [] }
    const key = setup
    captured.current = key
    setB({ key, v: null, error: null })
    previewBaseline(root, source).then((v) => setB((x) => (x?.key === key ? { key, v, error: null } : x)), (e) => setB((x) => (x?.key === key ? { key, v: null, error: errorText(e) } : x)))
  }
  // Portfolio mode captures automatically; scratch waits for the virtual setup to be confirmed. The ref keeps one
  // capture per setup even when the effect runs twice (a baseline is a write, so it isn't shared like a read).
  const captured = useRef('')
  useEffect(() => { if (!scratch && root && asset && accounts.length && captured.current !== setup) { captured.current = setup; capture() } }, [setup]) // eslint-disable-line react-hooks/exhaustive-deps
  const base = b && b.key === setup ? b : null
  const baseline = base?.v ?? null

  const [titles, setTitles] = useState<Map<string, InstrumentInfo>>(new Map())
  const [picked, setPicked] = useState<Map<string, { title: string; outcome: string }>>(() => new Map(first?.picked))
  // Titles: the baseline names each instrument's market, read once from market detail (cached); only instruments
  // outside the baseline (a hand-off awaiting confirmation) are described through the reference lookup.
  const marketIds = useMemo(() => [...new Set((baseline?.instruments ?? []).flatMap((i) => (i.market ? [i.market] : [])))], [baseline])
  const [marketTitles, setMarketTitles] = useState<Map<string, string>>(new Map())
  const [eventTitles, setEventTitles] = useState<Map<string, string>>(new Map())
  useEffect(() => {
    let on = true
    Promise.all(marketIds.map((m) => readLiveMarket(m).catch(() => null))).then((details) => {
      if (!on) return
      setMarketTitles(new Map(details.flatMap((d) => d?.title ? [[d.id, d.title]] : [])))
      setEventTitles(new Map(details.flatMap((d) => d?.event.name ? [[d.event.id, d.event.name]] : [])))
    })
    return () => { on = false }
  }, [marketIds.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  const ids = useMemo(() => offered.filter((id) => !baseline?.instruments.some((i) => i.id === id)), [baseline, offered.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!authorized || !ids.length) return; let on = true; describeInstruments(ids).then((m) => on && setTitles(m), () => undefined); return () => { on = false } }, [authorized, ids.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  const marketOf = (id: string) => baseline?.instruments.find((i) => i.id === id)?.market ?? null
  const name = (id: string) => marketTitle(marketTitles.get(marketOf(id) ?? '') ?? titles.get(id)?.title ?? picked.get(id)?.title) ?? 'Unnamed instrument'
  const side = (id: string) => titles.get(id)?.outcome ?? baseline?.instruments.find((i) => i.id === id)?.outcome?.toUpperCase() ?? null
  const venueOf = (id: string) => baseline?.instruments.find((i) => i.id === id)?.venue ?? titles.get(id)?.venue ?? null

  // Adding markets: extends the current draft baseline at its cutoff (a new token, the same holdings and cash).
  const [adding, setAdding] = useState<{ busy: boolean; error: string | null } | null>(null)
  const addMarkets = async (list: string[]) => {
    const fresh = list.filter((id) => !added.includes(id))
    if (!fresh.length) return true
    if (!baseline || !root) { setAdded((a) => [...a, ...fresh]); setDraftInitialized(true); return true }
    setAdding({ busy: true, error: null })
    try { const v = await extendBaseline(root, baseline, fresh); setAdded((a) => [...a, ...fresh]); setDraftInitialized(true); setB({ key: setup, v, error: null }); setAdding(null); return true }
    catch (e) { setAdding({ busy: false, error: errorText(e) }); return false }
  }

  // Scenario-only accounts (portfolio mode): new venue buckets with their own starting capital, per asset.
  const buckets = useMemo(() => [
    ...(baseline?.buckets ?? []).map((x) => ({ id: x.id, venue: x.venue, label: `${scratch ? 'Virtual' : 'Cash on'} ${venueName(x.venue)}`, cash: x.cash })),
    ...hyp.map((h) => ({ id: h.id, venue: h.venue, label: `Scenario-only ${venueName(h.venue)}`, cash: dec(h.startingCapital) })),
  ], [baseline, hyp, scratch])
  const bucketsFor = (id: string) => { const venue = venueOf(id); return buckets.filter((bucket) => !venue || bucket.venue === venue) }

  // Draft rows: one per held position, plus each added instrument (in a bucket of its venue).
  const [edits, setEdits] = useState<Record<string, Partial<Row>>>(first?.edits ?? {})
  const rows: Row[] = useMemo(() => {
    if (!baseline) return []
    const mark = (id: string) => baseline.holdings.find((h) => h.instrument === id)?.mark ?? baseline.instruments.find((i) => i.id === id)?.mark ?? ''
    const held = baseline.holdings.filter((h) => h.quantity !== '0').map((h) => ({ key: h.bucket + '|' + h.instrument, bucket: h.bucket, instrument: h.instrument }))
    const fresh = baseline.instruments.filter((i) => added.includes(i.id) && !held.some((h) => h.instrument === i.id)).map((i) => ({ key: '+|' + i.id, bucket: bucketsFor(i.id)[0]?.id ?? '', instrument: i.id }))
    return [...held, ...fresh].map((r) => ({ action: (r.key.startsWith('+|') ? 'buy' : 'keep') as Action, amount: '', price: mark(r.instrument) ?? '', fee: 'unavailable' as FeeChoice, feeValue: '', ...r, ...edits[r.key] }))
  }, [baseline, added, edits, buckets]) // eslint-disable-line react-hooks/exhaustive-deps
  const edit = (k: string, patch: Partial<Row>) => setEdits((e) => ({ ...e, [k]: { ...e[k], ...patch } }))
  const [funding, setFunding] = useState<Record<string, string>>(first?.funding ?? {})
  const [outcomes, setOutcomes] = useState<Record<string, '' | 'yes' | 'no'>>(first?.outcomes ?? {})
  const problems = [
    ...rows.filter((r) => r.action !== 'keep').flatMap((r) => {
      const out: string[] = []
      if (dec(r.price) == null) out.push(`${name(r.instrument)}: enter the price`)
      if (r.action !== 'exit' && dec(r.amount) == null) out.push(`${name(r.instrument)}: enter the ${r.action === 'buy_notional' ? 'amount' : 'quantity'}`)
      if (r.action === 'target_weight' && Number(r.amount) > 1) out.push('Weight must be a fraction from 0 to 1')
      if ((r.fee === 'fixed' || r.fee === 'rate') && dec(r.feeValue) == null) out.push(`${name(r.instrument)}: enter the fee`)
      if (r.fee === 'rate' && dec(r.feeValue) != null && Number(r.feeValue) > 1) out.push(`${name(r.instrument)}: a fee rate is a fraction (0.02 for 2%)`)
      if (!r.bucket) out.push(`${name(r.instrument)}: choose the account`)
      return out
    }),
    ...Object.entries(funding).filter(([k, v]) => buckets.some((x) => x.id === k) && v.trim() && dec(v) == null).map(() => 'Added capital: enter an amount'),
    ...hyp.filter((h) => dec(h.startingCapital) == null).map((h) => `Scenario-only ${venueName(h.venue)}: enter its starting capital`),
  ]
  const input: ScenarioInput = useMemo(() => ({
    ...emptyInput(),
    operations: rows.filter((r) => r.action !== 'keep').map((r): Operation => ({
      bucket: r.bucket, instrument: r.instrument, kind: r.action as OpKind, price: dec(r.price) ?? r.price,
      ...(r.action === 'exit' ? {} : { amount: dec(r.amount) ?? r.amount }),
      fee: r.fee === 'fixed' || r.fee === 'rate' ? { mode: r.fee, value: dec(r.feeValue) ?? r.feeValue } as Fee : { mode: r.fee } as Fee,
    })),
    // Only this baseline's buckets and reviewed rules: entries made for another asset or setup don't carry over.
    funding: Object.entries(funding).flatMap(([bucket, v]) => (buckets.some((x) => x.id === bucket) && dec(v) != null && Number(v) > 0 ? [{ bucket, added: dec(v)! }] : [])),
    ...(hyp.length ? { hypotheticalBuckets: hyp.map((h) => ({ ...h, startingCapital: dec(h.startingCapital) ?? h.startingCapital })) } : {}),
    outcomes: Object.entries(outcomes).flatMap(([group, w]) => (w && baseline?.rules.some((r) => r.id === group) ? [{ group, winner: w }] : [])),
  }), [rows, funding, hyp, outcomes, buckets, baseline])
  const draftKey = JSON.stringify([baseline?.token, input])
  const [res, setRes] = useState<{ key: string; v: Evaluation | null; error: string | null; expired?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const calculate = async (showAnalysis = true) => {
    if (!baseline || !root || problems.length || busy) return
    setBusy(true)
    try { setRes({ key: draftKey, v: await evaluateDraft(root, baseline.token, input), error: null }); if (showAnalysis) setStage('Analyze') }
    catch (e) { setRes({ key: draftKey, v: null, error: errorText(e), expired: e instanceof BackendError && /baseline_preview_(expired|unavailable)/.test(e.code) }) }
    finally { setBusy(false) }
  }
  const result = res && res.key === draftKey ? res : null

  const [savedTick, setSavedTick] = useState(0)
  const [assumptions, setAssumptions] = useState(false)
  const [saveDialog, setSaveDialog] = useState<'save' | 'paper' | null>(null)
  const [savedDraft, setSavedDraft] = useState<{ key: string; scenario: Awaited<ReturnType<typeof saveScenario>> } | null>(null)
  const [paper, setPaper] = useState<Awaited<ReturnType<typeof saveScenario>> | null>(null)
  const [title, setTitle] = useState('')
  const [saving, setSaving] = useState<string | null>(null)
  const toast = useToast()
  const save = async () => {
    if (!baseline || !root || !result?.v || !title.trim() || saving === 'saving') return
    setSaving('saving')
    try { const s = await saveScenario(root, title.trim(), baseline, input); toast(`Saved scenario ${s.name}`); setSavedDraft({ key: draftKey, scenario: s }); if (saveDialog === 'paper') setPaper(s); setSaveDialog(null); setTitle(''); setSaving(null); setSavedTick((t) => t + 1) }
    catch (e) { setSaving(errorText(e)) }
  }

  // Multi-asset view (portfolio mode): one draft per asset, each against its own frozen baseline at one cutoff.
  const [tray, setTray] = useState<Record<string, { token: string; input: ScenarioInput; asOf: string; changes: number }>>({})
  const trayAssets = Object.keys(tray)
  const sameCutoff = new Set(Object.values(tray).map((t) => t.asOf)).size <= 1
  const [multi, setMulti] = useState<{ key: string; v?: DenominationResult; error?: string } | null>(null)
  const trayKey = JSON.stringify(tray)
  const combine = async () => {
    if (!root || trayAssets.length < 2) return
    setMulti({ key: trayKey })
    try { setMulti({ key: trayKey, v: await evaluateDenominations(root, Object.values(tray).map((t) => ({ baselineToken: t.token, input: t.input }))) }) } catch (e) { setMulti({ key: trayKey, error: errorText(e) }) }
  }
  const curMulti = multi?.key === trayKey ? multi : null
  const [bundleName, setBundleName] = useState('')
  const saveMulti = async () => {
    if (!root || !curMulti?.v?.digest || !bundleName.trim()) return
    try { const s = await saveBundle(root, bundleName.trim(), Object.values(tray).map((t) => ({ baselineToken: t.token, input: t.input })), curMulti.v.digest); toast(`Saved multi-asset scenario ${s.name}`); setBundleName(''); setSavedTick((t) => t + 1) }
    catch (e) { setMulti({ key: trayKey, error: errorText(e) }) }
  }

  const dismiss = () => { const p = new URLSearchParams(params); for (const k of ['add', 'from', 'req', 'addEvent']) p.delete(k); setParams(p, { replace: true }) }
  const pending = offered.filter((id) => !added.includes(id))
  const [search, setSearch] = useState(false)

  // The Fixture's workflow: choose a starting path on the Lab's home, then Build, Analyze and Compare one scenario.
  const [stage, setStage] = useState<Stage>(() => (offered.length || first || !live ? 'Build' : 'home'))
  useEffect(() => { if (offered.length && stage === 'home') setStage('Build') }, [offered.length]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { window.scrollTo({ top: 0 }) }, [stage])
  const [autoStart, setAutoStart] = useState(false)
  useEffect(() => { if (autoStart && scratch && root && vbOk && !base) { setAutoStart(false); capture() } }, [autoStart, scratch, root, vbOk, base]) // eslint-disable-line react-hooks/exhaustive-deps
  const multiAssets = !scratch && scopes.length > 1
  const RAIL: RailSection[] = stage === 'home' ? [{ id: 'summary', label: 'Start', icon: 'flask' }, { id: 'saved', label: 'Your scenarios', icon: 'layers' }]
    : stage === 'Build' ? [{ id: 'setup', label: 'Setup', icon: 'sliders' }, { id: 'draft', label: 'Positions', icon: 'list' }]
    : stage === 'Analyze' ? [{ id: 'result', label: 'Portfolio impact', icon: 'spark' }, ...(multiAssets ? [{ id: 'multi', label: 'Several assets', icon: 'layers' } as RailSection] : []), ...(!scratch ? [{ id: 'stress', label: 'Underlying stress', icon: 'grid' } as RailSection] : [])]
    : [{ id: 'saved', label: 'Scenarios', icon: 'layers' }]
  const rep = useReportingValuation(live)
  const value = num(rep.valuation?.reporting.completeValue), tracked = num(rep.valuation?.reporting.trackedHoldings?.completeValue)
  const openRows = scopes.flatMap((sc) => (sc.exposure.ok ? sc.exposure.value.instruments.filter((i) => i.lifecycle === 'open') : []))
  const [example, setExample] = useState<'idle' | 'loading' | 'unavailable'>('idle')
  const [confirmation, setConfirmation] = useState<'reset' | 'clear' | null>(null)
  const seeded = useRef(!!restored)
  const exampleRequest = useRef(0)
  const restore = (draft: Draft) => {
    setSAsset(draft.asset); setVb(draft.buckets); setAdded(draft.added); setEdits(draft.edits)
    setPicked(new Map(draft.picked)); setFunding(draft.funding); setOutcomes(draft.outcomes)
    setDraftInitialized(true); setAutoStart(true); setTick((t) => t + 1)
  }
  const startExample = async () => {
    const request = ++exampleRequest.current
    setExample('loading')
    try {
      const items = (await researchExample(false)).filter((item) => SCRATCH_ASSETS[item.asset]?.includes(item.venue))
      if (request !== exampleRequest.current) return
      if (!items.length) { setExample('unavailable'); return }
      const asset = items[0].asset
      const matching = items.filter((item) => item.asset === asset)
      const venues = [...new Set(matching.map((item) => item.venue))]
      restore({ asset, buckets: venues.map((venue, i) => ({ id: 'v' + (i + 1), venue, cash: '1000' })),
        added: matching.map((item) => item.instrumentId),
        picked: matching.map((item) => [item.instrumentId, { title: item.title, outcome: item.outcome?.toUpperCase() ?? '' }]),
        edits: Object.fromEntries(matching.map((item) => ['+|' + item.instrumentId, { action: 'buy_notional', amount: '200', fee: 'excluded' }])),
        funding: {}, outcomes: {} })
      setRes(null)
      setExample('idle')
    } catch { if (request === exampleRequest.current) setExample('unavailable') }
  }
  useEffect(() => {
    if (!authorized || live || seeded.current || offered.length) return
    seeded.current = true
    void startExample()
  }, [authorized, live, offered.length]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!authorized || !draftInitialized || stage === 'home') return
    const key = scratch ? DRAFT_KEY : portfolioId ? DRAFT_KEY + '-' + portfolioId : null
    if (key) writeStored(key, { asset: sAsset, buckets: vb, added, edits, picked: [...picked], funding, outcomes })
  }, [authorized, draftInitialized, stage, scratch, portfolioId, sAsset, vb, added, edits, picked, funding, outcomes])
  useEffect(() => {
    if (!scratch || !authorized || !added.length || !root || !vbOk || base || captured.current === setup) return
    const timer = window.setTimeout(capture, 350)
    return () => window.clearTimeout(timer)
  }, [scratch, authorized, added.length, root, vbOk, base, setup]) // eslint-disable-line react-hooks/exhaustive-deps
  const clearExample = () => {
    ++exampleRequest.current
    restore({ asset: 'USD', buckets: [{ id: 'v1', venue: 'kalshi', cash: '' }], added: [], picked: [], edits: {}, funding: {}, outcomes: {} })
    setAutoStart(false); setExample('idle'); setRes(null)
  }
  const switchStart = (mode: Start) => {
    ++exampleRequest.current
    setExample('idle'); setStart(mode); setAdded([]); setEdits({}); setFunding({}); setOutcomes({}); setHyp([]); setRes(null)
    setDraftInitialized(mode === 'This portfolio')
    const draft = readDraft(mode === 'Build from scratch' ? DRAFT_KEY : DRAFT_KEY + '-' + portfolioId)
    if (draft) restore(draft)
    else if (mode === 'Build from scratch') void startExample()
  }
  const [replace, setReplace] = useState<string | null>(null)
  if (stage === 'home' && portfolioId) return (
    <div className="shell">
      <SectionRail title="Scenario Lab" sections={RAIL} />
      <main>
        <LabHome value={value == null ? null : reporting(value, rep.currency)} cash={value == null || tracked == null ? null : reporting(value - tracked, rep.currency)}
          positions={openRows.length} events={new Set(openRows.map((i) => i.event ?? i.instrument)).size} loading={rep.loading}
          onCurrent={() => { switchStart('This portfolio'); setStage('Build') }}
          onScratch={() => { switchStart('Build from scratch'); setStage('Build') }} />
        <SavedScenarios root={{ kind: 'portfolio', id: portfolioId }} scratch={false} tick={savedTick} name={name} onChanged={() => undefined} />
      </main>
    </div>
  )
  return (
    <div className="shell">
      <SectionRail title="Scenario Lab" sections={RAIL} />
      <main>
        <PageHead title="Scenario Lab" caption={`${scratch ? 'Built from scratch' : 'From this portfolio'}, ${asset || '—'}${baseline ? `, frozen ${instant(baseline.asOf)}` : ''}`}
          actions={<>{!scratch && stage === 'Build' ? control : null}<Button icon="layers" disabled={!result?.v || result.v.status === 'underfunded'} onClick={() => savedDraft?.key === draftKey ? setPaper(savedDraft.scenario) : setSaveDialog('paper')}>Save as paper…</Button>
          <Button variant="primary" icon="save" disabled={!result?.v || savedDraft?.key === draftKey} onClick={() => setSaveDialog('save')}>{savedDraft?.key === draftKey ? 'Saved' : 'Save scenario'}</Button>
          <Button variant="ghost" icon="layers" onClick={() => setStage(live ? 'home' : 'Compare')}>{live ? 'All scenarios' : 'Saved scenarios'}</Button></>} />
        <div className="lab-nav">
          <Tabs label="Scenario views" options={VIEWS} value={stage} onChange={(view) => {
            if (view === 'Analyze' && !result?.v && baseline && !problems.length) void calculate()
            else setStage(view)
          }} />
          <div className="assume-bar" role="group" aria-label="Scenario assumptions">
            <span><span className="t3">Starts from</span> {scratch ? 'virtual capital' : 'current portfolio'}</span>
            <span><span className="t3">Settlement asset</span> {asset || '—'}</span>
            {baseline && <span><span className="t3">Prices frozen</span> {instant(baseline.asOf)}</span>}
            <button type="button" className="link" disabled={!baseline} onClick={() => setAssumptions(true)}>Edit assumptions</button>
          </div>
        </div>
        {live && <LiveNotices live={live} scope={scope} />}
        {access === 'signed-out' && <Callout icon="info">Sign in to choose live markets, analyze or save. You can edit virtual capital here.</Callout>}
        {access === 'unavailable' && <Callout tone="warn">Live research couldn’t connect. <Button size="sm" onClick={() => window.location.reload()}>Try again</Button></Callout>}
        {scratch && stage === 'Build' && authorized && <div className="row" style={{ flexWrap: 'wrap', gap: 'var(--space-2)' }}>
          <Button variant="ghost" disabled={example === 'loading'} onClick={() => added.length || draftInitialized ? setConfirmation('reset') : void startExample()}>Reset example</Button>
          <Button variant="ghost" onClick={() => setConfirmation('clear')}>Clear all</Button>
          {example === 'loading' && <small role="status">Loading example markets…</small>}
          {example === 'unavailable' && <small role="status">Example references are unavailable. You can add a market to start your own scenario.</small>}
        </div>}
        {authorized && pending.length > 0 && <Callout icon="info">Add {pending.length === 1 ? name(pending[0]) + (side(pending[0]) ? ` (${side(pending[0])})` : '') : count(pending.length, 'instrument')} to this draft?{' '}
          <Button size="sm" onClick={() => { void addMarkets(pending).then((ok) => ok && dismiss()) }}>Add to draft</Button> <Button size="sm" variant="ghost" onClick={dismiss}>Dismiss</Button></Callout>}

        {stage === 'Build' && <div className="build-grid"><div className="build-main"><Card id="setup">
          <CardHeader title="Setup" sub={scratch ? 'Virtual capital by venue in one asset. Nothing here touches a portfolio.' : `Starts from this portfolio’s ${asset} holdings, cash and marks.`}
            right={live && <Seg label="Start from" options={['This portfolio', 'Build from scratch'] as const} value={start} onChange={switchStart} />} />
          <div className="card-b">
            {!scratch && !accounts.length && <Callout icon="info">This portfolio has no {asset || 'asset'} accounts with a valuation. Use Build from scratch to start with virtual capital.</Callout>}
            {!scratch && baseline && <div className="row" style={{ flexWrap: 'wrap', gap: 'var(--space-4)' }}>
              {baseline.buckets.map((bk) => <span key={bk.id} className="t2">Cash on {venueName(bk.venue)}: <b>{native(bk.cash, asset)}</b>{bk.pending && bk.pending !== '0' ? `, pending ${native(bk.pending, asset)}` : ''}{bk.inventoryComplete === false ? ' · holdings incomplete' : ''}</span>)}
              <Button size="sm" variant="ghost" onClick={() => setHyp((h) => [...h, { id: `hypothetical:${h.length + 1}`, venue: SCRATCH_ASSETS[asset]?.[0] ?? baseline.buckets[0]?.venue ?? 'polymarket', account: `scenario-${h.length + 1}`, asset, startingCapital: '' }])}>Add a scenario-only account</Button>
            </div>}
            {!scratch && hyp.map((h, i) => <div key={h.id} className="row" style={{ marginTop: 'var(--space-3)' }}>
              <select className="select" aria-label={`Scenario-only account ${i + 1} venue`} value={h.venue} onChange={(e) => setHyp((xs) => xs.map((x, j) => (j === i ? { ...x, venue: e.target.value } : x)))}>{(SCRATCH_ASSETS[asset] ?? [h.venue]).map((v) => <option key={v} value={v}>{venueName(v)}</option>)}</select>
              <input className="num-input" inputMode="decimal" aria-label={`Scenario-only account ${i + 1} starting capital`} placeholder={`Starting ${asset}`} value={h.startingCapital} onChange={(e) => setHyp((xs) => xs.map((x, j) => (j === i ? { ...x, startingCapital: e.target.value } : x)))} />
              <Button size="sm" variant="ghost" onClick={() => setHyp((xs) => xs.filter((_, j) => j !== i))}>Remove</Button>
              <small className="t3">Scenario only: no portfolio account is created.</small>
            </div>)}
            {scratch && <>
              {collection?.error && <Callout tone="warn" icon="alert">Couldn’t open your scenarios. {collection.error} <Button size="sm" onClick={() => { setCollection(null); retryCollection((n) => n + 1) }}>Try again</Button></Callout>}
              <div className="row" style={{ flexWrap: 'wrap', gap: 'var(--space-3)' }}>
                <label className="add-field"><span className="l">Asset</span><select className="select" value={sAsset} onChange={(e) => { const a = e.target.value; setSAsset(a); setVb([{ id: 'v1', venue: SCRATCH_ASSETS[a][0], cash: '1000' }]); setAdded([]) }}>{Object.keys(SCRATCH_ASSETS).map((a) => <option key={a} value={a}>{a}</option>)}</select></label>
                {vb.map((x, i) => <span key={x.id} className="row">
                  <select className="select" aria-label={`Virtual account ${i + 1} venue`} value={x.venue} onChange={(e) => setVb((xs) => xs.map((y, j) => (j === i ? { ...y, venue: e.target.value } : y)))}>{SCRATCH_ASSETS[sAsset].map((v) => <option key={v} value={v}>{venueName(v)}</option>)}</select>
                  <input className="num-input" inputMode="decimal" aria-label={`Virtual account ${i + 1} starting cash`} value={x.cash} onChange={(e) => { ++exampleRequest.current; setExample('idle'); setDraftInitialized(true); setVb((xs) => xs.map((y, j) => (j === i ? { ...y, cash: e.target.value } : y))) }} />
                  {vb.length > 1 && <Button size="sm" variant="ghost" aria-label={`Remove virtual account ${i + 1}`} onClick={() => setVb((xs) => xs.filter((_, j) => j !== i))}>Remove</Button>}
                </span>)}
                {vb.length < 8 && <Button size="sm" variant="ghost" onClick={() => setVb((xs) => [...xs, { id: `v${Math.max(0, ...xs.map((y) => Number(y.id.slice(1)))) + 1}`, venue: SCRATCH_ASSETS[sAsset][0], cash: '0' }])}>Add venue</Button>}
                <Button disabled={!vbOk || !root || base?.v === null && !base?.error} onClick={capture}>{baseline ? 'Recapture' : 'Start'}</Button>
              </div>
              {!vbOk && <small className="t3">Enter a starting cash amount for each venue.</small>}
            </>}
          </div>
        </Card>

        <Card id="draft" flush>
          <CardHeader title={`Positions (${rows.length})`} sub="Edit size, assumed price and fees for each position."
            right={<span className="row"><Button size="sm" variant="ghost" disabled={!authorized || !vbOk || !root || example === 'loading'} onClick={() => { setReplace(null); setSearch(true) }}>Add market</Button>
              {!scratch && <Button size="sm" variant="ghost" onClick={() => { setEdits({}); setTick((t) => t + 1) }}>Recapture baseline</Button>}</span>} />
          {!base && (scratch ? <div className="card-b"><div className="empty"><p>{added.length ? 'Updating the market references and starting capital…' : 'Set virtual capital and add a market.'}</p></div></div> : accounts.length > 0 && <div className="card-b"><div className="skeleton" style={{ height: 120 }} /></div>)}
          {base && !base.v && !base.error && <div className="card-b"><div className="skeleton" style={{ height: 120 }} /></div>}
          {base?.error && <div className="card-b"><Callout tone="warn" icon="alert">The baseline couldn’t be captured. {base.error} <button type="button" className="link" onClick={() => (scratch ? capture() : setTick((t) => t + 1))}>Try again</button></Callout></div>}
          {adding?.error && <div className="card-b"><Callout tone="warn" icon="alert">The market wasn’t added. {adding.error}</Callout></div>}
          {baseline && <>
            {rows.length === 0 ? <div className="card-b"><div className="empty"><p>{scratch ? 'No markets yet. Add a market to build positions with the virtual capital.' : `No open positions in ${asset}. Add a market to build a scenario.`}</p><Button size="sm" onClick={() => setSearch(true)}>Add market</Button></div></div> : (
              <div className="builder live-builder" aria-label="Scenario positions">{rows.map((r) => {
                  const h = baseline.holdings.find((x) => x.bucket === r.bucket && x.instrument === r.instrument)
                  const actions: Action[] = h ? ['keep', 'exit', 'target_quantity', 'buy', 'sell', 'buy_notional', 'target_weight'] : ['keep', 'buy', 'buy_notional', 'target_weight']
                  const opts = bucketsFor(r.instrument)
                  const mark = baseline.instruments.find((i) => i.id === r.instrument)?.mark ?? h?.mark ?? null
                  return (
                    <div key={r.key} className="brow live-brow">
                      <div className="brow-i"><PlatformBadge p={venueOf(r.instrument) === 'polymarket' ? 'pm' : venueOf(r.instrument) === 'kalshi' ? 'ks' : venueOf(r.instrument) ?? ''} />
                      <span className="brow-t"><b>{name(r.instrument)}</b><small className="t3">{side(r.instrument) && <> <Chip tone={side(r.instrument) === 'YES' ? 'yes' : 'no'}>{side(r.instrument)}</Chip></>}
                        {h ? ` Held ${h.quantityKnown ? num(h.quantity) : 'unknown'}` : ' New'}
                        {mark != null && <> · Reference {contract(mark, pricePlaces(mark), asset)}</>}
                      </small>{!h && (opts.length > 1 ? <select className="select" aria-label={`Account for ${name(r.instrument)}`} value={r.bucket} onChange={(e) => edit(r.key, { bucket: e.target.value })}>{opts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
                        : <small className="t3">{opts[0]?.label ?? 'No funding bucket'}</small>)}</span></div>
                      <label className="brow-f"><span className="brow-l">Change</span><select className="select" aria-label={`Change for ${name(r.instrument)}`} value={r.action} onChange={(e) => edit(r.key, { action: e.target.value as Action, amount: '' })}>{actions.map((a) => <option key={a} value={a}>{ACTION_LABEL[a]}</option>)}</select></label>
                      <label className="brow-f"><span className="brow-l">{r.action === 'buy_notional' ? `Amount (${asset})` : r.action === 'target_weight' ? 'Weight (0–1)' : 'Shares'}</span>
                        {r.action === 'keep' || r.action === 'exit' ? <span className="t3">—</span> : <input className="num-input" inputMode="decimal" aria-label={`${r.action === 'buy_notional' ? 'Amount' : r.action === 'target_weight' ? 'Weight' : 'Quantity'} for ${name(r.instrument)}`} value={r.amount} onChange={(e) => edit(r.key, { amount: e.target.value })} />}</label>
                      <label className="brow-f"><span className="brow-l">Assumed price</span>{r.action === 'keep' ? <span className="t3">—</span> : <input className="num-input" inputMode="decimal" aria-label={`Price for ${name(r.instrument)}`} value={r.price} onChange={(e) => edit(r.key, { price: e.target.value })} />}</label>
                      <div className="brow-f"><span className="brow-l">Fee</span>{r.action === 'keep' ? <span className="t3">—</span> : <>
                        <select className="select" aria-label={`Fee for ${name(r.instrument)}`} value={r.fee} onChange={(e) => edit(r.key, { fee: e.target.value as FeeChoice })}><option value="unavailable">Unknown</option><option value="excluded">No fee</option><option value="fixed">Fixed amount</option><option value="rate">Rate of notional</option></select>
                        {(r.fee === 'fixed' || r.fee === 'rate') && <input className="num-input" inputMode="decimal" aria-label={`Fee ${r.fee === 'rate' ? 'rate' : 'amount'} for ${name(r.instrument)}`} value={r.feeValue} onChange={(e) => edit(r.key, { feeValue: e.target.value })} />}</>}</div>
                      {scratch && !h && <div className="row live-row-actions"><Button size="sm" variant="ghost" onClick={() => { setReplace(r.instrument); setSearch(true) }}>Replace</Button>
                        <Button size="sm" variant="ghost" onClick={() => setAdded((xs) => xs.filter((id) => id !== r.instrument))}>Remove</Button></div>}
                    </div>
                  )
                })}</div>)}
            <div className="foot"><span className="t3" role="status">{problems.length ? problems[0] + (problems.length > 1 ? ` (and ${problems.length - 1} more)` : '') : input.operations.length ? `${count(input.operations.length, 'change')} in this draft` : 'No changes yet: the result is the frozen baseline.'}</span>
              <Button disabled={!!problems.length || busy || adding?.busy} onClick={() => void calculate()}>{busy ? 'Calculating…' : scratch ? 'Analyze' : 'Calculate'}</Button></div>
          </>}
        </Card>
        </div>
        <ScenarioCashSummary result={result?.v ?? null} asset={asset} bucketLabel={(id) => buckets.find((b) => b.id === id)?.label ?? id}
          onAnalyze={() => result?.v ? setStage('Analyze') : void calculate()} onPreview={() => void calculate(false)}
          disabled={!baseline || !!problems.length || busy} busy={busy} error={result?.error} />
        </div>}

        {stage === 'Analyze' && <><section id="result" className="an-area section-stack anchor" aria-labelledby="scenario-impact" aria-live="polite">
          <h2 className="an-area-h" id="scenario-impact">Portfolio impact</h2>
            {!result && <p className="t3">{res && !result ? 'The draft changed since the last calculation.' : 'No result yet.'}</p>}
            {result?.error && <Callout tone="warn" icon="alert">Not calculated. {result.error}{result.expired && <> <button type="button" className="link" onClick={() => (scratch ? capture() : setTick((t) => t + 1))}>Recapture baseline</button></>}</Callout>}
            {result?.v && <ResultView r={result.v} asset={asset} name={name} eventName={(id) => eventTitles.get(id)} bucketLabel={(id) => buckets.find((b) => b.id === id)?.label ?? id} />}
            {result?.v && <div className="row" style={{ marginTop: 'var(--space-4)', flexWrap: 'wrap' }}>
              {!scratch && scopes.length > 1 && baseline && <Button variant="ghost" onClick={() => setTray((t) => ({ ...t, [asset]: { token: baseline.token, input, asOf: baseline.asOf, changes: input.operations.length } }))}>{tray[asset] ? `Replace ${asset} in several-asset view` : `Add ${asset} to several-asset view`}</Button>}
              {saving && saving !== 'saving' && <small className="t3 warn-t" role="status">Not saved. {saving}</small>}
            </div>}
        </section>

        {!scratch && scopes.length > 1 && <Card id="multi">
          <CardHeader title="Several assets" sub="Each asset keeps its own scenario and settlement; the combined view converts each at the backend’s reference rates." />
          <div className="card-b" aria-live="polite">
            {trayAssets.length === 0 ? <p className="t3">Calculate a draft, then add it here. Switch the asset to add another.</p> : <ul className="plain">
              {trayAssets.map((a) => <li key={a} className="row"><b>{a}</b><span className="t2">{count(tray[a].changes, 'change')} · baseline {instant(tray[a].asOf)}</span><Button size="sm" variant="ghost" onClick={() => setTray((t) => { const n = { ...t }; delete n[a]; return n })}>Remove</Button></li>)}
            </ul>}
            {!sameCutoff && <Callout tone="warn" icon="alert">These drafts were frozen at different times. Recapture so every asset shares one cutoff.</Callout>}
            <div className="row" style={{ marginTop: 'var(--space-3)' }}><Button disabled={trayAssets.length < 2 || !sameCutoff || (!!curMulti && !curMulti.v && !curMulti.error)} onClick={() => void combine()}>Calculate combined</Button>
              {trayAssets.length < 2 && <small className="t3">Needs two or more assets.</small>}</div>
            {curMulti?.error && <Callout tone="warn" icon="alert">Not calculated. {curMulti.error}</Callout>}
            {curMulti?.v && <>
              <DenominationView d={curMulti.v} />
              <form className="row" onSubmit={(e) => { e.preventDefault(); void saveMulti() }}>
                <input className="text-input" aria-label="Multi-asset scenario name" placeholder="Scenario name" maxLength={120} value={bundleName} onChange={(e) => setBundleName(e.target.value)} />
                <Button type="submit" disabled={!bundleName.trim()}>Save multi-asset scenario</Button></form>
            </>}
          </div>
        </Card>}

        {!scratch && portfolioId && <StressCard portfolioId={portfolioId} />}
        </>}

        {stage === 'Compare' && (root ? <SavedScenarios root={root} scratch={scratch} tick={savedTick} name={name} onChanged={() => undefined} /> : <Callout>{collection?.error ?? (authorized ? 'Open the independent builder first.' : 'Sign in to view saved scenarios.')}</Callout>)}

      </main>
      {assumptions && baseline && <Drawer title="Scenario assumptions" onClose={() => setAssumptions(false)}>
            <div className="card-b">
              <h3 className="t2">Added capital</h3>
              <div className="row" style={{ flexWrap: 'wrap', gap: 'var(--space-3)' }}>
                {buckets.map((bk) => <label key={bk.id} className="add-field"><span className="l">{bk.label}{bk.cash != null ? ` (${native(bk.cash, asset)})` : ''}</span>
                  <input className="num-input" inputMode="decimal" placeholder="0" value={funding[bk.id] ?? ''} onChange={(e) => setFunding((f) => ({ ...f, [bk.id]: e.target.value }))} /></label>)}
              </div>
              {baseline.rules.length > 0 && <>
                <h3 className="t2" style={{ marginTop: 'var(--space-4)' }}>Outcome assumptions</h3>
                <p className="t3">Optional. Applied to the conditional settlement view only; reviewed rules stay the verified view.</p>
                <div className="row" style={{ flexWrap: 'wrap', gap: 'var(--space-3)' }}>
                  {baseline.rules.map((rule) => <label key={rule.id} className="add-field"><span className="l">{name(rule.yes)}</span>
                    <select className="select" value={outcomes[rule.id] ?? ''} onChange={(e) => setOutcomes((o) => ({ ...o, [rule.id]: e.target.value as '' | 'yes' | 'no' }))}>
                      <option value="">No assumption</option><option value="yes">Assume YES wins</option><option value="no">Assume NO wins</option></select></label>)}
                </div>
              </>}
            </div>
      </Drawer>}
      {saveDialog && <Modal title={saveDialog === 'paper' ? 'Save scenario for Paper' : 'Save scenario'} onClose={() => setSaveDialog(null)}
        footer={<Button variant="primary" disabled={!title.trim() || saving === 'saving'} onClick={() => void save()}>Save scenario</Button>}>
        <input className="text-input" aria-label="Scenario name" placeholder="Scenario name" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
        {saving && saving !== 'saving' && <Callout tone="warn">{saving}</Callout>}
      </Modal>}
      {paper && root && <ScenarioToPaper root={root} scenario={paper} bundle={false} onClose={() => setPaper(null)} />}
      {confirmation && <Modal title={confirmation === 'reset' ? 'Reset this example?' : 'Clear this draft?'} onClose={() => setConfirmation(null)}
        footer={<><Button variant="ghost" onClick={() => setConfirmation(null)}>Cancel</Button><Button variant="primary" onClick={() => {
          if (confirmation === 'reset') void startExample()
          else clearExample()
          setConfirmation(null)
        }}>{confirmation === 'reset' ? 'Reset example' : 'Clear all'}</Button></>}>
        <p>Changes to this draft will be replaced. Saved scenarios stay available.</p>
      </Modal>}
      {search && <AddMarket onClose={() => setSearch(false)} isAdded={(id) => added.includes(id) || !!baseline?.holdings.some((h) => h.instrument === id)}
        add={async (p) => { const id = p.i.canonicalOutcomeId!; setPicked((m) => new Map(m).set(id, { title: p.i.marketTitle, outcome: p.i.outcome })); const ok = await addMarkets([id])
          if (ok && replace) {
            setAdded((xs) => xs.filter((x) => x !== replace))
            setReplace(null); setSearch(false)
          }
          return ok }} busy={!!adding?.busy} error={adding?.error ?? null} />}
    </div>
  )
}

/** Market discovery for the draft: choosing one exact outcome adds it to the frozen baseline. */
function AddMarket({ onClose, isAdded, add, busy, error }: { onClose: () => void; isAdded: (id: string) => boolean; add: (p: Pick) => Promise<boolean>; busy: boolean; error: string | null }) {
  return <Modal title="Add a market" sub="Choose one outcome. Its reference price is frozen with this draft’s baseline." width={720} onClose={onClose}
    footer={<Button variant="ghost" onClick={onClose}>Done</Button>}>
    {error && <Callout tone="warn" icon="alert">{error}</Callout>}
    {busy && <p className="t3" role="status">Adding…</p>}
    <MarketSearch isPicked={(p) => !!p.i.canonicalOutcomeId && isAdded(p.i.canonicalOutcomeId)}
      blocked={(p) => (p.i.canonicalOutcomeId && isAdded(p.i.canonicalOutcomeId) ? 'In this draft' : null)}
      toggle={(p) => { if (p.i.canonicalOutcomeId && !isAdded(p.i.canonicalOutcomeId)) void add(p) }} />
  </Modal>
}
