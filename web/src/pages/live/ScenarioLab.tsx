/* Scenario Lab bound to the backend. The backend freezes a baseline and calculates every scenario result; this page
   edits a draft of explicit operations and shows the backend's result. Nothing here computes a financial effect.
   - Start from this portfolio (its holdings, basis, marks and cash in every settlement asset; the portfolio's own
     scenarios) or Build from scratch (virtual capital per venue, in the owner's independent simulation collection; no
     real position needed). There is no asset choice: each venue's capital and markets settle in their own asset.
   - Markets from the catalog extend the frozen baseline at its own cutoff. Each operation states its price (prefilled
     from the frozen mark) and its fee (the venue's published schedule by default; a venue without one leaves that fee unknown, never zero).
   - Added capital and scenario-only accounts are scenario inputs: the portfolio's accounts never change.
   - Outcome assumptions apply to the conditional settlement view only; reviewed rules stay the verified view.
   - Every settlement asset together: one frozen baseline per asset at one cutoff, evaluated together by the backend
     (/evaluate-denominations) and shown in the reporting currency at its reference rates (labMulti.ts).
   - A hand-off from another page (`?add=instrument:<id>`) is shown for confirmation before it changes the draft. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { SectionRail, useHashScroll, type RailSection } from '../../components/shell'
import { Button, Callout, Card, PlatformBadge, Seg, Tabs, cx } from '../../components/ui'
import { Icon } from '../../components/Icon'
import { Modal, useToast } from '../../components/overlays'
import { readHandoff } from '../../lib/handoff'
import { add, parseDecimal } from '../../lib/decimal'
import { count } from '../../lib/text'
import { BackendError } from '../../data/liveWorkspace'
import { describeInstruments, type InstrumentInfo } from '../../data/live/instruments'
import { readLiveMarket, type MarketDetail } from '../../data/live/marketDetail'
import { ensureCollection, findCollection } from '../../data/live/simulations'
import {
  emptyInput, evaluateDenominations, extendBaseline, previewBaseline, renameBundle, reopenBundle, saveBundle, updateBundle,
  type Baseline, type SavedScenario, type Evaluation, type Fee, type HypotheticalBucket, type Operation, type ScenarioInput, type ScenarioRoot, type Source,
} from '../../data/live/scenarios'
import { LabHome } from './LabHome'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { useReadOnlyDemo } from '../../lib/readOnlyDemo'
import { prepareResearchExample, researchBuckets, variantAmounts, type ResearchExample } from './labIndependent'
import { applyExample, liveExamples, type LiveExample } from './labExamples'
import { defaultFundingAsset, draftOf, fundingAssets, assetOfId, mergeBaselines, mergeEvaluation, nsId, splitInput, type VirtualBucket } from './labMulti'
import { useReporting } from '../../lib/reporting'
import { SavedScenarios, errorText } from './scenarioParts'
import { AnalyzeView, analyzeRail, useAnalysis } from './labAnalyze'
import { CompareView } from './labCompare'
import { AddMarkets, AssumptionStrip, CashValue, PositionsCard, type Change, type FeeMode, type Info, type SizeMode } from './labViews'
import { LiveNotices, marketTitle, instant, num, outcomeTitle, reporting, useReportingValuation, venueName } from './common'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Start = 'This portfolio' | 'Build from scratch'
const VIEWS = ['Build', 'Analyze', 'Compare'] as const
type Stage = 'home' | (typeof VIEWS)[number]
/** Native settlement assets and the venues that settle in each (virtual buckets must match the market's venue). */
const VENUES = ['polymarket', 'kalshi', 'jupiter', 'hyperliquid']
const dec = (v: string) => { const p = parseDecimal(v); return p.ok ? (p as { text: string }).text : null }

