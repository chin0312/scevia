/* Scenario Lab across settlement assets. The backend freezes one baseline per settlement asset (one cutoff) and
   evaluates them together (`/evaluate-denominations`): each asset in its own units, converted at its reporting
   reference rate, with one settlement enumeration across all assets. The page works on one merged view: account ids
   are namespaced by asset, changes are routed back to their asset, and the result is shown in the reporting currency.
   No figure is computed here beyond converting the backend's amounts at the backend's rates and summing them. */
import { add, mul, div } from '../../lib/decimal'
import { venueInfo } from '../../data/venues'
import type { Baseline, DenominationResult, Evaluation, JointRange, Payoffs, Range, ScenarioInput } from '../../data/live/scenarios'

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

const range = (j: JointRange | undefined, authority: string, payoffs: Payoffs | null): Range => ({ authority, coverage: j?.status === 'exact' || j?.status === 'no_open_exposure' ? 'complete_selected_model' : 'unavailable_or_supported_subset',
  worst: j?.worst ?? null, best: j?.best ?? null, status: j?.status === 'unavailable' ? 'unavailable' : j?.status ?? null, payoutWorst: j?.payoutWorst ?? null, payoutBest: j?.payoutBest ?? null, payoffs })
/** Every asset's payoffs together, amounts converted at the asset's reporting rate (a missing rate leaves them unavailable).
 *  Markets settle in one asset each, so lists concatenate; an asset without payoffs makes the whole view partial. */
export function mergePayoffs(parts: { payoffs: Payoffs | null; rate: string | null }[]): Payoffs | null {
  if (!parts.length) return null
  const c = (v: string | null, rate: string | null) => (v == null ? null : Number(v) === 0 ? '0' : rate == null ? null : mul(v, rate))
  const ps = parts.flatMap((p) => (p.payoffs ? [p] : []))
  const status = ps.length < parts.length || ps.some((p) => p.payoffs!.status === 'unavailable') ? (ps.length ? 'partial' : 'unavailable') : ps.some((p) => p.payoffs!.status === 'partial') || ps.some((p) => p.rate == null) ? 'partial' : 'available'
  return { status,
    markets: ps.flatMap(({ payoffs, rate }) => payoffs!.markets.map((m) => ({ ...m, basis: c(m.basis, rate), outcomes: m.outcomes.map((o) => ({ ...o, payout: c(o.payout, rate), pnl: c(o.pnl, rate) })) }))),
    events: ps.flatMap(({ payoffs, rate }) => payoffs!.events.map((e) => ({ ...e, basis: c(e.basis, rate), worstPnl: c(e.worstPnl, rate), bestPnl: c(e.bestPnl, rate) }))),
    exclusions: ps.flatMap((p) => p.payoffs!.exclusions), constraints: ps.flatMap((p) => p.payoffs!.constraints) }
}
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
    status: STATUS_ORDER.find((s) => cs.some((e) => e.status === s)) ?? cs[0]?.status ?? 'partial', asset: d.currency, baselineAsOf: cs[0]?.baselineAsOf ?? '', mode: cs[0]?.mode ?? null,
    availability: Object.assign({}, ...cs.map((e) => e.availability), cs.some((e) => e.availability.valuation === 'partial') ? { valuation: 'partial' } : {}),
    bridge: { startingValue: start, addedCapital: added, withdrawnCapital: withdrawn, executionEffect: sum((e) => e.bridge.executionEffect), fees: d.fees,
      remarkEffect: sum((e) => e.bridge.remarkEffect), endingValue: ending,
      normalizedChange: cs.every((e) => e.bridge.normalizedChange != null) && d.investmentGain != null && budget != null && Number(budget) > 0 ? div(d.investmentGain, budget) : null },
    funding: cs.flatMap((e) => e.funding.map((f) => ({ bucket: nsId(e.asset, f.bucket), startingCash: conv(f.startingCash, e.asset), purchases: conv(f.purchases, e.asset), grossSales: conv(f.grossSales, e.asset),
      fees: conv(f.fees, e.asset), endingCash: conv(f.endingCash, e.asset), shortfall: conv(f.shortfall, e.asset), nativeShortfall: f.shortfall }))),
    operations: cs.flatMap((e) => e.operations.map((o) => ({ ...o, bucket: nsId(e.asset, o.bucket), nativeAmounts: { notional: o.notional, feeAmount: o.feeAmount }, notional: conv(o.notional, e.asset), feeAmount: conv(o.feeAmount, e.asset), realized: conv(o.realized, e.asset) }))),
    positions: cs.flatMap((e) => e.positions.map((p) => ({ ...p, bucket: nsId(e.asset, p.bucket), value: conv(p.value, e.asset), basis: conv(p.basis, e.asset), unrealized: conv(p.unrealized, e.asset),
      initialValue: conv(p.initialValue ?? null, e.asset), initialBasis: conv(p.initialBasis ?? null, e.asset) }))),
    settlement: { before: range(d.joint?.before, 'reviewed_rules', mergePayoffs(cs.map((e) => ({ payoffs: e.settlement.before.payoffs, rate: rateOf(e.asset) })))),
      verified: range(d.joint?.verified, 'reviewed_rules', mergePayoffs(cs.map((e) => ({ payoffs: e.settlement.verified.payoffs, rate: rateOf(e.asset) })))),
      conditional: range(d.joint?.conditional, 'scenario_assumptions', mergePayoffs(cs.map((e) => ({ payoffs: e.settlement.conditional.payoffs, rate: rateOf(e.asset) })))) },
    additionalCapitalRequired: sum((e) => e.additionalCapitalRequired), knownAdditionalCapitalRequired: sum((e) => e.knownAdditionalCapitalRequired),
  }
}

