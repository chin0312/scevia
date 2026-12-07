/* Backend Scenario Lab (PR #11 `/portfolios/:id/scenarios`). The backend freezes a baseline (holdings, basis, marks,
   cash, reviewed rules) and owns every scenario calculation; this module only reads and writes its contracts.
   - POST /baseline → frozen baseline + `baselineToken` (portfolio-bound, expires after 15 minutes).
   - POST /evaluate { baselineToken, input } → result for an unsaved draft; { scenarioId } → a saved scenario re-evaluated
     against its own frozen baseline (no new market fetch).
   - POST / { name, source, input, baselineToken } saves the exact preview. GET / lists; GET /:id reads.
   - POST /compare { scenarioIds (2–8) } → compatibility flags + each result.
   Decimal strings stay strings. A null is unavailable, never zero. */
import { backendRequest } from '../liveWorkspace'
import { ContractError } from './contracts'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown) => (typeof v === 'string' ? v : null)
const arr = (v: unknown) => (Array.isArray(v) ? v.filter(isObj) : [])
const base = (portfolioId: string) => `portfolios/${encodeURIComponent(portfolioId)}/scenarios`

export type Fee = { mode: 'unavailable' } | { mode: 'excluded' } | { mode: 'fixed'; value: string } | { mode: 'rate'; value: string }
export type OpKind = 'buy' | 'sell' | 'exit' | 'target_quantity' | 'buy_notional'
export interface Operation { bucket: string; instrument: string; kind: OpKind; amount?: string; price: string; fee: Fee }
export interface ScenarioInput { operations: Operation[]; funding: { bucket: string; added: string }[]; marks: never[]; rules: never[]; constraints: never[]; outcomes: never[] }
export const emptyInput = (): ScenarioInput => ({ operations: [], funding: [], marks: [], rules: [], constraints: [], outcomes: [] })
export interface ActualSource { mode: 'actual'; asset: string; asOf: string; accounts: string[]; catalog: string[]; publicOutcomes: never[]; local: never[] }

export interface Bucket { id: string; venue: string; account: string; cash: string | null; pending: string | null; inventoryComplete: boolean | null }
export interface Holding { bucket: string; instrument: string; quantity: string; basis: string | null; mark: string | null; quantityKnown: boolean }
export interface BaselineInstrument { id: string; mark: string | null; lifecycle: string | null; venue: string | null; outcome: string | null }
export interface Baseline { token: string; source: ActualSource; asOf: string; asset: string; buckets: Bucket[]; holdings: Holding[]; instruments: BaselineInstrument[] }

export async function previewBaseline(portfolioId: string, source: ActualSource, transport: typeof fetch = fetch): Promise<Baseline> {
  const r = await backendRequest(`${base(portfolioId)}/baseline`, source, transport)
  if (!isObj(r) || !s(r.baselineToken) || !s(r.asOf)) throw new ContractError('scenario_baseline')
  return {
    token: s(r.baselineToken)!, source: (isObj(r.baselineSource) ? r.baselineSource : source) as unknown as ActualSource, asOf: s(r.asOf)!, asset: s(r.asset) ?? source.asset,
    buckets: arr(r.buckets).map((b) => ({ id: s(b.id) ?? '', venue: s(b.venue) ?? '', account: s(b.account) ?? '', cash: s(b.cash), pending: s(b.pending), inventoryComplete: typeof b.inventoryComplete === 'boolean' ? b.inventoryComplete : null })),
    holdings: arr(r.holdings).map((h) => ({ bucket: s(h.bucket) ?? '', instrument: s(h.instrument) ?? '', quantity: s(h.quantity) ?? '0', basis: s(h.basis), mark: s(h.mark), quantityKnown: h.quantityKnown !== false })),
    instruments: [...arr(r.instruments), ...arr(r.publicInstruments)].map((i) => ({ id: s(i.id) ?? '', mark: s(i.mark), lifecycle: s(i.lifecycle), venue: s(i.venue) ?? s(i.provider), outcome: s(i.outcome) })),
  }
}

