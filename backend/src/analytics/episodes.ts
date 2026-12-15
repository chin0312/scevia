/* Portfolio intelligence over the posted ledger: execution activity, position episodes, episode statistics and daily
   realized results. Everything here reads the replay's own events and ledger legs (accounting/ledger.ts): no second
   accounting engine, no recalculated fees, nothing marked to market. Definitions: docs/PORTFOLIO_INTELLIGENCE.md. */
import { Decimal } from 'decimal.js'
import { createHash } from 'node:crypto'
import type { Evidence, EvidenceReference } from '../accounting/model.js'
import { affectedPositions, replayAccounting } from '../accounting/ledger.js'

const D = Decimal.clone({ precision: 70, rounding: Decimal.ROUND_HALF_EVEN })
type Dec = InstanceType<typeof D>
type State = ReturnType<typeof replayAccounting>
type Event = State['events'][number]
type Leg = State['ledger'][number]
const zero = () => new D(0)
const sum = (values: Dec[]) => values.reduce((total, value) => total.plus(value), zero())
const text = (value: Dec | null) => value?.toFixed() ?? null

/** How an execution's amount is established, strongest first. Only the first three are the user's actual trading. */
export const amountEvidenceClasses = ['provider_reported', 'execution_derived', 'user_declared', 'hypothetical', 'unavailable'] as const
export type AmountEvidence = typeof amountEvidenceClasses[number]

/** Acquisition label of each economic event (the first evidence item that states one). */
export function acquisitionByEvent(evidence: Evidence[]) {
  const result = new Map<string, NonNullable<Evidence['acquisition']> | 'import' | 'provider'>()
  for (const item of evidence) {
    const row = item.observation
    if (!row.id) continue
    const key = JSON.stringify([row.venue, row.account, row.id])
    if (result.has(key) && result.get(key) !== 'import' && result.get(key) !== 'provider') continue
    result.set(key, item.acquisition ?? ('batchId' in item ? 'import' : 'provider'))
  }
  return result
}

/** An execution price is usable as a per-contract amount only for a binary contract paying at most one unit of the
 *  settlement asset: the price must be a probability-scale price of that same execution. */
const contractPrice = (price: string | null) => {
  if (price === null) return null
  const value = new D(price)
  return value.isFinite() && value.gte(0) && value.lte(1) ? value : null
}

/** The executed amount of a posted buy or sell and the evidence that establishes it. */
export function executionAmount(event: Pick<Event, 'type' | 'quantity' | 'price' | 'verifiedNotional' | 'declaredNotional' | 'authority'>,
  acquisition: string | undefined, unitVerified = false): { evidence: AmountEvidence; notional: string | null; reason: string | null } {
  const quantity = event.quantity === null ? null : new D(event.quantity)
  const price = contractPrice(event.price)
  // Quantity × price is an amount only for a catalog-verified binary outcome contract that pays one unit of its
  // settlement asset; an unverified instrument's unit is unknown, whatever its price looks like.
  const derived = unitVerified && quantity?.gt(0) && price !== null ? quantity.mul(price).toFixed() : null
  const reason = !quantity?.gt(0) ? 'execution_quantity_unavailable' : event.price === null ? 'execution_price_unavailable'
    : price === null ? 'execution_price_outside_contract_range' : !unitVerified ? 'contract_unit_unverified' : null
  if (acquisition === 'demo' || acquisition === 'paper') {
    const notional = event.verifiedNotional ?? event.declaredNotional ?? derived
    return { evidence: notional === null ? 'unavailable' : 'hypothetical', notional, reason: notional === null ? reason : null }
  }
  if (event.verifiedNotional !== undefined) return { evidence: 'provider_reported', notional: event.verifiedNotional, reason: null }
  if (event.declaredNotional !== undefined) return { evidence: 'user_declared', notional: event.declaredNotional, reason: null }
  if (derived === null) return { evidence: 'unavailable', notional: null, reason }
  return { evidence: event.authority === 'provider_evidence' ? 'execution_derived' : 'user_declared', notional: derived, reason: null }
}

export type Translate = (asset: string, at: string, amount: string | null) => string | null
/** Whether an execution's instrument is a catalog-verified binary outcome contract (one unit of payout per contract). */
export type UnitVerified = (row: { venue: string; account: string; asset: string; instrument: string | null }) => boolean
const noUnits: UnitVerified = () => false

/** Distinct UTC dates with a posted buy or sell in (from, asOf], across every settlement asset in scope. */
type ExecutionScope = { from: string; asOf: string; asset?: string | null | undefined }
const inExecutionScope = (row: Event, scope: ExecutionScope) =>
  row.timestamp > scope.from && row.timestamp <= scope.asOf && (!scope.asset || row.asset === scope.asset)
const isFill = (row: Event) => row.type === 'buy' || row.type === 'sell'

export function postedExecutions(state: State, scope: ExecutionScope) {
  const posted = new Set(state.ledger.map((leg) => leg.eventId))
  return state.events.filter((row) => isFill(row) && posted.has(row.economicId) && inExecutionScope(row, scope))
}

export function executionDates(state: State, scope: ExecutionScope) {
  return [...new Set(postedExecutions(state, scope).map((row) => row.timestamp.slice(0, 10)))].sort()
}

/** Posted buys and sells in (from, asOf], per settlement asset, with amounts by evidence class. Complete-set
 *  conversions, transfers, deposits, withdrawals, settlements and redemptions aren't ordinary fills and are never
 *  counted as volume; a conversion is counted on its own. */
