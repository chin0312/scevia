/* Typed client for the backend's independent simulations (PR #11): one simulation-only collection per owner, scenarios
   evaluated by the backend engine against a frozen baseline, and historical replays frozen at evaluation.

     GET/POST /simulations                                       collection (created once)
     POST /simulations/:collection/scenarios/evaluate             { source, input } → evaluation
     POST /simulations/:collection/scenarios                      { name, source, input } → saved, baseline frozen
     GET  /simulations/:collection/scenarios/:id                  saved scenario (same frozen baseline)
     POST /simulations/:collection/replays/evaluate               configuration → preview (token, frozen result)
     POST /simulations/:collection/replays                        { name, previewToken } → saved preview, unchanged
     GET  /simulations/:collection/replays/:id                    saved replay

   Ratios (TWR, drawdown, total return) are fractions, as everywhere in the backend.
   Historical replays are bound in the backend Scenario Lab (pages/live/Replay.tsx); the development proxy forwards the
   collection and replay routes. Independent simulation scenarios aren't bound to the UI yet. */
import { backendRequest } from '../liveWorkspace'
import { ContractError, ratio, type Dec, type Ratio } from './contracts'
import { readDecimal } from '../workspace'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const obj = (v: unknown, f: string): Obj => { if (!isObj(v)) throw new ContractError(f); return v }
const str = (v: unknown, f: string) => { if (typeof v !== 'string' || !v) throw new ContractError(f); return v }
const dec = (v: unknown, f: string): Dec | null => { if (v == null) return null; if (typeof v !== 'string' || readDecimal(v) == null) throw new ContractError(f); return v }

export async function ensureCollection(t: typeof fetch = fetch): Promise<string> {
  const found = obj(await backendRequest('simulations', undefined, t), 'simulations')
  if (isObj(found.collection)) return str(found.collection.id, 'collection.id')
  return str(obj(obj(await backendRequest('simulations', {}, t), 'simulations').collection, 'collection').id, 'collection.id')
}

/* ── Scenarios ── */
export interface ScenarioEvaluation {
  status: 'calculated' | 'partial' | 'underfunded'; asset: string; mode: 'actual' | 'scratch'; baselineAsOf: string
  startingValue: Dec | null; endingValue: Dec | null; fees: Dec | null; additionalCapitalRequired: Dec | null
  /** Verified settlement only; conditional (hypothetical) settlement stays in the scenario. */
  settlement: { verified: string; conditional: string }
  availability: Record<string, string>
}
export function readScenarioEvaluation(raw: unknown): ScenarioEvaluation {
  const v = obj(raw, 'evaluation'), b = obj(v.bridge, 'bridge'), s = obj(v.settlement, 'settlement')
  const status = v.status
  if (status !== 'calculated' && status !== 'partial' && status !== 'underfunded') throw new ContractError('status')
  const resultStatus = (m: unknown, f: string) => str(obj(obj(m, f).result, f + '.result').status, f + '.status')
  return { status, asset: str(v.asset, 'asset'), mode: v.mode === 'actual' ? 'actual' : 'scratch', baselineAsOf: str(v.baselineAsOf, 'baselineAsOf'),
    startingValue: dec(b.startingValue, 'bridge.startingValue'), endingValue: dec(b.endingValue, 'bridge.endingValue'), fees: dec(b.fees, 'bridge.fees'),
    additionalCapitalRequired: dec(v.additionalCapitalRequired, 'additionalCapitalRequired'),
    settlement: { verified: resultStatus(s.verified, 'settlement.verified'), conditional: resultStatus(s.conditional, 'settlement.conditional') },
    availability: Object.fromEntries(Object.entries(obj(v.availability, 'availability')).filter(([, x]) => typeof x === 'string')) as Record<string, string> }
}
export interface SavedScenario { id: string; name: string; revision: number; baseline: unknown; source: unknown; input: unknown }
export function readSavedScenario(raw: unknown): SavedScenario {
  const v = obj(raw, 'scenario')
  if (typeof v.revision !== 'number') throw new ContractError('revision')
  return { id: str(v.id, 'id'), name: str(v.name, 'name'), revision: v.revision, baseline: obj(v.baseline, 'baseline'), source: obj(v.source, 'source'), input: obj(v.input, 'input') }
}
const scenarios = (c: string) => `simulations/${encodeURIComponent(c)}/scenarios`
export const evaluateScenario = async (c: string, body: { source: object; input: object }, t: typeof fetch = fetch) => readScenarioEvaluation(await backendRequest(scenarios(c) + '/evaluate', body, t))
export const saveScenario = async (c: string, body: { name: string; source: object; input: object }, t: typeof fetch = fetch) => readSavedScenario(await backendRequest(scenarios(c), body, t))
export const readScenario = async (c: string, id: string, t: typeof fetch = fetch) => readSavedScenario(await backendRequest(`${scenarios(c)}/${encodeURIComponent(id)}`, undefined, t))