export interface Evaluation {
  status: 'calculated' | 'partial' | 'underfunded' | string; asset: string; baselineAsOf: string
  availability: Record<string, string | boolean>
  bridge: { startingValue: string | null; addedCapital: string | null; executionEffect: string | null; fees: string | null; remarkEffect: string | null; endingValue: string | null; normalizedChange: string | null }
  funding: { bucket: string; startingCash: string | null; purchases: string | null; grossSales: string | null; fees: string | null; endingCash: string | null; shortfall: string | null }[]
  operations: { bucket: string; instrument: string; delta: string | null; notional: string | null; feeAmount: string | null; feeStatus: string | null; realized: string | null }[]
  positions: { bucket: string; instrument: string; initialQuantity: string | null; quantity: string | null; mark: string | null; value: string | null; basis: string | null; unrealized: string | null }[]
  settlement: { verified: Range; conditional: Range }
  additionalCapitalRequired: string | null; knownAdditionalCapitalRequired: string | null
}
type Range = { coverage: string | null; worst: string | null; best: string | null; status: string | null }
const range = (m: unknown): Range => {
  const o = isObj(m) ? m : {}, c = isObj(o.cashInclusive) ? o.cashInclusive : null, res = isObj(o.result) ? o.result : null
  return { coverage: s(o.coverage), worst: s(c?.worst), best: s(c?.best), status: s(res?.status) }
}
export function readEvaluation(r: unknown): Evaluation {
  if (!isObj(r) || !s(r.status) || !isObj(r.bridge)) throw new ContractError('scenario_evaluation')
  const b = r.bridge, st = isObj(r.settlement) ? r.settlement : {}
  return {
    status: s(r.status)!, asset: s(r.asset) ?? '', baselineAsOf: s(r.baselineAsOf) ?? '',
    availability: isObj(r.availability) ? (r.availability as Record<string, string | boolean>) : {},
    bridge: { startingValue: s(b.startingValue), addedCapital: s(b.addedCapital), executionEffect: s(b.executionEffect), fees: s(b.fees), remarkEffect: s(b.remarkEffect), endingValue: s(b.endingValue), normalizedChange: s(b.normalizedChange) },
    funding: arr(r.funding).map((f) => ({ bucket: s(f.bucket) ?? '', startingCash: s(f.actualOrScratchStartingCash), purchases: s(f.purchases), grossSales: s(f.grossSales), fees: s(f.fees), endingCash: s(f.endingCash), shortfall: s(f.shortfall) })),
    operations: arr(r.operations).map((o) => ({ bucket: s(o.bucket) ?? '', instrument: s(o.instrument) ?? '', delta: s(o.delta), notional: s(o.notional), feeAmount: s(o.feeAmount), feeStatus: s(o.feeStatus), realized: s(o.realized) })),
    positions: arr(r.positions).map((p) => ({ bucket: s(p.bucket) ?? '', instrument: s(p.instrument) ?? '', initialQuantity: s(p.initialQuantity), quantity: s(p.quantity), mark: s(p.mark), value: s(p.value), basis: s(p.basis), unrealized: s(p.unrealized) })),
    settlement: { verified: range(st.verified), conditional: range(st.conditional) },
    additionalCapitalRequired: s(r.additionalCapitalRequired), knownAdditionalCapitalRequired: s(r.knownAdditionalCapitalRequired),
  }
}