export function executionActivity(state: State, evidence: Evidence[], options: { from: string; asOf: string; asset?: string | null | undefined; translate?: Translate | undefined; unit?: UnitVerified | undefined }) {
  const acquisition = acquisitionByEvent(evidence)
  const unit = options.unit ?? noUnits
  const posted = new Set(state.ledger.map((leg) => leg.eventId))
  const postedFills = new Set(postedExecutions(state, options).map((row) => row.economicId))
  type Side = 'buy' | 'sell'
  type Total = { buys: number; sells: number; conversions: number; excluded: number; instruments: Set<string>; days: Set<string>; first: string | null; last: string | null
    volume: { buy: Dec; sell: Dec }; byEvidence: Map<AmountEvidence, { count: number; volume: Dec }>; unavailable: number; unavailableReasons: Map<string, number>
    knownFees: Dec; feesUnknown: number; crossAssetFees: number; measured: Record<Side, number>; reporting: { buy: Dec; sell: Dec; measured: Record<Side, number> } }
  const totals = new Map<string, Total>()
  for (const row of state.events) {
    if (!inExecutionScope(row, options)) continue
    const fill = isFill(row), conversion = row.type === 'split' || row.type === 'merge'
    if (!fill && !conversion) continue
    const total = totals.get(row.asset) ?? { buys: 0, sells: 0, conversions: 0, excluded: 0, instruments: new Set(), days: new Set(), first: null, last: null,
      volume: { buy: zero(), sell: zero() }, byEvidence: new Map(), unavailable: 0, unavailableReasons: new Map(), knownFees: zero(), feesUnknown: 0, crossAssetFees: 0, measured: { buy: 0, sell: 0 }, reporting: { buy: zero(), sell: zero(), measured: { buy: 0, sell: 0 } } }
    totals.set(row.asset, total)
    if (!(fill ? postedFills : posted).has(row.economicId)) { total.excluded++; continue }
    if (conversion) { total.conversions++; continue }
    if (row.type === 'buy') total.buys++
    else total.sells++
    if (row.instrument) total.instruments.add(JSON.stringify([row.venue, row.instrument]))
    total.days.add(row.timestamp.slice(0, 10))
    total.first = total.first === null || row.timestamp < total.first ? row.timestamp : total.first
    total.last = total.last === null || row.timestamp > total.last ? row.timestamp : total.last
    if (row.fee === null) total.feesUnknown++
    else if (row.feeAsset && row.feeAsset !== row.asset) total.crossAssetFees++
    else total.knownFees = total.knownFees.plus(row.fee)
    const amount = executionAmount(row, acquisition.get(row.economicId), unit(row))
    const bucket = total.byEvidence.get(amount.evidence) ?? { count: 0, volume: zero() }
    bucket.count++
    total.byEvidence.set(amount.evidence, bucket)
    if (amount.notional === null) {
      total.unavailable++
      if (amount.reason) total.unavailableReasons.set(amount.reason, (total.unavailableReasons.get(amount.reason) ?? 0) + 1)
      continue
    }
    bucket.volume = bucket.volume.plus(amount.notional)
    const side = row.type === 'buy' ? 'buy' : 'sell'
    total.measured[side]++
    total.volume[side] = total.volume[side].plus(amount.notional)
    if (options.translate) {
      const converted = options.translate(row.asset, row.timestamp, amount.notional)
      if (converted !== null) {
        total.reporting.measured[side]++
        total.reporting[side] = total.reporting[side].plus(converted)
      }
    }
  }
  return [...totals.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([asset, total]) => {
    const executions = total.buys + total.sells
    const measured = executions - total.unavailable
    const sideVolume = (side: Side, amount: Dec, known: number) => {
      const count = side === 'buy' ? total.buys : total.sells
      return { amount: known || !count ? amount.toFixed() : null, measuredExecutions: known, unavailableExecutions: count - known,
        completeness: !count ? 'no_executions' : !known ? 'no_measured_amounts' : known < count ? 'known_subtotal' : 'complete' }
    }
    const buy = sideVolume('buy', total.volume.buy, total.measured.buy), sell = sideVolume('sell', total.volume.sell, total.measured.sell)
    const reportingBuy = sideVolume('buy', total.reporting.buy, total.reporting.measured.buy)
    const reportingSell = sideVolume('sell', total.reporting.sell, total.reporting.measured.sell)
    const translated = reportingBuy.measuredExecutions + reportingSell.measuredExecutions
    const eligibleFees = executions - total.feesUnknown - total.crossAssetFees
    const hypothetical = total.byEvidence.get('hypothetical')?.count ?? 0
    return {
      asset, executions, buys: total.buys, sells: total.sells, completeSetConversions: total.conversions, excludedUnposted: total.excluded,
      distinctInstruments: total.instruments.size, instruments: [...total.instruments].sort(), activeDays: total.days.size,
      firstExecutionAt: total.first, lastExecutionAt: total.last,
      // No measured amount is not a zero volume: the totals are null then, and say why.
      volume: { basis: 'execution_notional_before_fees', total: measured ? total.volume.buy.plus(total.volume.sell).toFixed() : null,
        buy: buy.amount, sell: sell.amount, sides: { buy, sell },
        measuredExecutions: measured, unavailableExecutions: total.unavailable, unavailableReasons: Object.fromEntries(total.unavailableReasons),
        completeness: executions === 0 ? 'no_executions' : measured === 0 ? 'no_measured_amounts' : total.unavailable ? 'known_subtotal' : 'complete',
        qualification: hypothetical === measured && measured > 0 ? 'hypothetical' : hypothetical > 0 ? 'includes_hypothetical' : 'recorded' },
      amountEvidence: amountEvidenceClasses.flatMap((kind) => {
        const bucket = total.byEvidence.get(kind)
        return bucket ? [{ evidence: kind, executions: bucket.count, volume: kind === 'unavailable' ? null : bucket.volume.toFixed() }] : []
      }),
      fees: { knownExecutionFees: eligibleFees ? total.knownFees.toFixed() : null, executionsWithUnknownFee: total.feesUnknown,
        executionsWithCrossAssetFee: total.crossAssetFees,
        completeness: !executions ? 'no_executions' : !eligibleFees ? 'no_measured_amounts' : eligibleFees < executions ? 'known_subtotal' : 'complete' },
      reporting: options.translate ? { buy: reportingBuy.amount, sell: reportingSell.amount, sides: { buy: reportingBuy, sell: reportingSell },
        total: translated ? total.reporting.buy.plus(total.reporting.sell).toFixed() : null, missingReference: measured - translated,
        completeness: !executions ? 'no_executions' : !translated ? 'no_measured_amounts' : translated < executions ? 'known_subtotal' : 'complete' } : null,
    }
  })
}

