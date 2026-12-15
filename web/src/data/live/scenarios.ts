/* Backend Scenario Lab (PR #11). The backend freezes a baseline (holdings, basis, marks, cash, reviewed rules) and owns
   every scenario calculation; this module only reads and writes its contracts. The same routes exist for an owned
   portfolio (`portfolios/:id/scenarios`, a portfolio-based scenario) and for the owner's independent simulation
   collection (`simulations/:id/scenarios`, Build from Scratch, no real position needed): `root` names which.
   - POST /baseline → frozen baseline + `baselineToken` (bound to its root, expires after 15 minutes).
   - POST /baseline/instruments { baselineToken, catalog } → the same baseline extended with selected outcomes.
   - POST /evaluate { baselineToken, input } → an unsaved draft; { scenarioId } → a saved scenario against its own
     frozen baseline (no new market fetch).
   - POST / saves the exact preview; GET / lists; PATCH /:id renames or replaces input (revision-checked);
     /:id/duplicate, /:id/delete (revision), /:id/instruments, /:id/rebase (actual), /:id/refresh-references (scratch).
   - POST /compare { scenarioIds (2–8) } → compatibility flags + each result.
   - Several native assets: one baseline per asset at one cutoff, POST /evaluate-denominations, saved under
     /denomination-scenarios (list, read, duplicate, delete, compare, Paper conversion).
   Decimal strings stay strings. A null is unavailable, never zero. */
import { backendRequest } from '../liveWorkspace'
import { ContractError } from './contracts'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown) => (typeof v === 'string' ? v : null)
const arr = (v: unknown) => (Array.isArray(v) ? v.filter(isObj) : [])
const enc = encodeURIComponent

/** Where scenarios live: an owned portfolio, or the owner's independent simulation collection. */
export type ScenarioRoot = { kind: 'portfolio' | 'collection'; id: string }
const base = (r: ScenarioRoot) => `${r.kind === 'portfolio' ? 'portfolios' : 'simulations'}/${enc(r.id)}/scenarios`
const bundles = (r: ScenarioRoot) => `${base(r)}/denomination-scenarios`

export type Fee = { mode: 'provider'; role: 'taker' | 'maker' } | { mode: 'unavailable' } | { mode: 'excluded' } | { mode: 'fixed'; value: string } | { mode: 'rate'; value: string }
export type OpKind = 'buy' | 'sell' | 'exit' | 'target_quantity' | 'buy_notional'
export interface Operation { bucket: string; instrument: string; kind: OpKind; amount?: string; price: string; fee: Fee }
/** A scenario-only bucket with its own starting capital (portfolio-based scenarios); actual accounts are untouched. */
export interface HypotheticalBucket { id: string; venue: string; account: string; asset: string; startingCapital: string }
/** A declared winner for a reviewed binary rule group: applies only to the conditional settlement view. */
export interface OutcomeAssumption { group: string; winner: 'yes' | 'no' }
export interface ScenarioInput {
  operations: Operation[]; funding: { bucket: string; added: string; withdrawn?: string; assumedCash?: string }[]; hypotheticalBuckets?: HypotheticalBucket[]
  marks: never[]; rules: never[]; constraints: never[]; outcomes: OutcomeAssumption[]
}
export const emptyInput = (): ScenarioInput => ({ operations: [], funding: [], marks: [], rules: [], constraints: [], outcomes: [] })
export interface ActualSource { mode: 'actual'; asset: string; asOf: string; accounts: string[]; catalog: string[]; publicOutcomes: never[]; local: never[] }
/** Build from Scratch: virtual funding by venue bucket in one native asset, and the selected catalog outcomes. */
export interface ScratchSource { mode: 'scratch'; asset: string; asOf: string; buckets: { id: string; venue: string; account: string; cash: string }[]; catalog: string[] }
export type Source = ActualSource | ScratchSource

export interface Bucket { id: string; venue: string; account: string; cash: string | null; pending: string | null; inventoryComplete: boolean | null }
export interface Holding { bucket: string; instrument: string; quantity: string; basis: string | null; mark: string | null; quantityKnown: boolean }
export interface BaselineInstrument { id: string; mark: string | null; markAt: string | null; lifecycle: string | null; venue: string | null; outcome: string | null; market: string | null; feeSchedule?: boolean }
/** A reviewed binary rule (exactly one of yes/no settles at one unit): the groups an outcome assumption can name. */
export interface Rule { id: string; yes: string; no: string }
export interface Baseline { token: string; source: Source; asOf: string; asset: string; buckets: Bucket[]; holdings: Holding[]; instruments: BaselineInstrument[]; rules: Rule[] }