export async function evaluateDraft(portfolioId: string, baselineToken: string, input: ScenarioInput, transport: typeof fetch = fetch) {
  return readEvaluation(await backendRequest(`${base(portfolioId)}/evaluate`, { baselineToken, input }, transport))
}
export async function evaluateSaved(portfolioId: string, scenarioId: string, transport: typeof fetch = fetch) {
  return readEvaluation(await backendRequest(`${base(portfolioId)}/evaluate`, { scenarioId }, transport))
}
export interface SavedScenario { id: string; name: string; revision: number; updatedAt: string | null }
export async function saveScenario(portfolioId: string, name: string, b: Baseline, input: ScenarioInput, transport: typeof fetch = fetch): Promise<SavedScenario> {
  const r = await backendRequest(base(portfolioId), { name, source: b.source, input, baselineToken: b.token }, transport)
  if (!isObj(r) || !s(r.id)) throw new ContractError('scenario')
  return { id: s(r.id)!, name: s(r.name) ?? name, revision: typeof r.revision === 'number' ? r.revision : 1, updatedAt: s(r.updatedAt) }
}
export async function listScenarios(portfolioId: string, transport: typeof fetch = fetch): Promise<SavedScenario[]> {
  const r = await backendRequest(base(portfolioId), undefined, transport)
  if (!isObj(r) || !Array.isArray(r.items)) throw new ContractError('scenarios')
  return arr(r.items).flatMap((x) => (s(x.id) ? [{ id: s(x.id)!, name: s(x.name) ?? 'Untitled', revision: typeof x.revision === 'number' ? x.revision : 1, updatedAt: s(x.updatedAt) }] : []))
}
export interface Comparison { compatibility: Record<string, boolean | string>; items: { id: string; name: string; result: Evaluation }[] }
export async function compareScenarios(portfolioId: string, ids: string[], transport: typeof fetch = fetch): Promise<Comparison> {
  const r = await backendRequest(`${base(portfolioId)}/compare`, { scenarioIds: ids }, transport)
  if (!isObj(r) || !isObj(r.compatibility)) throw new ContractError('scenario_compare')
  return { compatibility: r.compatibility as Record<string, boolean | string>, items: arr(r.items).map((i) => ({ id: s(i.id) ?? '', name: s(i.name) ?? '', result: readEvaluation(i.result) })) }
}

/* ── Scenario to Paper: preview then confirm a new paper portfolio from a saved scenario's frozen result ──
     POST /portfolios/:id/scenarios/:scenarioId/paper/preview  { name, inception, clientId, revision, refreshReferences? }
     POST …/paper/confirm                                       (same body + previewDigest) → the new paper portfolio
   With refreshReferences the backend takes fresh eligible venue quotes at a new inception; otherwise it uses the
   scenario's eligible frozen references. The new portfolio's records are hypothetical_paper. */
export interface PaperConversionRequest { name: string; inception: string; clientId: string; revision: number; refreshReferences?: boolean }
export interface PaperConversionPreview { digest: string; inception: string; methodology: string; totals: { asset: string; cash: string; positions: string; value: string }[]; holdings: number }
export async function previewScenarioPaper(portfolioId: string, scenarioId: string, req: PaperConversionRequest, transport: typeof fetch = fetch): Promise<PaperConversionPreview> {
  const r = await backendRequest(`${base(portfolioId)}/${encodeURIComponent(scenarioId)}/paper/preview`, req, transport)
  if (!isObj(r) || typeof r.previewDigest !== 'string' || r.previewDigest.length !== 64) throw new ContractError('paper_preview')
  return { digest: r.previewDigest, inception: s(r.inception) ?? req.inception, methodology: s(r.methodology) ?? 'unknown', holdings: Array.isArray(r.holdings) ? r.holdings.length : 0,
    totals: arr(r.nativeTotals).flatMap((t) => (s(t.asset) && s(t.cash) && s(t.positions) && s(t.value) ? [{ asset: s(t.asset)!, cash: s(t.cash)!, positions: s(t.positions)!, value: s(t.value)! }] : [])) }
}
export async function confirmScenarioPaper(portfolioId: string, scenarioId: string, req: PaperConversionRequest & { previewDigest: string }, transport: typeof fetch = fetch): Promise<{ id: string; name: string }> {
  const r = await backendRequest(`${base(portfolioId)}/${encodeURIComponent(scenarioId)}/paper/confirm`, req, transport)
  const p = isObj(r) && isObj(r.portfolio) ? r.portfolio : r
  if (!isObj(p) || !s(p.id)) throw new ContractError('paper_confirm')
  return { id: s(p.id)!, name: s(p.name) ?? req.name }
}
