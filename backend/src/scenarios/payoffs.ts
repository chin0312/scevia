/* Settlement payoffs by market and by event for one scenario view (start, verified or with assumptions).

   The scenario's settlement range answers "worst and best for the whole portfolio". This projection answers the
   per-event questions the Scenario Lab shows next to it, from the same reviewed rules, constraints and quantities:
   - each reviewed binary market: its payout and settlement P&L (payout minus cost basis) if YES or NO wins, and
     whether that winner is possible together with every other constraint in the scenario;
   - each canonical event (its markets together): the worst and best feasible payout and P&L;
   - each pair of constrained markets: the joint outcomes the constraints exclude.

   Holdings are aggregated per instrument across every account and funding bucket (exact decimals): quantities and
   cost bases add, and one contributing row with an unknown quantity or basis makes that total unknown, never partial.
   Feasibility is exact enumeration per constraint component (at most 12 markets each); a larger component, or one
   connected to a market whose rule isn't reviewed, leaves its markets' feasibility and its events unavailable.

   Coverage is explicit. An event is `complete` only when every holding the scenario has in it is a reviewed market
   with a known quantity and basis, its feasibility is established, and the inventory is complete. Otherwise it is
   `partial` (some of it is known) or `unavailable`, and its worst/best are withheld: a supported subset is never
   presented as the event's result. Nothing here weights outcomes by likelihood, and unconstrained markets are not
   assumed independent: a pair without a constraint simply has no excluded combination. */
import { Decimal } from 'decimal.js'
import type { BinaryGroup, SettlementConstraint } from '../analytics/settlement.js'

const D = Decimal.clone({ precision: 70, rounding: Decimal.ROUND_HALF_EVEN })
const MAX_COMPONENT = 12
type Winner = 'yes' | 'no'
export type PayoffCoverage = 'complete' | 'partial' | 'unavailable'
export type PayoffGap = 'unknown_quantity' | 'unknown_basis' | 'unsupported_holding' | 'connected_rule_unavailable'
  | 'joint_enumeration_limit' | 'inventory_incomplete' | 'reviewed_graph_limit' | 'missing_fx_reference' | 'no_feasible_outcomes'
export interface PayoffInputRow { instrument: string; quantity: Decimal; basis: Decimal | null; quantityKnown?: boolean }
export interface ScenarioPayoffs {
  status: 'available' | 'partial' | 'unavailable'; reason: string | null
  /** Every limitation that applies somewhere in this view (empty when the view is complete). */
  gaps: PayoffGap[]
  markets: Array<{ id: string; event: string; yes: string; no: string; basis: string | null; coverage: PayoffCoverage
    outcomes: Array<{ winner: Winner; payout: string | null; pnl: string | null; feasible: boolean | null }> }>
  events: Array<{ id: string; markets: string[]; basis: string | null; coverage: PayoffCoverage; gaps: PayoffGap[]
    /** Holdings in this event that no reviewed market covers (their payout is unknown, not zero). */
    unsupported: string[]
    worstPayout: string | null; bestPayout: string | null; worstPnl: string | null; bestPnl: string | null }>
  exclusions: Array<{ left: string; right: string; combinations: Array<[Winner, Winner]> }>
  constraints: SettlementConstraint[]
}
export interface PayoffOptions {
  groups: BinaryGroup[]; constraints: SettlementConstraint[]; missing: string[]; rows: PayoffInputRow[]
  eventOf: (group: BinaryGroup) => string
  /** Open holdings no reviewed market covers, with their canonical event when known. */
  unsupported?: Array<{ instrument: string; event: string | null; gap?: PayoffGap }>
  inventoryComplete?: boolean; limited?: boolean
}
export const unavailablePayoffs = (reason: PayoffGap): ScenarioPayoffs =>
  ({ status: 'unavailable', reason, gaps: [reason], markets: [], events: [], exclusions: [], constraints: [] })