function readBaseline(r: unknown, source: Source): Baseline {
  if (!isObj(r) || !s(r.baselineToken) || !s(r.asOf)) throw new ContractError('scenario_baseline')
  return {
    token: s(r.baselineToken)!, source: (isObj(r.baselineSource) ? r.baselineSource : source) as unknown as Source, asOf: s(r.asOf)!, asset: s(r.asset) ?? source.asset,
    buckets: arr(r.buckets).map((b) => ({ id: s(b.id) ?? '', venue: s(b.venue) ?? '', account: s(b.account) ?? '', cash: s(b.cash), pending: s(b.pending), inventoryComplete: typeof b.inventoryComplete === 'boolean' ? b.inventoryComplete : null })),
    holdings: arr(r.holdings).map((h) => ({ bucket: s(h.bucket) ?? '', instrument: s(h.instrument) ?? '', quantity: s(h.quantity) ?? '0', basis: s(h.basis), mark: s(h.mark), quantityKnown: h.quantityKnown !== false })),
    instruments: [...arr(r.instruments), ...arr(r.publicInstruments)].map((i) => ({ id: s(i.id) ?? '', mark: s(i.mark), markAt: s(i.markAt), lifecycle: s(i.lifecycle), venue: s(i.venue) ?? s(i.provider), outcome: s(i.outcome), market: s(i.market), feeSchedule: isObj(i.feeSchedule) })),
    rules: arr(r.rules).flatMap((x) => (s(x.id) && s(x.yes) && s(x.no) ? [{ id: s(x.id)!, yes: s(x.yes)!, no: s(x.no)! }] : [])),
  }
}
export async function previewBaseline(root: ScenarioRoot, source: Source, transport: typeof fetch = fetch): Promise<Baseline> {
  return readBaseline(await backendRequest(`${base(root)}/baseline`, source, transport), source)
}
/** Adds catalog outcomes to a draft's frozen baseline, keeping its holdings, cash and marks (a new token). */
export async function extendBaseline(root: ScenarioRoot, b: Baseline, catalog: string[], transport: typeof fetch = fetch): Promise<Baseline> {
  return readBaseline(await backendRequest(`${base(root)}/baseline/instruments`, { baselineToken: b.token, catalog }, transport), b.source)
}

export interface Evaluation {
  status: 'calculated' | 'partial' | 'underfunded' | string; asset: string; baselineAsOf: string
  /** Whether the scenario starts from actual holdings or from an empty portfolio with virtual capital. */
  mode?: 'actual' | 'scratch' | null
  availability: Record<string, string | boolean>
  bridge: { startingValue: string | null; withdrawnCapital?: string | null; addedCapital: string | null; executionEffect: string | null; fees: string | null; remarkEffect: string | null; endingValue: string | null; normalizedChange: string | null }
  funding: { bucket: string; startingCash: string | null; purchases: string | null; grossSales: string | null; fees: string | null; endingCash: string | null; shortfall: string | null; nativeShortfall?: string | null }[]
  operations: { bucket: string; instrument: string; delta: string | null; notional: string | null; feeAmount: string | null; feeStatus: string | null; realized: string | null; nativeAmounts?: { notional: string | null; feeAmount: string | null } }[]
  positions: { bucket: string; instrument: string; initialQuantity: string | null; initialValue?: string | null; initialBasis?: string | null; quantity: string | null; mark: string | null; value: string | null; basis: string | null; unrealized: string | null; resolvesAt?: string | null }[]
  settlement: { before: Range; verified: Range; conditional: Range }
  additionalCapitalRequired: string | null; knownAdditionalCapitalRequired: string | null
}
/** A settlement view: its authority (reviewed rules or scenario assumptions), coverage and cash-inclusive range. */
export type Range = { authority: string | null; coverage: string | null; worst: string | null; best: string | null; status: string | null
  /** Settlement payout of the open positions alone (no cash), when the backend could bound it. */
  payoutWorst: string | null; payoutBest: string | null
  /** Payoffs by reviewed market and canonical event from the same rules (null when the backend sent none). */
  payoffs: Payoffs | null }