export type EpisodeStatus = 'open' | 'closed'
export interface Episode {
  id: string; venue: string; account: string; asset: string; instrument: string
  status: EpisodeStatus; opening: 'recorded_entry' | 'declared_opening' | 'complete_set_conversion'
  openedAt: string; closedAt: string | null; lastActivityAt: string
  closing: 'exit' | 'settlement' | 'complete_set_conversion' | null
  entries: number; exits: number; acquiredQuantity: string; releasedQuantity: string; quantity: string
  grossAcquisitionCost: string | null; acquisitionFees: string | null; feeInclusiveAcquisitionCost: string | null
  exitFees: string | null; fees: string | null; exitProceeds: string | null
  grossRealized: string | null; netRealized: string | null
  returnOnCost: string | null; grossReturnOnCost: string | null
  durationMs: string | null
  settlement: { status: 'not_held_to_settlement' | 'pending_payout' | 'paid' | 'no_payout'; resolvedAt: string | null; entitled: string; paid: string; pending: string; paidAt: string | null }
  eligibility: 'eligible' | 'open' | 'reporting_reference_missing' | 'unresolved_evidence' | 'complete_set_conversion' | 'acquisition_cost_unavailable' | 'fee_unavailable' | 'result_unavailable' | 'opening_boundary_unverified'
  openingBoundary: 'verified_complete' | 'declared_inventory' | 'verified_flat' | 'first_observed'
  history: 'declared_complete' | 'not_declared'
  amountEvidence: AmountEvidence[]
  /** Lifecycle postings: execution price and amount evidence only for buys and sells (never a reference price). */
  events: Array<{ eventId: string; type: string; at: string; quantityDelta: string; realized: string | null; price: string | null; evidence: AmountEvidence | null; amountReason?: string | null }>
}

/** Position episodes: an episode opens when a position's quantity moves from zero to positive and closes when it
 *  returns to zero. Identity is venue + account + settlement asset + instrument; a reopening starts a new episode.
 *  Settlement payouts stay with the episode that held the entitlement until they are redeemed. */
