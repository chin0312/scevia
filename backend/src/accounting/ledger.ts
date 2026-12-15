import { isQualifiedLastTrade, lastTradeExpired, lastTradeMethodology } from '../tracking/last-trade.js'
import { Decimal } from 'decimal.js'
import type { Evidence, EvidenceReference, FinancialObservation } from './model.js'
import { isLiveReferenceSource, liveReferenceExpired } from '../tracking/freshness.js'

/** A mark whose validity isn't a live-quote window: captured evidence or an archival close (not a qualified last trade). */
const durableReference = (reference: { source: string; method?: string } | null | undefined) =>
  !reference || (!isLiveReferenceSource(reference.source) && !isQualifiedLastTrade(reference as Parameters<typeof isQualifiedLastTrade>[0])
    && reference.method !== 'catalog_presence_unverified')
export type { Evidence } from './model.js'

const Money = Decimal.clone({ precision: 70, rounding: Decimal.ROUND_HALF_EVEN })
const zero = () => new Money(0)
const financialValues = ({ canonicalInstrumentId: _association, ...values }: FinancialObservation) => values

/** `carryForward`: historical series (performance and allocation history, Historical Replay) may value a contract at
 *  its last eligible observed price after that price would otherwise expire (docs/METHODOLOGY.md "Historical valuation
 *  policy"). The carried price is classified by what is known about the interval since it was observed:
 *  - `last_observation`: the provider's archive was checked over the whole interval (an `archive_checked` row from a
 *    completed or exhausted recovery job) and published no newer qualified price, so the market didn't trade a newer
 *    close: the last observation is the defensible value.
 *  - `provisional_reference`: the interval hasn't been checked yet (acquisition missed it and recovery is pending, or the
 *    source publishes no archive). The value is shown as provisional for at most 7 days, the bound within which automatic
 *    daily recovery (every 15 minutes) and the 7-day opening search establish or rule out a newer price.
 *  - beyond that, an unchecked interval has no defensible value: the holding is unavailable, never a flat carried line.
 *  Without carryForward, a non-live mark older than 24 hours is unavailable (current-state valuation). */
export interface AccountingOptions { carryForward?: boolean }
const CARRIED_MS = 86_400_000
export const STALE_CARRIED_MS = 7 * 86_400_000
/** Whether [from, through] lies inside the union of checked ranges (contiguous ranges join at their millisecond edges). */
function coveredBy(ranges: Array<[number, number]> | undefined, from: number, through: number) {
  if (!ranges?.length) return false
  let cursor: number | null = null
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (cursor === null) { if (start > from) return false; cursor = end; continue }
    if (start > cursor + 1) break
    cursor = Math.max(cursor, end)
  }
  return cursor !== null && cursor >= through
}

/** Positions whose replay is affected by unresolved evidence (a conflict in the instrument, its complete-set
 *  counterpart, or the whole account scope). Same-time mark conflicts don't affect financial results. */
export function affectedPositions(discrepancies: Array<{ reason: string; scope: Pick<FinancialObservation, 'venue' | 'account' | 'asset' | 'instrument' | 'type' | 'completeSet'> }>) {
  const positionIssues = new Set(discrepancies.filter(({ scope, reason }) => scope.instrument !== null
    || reason === 'provider_activity_requires_reconciliation' || scope.type === 'opening_inventory')
    .filter(({ reason }) => reason !== 'same_time_marks_conflict')
    .flatMap(({ scope }) => [scope.type === 'unresolved_activity' ? null : scope.instrument, ...(scope.completeSet ? [scope.completeSet.counterInstrument] : [])]
      .map((instrument) => JSON.stringify([scope.venue, scope.account, scope.asset, instrument]))))
  return (entry: Pick<FinancialObservation, 'venue' | 'account' | 'asset' | 'instrument'>) =>
    positionIssues.has(JSON.stringify([entry.venue, entry.account, entry.asset, entry.instrument]))
      || positionIssues.has(JSON.stringify([entry.venue, entry.account, entry.asset, null]))
      || positionIssues.has(JSON.stringify([entry.venue, entry.account, 'UNKNOWN', null]))
}

export function replayAccounting(evidence: Evidence[], asOf: string, providerEvidencePresent = false, options: AccountingOptions = {}) {
  return prepareAccounting(evidence, asOf, providerEvidencePresent, options)(asOf, [])!
}

