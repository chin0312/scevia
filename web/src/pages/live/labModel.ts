/* Scenario Lab figures for display, read from one backend evaluation. The evaluation already holds both sides of a
   scenario: its start (each position's initial quantity, value and basis, each account's starting cash and the `before`
   settlement view) and the scenario after its trades. These helpers only pick and add the backend's amounts; a missing
   amount makes its total unavailable, never zero. Nothing here prices, fees or settles. */
import { add } from '../../lib/decimal'
import type { Evaluation, Payoffs, Range } from '../../data/live/scenarios'
import { num } from './common'

/** Adds backend decimals; any missing value makes the total unavailable. */
export const sumDec = (xs: (string | null | undefined)[]) => xs.reduce<string | null>((s, x) => (s == null || x == null ? null : add(s, x)), '0')
const n = (d: string | null | undefined) => num(d ?? null)
const open = (q: string | null | undefined) => q != null && Number(q) !== 0

export interface Side {
  /** Value at reference marks: cash plus positions. */
  total: number | null; cash: number | null; positionsValue: number | null; committed: number | null
  /** Distinct events with open positions (instruments without a known event count on their own). */
  events: number | null
  worst: number | null; best: number | null
  /** The worst single-event settlement P&L (a signed amount), or unavailable. */
  largestEventLoss: number | null
}
export interface Metrics {
  B: Side; A: Side
  /** The scenario's own starting point: starting value plus added capital minus withdrawals (= B.total). */
  budget: number | null; added: number | null; fees: number | null; realized: number | null
  /** Funding beyond each account's cash, when every account's cash is known (null otherwise, never assumed zero). */
  shortfall: number | null
  /** The shortfall already established on accounts whose cash is known: a lower bound when `funding` is unknown. */
  knownShortfall: number
  /** `funded` only when every account's cash is known and nothing is short; `unknown` when some account's cash isn't. */
  funding: 'funded' | 'short' | 'unknown'
  /** Value change in % of the starting budget, as the backend normalizes it (null when it can't be). */
  normalized: number | null
}

/** The worst single-event outcome of a settlement view, when every event's range is known. */
export function largestEventLoss(p: Payoffs | null): number | null {
  if (!p || p.status !== 'available') return null
  if (!p.events.length) return 0
  const xs = p.events.map((e) => n(e.worstPnl))
  return xs.some((x) => x == null) ? null : Math.min(...(xs as number[]))
}

export function metrics(r: Evaluation, eventOf: (instrument: string) => string): Metrics {
  const b = r.bridge
  const aPos = r.positions.filter((p) => open(p.quantity)), bPos = r.positions.filter((p) => open(p.initialQuantity))
  const knownA = r.positions.every((p) => n(p.quantity) != null), knownB = r.positions.every((p) => n(p.initialQuantity) != null)
  const aPV = n(sumDec(aPos.map((p) => p.value))), bPV = n(sumDec(bPos.map((p) => p.initialValue)))
  const aCash = n(sumDec(r.funding.map((f) => f.endingCash))), bCash = n(sumDec(r.funding.map((f) => f.startingCash)))
  const start = n(b.startingValue), added = n(b.addedCapital), withdrawn = n(b.withdrawnCapital ?? '0')
  const side = (known: boolean, pos: typeof aPos, pv: number | null, cash: number | null, total: number | null, range: Range, basis: (p: (typeof aPos)[number]) => string | null | undefined, offset = 0 as number | null): Side => known ? ({
    total, cash, positionsValue: pv, committed: n(sumDec(pos.map(basis))),
    events: new Set(pos.map((p) => eventOf(p.instrument))).size,
    worst: offset == null || n(range.worst) == null ? null : n(range.worst)! + offset, best: offset == null || n(range.best) == null ? null : n(range.best)! + offset, largestEventLoss: largestEventLoss(range.payoffs),
  }) : { ...missingInventory, cash }
  const missingInventory: Side = { total: null, cash: null, positionsValue: null, committed: null, events: null, worst: null, best: null, largestEventLoss: null }
  // The start includes added capital (the Fixture's "own starting point"), so added capital is never a gain. Added
  // capital is cash, so it moves the start's settlement range by exactly that amount.
  const budget = start == null || added == null || withdrawn == null ? null : start + added - withdrawn
  const extra = added == null || withdrawn == null ? null : added - withdrawn
  return {
    B: side(knownB, bPos, bPV, bCash == null || extra == null ? null : bCash + extra, budget, r.settlement.before, (p) => p.initialBasis, extra),
    A: side(knownA, aPos, aPV, aCash, n(b.endingValue), r.settlement.verified, (p) => p.basis),
    budget, added,
    // The bridge carries fees as a signed effect on value (≤ 0); the metric is the cost (≥ 0).
    fees: n(b.fees) == null ? null : Math.abs(n(b.fees)!), realized: n(sumDec(r.operations.map((o) => o.realized))),
    ...fundingOf(r), normalized: n(b.normalizedChange),
  }
}