/* ── Historical replays ── */
export interface ReplaySummary { currency: string; starting: Dec | null; ending: Dec | null; investmentGain: Dec | null; twr: Ratio | null; totalReturn: Ratio | null; maximumDrawdown: Ratio | null; performanceQuality: string | null; endingReferenceQuality: string | null }
function replaySummary(v: Obj): ReplaySummary {
  const s = obj(v.summary, 'summary')
  const r = (x: unknown) => (x == null ? null : isObj(x) ? ratio(x.value) : ratio(x))
  return { currency: str(s.currency, 'summary.currency'), starting: dec(s.starting, 'summary.starting'), ending: dec(s.ending, 'summary.ending'),
    investmentGain: dec(s.investmentGain, 'summary.investmentGain'), twr: r(s.twr), totalReturn: r(s.totalReturn), maximumDrawdown: r(s.maximumDrawdown),
    performanceQuality: typeof s.performanceQuality === 'string' ? s.performanceQuality : null, endingReferenceQuality: typeof s.endingReferenceQuality === 'string' ? s.endingReferenceQuality : null }
}
export interface ReplayPreview { previewToken: string; expiresAt: string; summary: ReplaySummary }
export interface SavedReplay { id: string; name: string; revision: number; summary: ReplaySummary }
const replays = (c: string) => `simulations/${encodeURIComponent(c)}/replays`
export async function evaluateReplay(c: string, configuration: object, t: typeof fetch = fetch): Promise<ReplayPreview> {
  const v = obj(await backendRequest(replays(c) + '/evaluate', configuration, t), 'replay')
  return { previewToken: str(v.previewToken, 'previewToken'), expiresAt: str(v.expiresAt, 'expiresAt'), summary: replaySummary(obj(v.result, 'result')) }
}
const saved = (raw: unknown): SavedReplay => { const v = obj(raw, 'replay'); if (typeof v.revision !== 'number') throw new ContractError('revision')
  return { id: str(v.id, 'id'), name: str(v.name, 'name'), revision: v.revision, summary: replaySummary(obj(v.result, 'result')) } }
export const saveReplay = async (c: string, name: string, previewToken: string, t: typeof fetch = fetch) => saved(await backendRequest(replays(c), { name, previewToken }, t))
export const readReplay = async (c: string, id: string, t: typeof fetch = fetch) => saved(await backendRequest(`${replays(c)}/${encodeURIComponent(id)}`, undefined, t))

export interface ReplayListItem { id: string; name: string; revision: number; updatedAt: string | null }
export async function listReplays(c: string, t: typeof fetch = fetch): Promise<ReplayListItem[]> {
  const v = obj(await backendRequest(replays(c), undefined, t), 'replays')
  if (!Array.isArray(v.items)) throw new ContractError('replays.items')
  return v.items.filter(isObj).flatMap((r) => (typeof r.id === 'string' && typeof r.name === 'string' && typeof r.revision === 'number'
    ? [{ id: r.id, name: r.name, revision: r.revision, updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : null }] : []))
}
export const duplicateReplay = async (c: string, id: string, name: string, t: typeof fetch = fetch) => saved(await backendRequest(`${replays(c)}/${encodeURIComponent(id)}/duplicate`, { name }, t))
export interface ReplayComparison {
  compatible: boolean; dimensions: Record<string, boolean>
  items: { id: string; name: string; summary: ReplaySummary; normalized: { asOf: string; index: number | null }[] }[]
}
/** The backend decides comparability per dimension (period, reporting, methodology, fees, shared evidence, grid,
 *  coverage); a normalized index is returned only when every dimension is comparable. */
export async function compareReplays(c: string, ids: string[], t: typeof fetch = fetch): Promise<ReplayComparison> {
  const v = obj(await backendRequest(`${replays(c)}/compare`, { replayIds: ids }, t), 'replay_comparison')
  if (!isObj(v.dimensions) || !Array.isArray(v.items)) throw new ContractError('replay_comparison')
  return { compatible: v.compatible === true, dimensions: Object.fromEntries(Object.entries(v.dimensions).map(([k, x]) => [k, x === true])),
    items: v.items.filter(isObj).map((it) => ({ id: str(it.id, 'items.id'), name: str(it.name, 'items.name'), summary: replaySummary({ summary: it.summary } as Obj),
      normalized: (Array.isArray(it.normalized) ? it.normalized : []).filter(isObj).map((p) => ({ asOf: str(p.asOf, 'normalized.asOf'), index: typeof p.index === 'string' ? Number(p.index) : typeof p.index === 'number' ? p.index : null })) })) }
}