export type Winner = 'yes' | 'no'
export type Coverage = 'complete' | 'partial' | 'unavailable'
/** A limitation the backend names (unknown quantity or basis, a holding without a reviewed market, missing conversion,
 *  a rule-incomplete or too-large constraint component, incomplete inventory). */
export type PayoffGap = string
export interface Payoffs {
  status: 'available' | 'partial' | 'unavailable'
  gaps: PayoffGap[]
  markets: { id: string; event: string; yes: string; no: string; basis: string | null; coverage: Coverage
    outcomes: { winner: Winner; payout: string | null; pnl: string | null; feasible: boolean | null }[] }[]
  /** Each canonical event across every venue and asset. worst/best are present only when `coverage` is complete. */
  events: { id: string; markets: string[]; basis: string | null; coverage: Coverage; gaps: PayoffGap[]; unsupported: string[]
    worstPayout: string | null; bestPayout: string | null; worstPnl: string | null; bestPnl: string | null }[]
  exclusions: { left: string; right: string; combinations: [Winner, Winner][] }[]
  constraints: { left: string; right: string; kind: string }[]
}
const winner = (v: unknown): Winner | null => (v === 'yes' || v === 'no' ? v : null)
const coverage = (v: unknown): Coverage => (v === 'complete' || v === 'partial' ? v : 'unavailable')
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
export function readPayoffs(v: unknown): Payoffs | null {
  if (!isObj(v) || !['available', 'partial', 'unavailable'].includes(String(v.status))) return null
  return { status: v.status as Payoffs['status'], gaps: strings(v.gaps),
    markets: arr(v.markets).flatMap((m) => (s(m.id) && s(m.yes) && s(m.no) ? [{ id: s(m.id)!, event: s(m.event) ?? s(m.id)!, yes: s(m.yes)!, no: s(m.no)!, basis: s(m.basis), coverage: coverage(m.coverage),
      outcomes: arr(m.outcomes).flatMap((o) => (winner(o.winner) ? [{ winner: winner(o.winner)!, payout: s(o.payout), pnl: s(o.pnl), feasible: typeof o.feasible === 'boolean' ? o.feasible : null }] : [])) }] : [])),
    events: arr(v.events).flatMap((e) => {
      if (!s(e.id)) return []
      const cov = coverage(e.coverage)
      // A range is read only for a complete event; anything else is withheld, never shown as the event's result.
      const ok = cov === 'complete'
      return [{ id: s(e.id)!, markets: strings(e.markets), basis: s(e.basis), coverage: cov, gaps: strings(e.gaps), unsupported: strings(e.unsupported),
        worstPayout: ok ? s(e.worstPayout) : null, bestPayout: ok ? s(e.bestPayout) : null, worstPnl: ok ? s(e.worstPnl) : null, bestPnl: ok ? s(e.bestPnl) : null }]
    }),
    exclusions: arr(v.exclusions).flatMap((x) => (s(x.left) && s(x.right) && Array.isArray(x.combinations) ? [{ left: s(x.left)!, right: s(x.right)!,
      combinations: x.combinations.flatMap((c) => (Array.isArray(c) && winner(c[0]) && winner(c[1]) ? [[c[0], c[1]] as [Winner, Winner]] : [])) }] : [])),
    constraints: arr(v.constraints).flatMap((c) => (s(c.left) && s(c.right) && s(c.kind) ? [{ left: s(c.left)!, right: s(c.right)!, kind: s(c.kind)! }] : [])) }
}
const pay = (v: unknown) => (isObj(v) ? s(v.payout) : s(v))
const range = (m: unknown): Range => {
  const o = isObj(m) ? m : {}, c = isObj(o.cashInclusive) ? o.cashInclusive : null, res = isObj(o.result) ? o.result : null
  return { authority: s(o.authority), coverage: s(o.coverage), worst: s(c?.worst), best: s(c?.best), status: s(res?.status), payoutWorst: pay(res?.worst), payoutBest: pay(res?.best), payoffs: readPayoffs(o.payoffs) }
}
export function readEvaluation(r: unknown): Evaluation {
  if (!isObj(r) || !s(r.status) || !isObj(r.bridge)) throw new ContractError('scenario_evaluation')
  const b = r.bridge, st = isObj(r.settlement) ? r.settlement : {}
  return {
    status: s(r.status)!, asset: s(r.asset) ?? '', baselineAsOf: s(r.baselineAsOf) ?? '', mode: r.mode === 'actual' || r.mode === 'scratch' ? r.mode : null,
    availability: isObj(r.availability) ? (r.availability as Record<string, string | boolean>) : {},
    bridge: { startingValue: s(b.startingValue), withdrawnCapital: s(b.withdrawnCapital), addedCapital: s(b.addedCapital), executionEffect: s(b.executionEffect), fees: s(b.fees), remarkEffect: s(b.remarkEffect), endingValue: s(b.endingValue), normalizedChange: s(b.normalizedChange) },
    funding: arr(r.funding).map((f) => ({ bucket: s(f.bucket) ?? '', startingCash: s(f.actualOrScratchStartingCash), purchases: s(f.purchases), grossSales: s(f.grossSales), fees: s(f.fees), endingCash: s(f.endingCash), shortfall: s(f.shortfall) })),
    operations: arr(r.operations).map((o) => ({ bucket: s(o.bucket) ?? '', instrument: s(o.instrument) ?? '', delta: s(o.delta), notional: s(o.notional), feeAmount: s(o.feeAmount), feeStatus: s(o.feeStatus), realized: s(o.realized) })),
    positions: arr(r.positions).map((p) => ({ bucket: s(p.bucket) ?? '', instrument: s(p.instrument) ?? '', initialQuantity: s(p.initialQuantity), initialValue: s(p.initialValue), initialBasis: s(p.initialBasis),
      quantity: s(p.quantity), mark: s(p.mark), value: s(p.value), basis: s(p.basis), unrealized: s(p.unrealized), resolvesAt: s(p.resolvesAt) })),
    settlement: { before: range(st.before), verified: range(st.verified), conditional: range(st.conditional) },
    additionalCapitalRequired: s(r.additionalCapitalRequired), knownAdditionalCapitalRequired: s(r.knownAdditionalCapitalRequired),
  }
}