/** Funding as the backend established it: complete only when the total shortfall is known. A known shortfall on one
 *  account is a shortfall whatever the others hold; a missing total never means "funded". */
export function fundingOf(r: Pick<Evaluation, 'additionalCapitalRequired' | 'knownAdditionalCapitalRequired'>): Pick<Metrics, 'shortfall' | 'knownShortfall' | 'funding'> {
  const total = n(r.additionalCapitalRequired), known = n(r.knownAdditionalCapitalRequired) ?? 0
  return { shortfall: total, knownShortfall: known, funding: total != null ? (total > 0.005 ? 'short' : 'funded') : known > 0.005 ? 'short' : 'unknown' }
}

/** Instrument → category, or null when any open position's category isn't established (a breakdown would be partial). */
export function categoriesOf(instruments: string[], category: (instrument: string) => string | null | undefined) {
  const out = new Map<string, string>()
  for (const i of instruments) { const c = category(i); if (!c) return null; out.set(i, c) }
  return out
}

/** Which Analyze components the evaluation can support completely. A component is shown only when its inputs are
 *  established; nothing is shown as a partial portfolio conclusion. */
export interface AnalyzeCaps {
  value: boolean; range: boolean; bridge: boolean
  allocation: ('Category' | 'Venue' | 'Event')[]; allocationWithCash: boolean
  committed: boolean; worst: boolean; timeline: boolean
  /** Reviewed markets with complete payoffs and established feasibility (the outcome matrix needs two). */
  matrixMarkets: string[]; payoffMarkets: string[]
  /** Unpriced positions (value at reference marks can't be established), and trades whose fee is unknown. */
  unpriced: number; unknownFees: number
}
export function analyzeCaps(r: Evaluation, M: Metrics, look: { category: (instrument: string) => string | null | undefined; resolvesAt: (instrument: string) => string | null | undefined }): AnalyzeCaps {
  const openA = r.positions.filter((p) => open(p.quantity)), openB = r.positions.filter((p) => open(p.initialQuantity))
  const inventory = r.positions.every((p) => n(p.quantity) != null && n(p.initialQuantity) != null)
  const valued = inventory && openA.every((p) => n(p.value) != null) && openB.every((p) => n(p.initialValue) != null)
  const b = r.bridge
  const value = M.A.total != null && M.B.total != null
  const cats = categoriesOf([...new Set([...openA, ...openB].map((p) => p.instrument))], look.category)
  const after = r.settlement.verified.payoffs, before = r.settlement.before.payoffs
  const complete = (p: Payoffs | null) => !!p && p.status === 'available'
  const touched = new Set(r.operations.filter((o) => n(o.delta) != null && Math.abs(n(o.delta)!) > 1e-9).map((o) => o.instrument))
  const reviewed = (after?.markets ?? []).filter((m) => m.coverage === 'complete' && m.outcomes.every((o) => o.feasible != null && o.pnl != null))
  const heldIds = new Set([...openA, ...openB].map((p) => p.instrument))
  const committed = M.A.committed != null && M.B.committed != null
  return {
    value, range: M.A.worst != null && M.A.best != null && M.B.worst != null && M.B.best != null,
    bridge: value && [b.startingValue, b.addedCapital, b.executionEffect, b.fees, b.endingValue].every((x) => n(x) != null),
    allocation: valued ? [...(cats ? ['Category' as const] : []), 'Venue' as const, 'Event' as const] : [],
    allocationWithCash: valued && M.A.cash != null && M.B.cash != null && M.A.cash >= 0 && M.B.cash >= 0,
    committed, worst: inventory && complete(after) && (complete(before) || openB.length === 0),
    timeline: committed && [...openA, ...openB].every((p) => !!(look.resolvesAt(p.instrument) ?? p.resolvesAt)),
    matrixMarkets: inventory && complete(after) ? reviewed.filter((m) => heldIds.has(m.yes) || heldIds.has(m.no)).map((m) => m.id) : [],
    payoffMarkets: inventory && complete(after) ? reviewed.filter((m) => touched.has(m.yes) || touched.has(m.no)).map((m) => m.id) : [],
    unpriced: new Set([...openA.filter((p) => n(p.value) == null), ...openB.filter((p) => n(p.initialValue) == null)].map((p) => p.instrument)).size,
    unknownFees: r.operations.filter((o) => o.feeStatus === 'unavailable').length,
  }
}