/** A saved scenario's per-asset inputs as the Lab's editable draft: one row per changed position (a held position's
 *  target quantity, or a new market's purchase), added capital, scenario-only accounts, outcome assumptions and the fee
 *  setting. Returns a reason instead when the saved operations can't be shown as rows without changing them. */
export function draftOf(components: { asset: string; input: ScenarioInput; baseline: Baseline }[]) {
  const changes: { key: string; bucket: string; instrument: string; target: string; price: string }[] = []
  const funding: Record<string, string> = {}, outcomes: Record<string, '' | 'yes' | 'no'> = {}
  const hyp: NonNullable<ScenarioInput['hypotheticalBuckets']> = [], added: { id: string; asset: string }[] = []
  let fee: { mode: 'provider' | 'excluded' | 'rate'; value: string } | null = null
  const kinds = new Set<string>()
  for (const c of components) {
    for (const o of c.input.operations) {
      kinds.add(o.kind === 'buy_notional' ? 'amount' : 'shares')
      const bucket = nsId(c.asset, o.bucket), held = c.baseline.holdings.find((h) => h.bucket === o.bucket && h.instrument === o.instrument)
      const f = o.fee.mode === 'rate' ? { mode: 'rate' as const, value: mul(o.fee.value, '100') } : o.fee.mode === 'excluded' ? { mode: 'excluded' as const, value: '' } : o.fee.mode === 'provider' ? { mode: 'provider' as const, value: '' } : null
      if (!f) return 'This scenario uses a fee setting that Build can’t show. Compare or view it instead.'
      if (fee && (fee.mode !== f.mode || fee.value !== f.value)) return 'This scenario uses different fee settings per trade, which Build can’t show as one assumption.'
      fee = f
      const amount = o.amount ?? '0'
      const target = o.kind === 'buy_notional' || o.kind === 'target_quantity' ? amount : o.kind === 'exit' ? '0'
        : o.kind === 'buy' ? (held ? add(held.quantity, amount) : amount) : held ? add(held.quantity, mul(amount, '-1')) : null
      if (target == null) return 'This scenario sells a position it doesn’t hold, which Build can’t show.'
      if (!held) added.push({ id: o.instrument, asset: c.asset })
      changes.push({ key: held ? `${bucket}|${o.instrument}` : `+|${o.instrument}`, bucket, instrument: o.instrument, target, price: o.price })
    }
    for (const f of c.input.funding) funding[nsId(c.asset, f.bucket)] = f.added
    for (const h of c.input.hypotheticalBuckets ?? []) hyp.push({ ...h, id: nsId(c.asset, h.id) })
    for (const x of c.input.outcomes) outcomes[x.group] = x.winner
  }
  if (kinds.size > 1) return 'This scenario sizes some trades by amount and others by shares. Compare or view it instead.'
  return { changes, funding, hyp, outcomes, added, fee: fee ?? { mode: 'provider' as const, value: '' }, mode: (kinds.has('amount') ? 'Amount' : 'Shares') as 'Amount' | 'Shares' }
}