/** Per-instrument totals across accounts and buckets; `null` is unknown (never a partial sum). */
export function aggregateHoldings(rows: PayoffInputRow[]) {
  const totals = new Map<string, { quantity: Decimal | null; basis: Decimal | null }>()
  for (const row of rows) {
    if (row.quantityKnown !== false && row.quantity.isZero()) continue
    const prior = totals.get(row.instrument) ?? { quantity: new D(0), basis: new D(0) }
    const known = row.quantityKnown !== false
    totals.set(row.instrument, {
      quantity: !known || prior.quantity === null ? null : prior.quantity.plus(row.quantity),
      basis: !known || prior.basis === null || row.basis === null ? null : prior.basis.plus(row.basis),
    })
  }
  return totals
}

export function scenarioPayoffs(options: PayoffOptions): ScenarioPayoffs {
  const { groups, constraints, missing, rows, eventOf, unsupported = [], inventoryComplete = true, limited = false } = options
  if (limited) return unavailablePayoffs('reviewed_graph_limit')
  const holdings = aggregateHoldings(rows)
  const ids = new Set(groups.map((group) => group.id))
  const edges = constraints.filter((edge) => ids.has(edge.left) && ids.has(edge.right))
  const missingIds = new Set(missing)
  const blockedByMissing = new Set(constraints.flatMap((edge) => missingIds.has(edge.left) ? [edge.right] : missingIds.has(edge.right) ? [edge.left] : []))
  // Connected components of the constraint graph among these markets.
  const neighbors = new Map([...ids].map((id) => [id, new Set<string>()]))
  for (const edge of edges) { neighbors.get(edge.left)!.add(edge.right); neighbors.get(edge.right)!.add(edge.left) }
  const componentOf = new Map<string, string[]>()
  for (const id of ids) {
    if (componentOf.has(id)) continue
    const queue = [id]
    for (let index = 0; index < queue.length; index += 1) for (const next of neighbors.get(queue[index]!)!) if (!queue.includes(next)) queue.push(next)
    for (const member of queue) componentOf.set(member, queue)
  }
  const byId = new Map(groups.map((group) => [group.id, group]))
  // Payout from the aggregated quantity of the winning instrument (all accounts and buckets together).
  const quantityOf = (instrument: string) => holdings.has(instrument) ? holdings.get(instrument)!.quantity : new D(0)
  const payout = (group: BinaryGroup, winner: Winner) => {
    const quantity = quantityOf(winner === 'yes' ? group.yes : group.no)
    return quantity === null ? null : quantity.mul(group.unitPayout ?? '1')
  }
  const basisOf = (group: BinaryGroup) => {
    let total: Decimal | null = new D(0)
    for (const instrument of [group.yes, group.no]) {
      const row = holdings.get(instrument)
      if (!row) continue
      total = total === null || row.basis === null ? null : total.plus(row.basis)
    }
    return total
  }
  const quantityGap = (group: BinaryGroup) => [group.yes, group.no].some((instrument) => holdings.has(instrument) && holdings.get(instrument)!.quantity === null)
  // Exact enumeration per component: feasible winners per market, excluded pairs, and each event's payout range.
  const feasibleWinners = new Map<string, Set<Winner>>()
  const unavailable = new Map<string, PayoffGap>()
  const pairSeen = new Map<string, Set<string>>()
  const eventRange = new Map<string, Map<string[], { worst: Decimal; best: Decimal } | null>>()
  const done = new Set<string[]>()
  for (const component of componentOf.values()) {
    if (done.has(component)) continue
    done.add(component)
    if (component.length > MAX_COMPONENT || component.some((id) => blockedByMissing.has(id))) {
      const gap = component.some((id) => blockedByMissing.has(id)) ? 'connected_rule_unavailable' : 'joint_enumeration_limit'
      component.forEach((id) => unavailable.set(id, gap)); continue
    }
    const members = component.map((id) => byId.get(id)!)
    const index = new Map(component.map((id, i) => [id, i]))
    const local = edges.filter((edge) => index.has(edge.left))
    // An unknown quantity still allows feasibility, but not the payout range of its event.
    const values = members.map((group) => ({ yes: payout(group, 'yes') ?? new D(0), no: payout(group, 'no') ?? new D(0) }))
    const events = new Map<string, number[]>()
    members.forEach((group, i) => events.set(eventOf(group), [...(events.get(eventOf(group)) ?? []), i]))
    const ranges = new Map<string, { worst: Decimal; best: Decimal }>()
    for (let mask = 0; mask < (1 << members.length); mask += 1) {
      const yes = (i: number) => (mask & (1 << i)) !== 0
      if (members.some((group, i) => group.fixed !== undefined && yes(i) !== (group.fixed === 'yes'))) continue
      if (local.some((edge) => {
        const left = yes(index.get(edge.left)!), right = yes(index.get(edge.right)!)
        return edge.kind === 'equivalent' ? left !== right : edge.kind === 'exclusive' ? left && right : left && !right
      })) continue
      members.forEach((group, i) => {
        const set = feasibleWinners.get(group.id) ?? new Set<Winner>()
        set.add(yes(i) ? 'yes' : 'no'); feasibleWinners.set(group.id, set)
        for (let j = i + 1; j < members.length; j += 1) {
          const key = JSON.stringify([group.id, members[j]!.id])
          const seen = pairSeen.get(key) ?? new Set<string>()
          seen.add(`${yes(i) ? 'yes' : 'no'}|${yes(j) ? 'yes' : 'no'}`); pairSeen.set(key, seen)
        }
      })
      for (const [event, list] of events) {
        const total = list.reduce((sum, i) => sum.plus(yes(i) ? values[i]!.yes : values[i]!.no), new D(0))
        const range = ranges.get(event)
        ranges.set(event, range ? { worst: D.min(range.worst, total), best: D.max(range.best, total) } : { worst: total, best: total })
      }
    }
    if (!members.some((group) => feasibleWinners.has(group.id))) { component.forEach((id) => unavailable.set(id, 'no_feasible_outcomes')); continue }
    for (const [event, list] of events) {
      const parts = eventRange.get(event) ?? new Map()
      parts.set(list.map((i) => component[i]!), ranges.get(event) ?? null)
      eventRange.set(event, parts)
    }
  }
  const marketGaps = (group: BinaryGroup): PayoffGap[] => [
    ...(unavailable.has(group.id) ? [unavailable.get(group.id)!] : []),
    ...(quantityGap(group) ? ['unknown_quantity' as const] : []),
    ...(!quantityGap(group) && basisOf(group) === null ? ['unknown_basis' as const] : []),
  ]
  const markets = groups.map((group) => {
    const basis = basisOf(group), gaps = marketGaps(group)
    return { id: group.id, event: eventOf(group), yes: group.yes, no: group.no, basis: basis?.toFixed() ?? null,
      coverage: (gaps.length ? 'partial' : 'complete') as PayoffCoverage,
      outcomes: (['yes', 'no'] as const).map((winner) => {
        const value = payout(group, winner)
        return { winner, payout: value?.toFixed() ?? null, pnl: basis === null || value === null ? null : value.minus(basis).toFixed(),
          feasible: unavailable.has(group.id) ? null : feasibleWinners.get(group.id)?.has(winner) ?? false }
      }) }
  })
  const unsupportedByEvent = new Map<string, string[]>(), outsideGaps = new Map<string, Set<PayoffGap>>()
  for (const row of unsupported) {
    const event = row.event ?? row.instrument
    unsupportedByEvent.set(event, [...(unsupportedByEvent.get(event) ?? []), row.instrument])
    outsideGaps.set(event, (outsideGaps.get(event) ?? new Set()).add(row.gap ?? 'unsupported_holding'))
  }
  const eventIds = [...new Set([...groups.map(eventOf), ...unsupportedByEvent.keys()])]
  const events = eventIds.map((event) => {
    const list = groups.filter((group) => eventOf(group) === event)
    const parts = eventRange.get(event)
    const outside = unsupportedByEvent.get(event) ?? []
    const gaps = [...new Set<PayoffGap>([
      ...list.flatMap(marketGaps),
      ...(outsideGaps.get(event) ?? []),
      ...(!inventoryComplete ? ['inventory_incomplete' as const] : []),
    ])]
    const ranged = list.length > 0 && !list.some((group) => unavailable.has(group.id) || quantityGap(group)) && !!parts && [...parts.values()].every((part) => part !== null)
    const complete = ranged && !gaps.length
    // Markets of one event in different components share no constraint, so their ranges add.
    const worst = complete ? [...parts!.values()].reduce((sum, part) => sum.plus(part!.worst), new D(0)) : null
    const best = complete ? [...parts!.values()].reduce((sum, part) => sum.plus(part!.best), new D(0)) : null
    const basis = list.length ? list.reduce<Decimal | null>((sum, group) => { const b = basisOf(group); return sum === null || b === null ? null : sum.plus(b) }, new D(0)) : null
    return { id: event, markets: list.map((group) => group.id), basis: outside.length ? null : basis?.toFixed() ?? null,
      coverage: (complete ? 'complete' : list.length ? 'partial' : 'unavailable') as PayoffCoverage, gaps, unsupported: outside,
      worstPayout: worst?.toFixed() ?? null, bestPayout: best?.toFixed() ?? null,
      worstPnl: worst === null || basis === null ? null : worst.minus(basis).toFixed(),
      bestPnl: best === null || basis === null ? null : best.minus(basis).toFixed() }
  })
  const exclusions = [...pairSeen].flatMap(([key, seen]) => {
    const [left, right] = JSON.parse(key) as [string, string]
    const combos = (['yes', 'no'] as const).flatMap((a) => (['yes', 'no'] as const).map((b) => [a, b] as [Winner, Winner]))
      .filter(([a, b]) => !seen.has(`${a}|${b}`))
    return combos.length ? [{ left, right, combinations: combos }] : []
  })
  const gaps = [...new Set<PayoffGap>([...events.flatMap((event) => event.gaps), ...(!inventoryComplete ? ['inventory_incomplete' as const] : [])])]
  // Unavailable when nothing in the view can be valued: every reviewed market is outside enumeration, or nothing is reviewed.
  const nothing = (groups.length > 0 && unavailable.size === groups.length) || (!groups.length && unsupported.length > 0)
  const status = nothing ? 'unavailable' : gaps.length ? 'partial' : 'available'
  return { status, reason: gaps[0] ?? null, gaps, markets, events, exclusions, constraints: edges }
}