export async function evaluateDraft(root: ScenarioRoot, baselineToken: string, input: ScenarioInput, transport: typeof fetch = fetch) {
  return readEvaluation(await backendRequest(`${base(root)}/evaluate`, { baselineToken, input }, transport))
}
export async function evaluateSaved(root: ScenarioRoot, scenarioId: string, transport: typeof fetch = fetch) {
  return readEvaluation(await backendRequest(`${base(root)}/evaluate`, { scenarioId }, transport))
}
export interface SavedScenario { id: string; name: string; revision: number; updatedAt: string | null; mode?: 'actual' | 'scratch' | null }
const savedOf = (r: unknown, name?: string): SavedScenario => {
  if (!isObj(r) || !s(r.id)) throw new ContractError('scenario')
  const src = isObj(r.source) ? r.source : null
  return { id: s(r.id)!, name: s(r.name) ?? name ?? 'Untitled', revision: typeof r.revision === 'number' ? r.revision : 1, updatedAt: s(r.updatedAt),
    mode: src?.mode === 'actual' || src?.mode === 'scratch' ? src.mode : null }
}
export async function saveScenario(root: ScenarioRoot, name: string, b: Baseline, input: ScenarioInput, transport: typeof fetch = fetch): Promise<SavedScenario> {
  return savedOf(await backendRequest(base(root), { name, source: b.source, input, baselineToken: b.token }, transport), name)
}
export async function listScenarios(root: ScenarioRoot, transport: typeof fetch = fetch): Promise<SavedScenario[]> {
  const r = await backendRequest(base(root), undefined, transport)
  if (!isObj(r) || !Array.isArray(r.items)) throw new ContractError('scenarios')
  return arr(r.items).flatMap((x) => (s(x.id) ? [savedOf(x)] : []))
}
/** The saved scenario itself (its frozen source and input), to reopen it as a draft. */
export async function readScenario(root: ScenarioRoot, id: string, transport: typeof fetch = fetch) {
  const r = await backendRequest(`${base(root)}/${enc(id)}`, undefined, transport)
  if (!isObj(r) || !isObj(r.source) || !isObj(r.input)) throw new ContractError('scenario')
  return { ...savedOf(r), source: r.source as unknown as Source, input: r.input as unknown as ScenarioInput }
}
export const renameScenario = async (root: ScenarioRoot, id: string, revision: number, name: string, t: typeof fetch = fetch) =>
  savedOf(await backendRequest(`${base(root)}/${enc(id)}`, { revision, name }, t, 'PATCH'), name)