export function positionEpisodes(state: State, evidence: Evidence[], unit: UnitVerified = noUnits): Episode[] {
  const acquisition = acquisitionByEvent(evidence)
  const affected = affectedPositions(state.discrepancies)
  const events = new Map(state.events.map((row) => [row.economicId, row]))
  const coverage = new Map(state.cash.map((row) => [JSON.stringify([row.venue, row.account, row.asset]), row]))
  const verifiedFlat = new Set<string>()
  type Work = { episode: Episode; quantity: Dec; acquired: Dec; released: Dec; gross: Dec | null; fees: Dec | null; cost: Dec | null; exitFees: Dec | null
    proceeds: Dec | null; grossRealized: Dec | null; netRealized: Dec | null; entitled: Dec; paid: Dec; settlementIds: Set<string>; conversion: boolean }
  const current = new Map<string, Work>()
  const all: Work[] = []
  const bySettlement = new Map<string, Work>()
  const positionKey = (row: { venue: string; account: string; asset: string }, instrument: string) => JSON.stringify([row.venue, row.account, row.asset, instrument])
  for (const leg of state.ledger as Leg[]) {
    const event = events.get(leg.eventId)
    if (!event || !leg.instrument || leg.asset !== event.asset) continue
    const key = positionKey(event, leg.instrument)
    const quantityDelta = new D(leg.quantityDelta)
    let work = current.get(key)
    if (event.type === 'redemption' || event.type === 'paper_resolution_review') {
      const parentId = event.type === 'redemption' ? event.entitlementId : event.relatedEventId
      const owner = (parentId ? bySettlement.get(JSON.stringify([key, parentId])) : undefined)
        ?? all.find((row) => row.episode.instrument === leg.instrument && positionKey(row.episode, row.episode.instrument) === key && row.entitled.minus(row.paid).gt(0))
      if (!owner) continue
      if (event.type === 'redemption') {
        owner.paid = owner.paid.plus(new D(leg.entitlementDelta).negated())
        owner.episode.settlement.paidAt = event.timestamp
      } else {
        // A correction before payout changes the entitlement; one after payout is paid (or charged) directly.
        owner.entitled = owner.entitled.plus(leg.entitlementDelta).plus(leg.cashDelta)
        owner.paid = owner.paid.plus(leg.cashDelta)
        owner.netRealized = owner.netRealized === null || leg.realized === null ? null : owner.netRealized.plus(leg.realized)
        owner.grossRealized = owner.grossRealized === null || leg.realized === null ? null : owner.grossRealized.plus(leg.realized)
      }
      owner.episode.events.push({ eventId: leg.eventId, type: event.type, at: event.timestamp, quantityDelta: '0', realized: leg.realized, price: null, evidence: null })
      owner.episode.lastActivityAt = event.timestamp
      continue
    }
    if (quantityDelta.isZero()) {
      if (event.type === 'opening_position') verifiedFlat.add(key)
      continue
    }
    if (!work && quantityDelta.gt(0)) {
      const opening = event.type === 'opening_position' ? 'declared_opening' : event.type === 'split' ? 'complete_set_conversion' : 'recorded_entry'
      const account = coverage.get(JSON.stringify([event.venue, event.account, event.asset]))
      const complete = account?.historyCoverage === 'user_declared_complete' || account?.historyCoverage === 'simulated_ledger_complete'
      const openingBoundary = event.type === 'opening_position' ? 'declared_inventory'
        : verifiedFlat.has(key) ? 'verified_flat'
          : complete ? 'verified_complete'
            : account?.openingInventoryAt && account.openingInventoryAt <= event.timestamp ? 'declared_inventory' : 'first_observed'
      const episode: Episode = { id: createHash('sha256').update(JSON.stringify([key, leg.eventId])).digest('hex').slice(0, 32),
        venue: event.venue, account: event.account, asset: event.asset, instrument: leg.instrument,
        status: 'open', opening, openedAt: event.timestamp, closedAt: null, lastActivityAt: event.timestamp, closing: null,
        entries: 0, exits: 0, acquiredQuantity: '0', releasedQuantity: '0', quantity: '0',
        grossAcquisitionCost: null, acquisitionFees: null, feeInclusiveAcquisitionCost: null, exitFees: null, fees: null, exitProceeds: null,
        grossRealized: null, netRealized: null, returnOnCost: null, grossReturnOnCost: null, durationMs: null,
        settlement: { status: 'not_held_to_settlement', resolvedAt: null, entitled: '0', paid: '0', pending: '0', paidAt: null },
        eligibility: 'open', openingBoundary, history: complete ? 'declared_complete' : 'not_declared', amountEvidence: [], events: [] }
      work = { episode, quantity: zero(), acquired: zero(), released: zero(), gross: zero(), fees: zero(), cost: zero(), exitFees: zero(), proceeds: zero(),
        grossRealized: zero(), netRealized: zero(), entitled: zero(), paid: zero(), settlementIds: new Set(), conversion: opening === 'complete_set_conversion' }
      current.set(key, work)
      all.push(work)
    }
    if (!work) continue
    const episode = work.episode
    const fill = isFill(event) ? executionAmount(event, acquisition.get(event.economicId), unit(event)) : null
    episode.events.push({ eventId: leg.eventId, type: event.type, at: event.timestamp, quantityDelta: leg.quantityDelta, realized: leg.realized ?? null,
      price: fill ? event.price : event.type === 'settlement' ? event.price : null, evidence: fill?.evidence ?? null, ...(fill ? { amountReason: fill.reason } : {}) })
    episode.lastActivityAt = event.timestamp
    work.quantity = work.quantity.plus(quantityDelta)
    const fee = event.fee === null || (event.feeAsset && event.feeAsset !== event.asset) ? null : new D(event.fee)
    if (quantityDelta.gt(0)) {
      episode.entries++
      work.acquired = work.acquired.plus(quantityDelta)
      work.cost = work.cost === null || leg.basisDelta === null ? null : work.cost.plus(leg.basisDelta)
      if (event.type === 'buy') {
        const amount = fill!
        if (!episode.amountEvidence.includes(amount.evidence)) episode.amountEvidence.push(amount.evidence)
        work.gross = work.gross === null || amount.notional === null ? null : work.gross.plus(amount.notional)
        work.fees = work.fees === null || fee === null ? null : work.fees.plus(fee)
      } else if (event.type === 'opening_position') {
        const notional = event.openingAcquisitionNotional === undefined ? null : new D(event.openingAcquisitionNotional)
        work.gross = work.gross === null || notional === null ? null : work.gross.plus(notional)
        const fees = event.openingAcquisitionFees === undefined ? notional !== null && leg.basisDelta !== null ? new D(leg.basisDelta).minus(notional) : null
          : new D(event.openingAcquisitionFees)
        work.fees = work.fees === null || fees === null ? null : work.fees.plus(fees)
      } else { work.gross = null; work.fees = null; work.conversion = true }
    } else {
      episode.exits++
      const quantity = quantityDelta.negated()
      work.released = work.released.plus(quantity)
      if (event.type === 'sell') {
        const amount = fill!
        if (!episode.amountEvidence.includes(amount.evidence)) episode.amountEvidence.push(amount.evidence)
        work.proceeds = work.proceeds === null || amount.notional === null ? null : work.proceeds.plus(amount.notional)
        work.exitFees = work.exitFees === null || fee === null ? null : work.exitFees.plus(fee)
      } else if (event.type === 'settlement') {
        const payout = new D(leg.entitlementDelta)
        work.proceeds = work.proceeds?.plus(payout) ?? null
        work.entitled = work.entitled.plus(payout)
        work.settlementIds.add(event.id!)
        bySettlement.set(JSON.stringify([key, event.id]), work)
        episode.settlement.resolvedAt = event.timestamp
      } else { work.proceeds = null; work.conversion = true }
      // A merge books its result on the conversion as a whole, not per leg: the episode's result is then unavailable.
      if (event.type === 'merge') { work.grossRealized = null; work.netRealized = null }
      else {
        work.grossRealized = work.grossRealized === null || leg.grossRealized == null ? null : work.grossRealized.plus(leg.grossRealized)
        work.netRealized = work.netRealized === null || leg.realized === null ? null : work.netRealized.plus(leg.realized)
      }
      if (work.quantity.isZero()) {
        episode.status = 'closed'
        episode.closedAt = event.timestamp
        episode.closing = event.type === 'settlement' ? 'settlement' : event.type === 'merge' ? 'complete_set_conversion' : 'exit'
        current.delete(key)
        if (episode.openingBoundary !== 'first_observed' && !affected(episode)) verifiedFlat.add(key)
      }
    }
  }
  return all.map((work) => {
    const episode = work.episode
    const closed = episode.status === 'closed'
    const conflicted = affected(episode)
    const net = conflicted ? null : work.netRealized, gross = conflicted ? null : work.grossRealized
    const cost = conflicted ? null : work.cost, grossCost = conflicted ? null : work.gross
    const fees = work.fees === null || work.exitFees === null ? null : work.fees.plus(work.exitFees)
    const qualifiedOpening = episode.openingBoundary !== 'first_observed'
    const pending = work.entitled.minus(work.paid)
    return { ...episode,
      acquiredQuantity: work.acquired.toFixed(), releasedQuantity: work.released.toFixed(), quantity: work.quantity.toFixed(),
      grossAcquisitionCost: text(grossCost), acquisitionFees: conflicted ? null : text(work.fees), feeInclusiveAcquisitionCost: text(cost),
      exitFees: conflicted ? null : text(work.exitFees), fees: conflicted ? null : text(fees), exitProceeds: conflicted ? null : text(work.proceeds),
      grossRealized: text(gross), netRealized: text(net),
      returnOnCost: closed && qualifiedOpening && net !== null && cost?.gt(0) ? net.div(cost).toFixed() : null,
      grossReturnOnCost: closed && qualifiedOpening && gross !== null && grossCost?.gt(0) ? gross.div(grossCost).toFixed() : null,
      durationMs: closed && !conflicted && qualifiedOpening && episode.opening === 'recorded_entry' ? String(Date.parse(episode.closedAt!) - Date.parse(episode.openedAt)) : null,
      settlement: { ...episode.settlement, entitled: work.entitled.toFixed(), paid: work.paid.toFixed(), pending: pending.toFixed(),
        status: work.settlementIds.size === 0 ? 'not_held_to_settlement' : pending.gt(0) ? 'pending_payout' : work.entitled.isZero() ? 'no_payout' : 'paid',
        paidAt: pending.gt(0) ? null : episode.settlement.paidAt },
      eligibility: !closed ? 'open' : conflicted ? 'unresolved_evidence' : work.conversion && net === null ? 'complete_set_conversion'
        : net !== null ? qualifiedOpening ? 'eligible' : 'opening_boundary_unverified' : cost === null ? 'acquisition_cost_unavailable' : fees === null ? 'fee_unavailable' : 'result_unavailable',
    }
  })
}

/** The evidence record key of a source reference (the same key `applyDecisions` gives a record). */
export const sourceRecordKey = (source: EvidenceReference) => 'batchId' in source ? 'import:' + source.batchId + ':' + source.row : 'provider:' + source.sourceRecordId

