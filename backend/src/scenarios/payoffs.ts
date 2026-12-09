/* Settlement payoffs by market and by event for one scenario view (start, verified or with assumptions).

   The scenario's settlement range answers "worst and best for the whole portfolio". This projection answers the
   per-event questions the Scenario Lab shows next to it, from the same reviewed rules, constraints and quantities:
   - each reviewed binary market: its payout and settlement P&L (payout minus cost basis) if YES or NO wins, and
     whether that winner is possible together with every other constraint in the scenario;
   - each canonical event (its markets together): the worst and best feasible payout and P&L;
   - each pair of constrained markets: the joint outcomes the constraints exclude.
   Feasibility is exact enumeration per constraint component (at most 12 markets each); a larger component, or one
   connected to a market whose rule isn't reviewed, leaves its markets' feasibility and its events unavailable. Nothing
   here weights outcomes by likelihood, and unconstrained markets are not assumed independent: a pair without a
   constraint simply has no excluded combination. */
import { Decimal } from 'decimal.js'
import type { BinaryGroup, SettlementConstraint } from '../analytics/settlement.js'

const D = Decimal.clone({ precision: 70, rounding: Decimal.ROUND_HALF_EVEN })
const MAX_COMPONENT = 12
type Winner = 'yes' | 'no'
export interface PayoffInputRow { instrument: string; quantity: Decimal; basis: Decimal | null; quantityKnown?: boolean }
export interface ScenarioPayoffs {
  status: 'available' | 'partial' | 'unavailable'; reason: string | null
  markets: Array<{ id: string; event: string; yes: string; no: string; basis: string | null
    outcomes: Array<{ winner: Winner; payout: string; pnl: string | null; feasible: boolean | null }> }>
  events: Array<{ id: string; markets: string[]; basis: string | null; worstPayout: string | null; bestPayout: string | null; worstPnl: string | null; bestPnl: string | null }>
  exclusions: Array<{ left: string; right: string; combinations: Array<[Winner, Winner]> }>
  constraints: SettlementConstraint[]
}

export function scenarioPayoffs(groups: BinaryGroup[], constraints: SettlementConstraint[], missing: string[],
  rows: PayoffInputRow[], eventOf: (group: BinaryGroup) => string, limited = false): ScenarioPayoffs {
  if (limited) return { status: 'unavailable', reason: 'reviewed_graph_limit', markets: [], events: [], exclusions: [], constraints: [] }
  const byInstrument = new Map(rows.filter((row) => !row.quantity.isZero()).map((row) => [row.instrument, row]))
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
  const payout = (group: BinaryGroup, winner: Winner) => group.legs.reduce((total, leg) =>
    leg.instrument === (winner === 'yes' ? group.yes : group.no) ? total.plus(new D(leg.quantity).mul(group.unitPayout ?? '1')) : total, new D(0))
  const basisOf = (group: BinaryGroup) => {
    let total: Decimal | null = new D(0)
    for (const instrument of [group.yes, group.no]) {
      const row = byInstrument.get(instrument)
      if (!row) continue
      total = total === null || row.basis === null || row.quantityKnown === false ? null : total.plus(row.basis)
    }
    return total
  }
  // Exact enumeration per component: feasible winners per market, excluded pairs, and each event's payout range.
  const feasibleWinners = new Map<string, Set<Winner>>()
  const unavailable = new Set<string>()
  const pairSeen = new Map<string, Set<string>>()
  const eventRange = new Map<string, Map<string[], { worst: Decimal; best: Decimal } | null>>()
  const done = new Set<string[]>()
  for (const component of componentOf.values()) {
    if (done.has(component)) continue
    done.add(component)
    if (component.length > MAX_COMPONENT || component.some((id) => blockedByMissing.has(id))) { component.forEach((id) => unavailable.add(id)); continue }
    const members = component.map((id) => byId.get(id)!)
    const index = new Map(component.map((id, i) => [id, i]))
    const local = edges.filter((edge) => index.has(edge.left))
    const values = members.map((group) => ({ yes: payout(group, 'yes'), no: payout(group, 'no') }))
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
    if (!members.some((group) => feasibleWinners.has(group.id))) { component.forEach((id) => unavailable.add(id)); continue }
    for (const [event, list] of events) {
      const parts = eventRange.get(event) ?? new Map()
      parts.set(list.map((i) => component[i]!), ranges.get(event) ?? null)
      eventRange.set(event, parts)
    }
  }
  const markets = groups.map((group) => {
    const basis = basisOf(group)
    return { id: group.id, event: eventOf(group), yes: group.yes, no: group.no, basis: basis?.toFixed() ?? null,
      outcomes: (['yes', 'no'] as const).map((winner) => {
        const value = payout(group, winner)
        return { winner, payout: value.toFixed(), pnl: basis === null ? null : value.minus(basis).toFixed(),
          feasible: unavailable.has(group.id) ? null : feasibleWinners.get(group.id)?.has(winner) ?? false }
      }) }
  })
  const eventIds = [...new Set(groups.map(eventOf))]
  const events = eventIds.map((event) => {
    const list = groups.filter((group) => eventOf(group) === event)
    const parts = eventRange.get(event)
    const complete = !list.some((group) => unavailable.has(group.id)) && parts && [...parts.values()].every((part) => part !== null)
    // Markets of one event in different components share no constraint, so their ranges add.
    const worst = complete ? [...parts.values()].reduce((sum, part) => sum.plus(part!.worst), new D(0)) : null
    const best = complete ? [...parts.values()].reduce((sum, part) => sum.plus(part!.best), new D(0)) : null
    const basis = list.reduce<Decimal | null>((sum, group) => { const b = basisOf(group); return sum === null || b === null ? null : sum.plus(b) }, new D(0))
    return { id: event, markets: list.map((group) => group.id), basis: basis?.toFixed() ?? null,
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
  const status = !groups.length ? 'available' : unavailable.size === groups.length ? 'unavailable' : unavailable.size ? 'partial' : 'available'
  return { status, reason: status === 'available' ? null : [...unavailable].some((id) => blockedByMissing.has(id)) ? 'connected_rule_unavailable' : 'joint_enumeration_limit',
    markets, events, exclusions, constraints: edges }
}