export const duplicateScenario = async (root: ScenarioRoot, id: string, name: string, t: typeof fetch = fetch) =>
  savedOf(await backendRequest(`${base(root)}/${enc(id)}/duplicate`, { name }, t), name)
export async function deleteScenario(root: ScenarioRoot, id: string, revision: number, t: typeof fetch = fetch) {
  await backendRequest(`${base(root)}/${enc(id)}/delete`, { revision }, t)
}
/** Scratch only: re-captures the scenario's selected references at a new cutoff, keeping its funding and input. */
export const refreshScenarioReferences = async (root: ScenarioRoot, id: string, revision: number, asOf: string, t: typeof fetch = fetch) =>
  savedOf(await backendRequest(`${base(root)}/${enc(id)}/refresh-references`, { revision, asOf }, t))

/* Rebase (actual baselines): preview the portfolio's scope at a new cutoff, then confirm with the returned token and
   the unchanged revision. A copy name keeps the original. */
export interface RebasePreview { token: string; changed: boolean; result: Evaluation | null; limitation: string | null
  conflicts: { operationIndex: number; instrument: string; reason: string }[]; changes: Record<string, number> }
export async function previewRebase(root: ScenarioRoot, id: string, revision: number, asOf: string, t: typeof fetch = fetch): Promise<RebasePreview> {
  const r = await backendRequest(`${base(root)}/${enc(id)}/rebase`, { revision, asOf }, t)
  if (!isObj(r) || !s(r.previewToken)) throw new ContractError('scenario_rebase')
  const ch = isObj(r.changes) ? r.changes : {}
  return { token: s(r.previewToken)!, changed: r.changed === true, result: r.result ? readEvaluation(r.result) : null, limitation: s(r.limitation),
    conflicts: arr(r.conflicts).map((c) => ({ operationIndex: typeof c.operationIndex === 'number' ? c.operationIndex : -1, instrument: s(c.instrument) ?? '', reason: s(c.reason) ?? 'conflict' })),
    changes: Object.fromEntries(Object.entries(ch).map(([k, v]) => [k, Array.isArray(v) ? v.length : typeof v === 'number' ? v : isObj(v) ? Object.keys(v).length : 0])) }
}
export const confirmRebase = async (root: ScenarioRoot, id: string, revision: number, asOf: string, previewToken: string, copyName?: string, t: typeof fetch = fetch) =>
  savedOf(await backendRequest(`${base(root)}/${enc(id)}/rebase`, { revision, asOf, previewToken, ...(copyName ? { copyName } : {}) }, t))

export interface Comparison { compatibility: Record<string, boolean | string>; items: { id: string; name: string; result: Evaluation }[] }
export async function compareScenarios(root: ScenarioRoot, ids: string[], transport: typeof fetch = fetch): Promise<Comparison> {
  const r = await backendRequest(`${base(root)}/compare`, { scenarioIds: ids }, transport)
  if (!isObj(r) || !isObj(r.compatibility)) throw new ContractError('scenario_compare')
  return { compatibility: r.compatibility as Record<string, boolean | string>, items: arr(r.items).map((i) => ({ id: s(i.id) ?? '', name: s(i.name) ?? '', result: readEvaluation(i.result) })) }
}

/* ── Several native assets (denomination bundles) ──
   Each component is one asset's own scenario (its own accounts, funding and settlement); the reporting view converts
   each component's figures at the backend's FX references, and joint settlement across assets stays unavailable. */