export default function LiveScenarioLab() {
  useHashScroll()
  // The portfolio is optional: without one, the Lab offers independent scenarios (virtual capital, research examples
  // and saved independent scenarios). Portfolio data is read only by the portfolio-based workflow.
  const ws = useActiveWorkspace().snapshot
  const live = ws.live ?? null
  // The public read-only demo computes but never stores: no collection is created and saving is hidden.
  const readOnly = useReadOnlyDemo()
  // Every settlement asset together: one baseline per asset, results in the reporting currency. Never an asset filter.
  const { currency } = useReporting()
  const [start, setStart] = useState<Start>(live ? 'This portfolio' : 'Build from scratch')
  const scratch = start === 'Build from scratch'
  const [collection, setCollection] = useState<{ id: string | null; error: string | null } | null>(null)
  useEffect(() => {
    if (!scratch || collection?.id) return
    let on = true
    // In the read-only demo the collection must already exist (pre-provisioned); it's never created on request.
    ;(readOnly ? findCollection() : ensureCollection()).then((id) => on && setCollection(id ? { id, error: null } : { id: null, error: 'Building from scratch isn’t available in this demo.' }),
      (e) => on && setCollection({ id: null, error: errorText(e) }))
    return () => { on = false }
  }, [scratch, collection?.id, readOnly])
  // Independent (scratch) scenarios are listed on the home whatever portfolio is selected: read the collection, never create it.
  const [ownCollection, setOwnCollection] = useState<string | null>(null)
  useEffect(() => { let on = true; findCollection().then((id) => on && setOwnCollection(id), () => undefined); return () => { on = false } }, [])
  useEffect(() => { if (collection?.id) setOwnCollection(collection.id) }, [collection?.id])
  // Stable identity: children key effects on the root, so a background re-render must not look like a new root.
  const root = useMemo((): ScenarioRoot | null => (scratch ? (collection?.id ? { kind: 'collection', id: collection.id } : null) : live ? { kind: 'portfolio', id: live.portfolioId } : null), [scratch, collection?.id, live?.portfolioId]) // eslint-disable-line react-hooks/exhaustive-deps

  // Scratch setup: virtual starting cash per venue; each venue's cash settles in its own asset.
  const [vb, setVb] = useState<VirtualBucket[]>([{ id: 'v1', venue: 'polymarket', asset: defaultFundingAsset('polymarket'), cash: '1000' }])
  const vbOk = vb.length > 0 && vb.every((b) => dec(b.cash) != null && Number(b.cash) >= 0 && fundingAssets(b.venue).includes(b.asset))
  // Assets of the draft: the portfolio's settlement assets with accounts, or the assets of the virtual venues.
  const accountsOf = useMemo(() => { const m = new Map<string, string[]>()
    for (const c of live?.valuation.cash ?? []) if (c.asset) m.set(c.asset, [...new Set([...(m.get(c.asset) ?? []), c.account])])
    return m }, [live])
  const assets = useMemo(() => (scratch ? [...new Set(vb.map((x) => x.asset))] : [...accountsOf.keys()]).sort(), [scratch, vb, accountsOf])
  const [hyp, setHyp] = useState<HypotheticalBucket[]>([])
  // The research example this draft was opened from (its variant), and the reference date it's frozen at.
  const [research, setResearch] = useState<{ example: ResearchExample; variant: string; archived: boolean } | null>(null)
  const exampleAsOf = useRef<string | null>(null)

  const [params, setParams] = useSearchParams()
  const offered = (readHandoff(params)?.ids ?? []).map((k) => k.replace(/^instrument:/, '')).filter((id) => UUID.test(id))
  const [stage, setStage] = useState<Stage>(() => (offered.length ? 'Build' : 'home'))
  const editing = stage !== 'home'
  const [added, setAdded] = useState<string[]>([])
  const [addedAsset, setAddedAsset] = useState<Record<string, string>>({})
  const [tick, setTick] = useState(0)
  // The baseline is frozen once per scenario (its start, root and virtual setup); markets added later extend it at the
  // same cutoff. A background refresh of the portfolio never recaptures it: newer data is offered as an explicit
  // refresh, which takes a new cutoff and keeps the scenario's changes and added markets.
  const setup = JSON.stringify([start, root?.id, scratch ? assets : null, scratch ? vb : null, tick])
  const [b, setB] = useState<{ key: string; v: Baseline[] | null; error: string | null; revision: string | null; assets: string[] } | null>(null)
  const capture = () => {
    if (!root || !assets.length) return
    // One cutoff for every asset, so the backend can evaluate them together.
    // A research example is frozen at its own reference date; any other scratch scenario at the time it starts.
    const asOf = scratch ? exampleAsOf.current ?? new Date().toISOString() : live!.valuation.asOf
    const held = new Set((live?.valuation.holdings ?? []).map((h) => h.instrument))
    const sources = assets.map((asset): Source => {
      const catalog = added.filter((id) => addedAsset[id] === asset && (scratch || !held.has(id)))
      return scratch
        ? { mode: 'scratch', asset, asOf, buckets: vb.filter((x) => x.asset === asset).map((x) => ({ id: x.id, venue: x.venue, account: `virtual-${x.id}`, cash: dec(x.cash)! })), catalog }
        : { mode: 'actual', asset, asOf, accounts: accountsOf.get(asset) ?? [], catalog, publicOutcomes: [], local: [] }
    })
    const key = setup, revision = scratch ? null : live?.valuation.revision ?? null, frozenAssets = [...assets]
    captured.current = key
    setB({ key, v: null, error: null, revision, assets: frozenAssets })
    Promise.all(sources.map((src) => previewBaseline(root, src))).then((v) => setB((x) => (x?.key === key ? { ...x, v, error: null } : x)), (e) => setB((x) => (x?.key === key ? { ...x, v: null, error: errorText(e) } : x)))
  }
  // Portfolio mode captures automatically; scratch waits for the virtual setup to be confirmed. The ref keeps one
  // capture per setup even when the effect runs twice (a baseline is a write, so it isn't shared like a read).
  const captured = useRef('')
  // A reopened saved scenario edits against its own frozen baselines (pinned as drafts), never a new capture.
  const [pin, setPin] = useState<Baseline[] | null>(null)
  useEffect(() => { if (editing && !pin && !scratch && root && assets.length && captured.current !== setup) capture() }, [setup, editing, pin]) // eslint-disable-line react-hooks/exhaustive-deps
  const base = b && b.key === setup ? b : null
  const bs = pin ?? base?.v ?? null
  // Newer portfolio data than this scenario's frozen start (a refresh, new prices or a new settlement asset).
  const newerData = !scratch && !pin && !!live && !!base?.v && (base.revision !== (live.valuation.revision ?? null) || base.assets.join() !== assets.join())
  // The page's one view of every asset's baseline (asset-namespaced accounts).
  const baseline = useMemo(() => (bs?.length ? mergeBaselines(bs, currency) : null), [bs, currency])

  const [titles, setTitles] = useState<Map<string, InstrumentInfo>>(new Map())
  const [picked, setPicked] = useState<Map<string, { title: string; outcome: string }>>(new Map())
  // Titles: the baseline names each instrument's market, read once from market detail (cached); only instruments
  // outside the baseline (a hand-off awaiting confirmation) are described through the reference lookup.
  const marketIds = useMemo(() => [...new Set((baseline?.instruments ?? []).flatMap((i) => (i.market ? [i.market] : [])))], [baseline])
  const [details, setDetails] = useState<Map<string, MarketDetail>>(new Map())
  useEffect(() => {
    let on = true
    Promise.all(marketIds.map((m) => readLiveMarket(m).then((d) => [m, d] as const, () => [m, null] as const)))
      .then((xs) => on && setDetails(new Map(xs.flatMap(([m, d]) => (d ? [[m, d] as const] : [])))))
    return () => { on = false }
  }, [marketIds.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  const ids = useMemo(() => offered.filter((id) => !baseline?.instruments.some((i) => i.id === id)), [baseline, offered.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!ids.length) return; let on = true; describeInstruments(ids).then((m) => on && setTitles(m), () => undefined); return () => { on = false } }, [ids.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  const marketOf = (id: string) => baseline?.instruments.find((i) => i.id === id)?.market ?? null
  const venueOf = (id: string) => baseline?.instruments.find((i) => i.id === id)?.venue ?? titles.get(id)?.venue ?? null
  const detailOf = (id: string) => details.get(marketOf(id) ?? '') ?? null
  const name = (id: string) => { const d = detailOf(id); return (d ? outcomeTitle(d.title, d.event.name, d.venue) : marketTitle(titles.get(id)?.title ?? picked.get(id)?.title)) ?? 'Unnamed instrument' }
  const side = (id: string) => titles.get(id)?.outcome ?? baseline?.instruments.find((i) => i.id === id)?.outcome?.toUpperCase() ?? null

  // Adding markets: extends the current draft baseline at its cutoff (a new token, the same holdings and cash).
  const [adding, setAdding] = useState<{ busy: boolean; error: string | null } | null>(null)
  // Each market extends the baseline of the asset its venue settles in.
  const addMarkets = async (list: string[], selected?: Record<string, string>) => {
    const fresh = list.filter((id) => !added.includes(id))
    if (!fresh.length) return true
    setAdding({ busy: true, error: null })
    try {
      const assetOf = Object.fromEntries(fresh.flatMap((id) => {
        const asset = selected?.[id] ?? bs?.find((item) => item.instruments.some((inst) => inst.id === id))?.asset ?? titles.get(id)?.asset
        return asset ? [[id, asset]] : []
      }))
      const missing = fresh.filter((id) => !assetOf[id])
      if (missing.length) for (const [id, item] of await describeInstruments(missing)) if (item.asset) assetOf[id] = item.asset
      const unplaced = fresh.filter((id) => !assetOf[id] || (bs && !bs.some((x) => x.asset === assetOf[id])))
      if (unplaced.length) throw new Error(scratch ? 'Add virtual capital on this market’s platform first.' : 'This portfolio has no account in the asset this market settles in. Add a scenario-only account on its platform first.')
      if (bs && root) {
        const next = await Promise.all(bs.map((x) => { const ids = fresh.filter((id) => assetOf[id] === x.asset); return ids.length ? extendBaseline(root, x, ids) : Promise.resolve(x) }))
        if (pin) setPin(next); else setB((x) => (x ? { ...x, key: setup, v: next, error: null } : x))
      }
      setAddedAsset((m) => ({ ...m, ...assetOf })); setAdded((a) => [...a, ...fresh]); setAdding(null); return true
    } catch (e) { setAdding({ busy: false, error: e instanceof Error && !(e instanceof BackendError) ? e.message : errorText(e) }); return false }
  }

  // Scenario-only accounts (portfolio mode): new venue buckets with their own starting capital, per asset.
  const buckets = useMemo(() => [
    ...(baseline?.buckets ?? []).map((x) => ({ id: x.id, venue: x.venue, label: `${scratch ? 'Virtual' : 'Cash on'} ${venueName(x.venue)}`, cash: x.cash })),
    ...hyp.map((h) => ({ id: h.id, venue: h.venue, label: `Scenario-only ${venueName(h.venue)}`, cash: dec(h.startingCapital) })),
  ], [baseline, hyp, scratch])
  const bucketsFor = (id: string) => {
    const venue = venueOf(id), asset = addedAsset[id] ?? bs?.find((b) => b.instruments.some((i) => i.id === id))?.asset
    return buckets.filter((bucket) => (!venue || bucket.venue === venue) && (!asset || assetOfId(bucket.id) === asset))
  }

  // Info for each instrument: its market title (event and outcome), venue, event, schedule and category.
  const categories = useMemo(() => new Map((live?.scopes ?? []).flatMap((sc) => (sc.exposure.ok ? sc.exposure.value.instruments : [])).flatMap((i) => (i.category ? [[i.instrument, i.category] as const] : []))), [live])
  const info = (id: string): Info | undefined => {
    const d = detailOf(id), inst = baseline?.instruments.find((i) => i.id === id)
    if (!d && !titles.get(id) && !picked.get(id)) return undefined
    return { title: name(id), outcome: side(id), venue: venueOf(id), eventId: d?.event.id ?? null, eventName: d?.event.name ?? null,
      resolvesAt: d?.expectedResolutionAt ?? d?.event.resolvesAt ?? null, category: categories.get(id) ?? d?.category ?? exampleCats.current.get(id) ?? (inst ? null : null) }
  }
  const bucketVenue = (id: string) => buckets.find((x) => x.id === id)?.venue ?? 'polymarket'
  const bucketLabel = (id: string) => { const x = buckets.find((y) => y.id === id); return x ? (scratch ? `Virtual funds on ${venueName(x.venue)}` : x.id.startsWith('hypothetical:') ? `Scenario-only account on ${venueName(x.venue)}` : `${venueName(x.venue)} account`) : 'No account' }

  // The scenario: only the positions it changes (the Fixture's model). A held position's row is its target; a new
  // market's row is a purchase. Sizes are shares (a target) or an amount to buy.
  const [changes, setChanges] = useState<Change[]>([])
  const [mode, setMode] = useState<SizeMode>('Shares')
  const [fee, setFee] = useState<{ mode: FeeMode; value: string }>({ mode: 'provider', value: '' })
  const [funding, setFunding] = useState<Record<string, string>>({})
  // Cash a scenario assumes on an account whose cash isn't reported (the backend never assumes it). Portfolio mode only.
  const [assumedCash, setAssumedCash] = useState<Record<string, string>>({})
  const [outcomes, setOutcomes] = useState<Record<string, '' | 'yes' | 'no'>>({})
  // The independent example's hypothetical purchase per market, applied when its frozen reference arrives.
  const exampleTargets = useRef(new Map<string, string>())
  // Categories of the example's markets, from the Sample capture (market detail doesn't always carry one).
  const exampleCats = useRef(new Map<string, string>())
  // Markets added to the baseline become rows once their reference is frozen.
  useEffect(() => {
    if (!baseline) return
    setChanges((cs) => {
      const fresh = baseline.instruments.filter((i) => added.includes(i.id) && !baseline.holdings.some((h) => h.instrument === i.id) && !cs.some((c) => c.instrument === i.id))
      return fresh.length ? [...cs, ...fresh.map((i) => ({ key: '+|' + i.id, bucket: bucketsFor(i.id)[0]?.id ?? '', instrument: i.id, target: exampleTargets.current.get(i.id) ?? '', price: i.mark ?? '' }))] : cs
    })
  }, [baseline, added]) // eslint-disable-line react-hooks/exhaustive-deps
  const heldRows = useMemo(() => (baseline?.holdings ?? []).filter((h) => h.quantity !== '0').map((h) => ({ key: h.bucket + '|' + h.instrument, bucket: h.bucket, instrument: h.instrument, quantity: h.quantity, mark: h.mark })), [baseline])
  const addHeld = (keys: string[]) => setChanges((cs) => [...cs, ...heldRows.filter((h) => keys.includes(h.key) && !cs.some((c) => c.key === h.key)).map((h) => ({ key: h.key, bucket: h.bucket, instrument: h.instrument, target: h.quantity, price: h.mark ?? '' }))])

  const errors: Record<string, string> = {}
  const ops: Operation[] = []
  // The Fixture's fee choices: the venue's published schedule (taker), a custom % of notional, or excluded.
  const pct = dec(fee.value)
  const feeOf = (): Fee => (fee.mode === 'rate' ? { mode: 'rate', value: pct != null ? String(Number(pct) / 100) : fee.value } : fee.mode === 'provider' ? { mode: 'provider', role: 'taker' } : { mode: 'excluded' })
  for (const c of changes) {
    const held = baseline?.holdings.find((h) => h.bucket === c.bucket && h.instrument === c.instrument)
    if (!c.target.trim() || !c.price.trim()) continue
    const t = dec(c.target), px = dec(c.price)
    if (t == null) { errors[c.key] = mode === 'Shares' ? 'Enter a valid quantity' : 'Enter a valid amount'; continue }
    if (px == null || Number(px) <= 0 || Number(px) >= 1) { errors[c.key] = 'Enter a price between 0 and 1'; continue }
    if (!c.bucket) { errors[c.key] = 'No account on this venue'; continue }
    if (mode === 'Amount') { if (Number(t) > 0) ops.push({ bucket: c.bucket, instrument: c.instrument, kind: 'buy_notional', amount: t, price: px, fee: feeOf() }); continue }
    if (held) { if (t === held.quantity || Number(t) === Number(held.quantity)) continue; ops.push(Number(t) === 0 ? { bucket: c.bucket, instrument: c.instrument, kind: 'exit', price: px, fee: feeOf() } : { bucket: c.bucket, instrument: c.instrument, kind: 'target_quantity', amount: t, price: px, fee: feeOf() }) }
    else if (Number(t) > 0) ops.push({ bucket: c.bucket, instrument: c.instrument, kind: 'buy', amount: t, price: px, fee: feeOf() })
  }
  const feeProblem = fee.mode === 'rate' && (pct == null || Number(pct) > 10)
  const problems = [...Object.values(errors), ...(feeProblem ? ['Fees: enter a valid fee'] : []),
    ...Object.entries(funding).filter(([k, v]) => buckets.some((x) => x.id === k) && v.trim() && dec(v) == null).map(() => 'Added capital: enter an amount'),
    ...Object.entries(assumedCash).filter(([k, v]) => buckets.some((x) => x.id === k && x.cash == null) && v.trim() && dec(v) == null).map(() => 'Assumed cash: enter an amount'),
    ...hyp.filter((h) => dec(h.startingCapital) == null).map((h) => `Scenario-only ${venueName(h.venue)}: enter its starting capital`)]
  const input: ScenarioInput = useMemo(() => ({
    ...emptyInput(), operations: ops,
    funding: buckets.flatMap((x) => {
      const added = dec(funding[x.id] ?? ''), assumed = x.cash == null ? dec(assumedCash[x.id] ?? '') : null
      return (added != null && Number(added) > 0) || assumed != null ? [{ bucket: x.id, added: added != null && Number(added) > 0 ? added : '0', ...(assumed != null ? { assumedCash: assumed } : {}) }] : []
    }),
    ...(hyp.length ? { hypotheticalBuckets: hyp.map((h) => ({ ...h, startingCapital: dec(h.startingCapital) ?? h.startingCapital })) } : {}),
    outcomes: Object.entries(outcomes).flatMap(([group, w]) => (w && baseline?.rules.some((r) => r.id === group) ? [{ group, winner: w }] : [])),
  }), [JSON.stringify(ops), funding, assumedCash, hyp, outcomes, buckets, baseline]) // eslint-disable-line react-hooks/exhaustive-deps
  const draftKey = JSON.stringify([baseline?.token, input])

  // The backend calculates the scenario as it's edited (debounced), and its start once per baseline.
  // Results are kept per draft, so going back to an earlier draft shows its result without asking again.
  type Res = { key: string; v: Evaluation | null; error: string | null; expired?: boolean; digest?: string | null }
  // Every asset's draft, evaluated together by the backend and shown in the reporting currency.
  const evaluateAll = async (inp: ScenarioInput) => {
    const d = await evaluateDenominations(root!, splitInput(inp, bs!).map((c) => ({ baselineToken: c.baseline.token, input: c.input })))
    return { v: mergeEvaluation(d), digest: d.digest }
  }
  // Only successful results are cached per draft. A failed evaluation is kept for the draft it belongs to but is never
  // treated as final: editing, Retry or returning to the draft asks again. Responses for an older draft never replace
  // the current draft's result or error, and an older result stays visible only labelled as updating.
  const results = useRef(new Map<string, Res>())
  const failures = useRef(new Map<string, Res>())
  const last = useRef<Res | null>(null)
  const wanted = useRef('')
  const [, setTickRes] = useState(0)
  const setRes = (r: Res | null) => {
    if (!r) { last.current = null; failures.current.clear() }
    else if (r.v) { results.current.set(r.key, r); failures.current.delete(r.key); if (r.key === wanted.current) last.current = r }
    else failures.current.set(r.key, r)
    setTickRes((t) => t + 1)
  }
  const [retry, setRetry] = useState(0)
  const [startRes, setStartRes] = useState<{ token: string; v: Evaluation | null } | null>(null)
  useEffect(() => {
    wanted.current = draftKey
    if (!editing || !baseline || !root || problems.length || results.current.has(draftKey)) return
    failures.current.delete(draftKey)
    let on = true
    const t = setTimeout(() => {
      const key = draftKey
      evaluateAll(input).then(({ v, digest }) => setRes({ key, v, error: null, digest }),
        (e) => setRes({ key, v: null, error: errorText(e), expired: e instanceof BackendError && /baseline_preview_(expired|unavailable)/.test(e.code) }))
    }, 450)
    return () => { on = false; clearTimeout(t); void on }
  }, [draftKey, problems.length, editing, retry]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (stage === 'home' || !baseline || !root || (startRes?.token === baseline.token && startRes.v)) return
    let on = true
    evaluateAll(emptyInput()).then(({ v }) => on && setStartRes({ token: baseline.token, v }), () => on && setStartRes({ token: baseline.token, v: null }))
    return () => { on = false }
  }, [baseline?.token, stage, retry]) // eslint-disable-line react-hooks/exhaustive-deps
  const result = results.current.get(draftKey) ?? failures.current.get(draftKey) ?? null
  const sameBaseline = (r: Res | null) => !!r && r.key.startsWith(JSON.stringify([baseline?.token]).slice(0, -1))
  const shown = result ?? (!problems.length && sameBaseline(last.current) ? last.current : null)
  /** The visible result belongs to an earlier version of this draft: it is updating, not the latest result. */
  const stale = !!shown && shown.key !== draftKey
  const busy = editing && !!baseline && !problems.length && !result
  const start0 = startRes && startRes.token === baseline?.token ? startRes.v : null
  // The research example's other variants, evaluated by the backend on this draft's frozen baseline for Compare.
  const [variantRes, setVariantRes] = useState<{ key: string; list: { key: string; name: string; ev: Evaluation }[] | null } | null>(null)
  const variantKey = research && baseline ? JSON.stringify([baseline.token, research.variant, fee]) : ''
  useEffect(() => {
    if (stage !== 'Compare' || !research || !baseline || !root || variantRes?.key === variantKey) return
    let on = true
    const others = research.example.variants.filter((v) => v.id !== research.variant)
    Promise.all(others.map(async (v) => {
      const operations: Operation[] = [...variantAmounts(research.example, v)].map(([instrument, amount]) => {
        const bucket = bucketsFor(instrument)[0]?.id, price = baseline.instruments.find((i) => i.id === instrument)?.mark
        if (!bucket || !price) throw new Error('The research variant needs its original funding and reference prices.')
        return { bucket, instrument, kind: 'buy_notional' as const, amount, price, fee: feeOf() }
      })
      const { v: ev } = await evaluateAll({ ...emptyInput(), operations })
      return { key: `variant:${v.id}`, name: v.name, ev }
    })).then((list) => on && setVariantRes({ key: variantKey, list }), () => on && setVariantRes({ key: variantKey, list: null }))
    return () => { on = false }
  }, [stage, variantKey, variantRes?.key]) // eslint-disable-line react-hooks/exhaustive-deps

  const [savedTick, setSavedTick] = useState(0)
  const [title, setTitle] = useState('Untitled scenario')
  const [renaming, setRenaming] = useState(false)
  const [savedKey, setSavedKey] = useState<string | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const toast = useToast()
  // The saved scenario this draft belongs to. Saving updates it in place while the draft still uses that scenario's frozen
  // baselines; after adding markets or refreezing, the draft can only be saved as a new scenario.
  const [savedRef, setSavedRef] = useState<{ id: string; revision: number; name: string; tokens: string } | null>(null)
  const tokens = bs?.map((x) => x.token).join('|') ?? ''
  const canUpdate = !!savedRef && savedRef.tokens === tokens
  const save = async (asNew = false) => {
    if (!baseline || !root || !bs || !result?.v || !result.digest || !title.trim() || saving === 'saving') return
    setSaving('saving')
    const parts = splitInput(input, bs!)
    try {
      if (canUpdate && !asNew) {
        let s = await updateBundle(root, savedRef!.id, savedRef!.revision, Object.fromEntries(parts.map((c) => [c.asset, c.input])))
        if (title.trim() !== savedRef!.name) s = await renameBundle(root, s.id, s.revision, title.trim())
        setSavedRef({ ...savedRef!, revision: s.revision, name: title.trim() }); toast(`Saved ${title.trim()}`)
      } else {
        const name = asNew && savedRef ? `${title.trim()} (copy)`.slice(0, 120) : title.trim()
        const s = await saveBundle(root, name, parts.map((c) => ({ baselineToken: c.baseline.token, input: c.input })), result.digest!)
        setSavedRef({ id: s.id, revision: s.revision, name: s.name, tokens }); setTitle(s.name); toast(`Saved scenario ${s.name}`)
      }
      setSaving(null); setSavedKey(draftKey); setSavedTick((t) => t + 1)
    } catch (e) { setSaving(errorText(e)) }
  }

  const dismiss = () => { const p = new URLSearchParams(params); for (const k of ['add', 'from', 'req', 'addEvent']) p.delete(k); setParams(p, { replace: true }) }
  const pending = offered.filter((id) => !added.includes(id))
  const [search, setSearch] = useState(false)
  const [assume, setAssume] = useState(false)
  // A new scenario freezes its own start (a new cutoff), even when the previous one started from the same portfolio.
  const switchStart = (s: Start) => { setStart(s); setTick((t) => t + 1); setAdded([]); setAddedAsset({}); setChanges([]); setFunding({}); setAssumedCash({}); setOutcomes({}); setHyp([]); setRes(null); setSavedKey(null); setPin(null); setSavedRef(null); setTitle('Untitled scenario'); exampleAsOf.current = null; setResearch(null) }
  // Reopen a saved scenario in Build: its own frozen baselines and its saved changes, shown as editable rows.
  const markSaved = useRef(false)
  const openSaved = async (sv: SavedScenario, at: ScenarioRoot | null = root) => {
    if (!at) return
    // An independent scenario lives in the owner's simulation collection: open it there, whatever this tab was editing.
    if (at.kind === 'collection') setCollection({ id: at.id, error: null })
    try {
      const d = await reopenBundle(at, sv.id)
      const draft = draftOf(d.components)
      if (typeof draft === 'string') { toast(draft, 'info'); return }
      switchStart(d.components[0]?.baseline.source.mode === 'scratch' ? 'Build from scratch' : 'This portfolio')
      setPin(d.components.map((c) => c.baseline)); setSavedRef({ id: d.id, revision: d.revision, name: d.name, tokens: d.components.map((c) => c.baseline.token).join('|') })
      setTitle(d.name); setMode(draft.mode); setFee(draft.fee); setChanges(draft.changes); setFunding(draft.funding); setAssumedCash(draft.assumedCash); setHyp(draft.hyp); setOutcomes(draft.outcomes)
      setAdded(draft.added.map((x) => x.id)); setAddedAsset(Object.fromEntries(draft.added.map((x) => [x.id, x.asset])))
      markSaved.current = true; setStage('Build')
    } catch (e) { toast(`Not opened. ${errorText(e)}`) }
  }
  useEffect(() => { if (markSaved.current && pin && !problems.length) { markSaved.current = false; setSavedKey(draftKey) } }, [draftKey]) // eslint-disable-line react-hooks/exhaustive-deps
  // A pinned baseline expires like any draft baseline: pin the saved scenario's baselines again and keep the edits.
  const repin = async () => {
    if (!savedRef || !root) return
    try {
      const d = await reopenBundle(root, savedRef.id)
      let next = d.components.map((c) => c.baseline)
      const extra = added.filter((id) => !next.some((x) => x.instruments.some((i) => i.id === id)))
      if (extra.length) next = await Promise.all(next.map((x) => { const ids = extra.filter((id) => addedAsset[id] === x.asset); return ids.length ? extendBaseline(root, x, ids) : Promise.resolve(x) }))
      setPin(next); if (!extra.length) setSavedRef({ ...savedRef, tokens: next.map((x) => x.token).join('|') })
    } catch (e) { toast(`Not refrozen. ${errorText(e)}`) }
  }
  const refreeze = () => (pin ? void repin() : scratch ? capture() : setTick((t) => t + 1))
  // Analyze → Build: open Build at the position to edit.
  const editAt = (key?: string) => {
    setStage('Build')
    if (!key) return
    const c = changes.find((x) => x.key === key) ?? changes.find((x) => key.endsWith('|' + x.instrument))
    if (c) setTimeout(() => { const el = document.getElementById(`q-${c.key}`); el?.scrollIntoView({ block: 'center' }); el?.focus() }, 80)
  }
  const examples = useMemo(() => (live ? liveExamples(
    live.scopes.flatMap((s) => s.exposure.ok ? [{ asset: s.asset, rows: s.exposure.value.instruments }] : []),
    new Map([...live.valuation.reporting.components.map((c) => [c.asset, c.rate] as const), [live.valuation.reporting.currency, '1']]),
  ) : []), [live])
  const [pendingEx, setPendingEx] = useState<LiveExample | null>(null)
  // The research example: a curated hypothetical portfolio on real canonical markets, frozen at its reference date
  // (no portfolio needed). Its variants are other purchase amounts on the same markets, evaluated for Compare.
  const [indep, setIndep] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null })
  const startIndependent = async () => {
    setIndep({ busy: true, error: null })
    try {
      const id = collection?.id ?? await (readOnly ? findCollection() : ensureCollection())
      if (!id) { setIndep({ busy: false, error: 'Independent scenarios aren’t available in this workspace.' }); return }
      const { example, asOf, archived } = await prepareResearchExample({ kind: 'collection', id })
      const base = example.variants[0]!
      switchStart('Build from scratch'); setCollection({ id, error: null }); setTitle(example.name); setMode('Amount')
      // Fees are an explicit, editable simulation assumption here: provider fee schedules aren't published for every market.
      setFee({ mode: 'excluded', value: '' })
      setVb(researchBuckets(example))
      exampleAsOf.current = asOf
      exampleTargets.current = variantAmounts(example, base)
      exampleCats.current = new Map(example.markets.flatMap((m) => m.category ? [[m.instrument, m.category] as const] : []))
      setResearch({ example, variant: base.id, archived })
      setAdded(example.markets.map((m) => m.instrument)); setAddedAsset(Object.fromEntries(example.markets.map((m) => [m.instrument, m.asset])))
      setStage('Build'); setAutoStart(true); setIndep({ busy: false, error: null })
      toast(`Opened “${example.name}”: virtual funds on real markets, prices as of ${instant(asOf)}, fees excluded. Not saved.`, 'info')
    } catch (e) { setIndep({ busy: false, error: e instanceof Error && !(e instanceof BackendError) ? e.message : errorText(e) }) }
  }
  // A variant of the research example as the draft: the same markets with the variant's purchase amounts.
  const openVariant = (id: string) => {
    const ex = research?.example, v = ex?.variants.find((x) => x.id === id)
    if (!ex || !v) return
    const amounts = variantAmounts(ex, v)
    setChanges((cs) => cs.map((c) => (ex.markets.some((m) => m.instrument === c.instrument) ? { ...c, target: amounts.get(c.instrument) ?? '0' } : c)))
    setResearch({ ...research!, variant: id }); setTitle(id === ex.variants[0]!.id ? ex.name : v.name); setSavedRef(null); setSavedKey(null); setStage('Build')
  }
  const startExample = (ex: LiveExample) => {
    switchStart('This portfolio'); setMode('Shares'); setTitle(ex.name); setPendingEx(ex); setStage('Build')
    toast(`Started from the example “${ex.name}” (not saved yet)`, 'info')
  }
  useEffect(() => {
    if (!pendingEx || !baseline) return
    const example = applyExample(pendingEx, baseline)
    setPendingEx(null)
    if (!example) { toast('This example needs eligible frozen references for every position.', 'info'); return }
    setFee({ mode: example.fee, value: '' })
    if (example.fee === 'excluded') toast('This hypothetical example excludes fees. Review or change the assumption before saving.', 'info')
    setChanges(example.changes); setStage('Build')
  }, [baseline, pendingEx]) // eslint-disable-line react-hooks/exhaustive-deps

  // The Fixture's workflow: choose a starting path on the Lab's home, then Build, Analyze and Compare one scenario.
  useEffect(() => { if (offered.length && stage === 'home') setStage('Build') }, [offered.length]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { window.scrollTo({ top: 0 }) }, [stage])
  const [autoStart, setAutoStart] = useState(false)
  useEffect(() => { if (autoStart && scratch && root && !base) { setAutoStart(false); capture() } }, [autoStart, scratch, root, base]) // eslint-disable-line react-hooks/exhaustive-deps
  const analysis = useAnalysis(stage === 'Analyze' ? shown?.v ?? null : null, info)
  const [compareSections, setCompareSections] = useState(0)
  const RAIL: RailSection[] = stage === 'home' ? [{ id: 'summary', label: 'Start', icon: 'flask' }, ...(ownCollection ? [{ id: 'saved-independent', label: 'Independent scenarios', icon: 'layers' as const }] : []), ...(live ? [{ id: 'saved', label: 'Portfolio scenarios', icon: 'layers' as const }] : [])]
    : stage === 'Build' ? [{ id: 'setup', label: 'Setup', icon: 'sliders' }, { id: 'positions', label: 'Positions', icon: 'list' }, { id: 'build-summary', label: 'Cash & value', icon: 'db' }]
    : stage === 'Analyze' ? analyzeRail(analysis)
    : [{ id: 'c-pick', label: 'Scenarios to compare', icon: 'layers' }, ...(compareSections & 1 ? [{ id: 'c-charts', label: 'Comparison charts', icon: 'bars' as const }] : []), ...(compareSections & 4 ? [{ id: 'c-alloc', label: 'Composition', icon: 'pie' as const }] : []), ...(compareSections & 2 ? [{ id: 'c-table', label: 'Detailed comparison', icon: 'table' as const }] : [])]
  const rep = useReportingValuation(live)
  const value = num(rep.valuation?.reporting.completeValue), tracked = num(rep.valuation?.reporting.trackedHoldings?.completeValue)
  const openRows = (live?.scopes ?? []).flatMap((sc) => (sc.exposure.ok ? sc.exposure.value.instruments.filter((i) => i.lifecycle === 'open') : []))
  if (stage === 'home') return (
    <div className="shell">
      <SectionRail title="Scenario Lab" sections={RAIL} />
      <main className="lab-main">
        <LabHome value={value == null ? null : reporting(value, rep.currency)} cash={value == null || tracked == null ? null : reporting(value - tracked, rep.currency)}
          portfolio={!!live} positions={openRows.length} events={new Set(openRows.map((i) => i.event ?? i.instrument)).size} loading={rep.loading}
          vb={vb} setVb={setVb} vbOk={vbOk}
          onCurrent={() => { switchStart('This portfolio'); setStage('Build') }}
          onScratch={() => { switchStart('Build from scratch'); setStage('Build'); setAutoStart(true) }}
          examples={examples} onExample={startExample} independent={{ onStart: () => void startIndependent(), busy: indep.busy, error: indep.error }}
          resume={changes.length || savedRef ? { title: `Resume “${title.trim() || 'Untitled scenario'}”`, detail: `${savedRef ? 'Saved scenario' : 'Not saved yet'}, ${count(changes.length, 'position change')}${scratch ? ', built from scratch' : ''}`, onResume: () => setStage('Build') } : null} />
        {ownCollection && <SavedScenarios readOnly={readOnly} id="saved-independent" title="Independent scenarios" root={{ kind: 'collection', id: ownCollection }} scratch tick={savedTick} name={name} onChanged={() => setSavedTick((t) => t + 1)}
          onOpen={(sv) => void openSaved(sv, { kind: 'collection', id: ownCollection })} activeId={savedRef?.id ?? null} />}
        {live && <SavedScenarios readOnly={readOnly} title={`From ${ws.summary.name}`} root={{ kind: 'portfolio', id: live.portfolioId }} scratch={false} tick={savedTick} name={name} onChanged={() => setSavedTick((t) => t + 1)}
          onOpen={(sv) => void openSaved(sv, { kind: 'portfolio', id: live.portfolioId })} activeId={savedRef?.id ?? null} />}
      </main>
    </div>
  )
  const addedCapital = shown?.v?.bridge.addedCapital ?? null
  const feeLabel = fee.mode === 'provider' ? 'provider estimate, taker' : fee.mode === 'excluded' ? 'excluded' : `custom ${pct ?? '?'}% of notional`
  const dirty = savedKey !== draftKey
  const blocked = problems.length > 0
  return (
    <div className="shell">
      <SectionRail title="Scenario Lab" sections={RAIL} />
      <main className="lab-main">
        <section className="page-head anchor lab-head" id="summary">
          <div style={{ minWidth: 0 }}>
            <div className="caps"><span className="accent">Scenario Lab</span> {!readOnly && <span className="t3">{savedKey === draftKey ? 'Saved' : savedKey ? 'Unsaved changes' : 'Not saved'}, </span>}<span className="t3">{scratch ? 'Built from scratch' : 'From this portfolio'}{currency !== 'USD' ? `, in ${currency}` : ''}{baseline ? `, frozen ${instant(baseline.asOf)}` : ''}</span></div>
            {renaming
              ? <input className="inline-edit" aria-label="Scenario name" autoFocus maxLength={120} defaultValue={title} onBlur={(e) => { setTitle(e.target.value.trim() || 'Untitled scenario'); setRenaming(false) }} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRenaming(false) }} />
              : <h1 className="scn-title">{title}<button type="button" className="edit-btn" aria-label="Edit draft name" onClick={() => setRenaming(true)}><Icon name="edit" size={16} /></button></h1>}
          </div>
          <div className="actions">
            <Button variant="ghost" icon="plus" onClick={() => setStage('home')}>New scenario</Button>
            <Button variant="ghost" icon="reset" disabled={!changes.length && !input.funding.length} onClick={() => { setChanges([]); setFunding({}); setOutcomes({}) }}>Reset</Button>
{!readOnly && <>
            {savedRef && <Button variant="ghost" icon="copy" disabled={blocked || !result?.v || saving === 'saving'} title={blocked ? 'Fix the highlighted inputs first' : 'Save these changes as a new scenario and keep the saved one'} onClick={() => void save(true)}>Save as new</Button>}
            <Button variant="primary" icon="save" disabled={(!dirty && title === (savedRef?.name ?? title)) || blocked || !result?.v || saving === 'saving'} title={blocked ? 'Fix the highlighted inputs first' : savedRef && !canUpdate ? 'Markets were added or prices refrozen, so this saves a new scenario' : undefined} onClick={() => void save()}>{saving === 'saving' ? 'Saving…' : !dirty && title === (savedRef?.name ?? title) ? 'Saved' : savedRef && canUpdate ? 'Save changes' : 'Save scenario'}</Button>
            </>}
          </div>
        </section>
        {saving && saving !== 'saving' && <Callout tone="warn" icon="alert">Not saved. {saving}</Callout>}
        <div className="lab-nav">
          <Tabs label="Scenario views" options={VIEWS} value={stage as (typeof VIEWS)[number]} onChange={setStage}
            render={(o) => <span className="row" style={{ gap: 'var(--space-2)' }}>{o}{o === 'Build' && Object.keys(errors).length > 0 && <span className="tab-flag" aria-label={`${Object.keys(errors).length} incomplete`}>{Object.keys(errors).length}</span>}</span>} />
          <AssumptionStrip scratch={scratch} added={addedCapital && Number(addedCapital) > 0 ? addedCapital : null} fee={feeLabel} asOf={baseline?.asOf ?? null} asset={currency} assumptions={input.outcomes.length} onEdit={() => setAssume(true)} />
        </div>
        {live && <LiveNotices live={live} />}
        {pending.length > 0 && <Callout icon="info">Add {pending.length === 1 ? name(pending[0]) + (side(pending[0]) ? ` (${side(pending[0])})` : '') : count(pending.length, 'instrument')} to this scenario?{' '}
          <Button size="sm" onClick={() => { void addMarkets(pending).then((ok) => ok && dismiss()) }}>Add to scenario</Button> <Button size="sm" variant="ghost" onClick={dismiss}>Dismiss</Button></Callout>}
        {newerData && <Callout icon="info">Newer portfolio data is available. This scenario keeps the start it was frozen with. <button type="button" className="link" onClick={() => setTick((t) => t + 1)}>Refresh the start</button></Callout>}
        {!pin && base?.error && <Callout tone="warn" icon="alert">The starting portfolio couldn’t be frozen. {base.error} <button type="button" className="link" onClick={refreeze}>Try again</button></Callout>}
        {result?.expired && <Callout tone="warn" icon="alert">{pin ? 'This scenario’s draft session expired after 15 minutes. Its saved frozen baseline is unchanged.' : 'The frozen starting portfolio expired.'} <button type="button" className="link" onClick={refreeze}>{pin ? 'Continue editing' : 'Freeze it again'}</button></Callout>}
        {adding?.error && <Callout tone="warn" icon="alert">The market wasn’t added. {adding.error}</Callout>}

        {stage === 'Build' && <div className="build-grid">
          <div className="build-main">
            <Card id="setup">
              <div className="card-b start-setup">
                <fieldset className="setup-f"><legend className="l">Starting portfolio</legend>
                  {live && <Seg label="Starting portfolio" options={['Current portfolio', 'Empty portfolio'] as const} value={scratch ? 'Empty portfolio' : 'Current portfolio'} onChange={(v) => { switchStart(v === 'Empty portfolio' ? 'Build from scratch' : 'This portfolio'); if (v === 'Empty portfolio') setAutoStart(true) }} />}
                  <small className="t3">{research ? `${research.example.name}: virtual capital on real markets, prices as of ${instant(baseline?.asOf ?? research.example.referenceDate)}.` : scratch ? 'No holdings: virtual capital by venue.' : !assets.length ? 'No accounts with a valuation.' : start0?.bridge.startingValue ? `Your holdings and cash on every platform, worth ${reporting(num(start0.bridge.startingValue), currency)}.` : 'Your holdings and cash on every platform.'}</small>
                </fieldset>
                {scratch ? <fieldset className="setup-f"><legend className="l">Virtual starting capital</legend>
                  {collection?.error && <Callout tone="warn" icon="alert">Your simulation workspace isn’t available. {collection.error}</Callout>}
                  <div className="row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                    {vb.map((x, i) => <label key={x.id} className="fund"><PlatformBadge p={x.venue} size={18} />
                      <select className="select" aria-label={`Virtual account ${i + 1} venue`} value={x.venue} onChange={(e) => setVb((xs) => xs.map((y, j) => (j === i ? { ...y, venue: e.target.value, asset: defaultFundingAsset(e.target.value) } : y)))}>{VENUES.map((v) => <option key={v} value={v}>{venueName(v)}</option>)}</select>
                      {fundingAssets(x.venue).length > 1 ? <select className="select" aria-label={`Virtual account ${i + 1} settlement asset`} value={x.asset}
                        onChange={(e) => setVb((xs) => xs.map((y, j) => j === i ? { ...y, asset: e.target.value } : y))}>
                        {fundingAssets(x.venue).map((asset) => <option key={asset}>{asset}</option>)}</select> : <small>{x.asset}</small>}
                      <input className="num-input" inputMode="decimal" aria-label={`Virtual account ${i + 1} starting cash`} value={x.cash} onChange={(e) => setVb((xs) => xs.map((y, j) => (j === i ? { ...y, cash: e.target.value } : y)))} />
                      {vb.length > 1 && <button type="button" className="icon-btn" aria-label={`Remove virtual account ${i + 1}`} onClick={() => setVb((xs) => xs.filter((_, j) => j !== i))}><Icon name="x" size={14} /></button>}</label>)}
                    {vb.length < 8 && <Button size="sm" variant="ghost" icon="plus" onClick={() => setVb((xs) => [...xs, { id: `v${Math.max(0, ...xs.map((y) => Number(y.id.slice(1)))) + 1}`, venue: VENUES.find((v) => !xs.some((y) => y.venue === v)) ?? 'polymarket', asset: defaultFundingAsset(VENUES.find((v) => !xs.some((y) => y.venue === v)) ?? 'polymarket'), cash: '0' }])}>Venue</Button>}
                    <Button size="sm" disabled={!vbOk || !root || base?.v === null && !base?.error} onClick={capture}>{baseline ? 'Apply' : 'Start'}</Button>
                  </div>
                  {!vbOk && <small className="t3">Enter a starting cash amount for each venue.</small>}
                </fieldset> : <fieldset className="setup-f"><legend className="l">Added virtual capital</legend>
                  <div className="row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                    {buckets.map((bk) => <label key={bk.id} className={cx('fund', funding[bk.id]?.trim() && dec(funding[bk.id]) == null && 'has-error')}><PlatformBadge p={bk.venue} size={18} />
                      <input className="num-input" inputMode="decimal" placeholder={venueName(bk.venue)} aria-label={`Added capital on ${bk.label}`} value={funding[bk.id] ?? ''} onChange={(e) => setFunding((f) => ({ ...f, [bk.id]: e.target.value }))} /></label>)}
                    <Button size="sm" variant="ghost" icon="plus" onClick={() => setHyp((h) => { const venue = VENUES.find((v) => fundingAssets(v).some((a) => assets.includes(a)) && !buckets.some((x) => x.venue === v)) ?? buckets[0]?.venue ?? 'polymarket', asset = fundingAssets(venue).find((a) => assets.includes(a)) ?? ''
                      return [...h, { id: nsId(asset, `hypothetical:${h.length + 1}`), venue, account: `scenario-${h.length + 1}`, asset, startingCapital: '' }] })}>Scenario-only account</Button>
                  </div>
                  {buckets.filter((bk) => bk.cash == null && !bk.id.includes('hypothetical:')).map((bk) => <div key={`assumed-${bk.id}`} className="row" style={{ marginTop: 'var(--space-2)' }}>
                    <label className={cx('fund', assumedCash[bk.id]?.trim() && dec(assumedCash[bk.id]) == null && 'has-error')}><PlatformBadge p={bk.venue} size={18} />
                      <input className="num-input" inputMode="decimal" placeholder="Cash" aria-label={`Cash assumed on ${venueName(bk.venue)}`} value={assumedCash[bk.id] ?? ''} onChange={(e) => setAssumedCash((f) => ({ ...f, [bk.id]: e.target.value }))} /></label>
                    <small className="t3">{venueName(bk.venue)} doesn’t report this account’s cash. Enter the cash this scenario assumes so its trades can be checked for funding.</small></div>)}
                  {hyp.map((h, i) => <div key={h.id} className="row" style={{ marginTop: 'var(--space-2)' }}>
                    <select className="select" aria-label={`Scenario-only account ${i + 1} venue`} value={h.venue} onChange={(e) => { const venue = e.target.value, asset = fundingAssets(venue).find((a) => assets.includes(a)) ?? ''
                      setHyp((xs) => xs.map((x, j) => (j === i ? { ...x, venue, asset, id: nsId(asset, `hypothetical:${j + 1}`) } : x))) }}>{VENUES.map((v) => <option key={v} value={v}>{venueName(v)}</option>)}</select>
                    <input className="num-input" inputMode="decimal" aria-label={`Scenario-only account ${i + 1} starting capital`} placeholder={`Starting ${h.asset}`} value={h.startingCapital} onChange={(e) => setHyp((xs) => xs.map((x, j) => (j === i ? { ...x, startingCapital: e.target.value } : x)))} />
                    <Button size="sm" variant="ghost" onClick={() => setHyp((xs) => xs.filter((_, j) => j !== i))}>Remove</Button>
                    <small className="t3">Scenario only: no portfolio account is created.</small></div>)}
                </fieldset>}
              </div>
            </Card>
            {!baseline ? <Card id="positions"><div className="card-b">{scratch && !base ? <div className="empty"><p>Set the virtual capital and choose Start.</p></div> : <div className="skeleton" style={{ height: 160 }} aria-busy="true" aria-label="Freezing the starting portfolio" />}</div></Card>
              : <PositionsCard changes={changes} info={info} baseline={baseline} result={shown?.v ?? null} mode={mode} onMode={setMode} errors={errors} onChanges={(fn) => setChanges(fn)} onAdd={() => setSearch(true)} scratch={scratch} asset={currency} accountOf={bucketLabel} />}
          </div>
          <CashValue r={shown?.v ?? null} busy={busy} onRetry={shown?.error ? () => setRetry((t) => t + 1) : undefined} error={shown?.error && !shown.expired ? shown.error : blocked && changes.length ? `${problems[0]}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''}` : null} asset={currency} venueOf={bucketVenue}
            onAnalyze={() => setStage('Analyze')} onCover={(bucket, amount) => { setFunding((f) => ({ ...f, [bucket]: add(dec(f[bucket] ?? '') ?? '0', amount) })); toast('Virtual capital added. No real funds are involved.') }} />
        </div>}

        {stage !== 'Compare' && stale && <p className="t3 updating" role="status" aria-live="polite">Updating for your latest changes. The figures below are from the previous version.</p>}
        {stage === 'Analyze' && (!shown?.v ? <Card><div className="card-b">{shown?.error ? <Callout tone="warn" icon="alert">Not calculated. {shown.error} {!shown.expired && <button type="button" className="link" onClick={() => setRetry((t) => t + 1)}>Try again</button>}</Callout> : blocked ? <Callout icon="info">Fix the highlighted inputs in Build to see the analysis. <button type="button" className="link" onClick={() => setStage('Build')}>Back to Build</button></Callout> : <div className="skeleton" style={{ height: 320 }} aria-busy="true" aria-label="Calculating" />}</div></Card>
          : <div aria-busy={stale}><AnalyzeView r={shown.v} asset={currency} info={info} venueOf={bucketVenue} outcomes={input.outcomes.length} onEdit={editAt} onAssumptions={() => setAssume(true)} /></div>)}

        {stage === 'Compare' && <>
          <CompareView onSections={setCompareSections} key={`${root?.kind}:${root?.id}:${savedTick}`} root={root} actual={scratch ? null : start0} info={info} onOpen={(sv, at) => void openSaved(sv, at)}
            others={scratch ? (live ? [{ root: { kind: 'portfolio', id: live.portfolioId }, label: `from ${ws.summary.name}` }] : []) : ownCollection ? [{ root: { kind: 'collection', id: ownCollection }, label: 'independent' }] : []} onEditDraft={() => setStage('Build')}
            variants={research && variantRes?.key === variantKey ? variantRes.list : research ? null : []} variantFailed={!!research && variantRes?.key === variantKey && variantRes.list === null} onRetryVariants={() => setVariantRes(null)} onOpenVariant={(key) => openVariant(key.replace(/^variant:/, ''))}
            draft={{ name: title, ev: blocked ? null : result?.v ?? null, savedId: savedRef?.id ?? null, changes: input.operations.length, scratch }} />
        </>}
      </main>
      {search && baseline && <AddMarkets holdings={heldRows} info={info} scratch={scratch} present={new Set([...changes.map((c) => c.key), ...changes.map((c) => c.instrument)])}
        onAddHeld={addHeld} busy={!!adding?.busy} error={adding?.error ?? null} onClose={() => setSearch(false)}
        onAddMarket={async (p) => { const id = p.i.canonicalOutcomeId!; setPicked((m) => new Map(m).set(id, { title: p.i.marketTitle, outcome: p.i.outcome }))
          const held = heldRows.filter((h) => h.instrument === id)
          if (held.length === 1) { addHeld([held[0].key]); return true }
          if (held.length > 1) { setAdding({ busy: false, error: "Select the holding’s account to adjust an existing position." }); return false }
          return addMarkets([id], p.i.denomination ? { [id]: p.i.denomination } : undefined) }} />}
      {assume && <Modal title="Assumptions" sub="Applied to every trade in this scenario" width={600} onClose={() => setAssume(false)} footer={<Button variant="primary" onClick={() => setAssume(false)}>Done</Button>}>
        <fieldset className="setup-f"><legend className="l">Fees on hypothetical trades</legend>
          <Seg label="Trading fees" options={['Provider estimate', 'Custom', 'Excluded'] as const} value={({ provider: 'Provider estimate', excluded: 'Excluded', rate: 'Custom' } as const)[fee.mode]}
            onChange={(v) => setFee((f) => ({ ...f, mode: ({ 'Provider estimate': 'provider', Excluded: 'excluded', Custom: 'rate' } as const)[v] }))} />
          {fee.mode === 'rate' && <label className="fund"><input className="num-input" inputMode="decimal" aria-label="Custom fee, % of notional" placeholder="% of notional" value={fee.value} aria-invalid={feeProblem} onChange={(e) => setFee((f) => ({ ...f, value: e.target.value }))} /><span className="t3">% of notional</span></label>}
          <small className="t3">{fee.mode === 'provider' ? 'Each venue’s published taker schedule for the market. Where a venue publishes none, that trade’s fee stays unknown.' : fee.mode === 'excluded' ? 'Trades are calculated before fees.' : 'A percentage of each trade’s notional, up to 10%.'}</small>
          {feeProblem && <small className="loss">Enter a percentage between 0 and 10.</small>}
        </fieldset>
        {(baseline?.rules.length ?? 0) > 0 && <fieldset className="setup-f" style={{ marginTop: 'var(--space-4)' }}><legend className="l">Outcome assumptions</legend>
          <small className="t3">Optional. Applied to the “with assumptions” settlement view only; reviewed rules stay the verified view.</small>
          <div className="assume-list">{baseline!.rules.map((rule) => <label key={rule.id} className="add-field"><span className="l">{name(rule.yes)}</span>
            <select className="select" value={outcomes[rule.id] ?? ''} onChange={(e) => setOutcomes((o) => ({ ...o, [rule.id]: e.target.value as '' | 'yes' | 'no' }))}>
              <option value="">No assumption</option><option value="yes">Assume YES wins</option><option value="no">Assume NO wins</option></select></label>)}</div>
        </fieldset>}
      </Modal>}
    </div>
  )
}
