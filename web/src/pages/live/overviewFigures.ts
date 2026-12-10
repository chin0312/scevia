/* Overview's current figures, chosen by coverage. The backend supplies every amount; these helpers only decide which
   amounts are complete enough to present as the figure they're labelled as. A known subtotal is never the portfolio
   value, a subtotal of zero with positions left out is never a zero result, and a share is never taken of an
   incomplete denominator. */
import { add } from '../../lib/decimal'
import type { ReportingPoint, TrackedTotal } from '../../data/live/research'
import type { AllocationItem } from '../../data/live/allocationHistory'
import { num } from './common'

/** A tracked P&L subtotal that covers every position, else null (a partial subtotal isn't the result). */
export const completePnl = (metric: TrackedTotal | null | undefined) => (metric?.unavailablePositions === 0 ? metric.knownSubtotal : null)

/** Tracked net P&L at a reporting point: realized + unrealized, only when the point's value and both subtotals are complete. */
export function pnlOf(p: ReportingPoint): number | null {
  const r = num(completePnl(p.realized)), u = num(completePnl(p.unrealized))
  return p.completeValue == null || r == null || u == null ? null : r + u
}

/** The tracking cash rows in an Overview scope: the venue's accounts in the scope's one settlement asset. Two venues
 *  sharing an asset stay apart, and a venue with several assets is shown per asset (never one asset as the whole venue). */
export function scopeCash<T extends { venue: string; asset: string }>(cash: T[], s: { all: boolean; asset: string | null; venue: string | null }): T[] {
  return cash.filter((c) => (s.all || !s.asset || c.asset === s.asset) && (!s.venue || c.venue === s.venue))
}

/** The value of one venue (and denomination): the sum of its accounts' tracking values, only when every account is valued. */
export function venueValue(rows: { portfolioValue: string | null }[]): string | null {
  return rows.length && rows.every((r) => r.portfolioValue != null) ? rows.reduce((t, r) => add(t, r.portfolioValue!), '0') : null
}

/** The Portfolio Value hero: the complete reporting valuation for the whole portfolio, or the venue's complete native
 *  value. A known subtotal is never substituted. */
export const portfolioValue = (whole: boolean, completeValue: string | null, nativeTotal: string | null) => (whole ? completeValue : nativeTotal)

/** A current tracked P&L tile: in the whole portfolio only when its value in the reporting currency is complete. */
export const currentPnl = (whole: boolean, completeValue: string | null, metric: TrackedTotal | null | undefined) =>
  whole && completeValue == null ? null : completePnl(metric)

/** An allocation point whose denominator covers every open position in the reporting currency. */
export const completeAllocation = (p: AllocationItem | null | undefined) =>
  !!p && p.availability === 'known_marked_scope' && !p.unavailablePositions && !p.missingConversions && !p.unmarkedPositions && p.denominator != null

/** Committed capital as a share of portfolio value, only when both are complete. */
export function committedShare(basis: AllocationItem | null | undefined, value: string | null): number | null {
  const c = completeAllocation(basis) ? num(basis!.denominator) : null, v = num(value)
  return c != null && v ? c / v : null
}

/** All-time net P&L from the last point whose P&L is complete, with that point's cutoff. `current` is false when that
 *  point is earlier than the valuation cutoff (the figure is still meaningful, but dated). */
export function lifetimePnl(history: ReportingPoint[], asOf: string): { value: number; asOf: string; current: boolean } | null {
  const p = [...history].reverse().find((x) => pnlOf(x) != null)
  return p ? { value: pnlOf(p)!, asOf: p.asOf, current: p.asOf.slice(0, 10) >= asOf.slice(0, 10) } : null
}