/** Instrument → its reviewed market and canonical event, from the payoffs of any settlement view. */
export function marketIndex(...views: (Payoffs | null)[]) {
  const m = new Map<string, { market: string; event: string; side: 'yes' | 'no' }>()
  for (const p of views) for (const x of p?.markets ?? []) { m.set(x.yes, { market: x.id, event: x.event, side: 'yes' }); m.set(x.no, { market: x.id, event: x.event, side: 'no' }) }
  return m
}

export type CompareBasis = 'Absolute' | 'Change from start' | '% of own start'
/** Why a scenario can't join a comparison until it's fixed (each has a remedy in Build). */
export type CompareGap = 'underfunded' | 'cash_unconfirmed' | 'unvalued'
/** A scenario is comparable when it is funded and its start and value are established. */
export function compareGap(M: Metrics): CompareGap | null {
  if (M.funding === 'short') return 'underfunded'
  if (M.funding === 'unknown') return 'cash_unconfirmed'
  if (M.A.total == null || M.B.total == null || M.budget == null) return 'unvalued'
  return null
}
/** The comparison bases the selected scenarios support. Absolute amounts share one scale only in one currency and from
 *  the same start; a change from start needs one currency; % of own start is the backend's normalized change, so it's
 *  offered only when the backend established it for every scenario (never reconstructed here). */
export function compareBases(cols: { M: Metrics; currency: string; start: string; actual?: boolean }[], compatible = true): CompareBasis[] {
  const xs = cols.filter((c) => !c.actual)
  const oneCurrency = new Set(cols.map((c) => c.currency)).size <= 1
  const sameStart = compatible && new Set(xs.map((c) => c.start)).size <= 1
  return [
    ...(oneCurrency && sameStart ? ['Absolute' as const] : []),
    ...(oneCurrency ? ['Change from start' as const] : []),
    ...(xs.length && xs.every((c) => c.M.normalized != null) ? ['% of own start' as const] : []),
  ]
}
/** A scenario's figure on a basis: an amount, its change from the scenario's own start, or its change in % of that
 *  start (only where the backend's normalized change exists). */
export function onBasis(v: number | null, M: Metrics, basis: CompareBasis): number | null {
  if (v == null) return null
  if (basis === 'Absolute') return v
  if (M.budget == null) return null
  if (basis === 'Change from start') return v - M.budget
  return M.normalized != null && M.budget > 0 ? ((v - M.budget) / M.budget) * 100 : null
}