export interface DenominationResult {
  currency: string; startingValue: string | null; endingValue: string | null; investmentGain: string | null; fees: string | null
  rates: { asset: string; rate: string | null; availability: string | null }[]
  components: Evaluation[]; jointSettlement: string | null; digest: string | null
  /** One settlement enumeration across every asset, in the reporting currency (start, verified and with assumptions). */
  joint: { before: JointRange; verified: JointRange; conditional: JointRange } | null
  /** Payoffs by market and canonical event across every asset, consolidated by the backend in the reporting currency. */
  payoffs: { before: Payoffs | null; verified: Payoffs | null; conditional: Payoffs | null } | null
}
/** A cash-inclusive settlement range across assets; `status` exact or no_open_exposure carries values, unavailable a reason. */
export interface JointRange { status: string | null; reason: string | null; worst: string | null; best: string | null; payoutWorst: string | null; payoutBest: string | null; cash: string | null }
const jointRange = (v: unknown): JointRange => { const o = isObj(v) ? v : {}
  return { status: s(o.status), reason: s(o.reason), worst: s(o.worst), best: s(o.best), payoutWorst: s(o.payoutWorst), payoutBest: s(o.payoutBest), cash: s(o.cash) } }
function readDenominations(r: unknown): DenominationResult {
  if (!isObj(r) || !Array.isArray(r.components)) throw new ContractError('denomination_evaluation')
  const rep = isObj(r.reporting) ? r.reporting : {}, refs = isObj(rep.references) ? rep.references : {}
  const joint = isObj(r.jointSettlement) ? r.jointSettlement : {}
  return { currency: s(rep.currency) ?? 'USD', startingValue: s(rep.startingValue), endingValue: s(rep.endingValue), investmentGain: s(rep.investmentGain), fees: s(rep.fees),
    rates: Object.entries(refs).map(([asset, v]) => ({ asset, rate: isObj(v) ? s(v.rate) : null, availability: isObj(v) ? s(v.availability) : null })),
    components: (r.components as unknown[]).map(readEvaluation), jointSettlement: s(joint.status) === 'unavailable' ? s(joint.reason) : s(joint.status), digest: s(r.previewDigest),
    joint: isObj(joint.verified) ? { before: jointRange(joint.before), verified: jointRange(joint.verified), conditional: jointRange(joint.conditional) } : null,
    payoffs: isObj(rep.payoffs) ? { before: readPayoffs(rep.payoffs.before), verified: readPayoffs(rep.payoffs.verified), conditional: readPayoffs(rep.payoffs.conditional) } : null }
}
export interface Component { baselineToken: string; input: ScenarioInput }
export const evaluateDenominations = async (root: ScenarioRoot, components: Component[], t: typeof fetch = fetch) =>
  readDenominations(await backendRequest(`${base(root)}/evaluate-denominations`, { components }, t))
export async function saveBundle(root: ScenarioRoot, name: string, components: Component[], previewDigest: string, t: typeof fetch = fetch): Promise<SavedScenario> {
  return savedOf(await backendRequest(bundles(root), { name, components, previewDigest }, t), name)
}
export async function listBundles(root: ScenarioRoot, t: typeof fetch = fetch): Promise<SavedScenario[]> {
  const r = await backendRequest(bundles(root), undefined, t)
  if (!isObj(r) || !Array.isArray(r.items)) throw new ContractError('denomination_scenarios')
  return arr(r.items).flatMap((x) => (s(x.id) ? [savedOf(x)] : []))
}
/** A saved bundle re-evaluated against its own frozen component baselines. */
/** A saved scenario. With `currency`, the backend re-expresses its result in that reporting currency at the
 *  scenario's own frozen cutoff; the saved scenario is unchanged. */
export async function readBundle(root: ScenarioRoot, id: string, currency?: string, t: typeof fetch = fetch) {
  const r = await backendRequest(`${bundles(root)}/${enc(id)}${currency ? '?' + new URLSearchParams({ currency }) : ''}`, undefined, t)
  if (!isObj(r) || !isObj(r.result)) throw new ContractError('denomination_scenario')
  const frozen = isObj(r.frozen) ? r.frozen : {}
  return { ...savedOf(r), result: readDenominations(r.result),
    inputs: arr(frozen.components).map((c) => (isObj(c.input) ? c.input : emptyInput()) as unknown as ScenarioInput),
    /** The saved scenario's own instruments (from its frozen baselines), so its markets are described even when the
     *  scenario being edited doesn't hold them. */
    instruments: arr(frozen.components).flatMap((c) => arr(isObj(c.baseline) ? c.baseline.instruments : [])).flatMap((i) => (s(i.id) ? [{ id: s(i.id)!, market: s(i.market), event: s(i.event), outcome: s(i.outcome) }] : [])) }
}
/** Renames a saved scenario; its frozen components and result stay exactly as saved. */
export const renameBundle = async (root: ScenarioRoot, id: string, revision: number, name: string, t: typeof fetch = fetch) =>
  savedOf(await backendRequest(`${bundles(root)}/${enc(id)}`, { revision, name }, t, 'PATCH'), name)
