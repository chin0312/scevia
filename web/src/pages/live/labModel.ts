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
  events: number
  worst: number | null; best: number | null
  /** The worst single-event settlement P&L (a signed amount), or unavailable. */
  largestEventLoss: number | null
}
export interface Metrics {
  B: Side; A: Side
  /** The scenario's own starting point: starting value plus added capital minus withdrawals (= B.total). */
  budget: number | null; added: number | null; fees: number | null; realized: number | null; shortfall: number | null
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
  const aPV = n(sumDec(aPos.map((p) => p.value))), bPV = n(sumDec(bPos.map((p) => p.initialValue)))
  const aCash = n(sumDec(r.funding.map((f) => f.endingCash))), bCash = n(sumDec(r.funding.map((f) => f.startingCash)))
  const start = n(b.startingValue), added = n(b.addedCapital), withdrawn = n(b.withdrawnCapital ?? '0')
  const side = (pos: typeof aPos, pv: number | null, cash: number | null, total: number | null, range: Range, basis: (p: (typeof aPos)[number]) => string | null | undefined, offset = 0 as number | null): Side => ({
    total, cash, positionsValue: pv, committed: n(sumDec(pos.map(basis))),
    events: new Set(pos.map((p) => eventOf(p.instrument))).size,
    worst: offset == null || n(range.worst) == null ? null : n(range.worst)! + offset, best: offset == null || n(range.best) == null ? null : n(range.best)! + offset, largestEventLoss: largestEventLoss(range.payoffs),
  })
  // The start includes added capital (the Fixture's "own starting point"), so added capital is never a gain. Added
  // capital is cash, so it moves the start's settlement range by exactly that amount.
  const budget = start == null || added == null || withdrawn == null ? null : start + added - withdrawn
  const extra = added == null || withdrawn == null ? null : added - withdrawn
  return {
    B: side(bPos, bPV, bCash == null || extra == null ? null : bCash + extra, budget, r.settlement.before, (p) => p.initialBasis, extra),
    A: side(aPos, aPV, aCash, n(b.endingValue), r.settlement.verified, (p) => p.basis),
    budget, added,
    // The bridge carries fees as a signed effect on value (≤ 0); the metric is the cost (≥ 0).
    fees: n(b.fees) == null ? null : Math.abs(n(b.fees)!), realized: n(sumDec(r.operations.map((o) => o.realized))),
    shortfall: n(r.knownAdditionalCapitalRequired ?? r.additionalCapitalRequired), normalized: n(b.normalizedChange),
  }
}

/** Instrument → its reviewed market and canonical event, from the payoffs of any settlement view. */
export function marketIndex(...views: (Payoffs | null)[]) {
  const m = new Map<string, { market: string; event: string; side: 'yes' | 'no' }>()
  for (const p of views) for (const x of p?.markets ?? []) { m.set(x.yes, { market: x.id, event: x.event, side: 'yes' }); m.set(x.no, { market: x.id, event: x.event, side: 'no' }) }
  return m
}
