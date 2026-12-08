/* Scenario Lab across settlement assets. The backend freezes one baseline per settlement asset (one cutoff) and
   evaluates them together (`/evaluate-denominations`): each asset in its own units, converted at its reporting
   reference rate, with one settlement enumeration across all assets. The page works on one merged view: account ids
   are namespaced by asset, changes are routed back to their asset, and the result is shown in the reporting currency.
   No figure is computed here beyond converting the backend's amounts at the backend's rates and summing them. */
import { add, mul, div } from '../../lib/decimal'
import { venueInfo } from '../../data/venues'
import type { Baseline, DenominationResult, Evaluation, JointRange, Range, ScenarioInput } from '../../data/live/scenarios'

/** Choices for new funding only. A market routes using its own canonical denomination. */
export const fundingAssets = (id: string) => venueInfo(id).settlementAssets
export const defaultFundingAsset = (id: string) => fundingAssets(id)[0] ?? ''
export interface VirtualBucket { id: string; venue: string; asset: string; cash: string }
const SEP = '~'
export const nsId = (asset: string, id: string) => `${asset}${SEP}${id}`
export const assetOfId = (key: string) => (key.includes(SEP) ? key.slice(0, key.indexOf(SEP)) : null)
const rawId = (key: string) => (key.includes(SEP) ? key.slice(key.indexOf(SEP) + 1) : key)
const uniqueBy = <T>(xs: T[], k: (x: T) => string) => [...new Map(xs.map((x) => [k(x), x])).values()]

/** Every asset's baseline as one portfolio (asset-namespaced accounts, one cutoff). */
export function mergeBaselines(bs: Baseline[], currency: string): Baseline {
  return {
    token: bs.map((b) => b.token).join('|'), source: bs[0].source, asOf: bs[0].asOf, asset: currency,
    buckets: bs.flatMap((b) => b.buckets.map((x) => ({ ...x, id: nsId(b.asset, x.id) }))),
    holdings: bs.flatMap((b) => b.holdings.map((h) => ({ ...h, bucket: nsId(b.asset, h.bucket) }))),
    instruments: uniqueBy(bs.flatMap((b) => b.instruments), (i) => i.id),
    rules: uniqueBy(bs.flatMap((b) => b.rules), (r) => r.id),
  }
}

/** The draft's input for each asset: operations, added capital and scenario-only accounts by their account's asset;
 *  an outcome assumption goes to every asset whose baseline has that rule. */
export function splitInput(input: ScenarioInput, bs: Baseline[]): { asset: string; baseline: Baseline; input: ScenarioInput }[] {
  return bs.map((b) => {
    const mine = (bucket: string) => assetOfId(bucket) === b.asset
    return { asset: b.asset, baseline: b, input: {
      ...input,
      operations: input.operations.filter((o) => mine(o.bucket)).map((o) => ({ ...o, bucket: rawId(o.bucket) })),
      funding: input.funding.filter((f) => mine(f.bucket)).map((f) => ({ ...f, bucket: rawId(f.bucket) })),
      ...(input.hypotheticalBuckets ? { hypotheticalBuckets: input.hypotheticalBuckets.filter((h) => h.asset === b.asset).map((h) => ({ ...h, id: rawId(h.id) })) } : {}),
      outcomes: input.outcomes.filter((o) => b.rules.some((r) => r.id === o.group)),
    } }
  })
}

const range = (j: JointRange | undefined, authority: string): Range => ({ authority, coverage: j?.status === 'exact' || j?.status === 'no_open_exposure' ? 'complete_selected_model' : 'unavailable_or_supported_subset',
  worst: j?.worst ?? null, best: j?.best ?? null, status: j?.status === 'unavailable' ? 'unavailable' : j?.status ?? null, payoutWorst: j?.payoutWorst ?? null, payoutBest: j?.payoutBest ?? null })
const STATUS_ORDER = ['underfunded', 'partial', 'calculated']

/** The backend's per-asset results as one result in the reporting currency. Amounts are converted at the backend's
 *  reporting rates; a missing rate or amount stays unavailable. Quantities and per-share prices stay as they are. */
export function mergeEvaluation(d: DenominationResult): Evaluation {
  const rateOf = (asset: string) => d.rates.find((r) => r.asset === asset)?.rate ?? null
  const conv = (v: string | null, asset: string) => { const r = rateOf(asset); return v != null && Number(v) === 0 ? '0' : v == null || r == null ? null : mul(v, r) }
  const sum = (pick: (e: Evaluation) => string | null) => d.components.reduce<string | null>((acc, e) => { const v = conv(pick(e), e.asset); return acc == null || v == null ? null : add(acc, v) }, '0')
  const cs = d.components
  const start = d.startingValue, ending = d.endingValue
  const added = sum((e) => e.bridge.addedCapital), withdrawn = sum((e) => e.bridge.withdrawnCapital ?? null)
  const budget = start != null && added != null && withdrawn != null ? add(add(start, added), mul(withdrawn, '-1')) : null
  return {
    status: STATUS_ORDER.find((s) => cs.some((e) => e.status === s)) ?? cs[0]?.status ?? 'partial', asset: d.currency, baselineAsOf: cs[0]?.baselineAsOf ?? '',
    availability: Object.assign({}, ...cs.map((e) => e.availability), cs.some((e) => e.availability.valuation === 'partial') ? { valuation: 'partial' } : {}),
    bridge: { startingValue: start, addedCapital: added, withdrawnCapital: withdrawn, executionEffect: sum((e) => e.bridge.executionEffect), fees: d.fees,
      remarkEffect: sum((e) => e.bridge.remarkEffect), endingValue: ending,
      normalizedChange: cs.every((e) => e.bridge.normalizedChange != null) && d.investmentGain != null && budget != null && Number(budget) > 0 ? div(d.investmentGain, budget) : null },
    funding: cs.flatMap((e) => e.funding.map((f) => ({ bucket: nsId(e.asset, f.bucket), startingCash: conv(f.startingCash, e.asset), purchases: conv(f.purchases, e.asset), grossSales: conv(f.grossSales, e.asset),
      fees: conv(f.fees, e.asset), endingCash: conv(f.endingCash, e.asset), shortfall: conv(f.shortfall, e.asset), nativeShortfall: f.shortfall }))),
    operations: cs.flatMap((e) => e.operations.map((o) => ({ ...o, bucket: nsId(e.asset, o.bucket), nativeAmounts: { notional: o.notional, feeAmount: o.feeAmount }, notional: conv(o.notional, e.asset), feeAmount: conv(o.feeAmount, e.asset), realized: conv(o.realized, e.asset) }))),
    positions: cs.flatMap((e) => e.positions.map((p) => ({ ...p, bucket: nsId(e.asset, p.bucket), value: conv(p.value, e.asset), basis: conv(p.basis, e.asset), unrealized: conv(p.unrealized, e.asset) }))),
    settlement: { verified: range(d.joint?.verified, 'reviewed_rules'), conditional: range(d.joint?.conditional, 'scenario_assumptions') },
    additionalCapitalRequired: sum((e) => e.additionalCapitalRequired), knownAdditionalCapitalRequired: sum((e) => e.knownAdditionalCapitalRequired),
  }
}