export function prepareAccounting(evidence: Evidence[], cutoff: string, providerEvidencePresent = false, options: AccountingOptions = {}) {
  const groups = new Map<string, Evidence[]>()
  const discrepancies: Array<{ reason: string; sources: EvidenceReference[]; scope: Pick<FinancialObservation, 'venue' | 'account' | 'asset' | 'instrument' | 'type' | 'feeAsset' | 'completeSet'> }> = []
  const sources = (items: Evidence[]): EvidenceReference[] => items.map((item) => 'batchId' in item
    ? { batchId: item.batchId, row: item.row }
    : { providerAccountId: item.providerAccountId, sourceRecordId: item.sourceRecordId, payloadSha256: item.payloadSha256 })
  const scope = ({ venue, account, asset, instrument, type, feeAsset, completeSet }: FinancialObservation) => ({ venue, account, asset, instrument, type, feeAsset, ...(completeSet ? { completeSet } : {}) })
  for (const item of evidence) {
    const event = item.observation
    if (event.timestamp > cutoff) continue
    if (item.unresolvedReason || !event.id) { discrepancies.push({ reason: item.unresolvedReason ?? 'economic_id_missing', sources: sources([item]), scope: scope(event) }); continue }
    const key = JSON.stringify([event.venue, event.account, event.id])
    const group = groups.get(key) ?? []
    group.push(item)
    groups.set(key, group)
  }
  const events = [...groups.entries()].flatMap(([id, group]) => {
    const observation = financialValues(group[0]!.observation)
    const fingerprint = JSON.stringify(observation)
    if (group.some((item) => JSON.stringify(financialValues(item.observation)) !== fingerprint)) {
      discrepancies.push({ reason: 'conflicting_observations', sources: sources(group), scope: scope(observation) })
      return []
    }
    const authority = group.some((item) => item.authority === 'user_accepted') ? 'user_accepted'
      : group.some((item) => 'providerAccountId' in item) ? 'provider_evidence' : 'user_declared'
    return [{ ...observation, economicId: id, authority, managedHistory: observation.type === 'history_complete' && group.every((item) => item.acquisition === 'demo' || item.acquisition === 'paper'), sources: sources(group), marketReference: group[0]!.marketReference }]
  }).sort((a, b) => a.timestamp.localeCompare(b.timestamp)
    || Number(b.type === 'opening_inventory' || b.type === 'opening_cash')
      - Number(a.type === 'opening_inventory' || a.type === 'opening_cash')
    || Number(a.feeTiming === 'execution_evidence') - Number(b.feeTiming === 'execution_evidence')
    || Number(b.simulatedResolution !== undefined) - Number(a.simulatedResolution !== undefined)
    || (a.sequence ?? 0) - (b.sequence ?? 0) || a.economicId.localeCompare(b.economicId))
  const positions = new Map<string, {
    venue: string; account: string; asset: string; instrument: string
    quantity: Decimal; basis: Decimal | null; grossBasis: Decimal | null; meanAcquisitionTime: Decimal | null; acquisitionFees: Decimal | null; grossRealized: Decimal | null; netRealized: Decimal | null; observedInventory: boolean; declaredOpening: boolean; entitlements: Map<string, { quantity: Decimal; rate: Decimal }>; pendingQuantity: Decimal; pending: Decimal
    marketTerminalAt?: string; resolvedAt?: string; settledAt?: string; mark: Decimal | null; markAt: string | null; markSources: EvidenceReference[]; marketReference?: Evidence['marketReference']
    /** The latest mark from a non-live reference (captured evidence, an archival close), kept so a later live quote
     *  that expires falls back to it within its own validity instead of leaving the value unavailable. */
    durable?: { mark: Decimal; markAt: string; markSources: EvidenceReference[]; marketReference?: Evidence['marketReference'] }
    /** Ranges over which the provider's archive was checked (recovery completed or exhausted). */
    checked?: Array<[number, number]>
  }>()
  const cash = new Map<string, {
    venue: string; account: string; asset: string; delta: Decimal; opening: Decimal | null; openingAt: string | null
    contributions: Decimal; unclassifiedCashFlow: boolean; realized: Decimal; fees: Decimal; posted: boolean; inventoryOpeningAt: string | null; coverageFrom: string | null; coverageThrough: string | null; managedHistory: boolean; incomplete: boolean; pnlIncomplete: boolean
  }>()
  type FeeEffect = { kind: 'execution' | 'standalone' | 'funding'; amount: string | null }
  const ledger: Array<{
    eventId: string; asset: string; instrument?: string; cashDelta: string; quantityDelta: string; basisDelta: string | null; entitlementDelta: string; realized: string | null; grossRealized?: string | null; grossBasisReleased?: string | null; quantityBeforeExit?: string; meanAcquisitionAgeMs?: string | null; feeEffect?: FeeEffect
  }> = []
  const getCash = (event: FinancialObservation, asset = event.asset) => {
    const key = JSON.stringify([event.venue, event.account, asset])
    let state = cash.get(key)
    if (!state) {
      state = { venue: event.venue, account: event.account, asset, delta: zero(), opening: null, openingAt: null,
        contributions: zero(), unclassifiedCashFlow: false, realized: zero(), fees: zero(), posted: false, inventoryOpeningAt: null, coverageFrom: null, coverageThrough: null, managedHistory: false, incomplete: false, pnlIncomplete: false }
      cash.set(key, state)
    }
    return state
  }
  function positionFor(event: FinancialObservation, instrument: string) {
    const key = JSON.stringify([event.venue, event.account, event.asset, instrument])
    let holding = positions.get(key)
    if (!holding) {
      holding = { venue: event.venue, account: event.account, asset: event.asset, instrument,
        quantity: zero(), basis: zero(), grossBasis: zero(), meanAcquisitionTime: null, acquisitionFees: zero(), grossRealized: zero(), netRealized: zero(), observedInventory: false, declaredOpening: false, entitlements: new Map(),
        pendingQuantity: zero(), pending: zero(), mark: null, markAt: null, markSources: [] }
      positions.set(key, holding)
    }
    return holding
  }
  const ordering = new Map<string, { count: number; buysOnly: boolean }>()
  const orderKey = (event: FinancialObservation, instrument = event.instrument) =>
    JSON.stringify([event.venue, event.account, instrument, event.asset, event.timestamp, event.sequence ?? 0])
  const positionKeys = (event: FinancialObservation) => event.completeSet
    ? [orderKey(event), orderKey(event, event.completeSet.counterInstrument)] : [orderKey(event)]
  const affectsPosition = (event: FinancialObservation) => event.type !== 'paper_resolution_review' && !event.simulatedResolution
    && (event.completeSet !== undefined || ['opening_position', 'buy', 'sell', 'settlement', 'redemption'].includes(event.type))
  for (const event of events.filter(affectsPosition)) {
    for (const key of positionKeys(event)) {
      const previous = ordering.get(key)
      ordering.set(key, { count: (previous?.count ?? 0) + 1, buysOnly: event.type === 'buy' && (previous?.buysOnly ?? true) })
    }
  }
  const markGroups = new Map<string, Set<string>>()
  const markKey = (event: FinancialObservation) => JSON.stringify([event.venue, event.account, event.instrument, event.asset, event.timestamp])
  for (const event of events.filter((candidate) => candidate.type === 'mark' && !candidate.simulatedResolution
    && candidate.marketReference?.method !== 'archive_checked')) {
    const key = markKey(event)
    const prices = markGroups.get(key) ?? new Set<string>()
    prices.add(event.price!)
    markGroups.set(key, prices)
  }
  const eventIndex = new Map(events.map((event) => [event.economicId, event]))
  const linkedFees = new Map<string, typeof events>()
  for (const event of events) {
    if (!event.relatedEventId || event.feeTiming !== 'execution_evidence') continue
    const key = JSON.stringify([event.venue, event.account, event.relatedEventId])
    const parent = eventIndex.get(key)
    if (!parent || !['buy', 'sell'].includes(parent.type) || parent.timestamp > event.timestamp || parent.fee !== null) continue
    const candidates = linkedFees.get(key) ?? []
    candidates.push(event)
    linkedFees.set(key, candidates)
  }
  const usedFeeEvents = new Set<string>()
  const postedEvents = new Set<string>()
  const effectivePaperRates = new Map<string, string>()
  for (const [key, candidates] of linkedFees) {
    if (candidates.length !== 1) continue
    const charge = candidates[0]!
    const parent = eventIndex.get(key)!
    if (charge.asset !== (parent.feeAsset ?? parent.asset)) continue
    parent.fee = charge.type === 'rebate' ? new Money(charge.amount!).negated().toFixed() : charge.amount
    parent.sources = [...parent.sources, ...charge.sources]
    usedFeeEvents.add(charge.economicId)
  }
  for (const event of events) {
    const money = getCash(event)
    const reject = (reason: string) => discrepancies.push({ reason, sources: event.sources, scope: scope(event) })
    if (affectsPosition(event) && positionKeys(event).some((key) => { const group = ordering.get(key)!; return group.count > 1 && !group.buysOnly })) { reject('position_event_order_ambiguous'); continue }

    if (event.simulatedResolution && event.instrument) {
      const holding = positionFor(event, event.instrument)
      if (event.simulatedResolution.effect !== 'payout') {
        holding.resolvedAt = event.timestamp
        holding.mark = null
        holding.markAt = null
        holding.markSources = []
        delete holding.marketReference
        if (holding.quantity.isZero()) continue
        if (event.simulatedResolution.effect === 'unverified_resolution') {
          reject('simulated_resolution_payout_unverified')
          continue
        }
        event.quantity = holding.quantity.toFixed()
        event.amount = holding.quantity.mul(event.price!).toFixed()
      } else {
        const entitlement = holding.entitlements.get(event.entitlementId!)
        if (!entitlement) continue
        event.quantity = entitlement.quantity.toFixed()
        event.amount = entitlement.rate.mul(entitlement.quantity).toFixed()
      }
    } else if (event.type !== 'paper_resolution_review' && event.instrument && positionFor(event, event.instrument).resolvedAt) {
      if (event.type !== 'mark') reject('simulated_market_already_resolved')
      continue
    }
    const amount = new Money(event.amount ?? 0)
    let feeEffect: FeeEffect | undefined
    let delta = zero()
    let quantityDelta = zero()
    let basisDelta: Decimal | null = zero()
    let entitlementDelta = zero()
    let realized: Decimal | null = null
    let exitEvidence: { grossRealized: string | null; grossBasisReleased: string | null; quantityBeforeExit: string; meanAcquisitionAgeMs: string | null } | undefined
    if (event.type === 'paper_resolution_review') {
      const correctedRate = event.paperResolutionReview?.correctedRate
      if (correctedRate === undefined) continue
      const parentId = JSON.stringify([event.venue, event.account, event.relatedEventId])
      const creditId = JSON.stringify([event.venue, event.account, event.relatedEventId + ':credit'])
      const parent = eventIndex.get(parentId)
      const previous = effectivePaperRates.get(parentId) ?? parent?.price
      if (!parent || parent.type !== 'settlement' || parent.instrument !== event.instrument || parent.asset !== event.asset
        || !parent.quantity || !parent.price || !event.instrument || !postedEvents.has(parentId)
        || !previous || (event.paperResolutionReview?.previousRate ?? parent.price) !== previous
        || !['0', '1'].includes(correctedRate) || !amount.eq(new Money(parent.quantity).mul(new Money(correctedRate).minus(previous)))) {
        reject('paper_resolution_adjustment_parent_unavailable'); continue
      }
      const holding = positionFor(event, event.instrument)
      if (postedEvents.has(creditId)) {
        delta = amount
      } else {
        const entitlement = holding.entitlements.get(parent.id!)
        if (!entitlement || !entitlement.quantity.eq(parent.quantity) || !entitlement.rate.eq(previous)) {
          reject('paper_resolution_adjustment_entitlement_unavailable'); continue
        }
        entitlement.rate = new Money(correctedRate)
        holding.pending = holding.pending.plus(amount)
        entitlementDelta = amount
      }
      effectivePaperRates.set(parentId, correctedRate)
      realized = amount
      holding.grossRealized = holding.grossRealized?.plus(amount) ?? null
      holding.netRealized = holding.netRealized?.plus(amount) ?? null
    } else if (event.type === 'history_complete') {
      if (!event.coveredThrough || money.coverageFrom !== null) { reject('history_declaration_conflict'); continue }
      money.coverageFrom = event.timestamp
      money.coverageThrough = event.coveredThrough
      money.managedHistory = event.managedHistory
      continue
    } else if (event.type === 'opening_inventory') {
      if (money.inventoryOpeningAt !== null || [...positions.values()].some((holding) => holding.venue === event.venue
        && holding.account === event.account && holding.asset === event.asset && holding.observedInventory)) {
        reject('opening_inventory_conflict'); continue
      }
      money.inventoryOpeningAt = event.timestamp
      continue
    } else if (event.type === 'opening_cash') {
      if (money.opening !== null || money.posted) {
        reject('opening_cash_conflict'); continue
      }
      money.opening = amount
      money.openingAt = event.timestamp
    } else if (event.type === 'deposit' || event.type === 'withdrawal') {
      delta = event.type === 'deposit' ? amount : amount.negated()
      if (event.sources.some((item) => 'providerAccountId' in item)) {
        money.unclassifiedCashFlow = true
        feeEffect = { kind: 'funding', amount: event.fee }
        if (event.fee === null) money.incomplete = true
        else {
          delta = delta.minus(event.fee)
          money.fees = money.fees.plus(event.fee)
          realized = new Money(event.fee).negated()
        }
      } else money.contributions = money.contributions.plus(delta)
    } else if (event.type === 'fee' || event.type === 'rebate' || event.type === 'reward') {
      if (event.relatedEventId && event.feeTiming === 'execution_evidence') {
        const related = eventIndex.get(JSON.stringify([event.venue, event.account, event.relatedEventId]))
        if (!related || !['buy', 'sell'].includes(related.type) || related.timestamp > event.timestamp) {
          reject('related_fee_event_unavailable'); continue
        }
        if (!postedEvents.has(related.economicId)) { reject('execution_fee_parent_not_posted'); continue }
        if (usedFeeEvents.has(event.economicId)) continue
        if (related.fee !== null) {
          const signed = event.type === 'fee' ? amount : amount.negated()
          if ((related.feeAsset ?? related.asset) !== event.asset || !signed.eq(related.fee)) {
            reject('linked_fee_conflicts_with_attached_fee')
          }
          continue
        }
        reject('fee_allocation_to_trade_unverified')
        continue
      }
      delta = event.type === 'fee' ? amount.negated() : amount
      if (event.type !== 'reward') {
        money.fees = money.fees.minus(delta)
        feeEffect = { kind: 'standalone', amount: delta.negated().toFixed() }
      }
      realized = delta
    } else if (event.type === 'split' || event.type === 'merge') {
      const quantity = new Money(event.quantity ?? 0)
      const legs = event.completeSet
      if (!legs || !event.instrument || legs.counterInstrument === event.instrument
        || !quantity.gt(0) || !quantity.eq(amount)) { reject('complete_conversion_legs_required'); continue }
      const fraction = new Money(legs.primaryBasisFraction)
      if (fraction.lt(0) || fraction.gt(1)) { reject('complete_conversion_legs_required'); continue }
      const primary = positionFor(event, event.instrument)
      const counter = positionFor(event, legs.counterInstrument)
      const split = event.type === 'split'
      if (!split && (primary.quantity.lt(quantity) || counter.quantity.lt(quantity))) {
        reject('insufficient_complete_set_inventory'); continue
      }
      delta = split ? amount.negated() : amount
      let released: Decimal | null = zero()
      for (const [index, holding] of [primary, counter].entries()) {
        const positionDelta = split ? quantity : quantity.negated()
        const cost = split ? (index === 0 ? amount.mul(fraction) : amount.minus(amount.mul(fraction)))
          : holding.basis === null ? null : quantity.eq(holding.quantity) ? holding.basis.negated()
            : holding.basis.mul(quantity).div(holding.quantity).negated()
        holding.observedInventory = true
        holding.quantity = holding.quantity.plus(positionDelta)
        holding.basis = holding.quantity.isZero() ? zero()
          : holding.basis === null || cost === null ? null : holding.basis.plus(cost)
        holding.grossBasis = holding.quantity.isZero() ? zero() : null
        holding.meanAcquisitionTime = null
        holding.acquisitionFees = holding.quantity.isZero() ? zero() : null
        if (!split) { holding.grossRealized = null; holding.netRealized = null }
        released = released === null || cost === null ? null : released.minus(cost)
        ledger.push({ eventId: event.economicId, asset: event.asset, instrument: holding.instrument, cashDelta: '0',
          quantityDelta: positionDelta.toFixed(), basisDelta: cost?.toFixed() ?? null, entitlementDelta: '0', realized: null })
      }
      if (!split) {
        realized = released === null ? null : amount.minus(released)
        if (realized === null) money.pnlIncomplete = true
      }
    } else {
      const holding = positionFor(event, event.instrument!)
      const quantity = new Money(event.quantity ?? 0)
      const price = new Money(event.price ?? 0)
      const fee = new Money(event.fee ?? 0)
      const sameAsset = !event.feeAsset || event.feeAsset === event.asset
      if (event.type === 'mark') {
        if (event.terminalMarketReference) {
          holding.marketTerminalAt = event.timestamp
          holding.mark = null
          holding.markAt = null
          holding.markSources = event.sources
          holding.marketReference = event.marketReference
          continue
        }
        if (holding.marketTerminalAt) continue
        if (event.marketReference?.method === 'archive_checked') {
          // Not a price: the provider's archive was checked over this range (the carry-forward policy's evidence).
          (holding.checked ??= []).push([Date.parse(event.timestamp), Date.parse(event.coveredThrough ?? event.timestamp)])
          continue
        }
        holding.markSources = event.sources
        holding.marketReference = event.marketReference
        if (event.marketReference?.method === 'catalog_presence_unverified') {
          holding.mark = null
          holding.markAt = null
          continue
        }
        if (markGroups.get(markKey(event))!.size > 1) {
          holding.mark = null
          holding.markAt = event.timestamp
          reject('same_time_marks_conflict')
          continue
        }
        holding.mark = price
        holding.markAt = event.timestamp
        if (!durableReference(event.marketReference)) continue
        holding.durable = { mark: price, markAt: event.timestamp, markSources: event.sources, marketReference: event.marketReference }
        continue
      }
      if (event.type === 'redemption') {
        const candidates = [...holding.entitlements.entries()].filter(([id, entitlement]) =>
          (event.entitlementId === undefined || id === event.entitlementId)
          && entitlement.quantity.gte(quantity) && entitlement.rate.mul(quantity).eq(amount))
        if (candidates.length !== 1) { reject('redemption_entitlement_mismatch_or_ambiguity'); continue }
        const [id, entitlement] = candidates[0]!
        entitlement.quantity = entitlement.quantity.minus(quantity)
        if (entitlement.quantity.isZero()) holding.entitlements.delete(id)
        entitlementDelta = amount.negated()
        holding.pending = holding.pending.minus(amount)
        holding.pendingQuantity = holding.pendingQuantity.minus(quantity)
        delta = amount
      } else if (event.type === 'opening_position' || event.type === 'buy') {
        if (event.type === 'opening_position' && holding.observedInventory) {
          reject('opening_position_conflict'); continue
        }
        if (event.type === 'opening_position') holding.declaredOpening = true
        holding.observedInventory = true
        quantityDelta = quantity
        const notional = event.type === 'buy'
          ? new Money(event.verifiedNotional ?? event.declaredNotional ?? quantity.mul(price).toFixed())
          : quantity.isZero() ? zero() : event.openingAcquisitionNotional === undefined ? null : new Money(event.openingAcquisitionNotional)
        const priorQuantity = holding.quantity
        holding.quantity = priorQuantity.plus(quantity)
        if (event.type === 'buy') {
          const acquiredAt = new Money(Date.parse(event.timestamp))
          holding.meanAcquisitionTime = priorQuantity.isZero() ? acquiredAt : holding.meanAcquisitionTime === null ? null
            : holding.meanAcquisitionTime.mul(priorQuantity).plus(acquiredAt.mul(quantity)).div(holding.quantity)
        } else if (!quantity.isZero()) holding.meanAcquisitionTime = null
        const cost = event.type === 'opening_position' ? (event.amount === null && !quantity.isZero() ? null : amount)
          : event.fee === null || !sameAsset ? null : notional!.plus(fee)
        const openingFees = event.openingAcquisitionFees === undefined ? null : new Money(event.openingAcquisitionFees)
        const knownFees = event.type === 'buy' ? event.fee === null || !sameAsset ? null : fee
          : quantity.isZero() ? zero() : openingFees ?? (cost !== null && notional !== null ? cost.minus(notional) : null)
        holding.acquisitionFees = holding.acquisitionFees === null || knownFees === null ? null : holding.acquisitionFees.plus(knownFees)
        basisDelta = cost
        holding.grossBasis = holding.grossBasis === null || notional === null ? null : holding.grossBasis.plus(notional)
        holding.basis = holding.basis === null || cost === null ? null : holding.basis.plus(cost)
        if (event.type === 'buy') delta = notional!.negated().minus(sameAsset ? fee : zero())
      } else {
        if (holding.quantity.lt(quantity)) { reject('insufficient_inventory'); continue }
        const released = holding.basis === null ? null : quantity.eq(holding.quantity)
          ? holding.basis : holding.basis.mul(quantity).div(holding.quantity)
        const grossReleased = holding.grossBasis === null ? null : quantity.eq(holding.quantity)
          ? holding.grossBasis : holding.grossBasis.mul(quantity).div(holding.quantity)
        const quantityBeforeExit = holding.quantity.toFixed()
        basisDelta = released?.negated() ?? null
        holding.acquisitionFees = holding.quantity.eq(quantity) ? zero() : holding.acquisitionFees === null
          ? null : holding.acquisitionFees.mul(holding.quantity.minus(quantity)).div(holding.quantity)
        holding.quantity = holding.quantity.minus(quantity)
        quantityDelta = quantity.negated()
        holding.basis = holding.quantity.isZero() ? zero() : released === null ? null : holding.basis!.minus(released)
        holding.grossBasis = holding.quantity.isZero() ? zero() : grossReleased === null ? null : holding.grossBasis!.minus(grossReleased)
        const gross = event.type === 'sell' && (event.verifiedNotional !== undefined || event.declaredNotional !== undefined) ? new Money(event.verifiedNotional ?? event.declaredNotional!) : quantity.mul(price)
        if (event.type === 'settlement') {
          if (holding.quantity.isZero()) {
            holding.settledAt = event.timestamp
            holding.mark = null
            holding.markAt = null
            holding.markSources = []
            delete holding.marketReference
          }
          holding.entitlements.set(event.id!, { quantity, rate: price })
          entitlementDelta = gross
          holding.pending = holding.pending.plus(gross)
          holding.pendingQuantity = holding.pendingQuantity.plus(quantity)
          realized = released === null ? null : gross.minus(released)
        } else {
          delta = gross.minus(sameAsset ? fee : zero())
          realized = released === null || event.fee === null || !sameAsset ? null : delta.minus(released)
        }
        const grossGain = grossReleased === null ? null : gross.minus(grossReleased)
        if (event.type === 'sell' || event.type === 'settlement') exitEvidence = { quantityBeforeExit,
          meanAcquisitionAgeMs: holding.meanAcquisitionTime === null ? null
            : new Money(Date.parse(event.timestamp)).minus(holding.meanAcquisitionTime).toDecimalPlaces(0).toFixed(),
          grossRealized: grossGain?.toFixed() ?? null, grossBasisReleased: grossReleased?.toFixed() ?? null }
        if (holding.quantity.isZero()) holding.meanAcquisitionTime = null
        holding.grossRealized = holding.grossRealized === null || grossGain === null ? null : holding.grossRealized.plus(grossGain)
        holding.netRealized = holding.netRealized === null || realized === null ? null : holding.netRealized.plus(realized)
        if (realized === null) money.pnlIncomplete = true
      }
      if (event.type === 'buy' || event.type === 'sell') {
        if (sameAsset || event.fee === null) feeEffect = { kind: 'execution', amount: event.fee }
        if (event.fee === null) money.incomplete = true
        else {
          const feeState = getCash(event, event.feeAsset ?? event.asset)
          feeState.fees = feeState.fees.plus(fee)
          if (!sameAsset) {
            feeState.posted = true
            feeState.delta = feeState.delta.minus(fee)
            ledger.push({ eventId: event.economicId, asset: event.feeAsset!, cashDelta: fee.negated().toFixed(), quantityDelta: '0', basisDelta: '0', entitlementDelta: '0', realized: null, feeEffect: { kind: 'execution', amount: fee.toFixed() } })
          }
        }
      }
    }
    postedEvents.add(event.economicId)
    money.posted = true
    money.delta = money.delta.plus(delta)
    if (realized !== null) money.realized = money.realized.plus(realized)
    ledger.push({ eventId: event.economicId, asset: event.asset,
      ...(event.instrument && !event.completeSet ? { instrument: event.instrument } : {}), cashDelta: delta.toFixed(), quantityDelta: quantityDelta.toFixed(),
      basisDelta: basisDelta?.toFixed() ?? null, entitlementDelta: entitlementDelta.toFixed(), realized: realized?.toFixed() ?? null, ...exitEvidence, ...(feeEffect ? { feeEffect } : {}) })
  }
  const affectedScopes = new Set(discrepancies.filter((issue) => issue.reason !== 'same_time_marks_conflict').flatMap(({ scope }) => [...new Set([scope.asset, scope.feeAsset].filter(Boolean))]
    .map((asset) => JSON.stringify([scope.venue, scope.account, asset]))))
  const affected = (entry: Pick<FinancialObservation, 'venue' | 'account' | 'asset'>) =>
    affectedScopes.has(JSON.stringify([entry.venue, entry.account, entry.asset]))
      || affectedScopes.has(JSON.stringify([entry.venue, entry.account, 'UNKNOWN']))
  const positionAffected = affectedPositions(discrepancies)
  return (asOf: string, references: Evidence[]) => {
    const projected = new Map(positions)
    for (const item of references) {
      const row = item.observation
      if (row.type !== 'mark' || row.price === null || row.timestamp > asOf) return null
      const key = JSON.stringify([row.venue, row.account, row.asset, row.instrument])
      const entry = projected.get(key)
      if (!entry || entry.resolvedAt || entry.settledAt || entry.marketTerminalAt || (entry.markAt && row.timestamp < entry.markAt)) continue
      if (entry.markAt === row.timestamp) return null
      const mark = new Money(row.price)
      projected.set(key, { ...entry, mark, markAt: row.timestamp, markSources: sources([item]), marketReference: item.marketReference,
        ...(durableReference(item.marketReference) ? { durable: { mark, markAt: row.timestamp, markSources: sources([item]), marketReference: item.marketReference } } : {}) })
    }
    return project(asOf, projected)
  }

  function project(asOf: string, atCutoff: typeof positions) {
    // An expired live quote falls back to the latest non-live mark while that mark is within its own 24-hour window
    // (it was valid before the live quote arrived and stays so); without one the value is unavailable.
    const positionsAtCutoff = new Map([...atCutoff].map(([key, entry]) => {
      const reference = entry.marketReference
      const expiredLive = entry.mark !== null && entry.markAt !== null && reference && isLiveReferenceSource(reference.source)
        && liveReferenceExpired({ source: reference.source, effectiveAt: entry.markAt, observedAt: reference.observedAt }, asOf)
      // Under carry-forward the newest observation is carried instead (labelled by its age below).
      const fallback = !options.carryForward && expiredLive && entry.durable && Date.parse(asOf) - Date.parse(entry.durable.markAt) <= CARRIED_MS ? entry.durable : null
      return [key, fallback ? { ...entry, mark: fallback.mark, markAt: fallback.markAt, markSources: fallback.markSources, marketReference: fallback.marketReference } : entry] as const
    }))
    // A qualified historical last trade stands only for its maximum age from execution, then the value is unavailable.
    const expiredTrade = ({ markAt, marketReference }: typeof positions extends Map<string, infer Entry> ? Entry : never) =>
      markAt !== null && isQualifiedLastTrade(marketReference) && lastTradeExpired(marketReference!.observedAt ?? markAt, asOf)
    type Holding = typeof positions extends Map<string, infer Entry> ? Entry : never
    // Under carry-forward, how a mark that would otherwise have expired is still used (see AccountingOptions).
    const carried = ({ markAt, marketReference, checked }: Holding) => {
      if (!options.carryForward || markAt === null || isQualifiedLastTrade(marketReference)) return null
      const observed = Date.parse(marketReference?.observedAt ?? markAt)
      const age = Date.parse(asOf) - observed
      const expired = marketReference && isLiveReferenceSource(marketReference.source)
        ? liveReferenceExpired({ source: marketReference.source, effectiveAt: markAt, observedAt: marketReference.observedAt }, asOf) : age > CARRIED_MS
      if (!expired) return null
      if (coveredBy(checked, observed, Date.parse(asOf))) return 'last_observation' as const
      return age > STALE_CARRIED_MS ? 'unchecked_gap' as const : 'provisional_reference' as const
    }
    const staleMark = (holding: Holding) => {
      const { markAt, marketReference } = holding
      if (markAt === null) return true
      if (isQualifiedLastTrade(marketReference)) return lastTradeExpired(marketReference!.observedAt ?? markAt, asOf)
      if (options.carryForward) return carried(holding) === 'unchecked_gap'
      return marketReference && isLiveReferenceSource(marketReference.source)
        ? liveReferenceExpired({ source: marketReference.source, effectiveAt: markAt, observedAt: marketReference.observedAt }, asOf)
        : Date.parse(asOf) - Date.parse(markAt) > CARRIED_MS
    }
    const partial = discrepancies.length > 0 || providerEvidencePresent
      || [...cash.values()].some((entry) => entry.opening === null || entry.inventoryOpeningAt === null || entry.incomplete || entry.pnlIncomplete)
      || [...positionsAtCutoff.values()].some((entry) => !entry.quantity.isZero() && (entry.basis === null || entry.mark === null || staleMark(entry)))
    const inventoryValues = new Map<string, Decimal | null>()
    const referenceValues = new Map<string, Decimal | null>()
    for (const holding of positionsAtCutoff.values()) {
      const key = JSON.stringify([holding.venue, holding.account, holding.asset])
      const reference = referenceValues.has(key) ? referenceValues.get(key)! : zero()
      if (reference !== null) referenceValues.set(key, holding.quantity.isZero()
        ? reference.plus(holding.pending)
        : holding.mark === null || options.carryForward && staleMark(holding) ? null : reference.plus(holding.pending).plus(holding.mark.mul(holding.quantity)))
      const previous = inventoryValues.has(key) ? inventoryValues.get(key)! : zero()
      if (previous === null) continue
      if (holding.quantity.isZero()) inventoryValues.set(key, previous.plus(holding.pending))
      else if (holding.mark === null || staleMark(holding)) inventoryValues.set(key, null)
      else inventoryValues.set(key, previous.plus(holding.pending).plus(holding.mark.mul(holding.quantity)))
    }
    const accountBalances = [...cash.entries()].map(([key, entry]) => {
      const balance = affected(entry) || entry.opening === null || entry.incomplete ? null : entry.opening.plus(entry.delta)
      const inventory = inventoryValues.has(key) ? inventoryValues.get(key)! : zero()
      const reference = referenceValues.has(key) ? referenceValues.get(key)! : zero()
      const declaredCoverage = entry.coverageFrom === null || entry.coverageThrough === null ? 'unverified'
        : asOf > entry.coverageThrough ? 'outside_declared_interval'
          : entry.openingAt !== entry.coverageFrom || entry.inventoryOpeningAt !== entry.coverageFrom ? 'opening_state_incompatible'
            : affected(entry) ? 'declared_with_unresolved_evidence' : entry.managedHistory ? 'simulated_ledger_complete' : 'user_declared_complete'
      return { venue: entry.venue, account: entry.account, asset: entry.asset,
        opening: entry.opening?.toFixed() ?? null, knownDelta: entry.delta.toFixed(), knownDeclaredContributions: entry.contributions.toFixed(),
        netContributions: entry.unclassifiedCashFlow || affected(entry) ? null : entry.contributions.toFixed(),
        knownFees: entry.fees.toFixed(), balance: balance?.toFixed() ?? null,
        balanceAvailability: affected(entry) ? 'unresolved_evidence' : entry.opening === null ? 'opening_cash_unknown'
          : entry.incomplete ? 'cash_fees_unknown' : 'reconstructed_from_declaration',
        knownRealized: entry.realized.toFixed(), realized: affected(entry) || entry.pnlIncomplete || entry.inventoryOpeningAt === null ? null : entry.realized.toFixed(),
        historyCoverage: declaredCoverage,
        openingCashAt: entry.openingAt,
        historyFrom: entry.coverageFrom,
        historyThrough: entry.coverageThrough,
        openingState: entry.inventoryOpeningAt === null ? 'inventory_unknown' : 'declared_opening_inventory',
        fullAccountValue: null,
        feeAvailability: affected(entry) || entry.incomplete ? 'known_component' : 'selected_events_only',
        realizedAvailability: affected(entry) || entry.pnlIncomplete || entry.inventoryOpeningAt === null ? 'known_component' : 'selected_events_only',
        openingInventoryAt: entry.inventoryOpeningAt,
        referencePortfolioValue: balance === null || reference === null || entry.inventoryOpeningAt === null
          ? null : balance.plus(reference).toFixed(),
        portfolioValue: balance === null || inventory === null || entry.inventoryOpeningAt === null
          ? null : balance.plus(inventory).toFixed(),
      }
    })
    return { asOf, method: 'weighted_average', status: partial ? 'partial' : ledger.length === 0 ? 'unavailable' : 'reconstructed',
      replayStatus: 'executed', providerEvidencePresent, events, ledger, discrepancies,
      holdings: [...positionsAtCutoff.values()].filter((entry) => entry.observedInventory || !entry.pendingQuantity.isZero()).map((entry) => {
        const conflicted = positionAffected(entry)
        const value = entry.quantity.isZero() ? zero() : entry.mark === null || staleMark(entry) ? null : entry.quantity.mul(entry.mark)
        const gross = !conflicted && value !== null && entry.grossBasis !== null ? value.minus(entry.grossBasis) : null
        const net = !conflicted && value !== null && entry.basis !== null ? value.minus(entry.basis) : null
        return {
          venue: entry.venue, account: entry.account, asset: entry.asset, instrument: entry.instrument, markAt: entry.markAt, markSources: entry.markSources, marketReference: entry.marketReference ?? null, quantity: entry.quantity.toFixed(), basis: entry.basis?.toFixed() ?? null,
          trackedPerformance: {
            scope: 'selected_tracked_inventory',
            availability: conflicted ? 'unresolved_evidence' : value === null ? 'mark_unavailable'
              : entry.grossBasis === null ? 'execution_notional_unavailable' : entry.basis === null ? 'fee_inclusive_basis_unavailable' : 'available',
            acquisitionNotional: conflicted ? null : entry.grossBasis?.toFixed() ?? null,
            acquisitionFees: conflicted ? null : entry.acquisitionFees?.toFixed() ?? null,
            feeInclusiveBasis: conflicted ? null : entry.basis?.toFixed() ?? null,
            averageExecutionPrice: conflicted || entry.quantity.isZero() ? null : entry.grossBasis?.div(entry.quantity).toFixed() ?? null,
            averageFeeInclusiveBasis: conflicted || entry.quantity.isZero() ? null : entry.basis?.div(entry.quantity).toFixed() ?? null,
            grossUnrealized: gross?.toFixed() ?? null, netUnrealized: net?.toFixed() ?? null,
            grossReturn: entry.grossBasis?.gt(0) && gross !== null ? gross.div(entry.grossBasis).toFixed() : null,
            netReturn: entry.basis?.gt(0) && net !== null ? net.div(entry.basis).toFixed() : null,
            grossRealized: conflicted ? null : entry.grossRealized?.toFixed() ?? null,
            netRealized: conflicted ? null : entry.netRealized?.toFixed() ?? null,
          },
          quantityStatus: conflicted ? 'partial' : entry.declaredOpening || cash.get(JSON.stringify([entry.venue, entry.account, entry.asset]))?.inventoryOpeningAt
            ? 'reconstructed_from_declaration' : 'known_event_component',
          basisAvailability: entry.basis === null ? 'unavailable' : positionAffected(entry) ? 'known_component'
            : entry.declaredOpening || cash.get(JSON.stringify([entry.venue, entry.account, entry.asset]))?.inventoryOpeningAt
              ? 'selected_events_only' : 'known_component',
          valueAvailability: entry.quantity.isZero() ? 'zero_selected_inventory'
            : entry.mark === null || staleMark(entry) ? 'unavailable' : 'estimated_known_quantity',
          settlementAvailability: positionAffected(entry) ? 'known_component' : 'selected_entitlements_only',
          entitlements: [...entry.entitlements.entries()].map(([id, value]) => ({
            id, quantity: value.quantity.toFixed(), rate: value.rate.toFixed(), amount: value.quantity.mul(value.rate).toFixed(),
          })),
          pendingQuantity: entry.pendingQuantity.toFixed(), pending: entry.pending.toFixed(), mark: entry.mark?.toFixed() ?? null,
          averageCost: entry.basis === null || entry.quantity.isZero() ? null : entry.basis.div(entry.quantity).toFixed(),
          markStatus: entry.mark === null ? 'unavailable' : staleMark(entry) ? 'stale' : 'estimated',
          valuationQualification: entry.mark === null ? entry.quantity.isZero() ? entry.settledAt ? 'settled_no_open_quantity' : 'no_open_quantity' : 'unavailable'
            : expiredTrade(entry) ? 'expired_last_trade' : isQualifiedLastTrade(entry.marketReference) ? lastTradeMethodology.qualification
              : staleMark(entry) ? 'last_known_reference' : carried(entry) ?? 'fresh_reference',
          referenceMarketValue: entry.quantity.isZero() ? '0' : expiredTrade(entry) ? null : entry.mark?.mul(entry.quantity).toFixed() ?? null,
          marketValue: entry.quantity.isZero() ? '0' : entry.mark === null || staleMark(entry) ? null : entry.quantity.mul(entry.mark).toFixed(),
          unrealized: positionAffected(entry) || (!entry.declaredOpening && !cash.get(JSON.stringify([entry.venue, entry.account, entry.asset]))?.inventoryOpeningAt) || entry.mark === null || staleMark(entry) || entry.basis === null
            ? null : entry.quantity.mul(entry.mark).minus(entry.basis).toFixed(),
        }
      }),
      cash: accountBalances,
    }
  }
}