/** Episode membership from the ledger's own events: every evidence record merged into an episode's economic events
 *  (an execution's separately recorded fee included) belongs to that episode. A complete-set conversion belongs to the
 *  episode of each instrument it moves. Nothing is assigned by time. */
export function episodeMembership(state: State, episodes: Episode[]) {
  const events = new Map(state.events.map((row) => [row.economicId, row]))
  const byRecord = new Map<string, string[]>(), byEvent = new Map<string, string[]>()
  const add = (map: Map<string, string[]>, key: string, id: string) => { const list = map.get(key) ?? []; if (!list.includes(id)) list.push(id); map.set(key, list) }
  for (const episode of episodes) for (const item of episode.events) {
    add(byEvent, item.eventId, episode.id)
    for (const source of events.get(item.eventId)?.sources ?? []) add(byRecord, sourceRecordKey(source), episode.id)
  }
  return { byRecord, byEvent }
}

const median = (values: Dec[]) => {
  if (!values.length) return null
  const sorted = [...values].sort((left, right) => left.cmp(right))
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle]! : sorted[middle - 1]!.plus(sorted[middle]!).div(2)
}

type EpisodeResult = { episode: Episode; net: string | null; gross: string | null; cost: string | null; fees: string | null }

export function directionalEpisodeStatistics(episodes: Episode[]) {
  const rows = episodes.map((episode) => ({ episode, net: episode.netRealized, gross: null, cost: null, fees: null }))
  const known = rows.flatMap(({ episode, net }) => episode.eligibility === 'eligible' && net !== null ? [new D(net)] : [])
  const profitable = known.filter((value) => value.gt(0)).length
  return {
    eligible: known.length,
    profitable,
    losing: known.filter((value) => value.lt(0)).length,
    breakeven: known.filter((value) => value.isZero()).length,
    winRate: known.length ? new D(profitable).div(known.length).toFixed() : null,
    streaks: episodeStreaks(rows, true),
  }
}

/**
 * Whether the trading history of every account in scope is declared complete over [from, through], so that the absence
 * of a realized posting is a verified zero. This depends only on trading evidence: the complete-history declaration,
 * the opening inventory at its start, and unresolved evidence that affects positions or trading fees. Opening cash, cash
 * balances and unclassified transfers belong to cash accounting and don't decide whether trading realized anything.
 */
function tradingHistoryCovers(state: State, from: string, through: string, asset?: string | null) {
  const accounts = state.cash.filter((row) => !asset || row.asset === asset)
  const tradingIssue = state.discrepancies.some(({ reason, scope }) => scope.type !== 'mark' && reason !== 'same_time_marks_conflict'
    && (scope.instrument !== null || scope.type === 'opening_inventory' || scope.type === 'unresolved_activity'
      || reason === 'provider_activity_requires_reconciliation' || reason === 'history_declaration_conflict')
    && (!asset || scope.asset === asset || scope.feeAsset === asset || scope.asset === 'UNKNOWN'))
  return !tradingIssue && accounts.length > 0 && accounts.every((row) =>
    row.historyFrom !== null && row.historyFrom <= from && row.historyThrough !== null && row.historyThrough >= through
    && row.openingInventoryAt === row.historyFrom)
}

/** Accumulate recognized trading postings in UTC order. Cash transfers and account-level rewards are excluded. */
export function cumulativeTradingRealized(state: State, options: { from: string; asOf: string; asset?: string | undefined; translate: Translate }) {
  let exitNet = zero(), exitGross: Dec | null = zero()
  const daily = new Map<string, { amount: InstanceType<typeof D>; known: number; missing: number }>()
  const timed: { at: string; value: string | null }[] = []
  for (const posting of realizedPostings(state, { from: new Date(Date.parse(options.from) + 1).toISOString(), through: options.asOf, asset: options.asset, tradingOnly: true })) {
    if (posting.kind === 'execution') continue
    const row = daily.get(posting.day) ?? { amount: new D(0), known: 0, missing: 0 }
    const value = options.translate(posting.leg.asset, options.asOf, posting.realized)
    timed.push({ at: posting.event.timestamp, value })
    if (value === null) row.missing++
    else {
      row.amount = row.amount.plus(value)
      row.known++
      if (posting.event.type === 'sell') {
        exitNet = exitNet.plus(value)
        const gross = options.translate(posting.leg.asset, options.asOf, posting.leg.grossRealized ?? null)
        exitGross = exitGross !== null && gross !== null ? exitGross.plus(gross) : null
      }
    }
    daily.set(posting.day, row)
  }
  let total = new D(0), known = 0, missing = 0
  const points: { at: string; amount: string | null; missing: number }[] = [{ at: options.from, amount: '0', missing: 0 }]
  const months = new Map<string, { amount: InstanceType<typeof D>; missing: number }>()
  for (const [day, row] of [...daily].sort(([left], [right]) => left.localeCompare(right))) {
    total = total.plus(row.amount)
    known += row.known
    missing += row.missing
    const month = day.slice(0, 7)
    const monthly = months.get(month) ?? { amount: new D(0), missing: 0 }
    monthly.amount = monthly.amount.plus(row.amount)
    monthly.missing += row.missing
    months.set(month, monthly)
    const end = day + 'T23:59:59.999Z'
    points.push({ at: end < options.asOf ? end : options.asOf, amount: known ? total.toFixed() : null, missing })
  }
  const verifiedNoRealization = daily.size === 0 && tradingHistoryCovers(state, options.from, options.asOf, options.asset)
  const amount = known || verifiedNoRealization ? total.toFixed() : null
  const hasSeries = daily.size > 0 || verifiedNoRealization
  if (hasSeries && points.at(-1)?.at !== options.asOf) points.push({ at: options.asOf, amount, missing })
  // The same cumulative total at each realized posting's own timestamp, for intraday (hourly) series: a sale at noon
  // is realized at noon, not at the end of its UTC day.
  const intraday: typeof points = hasSeries ? [{ at: options.from, amount: '0', missing: 0 }] : []
  if (hasSeries) {
    let running = new D(0), seen = 0, absent = 0
    for (const row of timed.sort((left, right) => left.at.localeCompare(right.at))) {
      if (row.value === null) absent++
      else { running = running.plus(row.value); seen++ }
      intraday.push({ at: row.at, amount: seen ? running.toFixed() : null, missing: absent })
    }
    if (intraday.at(-1)?.at !== options.asOf) intraday.push({ at: options.asOf, amount, missing })
  }
  const attribution = amount !== null && !missing ? {
    exits: exitNet.toFixed(), grossExits: exitGross?.toFixed() ?? null,
    exitFees: exitGross?.minus(exitNet).toFixed() ?? null, otherRealized: total.minus(exitNet).toFixed(),
  } : null
  return { amount, known, missing, points: hasSeries ? points : [], intraday, attribution,
    months: [...months].map(([month, row]) => ({ month, amount: row.missing ? null : row.amount.toFixed() })) }
}

