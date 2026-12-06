import { Decimal } from 'decimal.js'
import { z } from 'zod'

/**
 * Conditional portfolio stress from hypothetical underlying prices.
 *
 * A reviewed mapping states how one canonical binary market settles against an underlying asset price. A
 * scenario states hypothetical underlying prices. The scenario fixes only the markets whose condition it
 * determines; every other market stays free and the reviewed settlement solver enumerates it. Spot prices are
 * never a contract probability: the output is contractual payoff under stated conditions, not a forecast.
 */
export const underlyingAssets = ['bitcoin', 'ethereum', 'solana', 'hyperliquid'] as const
export const underlyingConditions = ['close_above', 'close_at_or_above', 'close_below', 'close_at_or_below',
  'touch_at_or_above', 'touch_at_or_below', 'close_up', 'close_down'] as const
export type UnderlyingCondition = typeof underlyingConditions[number]

const decimal = z.string().regex(/^\d{1,20}(?:\.\d{1,18})?$/).refine((value) => new Decimal(value).gt(0))
export const stressScenario = z.object({
  label: z.string().trim().min(1).max(80),
  /** Hypothetical underlying price at each mapped observation end. */
  terminal: decimal,
  /**
   * How the price moves between the current spot and `terminal`. `monotonic` means its extremes are the two
   * endpoints. Explicit bounds widen them. Touch conditions are undetermined without one of these.
   */
  path: z.union([z.literal('monotonic'), z.object({ high: decimal, low: decimal }).strict()]),
  contractAssumptions: z.record(z.uuid(), z.object({
    openingReference: decimal.optional(),
    pastTouch: z.enum(['assumed_satisfied', 'assumed_not_satisfied']).optional(),
    futureContinuousTouchSeconds: z.number().int().min(0).max(31_536_000).optional(),
  }).strict()).refine((value) => Object.keys(value).length <= 40).optional(),
}).strict()
export type StressScenario = z.infer<typeof stressScenario>

export interface UnderlyingMapping {
  market: string
  underlying: typeof underlyingAssets[number]
  condition: UnderlyingCondition
  threshold: string | null
  observationStartsAt: Date | null
  observationEndsAt: Date | null
  requiredTouchSeconds?: number | null
  yesOutcome: 'condition_true' | 'condition_false'
}

export type Determination = { market: string; outcome: 'yes' | 'no' | null; reason: string }

/**
 * Decides which side of one mapped market wins under a scenario. Returns null with a reason whenever the
 * scenario does not determine it: an observation window already over (the market resolves on facts), a touch
 * condition without a stated path, or an up/down market without a known opening reference.
 */
export function determine(mapping: UnderlyingMapping, scenario: StressScenario, _spot: string, asOf: Date, _indicativeOpening: string | null): Determination {
  const done = (truth: boolean, reason: string): Determination => ({ market: mapping.market, reason,
    outcome: (truth === (mapping.yesOutcome === 'condition_true')) ? 'yes' : 'no' })
  const unknown = (reason: string): Determination => ({ market: mapping.market, outcome: null, reason })
  if (mapping.observationEndsAt && mapping.observationEndsAt <= asOf) return unknown('observation_window_ended')
  const terminal = new Decimal(scenario.terminal)
  const threshold = mapping.threshold === null ? null : new Decimal(mapping.threshold)
  const assumption = scenario.contractAssumptions?.[mapping.market]
  if (scenario.path !== 'monotonic' && new Decimal(scenario.path.high).lt(scenario.path.low)) return unknown('invalid_path_bounds')
  switch (mapping.condition) {
    case 'close_above': return threshold ? done(terminal.gt(threshold), 'terminal_vs_threshold') : unknown('threshold_missing')
    case 'close_at_or_above': return threshold ? done(terminal.gte(threshold), 'terminal_vs_threshold') : unknown('threshold_missing')
    case 'close_below': return threshold ? done(terminal.lt(threshold), 'terminal_vs_threshold') : unknown('threshold_missing')
    case 'close_at_or_below': return threshold ? done(terminal.lte(threshold), 'terminal_vs_threshold') : unknown('threshold_missing')
    case 'touch_at_or_above':
    case 'touch_at_or_below': {
      if (!threshold) return unknown('threshold_missing')
      if (assumption?.pastTouch === 'assumed_satisfied') return done(true, 'assumed_past_touch')
      const seconds = assumption?.futureContinuousTouchSeconds
      const required = mapping.requiredTouchSeconds
      if (seconds === undefined || required == null) return unknown('settlement_reference_touch_duration_unavailable')
      const start = Math.max(asOf.getTime(), mapping.observationStartsAt?.getTime() ?? asOf.getTime())
      if (!mapping.observationEndsAt || seconds * 1000 > mapping.observationEndsAt.getTime() - start) {
        return unknown('touch_duration_outside_window')
      }
      if (seconds >= required) return done(true, 'assumed_settlement_reference_touch')
      if (assumption?.pastTouch !== 'assumed_not_satisfied' && (!mapping.observationStartsAt || mapping.observationStartsAt < asOf)) {
        return unknown('past_touch_status_unknown')
      }
      // A sub-trigger duration on either side of the cutoff can combine across it.
      return seconds === 0 ? done(false, 'assumed_no_settlement_reference_touch') : unknown('touch_across_cutoff_unknown')
    }
    case 'close_up':
    case 'close_down': {
      const openingReference = assumption?.openingReference
      if (openingReference === undefined) return unknown('opening_reference_unavailable')
      const up = terminal.gte(openingReference)
      return done(mapping.condition === 'close_up' ? up : !up, 'terminal_vs_assumed_opening_reference')
    }
  }
}

/** Per-position gross and net payoff, and per-market contribution, from a settlement result with fixed groups. */
export function positionPayoffs(contributions: Array<{ market: string; instrument: string; account: string | null; venue: string | null;
  payout: string; changeFromReference: string | null }>, basis: ReadonlyMap<string, string | null>) {
  return contributions.map((row) => {
    const cost = basis.get(JSON.stringify([row.venue, row.account, row.instrument])) ?? null
    return { ...row, gross: row.payout, basis: cost, net: cost === null ? null : new Decimal(row.payout).minus(cost).toFixed() }
  })
}