/** Rebase a saved scenario onto the portfolio at a new cutoff: preview, then confirm with the token at the same revision. */
export async function previewBundleRebase(root: ScenarioRoot, id: string, revision: number, asOf: string, t: typeof fetch = fetch) {
  const r = await backendRequest(`${bundles(root)}/${enc(id)}/rebase`, { revision, asOf }, t)
  if (!isObj(r)) throw new ContractError('denomination_rebase')
  return { token: s(r.previewToken), conflict: s(r.conflict), result: isObj(r.result) ? readDenominations(r.result) : null,
    changes: arr(r.changes).map((c) => ({ asset: s(c.asset) ?? '', counts: Object.fromEntries(Object.entries(c).flatMap(([k, v]) => (Array.isArray(v) ? (v.length ? [[k, v.length]] : []) : v === true ? [[k, 1]] : []))) as Record<string, number> })) }
}
export const confirmBundleRebase = async (root: ScenarioRoot, id: string, revision: number, previewToken: string, t: typeof fetch = fetch) =>
  savedOf(await backendRequest(`${bundles(root)}/${enc(id)}/rebase`, { revision, previewToken }, t))
export const duplicateBundle = async (root: ScenarioRoot, id: string, name: string, t: typeof fetch = fetch) =>
  savedOf(await backendRequest(`${bundles(root)}/${enc(id)}/duplicate`, { name }, t), name)
export async function deleteBundle(root: ScenarioRoot, id: string, revision: number, t: typeof fetch = fetch) {
  await backendRequest(`${bundles(root)}/${enc(id)}/delete`, { revision }, t)
}
/** Reopens a saved scenario for editing: each component's saved frozen baseline as a draft baseline (no recapture). */
export async function reopenBundle(root: ScenarioRoot, id: string, t: typeof fetch = fetch) {
  const r = await backendRequest(`${bundles(root)}/${enc(id)}/draft`, {}, t)
  if (!isObj(r) || !s(r.id) || !Array.isArray(r.components)) throw new ContractError('denomination_draft')
  return { ...savedOf(r), components: arr(r.components).map((c) => {
    const src = isObj(c.baseline) && isObj(c.baseline.baselineSource) ? (c.baseline.baselineSource as unknown as Source) : null
    if (!src) throw new ContractError('denomination_draft')
    return { asset: s(c.asset) ?? src.asset, input: (isObj(c.input) ? c.input : emptyInput()) as unknown as ScenarioInput, baseline: readBaseline(c.baseline, src) }
  }) }
}
/** Replaces a saved scenario's per-asset inputs against its own frozen baselines (revision-checked). */
export const updateBundle = async (root: ScenarioRoot, id: string, revision: number, inputs: Record<string, ScenarioInput>, t: typeof fetch = fetch) =>
  savedOf(await backendRequest(`${bundles(root)}/${enc(id)}`, { revision, inputs }, t, 'PATCH'))
export interface BundleComparison { compatibleAssets: boolean; sameReporting: boolean; items: { id: string; name: string; result: DenominationResult }[] }
export async function compareBundles(root: ScenarioRoot, ids: string[], t: typeof fetch = fetch): Promise<BundleComparison> {
  const r = await backendRequest(`${bundles(root)}/compare`, { scenarioIds: ids }, t)
  if (!isObj(r)) throw new ContractError('denomination_compare')
  return { compatibleAssets: r.compatibleAssets === true, sameReporting: r.sameReportingAssumptions === true,
    items: arr(r.items).map((i) => ({ id: s(i.id) ?? '', name: s(i.name) ?? '', result: readDenominations(i.result) })) }
}