/** How many held positions a historical point values with a provisional carried reference (interval not yet checked)
 *  or with a last observation (the provider's archive was checked and published no newer price). */
/** The holding fields a valuation series reads (a reduced daily state can be reused across requests). */
export type SeriesState = { holdings: ReadonlyArray<Pick<State['holdings'][number], 'asset' | 'quantity' | 'quantityStatus' | 'valuationQualification'>
  & { trackedPerformance: Pick<State['holdings'][number]['trackedPerformance'], 'netUnrealized'> }> }
export const seriesState = (state: SeriesState): SeriesState => ({ holdings: state.holdings.map(({ asset, quantity, quantityStatus, valuationQualification, trackedPerformance }) =>
  ({ asset, quantity, quantityStatus, valuationQualification, trackedPerformance: { netUnrealized: trackedPerformance.netUnrealized } })) })

export function markQualification(state: SeriesState, asset: string | undefined) {
  let carried = 0, lastObserved = 0
  for (const holding of state.holdings) {
    if ((asset && holding.asset !== asset) || !new D(holding.quantity).gt(0)) continue
    const quality = holding.valuationQualification
    if (quality === 'provisional_reference') carried += 1
    if (quality === 'last_observation') lastObserved += 1
  }
  return { carried, lastObserved }
}

export function tradingUnrealized(state: SeriesState, asset: string | undefined, at: string, translate: Translate) {
  let total = new D(0)
  for (const holding of state.holdings) {
    if ((asset && holding.asset !== asset) || !new D(holding.quantity).gt(0)) continue
    if (holding.quantityStatus === 'partial') return null
    const value = translate(holding.asset, at, holding.trackedPerformance.netUnrealized)
    if (value === null) return null
    total = total.plus(value)
  }
  return total.toFixed()
}

function episodeStreaks(rows: EpisodeResult[], complete: boolean) {
  const empty = { longestWin: null, longestLoss: null, current: null }
  if (!complete || rows.some(({ episode }) => episode.history !== 'declared_complete')) return { ...empty, reason: 'history_incomplete' }
  const ordered = rows.filter(({ episode }) => episode.closedAt !== null)
    .sort((a, b) => a.episode.closedAt!.localeCompare(b.episode.closedAt!) || a.episode.id.localeCompare(b.episode.id))
  let longestWin = 0, longestLoss = 0, measured = false
  let current: { outcome: 'win' | 'loss'; count: number } | null = null
  for (let first = 0; first < ordered.length;) {
    const at = ordered[first]!.episode.closedAt
    let last = first, wins = 0, losses = 0
    while (last < ordered.length && ordered[last]!.episode.closedAt === at) {
      const row = ordered[last++]!
      if (row.net === null || row.episode.eligibility !== 'eligible') continue
      measured = true
      const net = new D(row.net)
      if (net.gt(0)) wins++
      if (net.lt(0)) losses++
    }
    const size = last - first
    // A simultaneous batch contributes only when every outcome has the same nonzero sign.
    if (wins !== size && losses !== size) current = null
    else {
      const outcome = wins === size ? 'win' : 'loss'
      const length: number = (current?.outcome === outcome ? current.count : 0) + size
      current = { outcome, count: length }
      if (outcome === 'win') longestWin = Math.max(longestWin, length)
      else longestLoss = Math.max(longestLoss, length)
    }
    first = last
  }
  return measured ? { longestWin, longestLoss, current, reason: null } : { ...empty, reason: 'no_eligible_episodes' }
}

/** Statistics of closed episodes on one denomination. `result` is the episode's net realized result in that
 *  denomination (null when unavailable); everything is computed over the eligible population only. */