/** One settlement asset's view inputs for consolidation (native units), as the engine records them. */
export interface PayoffPart {
  asset: string; rate: string | null
  groups: BinaryGroup[]; constraints: SettlementConstraint[]; missing: string[]; graphLimit: boolean
  payoff?: { rows: PayoffInputRow[]; events: Record<string, string>; unsupported: Array<{ instrument: string; event: string | null }>; inventoryComplete: boolean; status: ScenarioPayoffs['status'] | null }
}

/**
 * Payoffs of every settlement asset of a scenario together, in the reporting currency. Each asset's reviewed markets
 * pay its reference rate per unit and its cost bases convert at the same rate, and reviewed constraints that link
 * markets across venues and assets are applied in one enumeration, so a canonical event held in USD and USDC gets one
 * joint range (never the sum of independently computed worst cases). Instrument identities stay distinct.
 * An asset without a reference rate contributes its holdings as `missing_fx_reference` gaps: the events they belong
 * to are partial, and nothing is assumed at parity.
 */
export function consolidatedPayoffs(parts: PayoffPart[]): ScenarioPayoffs {
  if (parts.some((part) => part.graphLimit)) return unavailablePayoffs('reviewed_graph_limit')
  if (parts.some((part) => !part.payoff)) return unavailablePayoffs('no_feasible_outcomes')
  // The engine's "no feasible outcome" view (contradictory assumptions) carries no inputs at all.
  if (parts.some((part) => part.payoff!.status === 'unavailable' && !part.payoff!.rows.length && !Object.keys(part.payoff!.events).length)) return unavailablePayoffs('no_feasible_outcomes')
  const groups = new Map<string, BinaryGroup>(), owner = new Map<string, string>()
  const rows: PayoffInputRow[] = [], unsupported: NonNullable<PayoffOptions['unsupported']> = [], events = new Map<string, string>()
  for (const part of parts) {
    const own = new Set(part.payoff!.rows.filter((row) => row.quantityKnown === false || !row.quantity.isZero()).map((row) => row.instrument))
    for (const [id, event] of Object.entries(part.payoff!.events)) events.set(id, event)
    for (const group of part.groups) {
      if (!(group.id in part.payoff!.events)) continue
      const held = own.has(group.yes) || own.has(group.no)
      if (held && owner.has(group.id) && owner.get(group.id) !== part.asset) return unavailablePayoffs('joint_enumeration_limit')
      if (held && part.rate) {
        owner.set(group.id, part.asset)
        groups.set(group.id, { ...group, unitPayout: new D(group.unitPayout ?? '1').mul(part.rate).toFixed(), legs: [] })
      } else if (!groups.has(group.id)) groups.set(group.id, { ...group, unitPayout: '1', legs: [] })
    }
    if (part.rate) {
      for (const row of part.payoff!.rows) rows.push({ ...row, basis: row.basis === null ? null : new D(row.basis).mul(part.rate) })
      unsupported.push(...part.payoff!.unsupported)
    } else {
      // Unconvertible holdings: known to exist, value unknown in the reporting currency.
      const eventOfInstrument = new Map(part.groups.flatMap((group) => [[group.yes, part.payoff!.events[group.id] ?? group.id], [group.no, part.payoff!.events[group.id] ?? group.id]] as const))
      for (const row of part.payoff!.rows) if (row.quantityKnown === false || !row.quantity.isZero()) unsupported.push({ instrument: row.instrument, event: eventOfInstrument.get(row.instrument) ?? null, gap: 'missing_fx_reference' })
      unsupported.push(...part.payoff!.unsupported)
      // Their markets stay as logic only, so they never appear as held with a zero payout.
      for (const group of part.groups) if (group.id in part.payoff!.events && !owner.has(group.id) && (own.has(group.yes) || own.has(group.no))) groups.delete(group.id)
    }
  }
  // Markets held only in an unconverted asset are not reported as markets (their holdings are gaps of their events).
  const ids = new Set(groups.keys())
  const missing = [...new Set(parts.flatMap((part) => part.missing))].filter((id) => !ids.has(id)
    && parts.some((part) => part.constraints.some((edge) => (edge.left === id && ids.has(edge.right)) || (edge.right === id && ids.has(edge.left)))))
  // Edges among the reported markets, plus those reaching a market without a reviewed rule (they block feasibility).
  const linked = new Set([...ids, ...missing])
  const constraints = [...new Map(parts.flatMap((part) => part.constraints).filter((edge) => linked.has(edge.left) && linked.has(edge.right))
    .map((edge) => [`${edge.left}|${edge.right}|${edge.kind}`, { left: edge.left, right: edge.right, kind: edge.kind }])).values()]
  return scenarioPayoffs({ groups: [...groups.values()], constraints, missing, rows, unsupported,
    eventOf: (group) => events.get(group.id) ?? group.id, inventoryComplete: parts.every((part) => part.payoff!.inventoryComplete) })
}