/* ── Scenario to Paper: preview then confirm a new paper portfolio from a saved scenario's (or bundle's) frozen result ──
     POST …/:scenarioId/paper/preview  { name, inception, clientId, revision, refreshReferences? }
     POST …/paper/confirm               (same body + previewDigest) → the new paper portfolio
   With refreshReferences the backend takes fresh eligible venue quotes at a new inception; otherwise it uses the
   scenario's eligible frozen references. The new portfolio's records are hypothetical_paper. */
export interface PaperConversionRequest { name: string; inception: string; clientId: string; revision: number; refreshReferences?: boolean }
export interface PaperConversionPreview { digest: string; inception: string; methodology: string; totals: { asset: string; cash: string; positions: string; value: string }[]; holdings: number }
const paperPath = (root: ScenarioRoot, id: string, bundle: boolean) => `${bundle ? bundles(root) : base(root)}/${enc(id)}/paper`
export async function previewScenarioPaper(root: ScenarioRoot, scenarioId: string, req: PaperConversionRequest, bundle = false, transport: typeof fetch = fetch): Promise<PaperConversionPreview> {
  const r = await backendRequest(`${paperPath(root, scenarioId, bundle)}/preview`, req, transport)
  if (!isObj(r) || typeof r.previewDigest !== 'string' || r.previewDigest.length !== 64) throw new ContractError('paper_preview')
  return { digest: r.previewDigest, inception: s(r.inception) ?? req.inception, methodology: s(r.methodology) ?? 'unknown', holdings: Array.isArray(r.holdings) ? r.holdings.length : 0,
    totals: arr(r.nativeTotals).flatMap((t) => (s(t.asset) && s(t.cash) && s(t.positions) && s(t.value) ? [{ asset: s(t.asset)!, cash: s(t.cash)!, positions: s(t.positions)!, value: s(t.value)! }] : [])) }
}
export async function confirmScenarioPaper(root: ScenarioRoot, scenarioId: string, req: PaperConversionRequest & { previewDigest: string }, bundle = false, transport: typeof fetch = fetch): Promise<{ id: string; name: string }> {
  const r = await backendRequest(`${paperPath(root, scenarioId, bundle)}/confirm`, req, transport)
  const p = isObj(r) && isObj(r.portfolio) ? r.portfolio : r
  if (!isObj(p) || !s(p.id)) throw new ContractError('paper_confirm')
  return { id: s(p.id)!, name: s(p.name) ?? req.name }
}

/* ── Underlying stress (portfolio): contractual payoff of reviewed underlying-mapped markets under stated hypothetical
   underlying prices. Not a forecast; the spot is an analytical reference. ── */
export interface StressResult { id: string; underlying: string; spot: { rate: string | null; observedAt: string | null; source: string | null }; mappings: number
  scenarios: { label: string; currency: string; worst: string | null; best: string | null; worstNetOfBasis: string | null; bestNetOfBasis: string | null; incomplete: string[] }[] }
export async function runUnderlyingStress(portfolioId: string, underlying: string, scenarios: { label: string; terminal: string }[], t: typeof fetch = fetch): Promise<StressResult> {
  const r = await backendRequest(`portfolios/${enc(portfolioId)}/analytics/underlying-stress`, { underlying, scenarios: scenarios.map((x) => ({ ...x, path: 'monotonic' })) }, t)
  if (!isObj(r) || !s(r.id)) throw new ContractError('underlying_stress')
  const sp = isObj(r.spot) ? r.spot : {}
  return { id: s(r.id)!, underlying: s(r.underlying) ?? underlying, spot: { rate: s(sp.rate), observedAt: s(sp.observedAt), source: s(sp.source) }, mappings: Array.isArray(r.mappings) ? r.mappings.length : 0,
    scenarios: arr(r.consolidated).map((c) => ({ label: s(c.label) ?? '', currency: s(c.currency) ?? 'USD', worst: s(c.worst), best: s(c.best), worstNetOfBasis: s(c.worstNetOfBasis), bestNetOfBasis: s(c.bestNetOfBasis),
      incomplete: [...(Array.isArray(c.financialIncomplete) ? c.financialIncomplete : []), ...(Array.isArray(c.fxIncomplete) ? c.fxIncomplete : [])].map(String) })) }
}