export function episodeStatistics(rows: EpisodeResult[], historyComplete = true) {
  const eligible = rows.filter((row) => row.net !== null && row.episode.eligibility === 'eligible')
  const results = eligible.map((row) => new D(row.net!))
  const gains = results.filter((value) => value.gt(0)), losses = results.filter((value) => value.lt(0))
  const sumGains = sum(gains), sumLosses = sum(losses).abs()
  const averageGain = gains.length ? sumGains.div(gains.length) : null
  const averageLoss = losses.length ? sumLosses.div(losses.length) : null
  const withCost = eligible.filter((row) => row.cost !== null && new D(row.cost).gt(0))
  const costTotal = sum(withCost.map((row) => new D(row.cost!)))
  const durations = eligible.flatMap((row) => row.episode.durationMs === null ? [] : [new D(row.episode.durationMs)])
  const grossKnown = rows.filter((row) => row.gross !== null)
  const feeKnown = eligible.filter((row) => row.fees !== null)
  // Gross, fees and net reconcile only over one population: eligible episodes whose gross result and fees are both known.
  const aligned = eligible.filter((row) => row.gross !== null && row.fees !== null)
  const excluded = new Map<string, number>()
  for (const row of rows) if (row.episode.eligibility !== 'eligible' || row.net === null) excluded.set(row.episode.eligibility, (excluded.get(row.episode.eligibility) ?? 0) + 1)
  return {
    population: 'closed_position_episodes', resultBasis: 'net_realized_after_fees',
    closed: rows.length, eligible: eligible.length,
    excluded: [...excluded.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([reason, count]) => ({ reason, count })),
    profitable: gains.length, losing: losses.length, breakeven: eligible.length - gains.length - losses.length,
    winRate: eligible.length ? new D(gains.length).div(eligible.length).toFixed() : null,
    netRealized: eligible.length ? sum(results).toFixed() : null,
    sumOfGains: sumGains.toFixed(), sumOfLosses: sumLosses.toFixed(),
    averageGain: text(averageGain),
    averageLoss: text(averageLoss?.negated() ?? null),
    averageWinLossRatio: averageGain && averageLoss ? averageGain.div(averageLoss).toFixed() : null,
    averageWinLossRatioReason: !averageGain ? 'no_profitable_episodes' : !averageLoss ? 'no_losing_episodes' : null,
    streaks: episodeStreaks(rows, historyComplete),
    largestGain: gains.length ? D.max(...gains).toFixed() : null,
    largestLoss: losses.length ? D.min(...losses).toFixed() : null,
    profitFactor: losses.length ? sumGains.div(sumLosses).toFixed() : null,
    profitFactorReason: !eligible.length ? 'no_eligible_episodes' : losses.length ? null : 'no_losing_episodes',
    expectancy: eligible.length ? sum(results).div(eligible.length).toFixed() : null,
    returnOnCost: { basis: 'sum_of_net_results_over_sum_of_fee_inclusive_acquisition_cost', episodes: withCost.length,
      value: withCost.length ? sum(withCost.map((row) => new D(row.net!))).div(costTotal).toFixed() : null,
      averageEpisodeReturn: withCost.length ? sum(withCost.map((row) => new D(row.net!).div(row.cost!))).div(withCost.length).toFixed() : null },
    holding: { basis: 'recorded_opening_to_closing', measured: durations.length, unmeasured: eligible.length - durations.length,
      meanMs: durations.length ? sum(durations).div(durations.length).toDecimalPlaces(0).toFixed() : null,
      medianMs: text(median(durations)?.toDecimalPlaces(0) ?? null) },
    aligned: { basis: 'eligible_episodes_with_known_gross_and_fees', episodes: aligned.length, excluded: eligible.length - aligned.length,
      grossRealized: aligned.length ? sum(aligned.map((row) => new D(row.gross!))).toFixed() : null,
      fees: aligned.length ? sum(aligned.map((row) => new D(row.fees!))).toFixed() : null,
      netRealized: aligned.length ? sum(aligned.map((row) => new D(row.net!))).toFixed() : null },
    gross: { basis: 'gross_realized_before_fees_of_closed_episodes_with_a_known_gross_result', episodes: grossKnown.length,
      realized: grossKnown.length ? sum(grossKnown.map((row) => new D(row.gross!))).toFixed() : null },
    fees: { basis: 'acquisition_and_exit_fees_of_eligible_episodes', episodes: feeKnown.length, unknown: eligible.length - feeKnown.length,
      total: feeKnown.length ? sum(feeKnown.map((row) => new D(row.fees!))).toFixed() : null },
  }
}

export type PostingKind = 'execution' | 'trading' | 'settlement' | 'other'
/** Every posting that makes up a UTC day's realized result, in ledger order: exits and conversions (trading),
 *  settlement entitlements and paper settlement corrections (settlement), standalone fees, rebates and rewards with a
 *  posted result (other), plus buys as executions without a result. A redemption pays an entitlement already
 *  recognized at settlement and is never a posting. A merge is one posting, on its conversion leg. */
export function realizedPostings(state: State, options: { from: string; through: string; asset?: string | null | undefined; tradingOnly?: boolean | undefined }) {
  const events = new Map(state.events.map((row) => [row.economicId, row]))
  const result: Array<{ day: string; kind: PostingKind; event: Event; leg: Leg; realized: string | null; known: boolean }> = []
  const seen = new Set<string>()
  for (const leg of state.ledger as Leg[]) {
    const event = events.get(leg.eventId)
    if (!event || event.timestamp < options.from || event.timestamp > options.through || (options.asset && leg.asset !== options.asset)) continue
    if (options.tradingOnly && ['deposit', 'withdrawal', 'reward'].includes(event.type)) continue
    const day = event.timestamp.slice(0, 10)
    if (event.type === 'buy') {
      if (leg.asset === event.asset && leg.instrument && !seen.has(leg.eventId)) { seen.add(leg.eventId); result.push({ day, kind: 'execution', event, leg, realized: null, known: true }) }
      continue
    }
    const realizes = event.type === 'sell' || event.type === 'settlement' || event.type === 'merge' || event.type === 'paper_resolution_review'
      || ((event.type === 'fee' || event.type === 'rebate' || event.type === 'reward' || event.type === 'deposit' || event.type === 'withdrawal') && leg.realized !== null)
    if (!realizes || (event.type === 'merge' && leg.instrument) || (event.type !== 'merge' && leg.asset !== event.asset && event.type !== 'fee')) continue
    if (event.type === 'sell') seen.add(leg.eventId)
    const kind: PostingKind = event.type === 'sell' || event.type === 'merge' ? 'trading' : event.type === 'settlement' || event.type === 'paper_resolution_review' ? 'settlement' : 'other'
    result.push({ day, kind, event, leg, realized: leg.realized, known: leg.realized !== null })
  }
  return result
}

export function mondayUtc(day: string) {
  const date = new Date(day + 'T00:00:00Z')
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7)
  return date.toISOString().slice(0, 10)
}

/** Aggregate the same cumulative period P&L at exact valuation boundaries, without filling gaps. */
export function tradingNetCalendar(points: { at: string; amount: string | null }[]) {
  const measures = {
    day: (date: string) => date,
    week: mondayUtc,
    month: (date: string) => date.slice(0, 7),
    year: (date: string) => date.slice(0, 4),
  }
  const result = Object.entries(measures).map(([unit, keyOf]) => {
    const buckets = new Map<string, { first: typeof points[number]; last: typeof points[number] }>()
    for (let i = 1; i < points.length; i++) {
      const last = points[i]!
      const period = keyOf(last.at.slice(0, 10))
      const bucket = buckets.get(period)
      if (bucket) bucket.last = last
      else buckets.set(period, { first: points[i - 1]!, last })
    }
    const values = [...buckets].map(([period, { first, last }]) => ({
      period, from: first.at, through: last.at,
      amount: first.amount !== null && last.amount !== null ? new D(last.amount).minus(first.amount).toFixed() : null,
    }))
    return [unit, values] as const
  })
  return Object.fromEntries(result)
}

export function realizedTotal(rows: { postings: number; missing: number; knownSubtotal: string | null }[]) {
  const known = rows.flatMap((row) => row.knownSubtotal === null ? [] : [new D(row.knownSubtotal)])
  const postings = rows.reduce((total, row) => total + row.postings, 0)
  const missing = rows.reduce((total, row) => total + row.missing, 0)
  const knownSubtotal = known.length ? sum(known).toFixed() : null
  return { postings, missing, knownSubtotal, netRealized: missing ? null : knownSubtotal,
    completeness: !postings ? 'no_realization' as const : !known.length ? 'no_known_amounts' as const : missing ? 'known_subtotal' as const : 'complete' as const }
}

/** Realized postings per UTC day in [from, through]. A posting with an unknown result marks its day incomplete;
 *  nothing becomes zero. A day with only buys has executions without realization. */
export function dailyRealized(state: State, options: { from: string; through: string; asset?: string | null | undefined; translate?: Translate | undefined; tradingOnly?: boolean | undefined }) {
  type Day = { day: string; assets: Map<string, { net: Dec; trading: Dec; settlement: Dec; other: Dec; postings: number; unknown: number; executions: number; reporting: Dec; missingReference: number }> }
  const days = new Map<string, Day>()
  const slot = (day: string, asset: string) => {
    const entry = days.get(day) ?? { day, assets: new Map() }
    days.set(day, entry)
    const value = entry.assets.get(asset) ?? { net: zero(), trading: zero(), settlement: zero(), other: zero(), postings: 0, unknown: 0, executions: 0, reporting: zero(), missingReference: 0 }
    entry.assets.set(asset, value)
    return value
  }
  for (const posting of realizedPostings(state, options)) {
    const value = slot(posting.day, posting.leg.asset)
    if (posting.kind === 'execution' || posting.event.type === 'sell') value.executions++
    if (posting.kind === 'execution') continue
    value.postings++
    if (!posting.known) { value.unknown++; continue }
    const amount = new D(posting.realized!)
    value.net = value.net.plus(amount)
    value[posting.kind] = value[posting.kind].plus(amount)
    if (options.translate) {
      const converted = options.translate(posting.leg.asset, posting.event.timestamp, posting.realized)
      if (converted === null) value.missingReference++
      else value.reporting = value.reporting.plus(converted)
    }
  }
  return [...days.values()].sort((left, right) => left.day.localeCompare(right.day)).map(({ day, assets }) => {
    const entries = [...assets.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([asset, value]) => ({ asset,
      status: value.postings === 0 ? 'executions_without_realization' as const : value.unknown ? 'incomplete' as const : 'complete' as const,
      // An incomplete day has no result: a known part of it is not the day's result.
      netRealized: value.postings === 0 || value.unknown ? null : value.net.toFixed(),
      knownSubtotal: value.postings > value.unknown ? value.net.toFixed() : null,
      trading: value.trading.toFixed(), settlement: value.settlement.toFixed(), other: value.other.toFixed(),
      postings: value.postings, unknownPostings: value.unknown, executions: value.executions,
      reporting: options.translate ? {
        ...realizedTotal([{ postings: value.postings, missing: value.unknown + value.missingReference,
          knownSubtotal: value.postings > value.unknown + value.missingReference ? value.reporting.toFixed() : null }]),
        missingReference: value.missingReference,
      } : null }))
    const reporting = options.translate ? realizedTotal(entries.flatMap((entry) => entry.reporting ?? [])) : null
    if (options.tradingOnly) {
      const from = day === options.from.slice(0, 10) ? options.from : day + 'T00:00:00.000Z'
      const through = day === options.through.slice(0, 10) ? options.through : day + 'T23:59:59.999Z'
      for (const entry of entries) {
        if (!entry.postings && tradingHistoryCovers(state, from, through, entry.asset)) entry.netRealized = '0'
      }
      if (reporting && !reporting.postings && tradingHistoryCovers(state, from, through, options.asset)) {
        reporting.netRealized = '0'
      }
    }
    return { day, assets: entries, reporting,
      partial: (day === options.from.slice(0, 10) && !options.from.endsWith('T00:00:00.000Z'))
        || (day === options.through.slice(0, 10) && !options.through.endsWith('T23:59:59.999Z')) }
  })
}

/** Day-level statistics over complete realized days only (a genuine zero is a break-even day). Days with executions
 *  but nothing realized, incomplete days and days without activity are counted apart and never in the win rate. */
export function realizedDayStatistics(days: Array<{ day: string; value: string | null; state: 'complete' | 'incomplete' | 'executions_without_realization' }>, activeDates: string[], from: string, asOf: string) {
  const complete = days.filter((row) => row.state === 'complete' && row.value !== null).map((row) => ({ day: row.day, value: new D(row.value!) }))
  const gains = complete.filter((row) => row.value.gt(0)), losses = complete.filter((row) => row.value.lt(0))
  const best = complete.reduce<typeof complete[number] | null>((top, row) => (!top || row.value.gt(top.value) ? row : top), null)
  const worst = complete.reduce<typeof complete[number] | null>((low, row) => (!low || row.value.lt(low.value) ? row : low), null)
  const firstIncluded = new Date(Date.parse(from) + 1).toISOString()
  const firstDay = firstIncluded.slice(0, 10), lastDay = asOf.slice(0, 10)
  const calendarDays = Date.parse(from) < Date.parse(asOf) ? (Date.parse(lastDay) - Date.parse(firstDay)) / 86_400_000 + 1 : 0
  const activeTradingDays = new Set(activeDates.filter((day) => day >= firstDay && day <= lastDay)).size
  return {
    population: 'financially_complete_observed_utc_day_results_including_partial_boundary_days',
    partialOpeningDay: firstIncluded.endsWith('T00:00:00.000Z') ? null : firstDay,
    partialClosingDay: asOf.endsWith('T23:59:59.999Z') ? null : lastDay,
    activeTradingDays, calendarDays,
    tradingFrequency: calendarDays ? new D(activeTradingDays).div(calendarDays).toFixed() : null,
    realizedDays: complete.length,
    incompleteDays: days.filter((row) => row.state === 'incomplete' || (row.state === 'complete' && row.value === null)).length,
    executionOnlyDays: days.filter((row) => row.state === 'executions_without_realization').length,
    profitableDays: gains.length, losingDays: losses.length, breakevenDays: complete.length - gains.length - losses.length,
    dayWinRate: complete.length ? new D(gains.length).div(complete.length).toFixed() : null,
    averageProfitableDay: gains.length ? sum(gains.map((row) => row.value)).div(gains.length).toFixed() : null,
    averageLosingDay: losses.length ? sum(losses.map((row) => row.value)).div(losses.length).toFixed() : null,
    bestDay: best ? { day: best.day, value: best.value.toFixed() } : null,
    worstDay: worst ? { day: worst.day, value: worst.value.toFixed() } : null,
  }
}
