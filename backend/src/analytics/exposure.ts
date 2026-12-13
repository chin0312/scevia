import { resolutionHorizon } from '../tracking/classification.js'
import { coversAccounts, instrumentKey, type AccountIdentity } from './scope.js'
import { Decimal } from 'decimal.js'
import type { replayAccounting } from '../accounting/ledger.js'
import { concentration } from './performance.js'
import { settlementRisk, type BinaryGroup, type SettlementConstraint } from './settlement.js'

const D = Decimal.clone({ precision: 70 })
type Replay = ReturnType<typeof replayAccounting>
export interface MarketIdentity {
  instrument: string; market: string; event: string; outcome: string; category?: string | null; resolvesAt: Date | null; title: string; lifecycle: string
}
export interface ReviewedRule {
  market: string; event: string; yes: string; no: string; asset: string; evidence: string; reviewedAt: Date
}

export function analyzeExposure(state: Replay, asset: string, accounts: string[], metadata: MarketIdentity[], rules: ReviewedRule[], edges: Array<{
  left: string; right: string; kind: SettlementConstraint['kind']; evidence: string
}>, graph: Set<string>, graphLimit: boolean, scopes?: AccountIdentity[], canonicalKeys?: Set<string>,
  outcomeOverrides?: ReadonlyMap<string, 'yes' | 'no'>) {
  const holdings = state.holdings.filter((holding) => holding.asset === asset && new D(holding.quantity).gt(0))
  const instruments = new Map(metadata.map((item) => [item.instrument, item]))
  const identityFor = (holding: AccountIdentity & { instrument: string }) =>
    canonicalKeys && !canonicalKeys.has(instrumentKey(holding, holding.instrument)) ? undefined : instruments.get(holding.instrument)
  const grouped = new Map<string, { knownValue: Decimal; unavailableMarks: number; holdings: number }>()
  const instrumentRows = holdings.map((holding) => {
    const identity = identityFor(holding)
    const event = identity?.event ?? 'unmapped'
    const aggregate = grouped.get(event) ?? { knownValue: new D(0), unavailableMarks: 0, holdings: 0 }
    const knownMarketValue = holding.quantityStatus === 'partial' ? null : holding.marketValue
    if (knownMarketValue !== null) aggregate.knownValue = aggregate.knownValue.plus(knownMarketValue)
    else aggregate.unavailableMarks += 1
    aggregate.holdings += 1
    grouped.set(event, aggregate)
    return { account: holding.account, venue: holding.venue, instrument: holding.instrument, market: identity?.market ?? null,
      event: identity?.event ?? null, outcome: identity?.outcome ?? null, category: identity?.category ?? null, title: identity?.title ?? null,
      lifecycle: identity?.lifecycle ?? 'unknown', quantity: holding.quantity, quantityStatus: holding.quantityStatus, basis: holding.basis,
      trackedPerformance: holding.trackedPerformance, mark: holding.mark, markAt: holding.markAt, markStatus: holding.markStatus, knownMarketValue,
      resolvesAt: identity?.resolvesAt?.toISOString() ?? null }
  })
  function allocate(key: (row: typeof instrumentRows[number]) => string | null) {
    const buckets = new Map<string, Decimal>()
    for (const row of instrumentRows) {
      if (row.knownMarketValue === null) continue
      const id = key(row)
      if (id === null) continue
      buckets.set(id, (buckets.get(id) ?? new D(0)).plus(row.knownMarketValue))
    }
    const unmapped = instrumentRows.filter((row) => key(row) === null)
    const markedUnmapped = unmapped.filter((row) => row.knownMarketValue !== null)
    const unmappedKnownValue = markedUnmapped.reduce((sum, row) => sum.plus(row.knownMarketValue!), new D(0))
    const amounts = [...buckets.entries()]
    const weights = concentration(amounts.map(([, amount]) => amount.toFixed()))
    return {
      denominator: weights?.denominator ?? null,
      availability: !weights ? 'unavailable' : unmapped.length || instrumentRows.some((row) => row.knownMarketValue === null)
        ? 'known_subset' : 'known_marked_scope',
      mappingCoverage: { identifiedHoldings: instrumentRows.length - unmapped.length, unmappedHoldings: unmapped.length,
        unmappedKnownValue: unmappedKnownValue.toFixed(), identifiedKnownValue: amounts.reduce((sum, [, value]) => sum.plus(value), new D(0)).toFixed() },
      rows: amounts.map(([id, amount], index) => ({ id, knownValue: amount.toFixed(), weight: weights?.weights[index] ?? null })),
      concentration: weights ? { denominator: weights.denominator, hhi: weights.hhi, effectiveExposures: weights.effectiveExposures, topShares: weights.topShares } : null,
    }
  }
  const liquidityBuckets = new Map<string, typeof holdings>()
  for (const holding of holdings) {
    if (!identityFor(holding)) continue
    const items = liquidityBuckets.get(holding.instrument) ?? []
    items.push(holding)
    liquidityBuckets.set(holding.instrument, items)
  }
  const liquidity = [...liquidityBuckets].flatMap(([instrument, positions]) => {
    const reference = positions[0]?.marketReference
    const book = reference?.liquidity
    if (!book || !reference || positions.some((row) => row.markStatus !== 'estimated' || !row.marketReference
      || row.marketReference.revision !== reference.revision || row.quantityStatus === 'partial')) return []
    const quantity = positions.reduce((sum, row) => sum.plus(row.quantity), new D(0))
    const visibleBidQuantity = D.min(book.bidQuantity, quantity)
    return [{ instrument, source: reference.source, revision: reference.revision, observedAt: reference.observedAt,
      retrievedAt: reference.retrievedAt, ...book, quantity: quantity.toFixed(), visibleBidQuantity: visibleBidQuantity.toFixed(),
      visibleBidValue: visibleBidQuantity.mul(book.bestBid).toFixed(),
      unpricedBeyondTopBid: quantity.minus(visibleBidQuantity).toFixed() }]
  })
  const unmarkedPositions = instrumentRows.filter((row) => row.knownMarketValue === null).length
  const eventAllocation = [...grouped].map(([event, group]) => ({ event, holdings: group.holdings,
    knownValue: group.knownValue.toFixed(), unavailableMarks: group.unavailableMarks }))
  const supported = new Set<string>()
  // A reviewed rule in another settlement asset keeps its outcome logic in the joint enumeration with no payout here
  // (an NBA champion is one team on every venue), so a cross-venue component is not left without a rule.
  const groups: BinaryGroup[] = rules.filter((rule) => rule.reviewedAt.toISOString() <= state.asOf
    && instruments.get(rule.yes)?.market === rule.market && instruments.get(rule.no)?.market === rule.market
    && ['open', 'closed'].includes(instruments.get(rule.yes)?.lifecycle ?? '')
    && metadata.filter((identity) => identity.market === rule.market).length === 2)
    .flatMap((rule) => {
      const legs = rule.asset !== asset ? [] : holdings.filter((holding) => [rule.yes, rule.no].includes(holding.instrument) && identityFor(holding)?.market === rule.market
        && holding.quantityStatus !== 'partial')
        .map((holding) => ({ instrument: holding.instrument, account: holding.account, venue: holding.venue, quantity: holding.quantity,
          mark: holding.markStatus === 'estimated' ? holding.mark : null }))
      if (!legs.length && !graph.has(rule.market)) return []
      if (legs.length) supported.add(rule.market)
      const fixed = outcomeOverrides?.get(rule.market)
      return [{ id: rule.market, yes: rule.yes, no: rule.no, asset, legs, ...(fixed ? { fixed } : {}) }]
    })
  const feasibleIds = new Set(groups.map((group) => group.id))
  const eligibleRules = rules.filter((rule) => feasibleIds.has(rule.market))
  const applied = edges.filter((edge) => graph.has(edge.left) && graph.has(edge.right) && edge.evidence.trim())
  const unsupported = instrumentRows.filter((row) => row.market === null || !supported.has(row.market)
    || row.quantityStatus === 'partial')
  const result = graphLimit ? { status: 'unavailable' as const, reason: 'reviewed_graph_limit' }
    : groups.every((group) => group.legs.length === 0) ? { status: 'unavailable' as const, reason: 'no_supported_groups' }
      : settlementRisk(groups, applied, [...graph].filter((market) => !feasibleIds.has(market)))
  const balanceRows = state.cash.filter((row) => row.asset === asset)
  const expectedScopes = scopes ?? [...state.cash, ...state.holdings, ...state.discrepancies.map((row) => row.scope)]
  const knownCashRows = balanceRows.filter((row) => row.balance !== null)
  const knownCash = knownCashRows.length ? knownCashRows.reduce((total, row) => total.plus(row.balance!), new D(0)) : null
  const confirmedCash = coversAccounts(balanceRows, accounts, expectedScopes) && knownCashRows.length === balanceRows.length
    ? knownCash : null
  const pending = state.holdings.filter((row) => row.asset === asset)
    .reduce((total, row) => total.plus(row.pending), new D(0))
  const pendingKnown = state.holdings.filter((row) => row.asset === asset)
    .every((row) => row.settlementAvailability === 'selected_entitlements_only')
  const openValue = instrumentRows.every((row) => row.knownMarketValue !== null
    && row.quantityStatus === 'reconstructed_from_declaration')
    ? instrumentRows.reduce((total, row) => total.plus(row.knownMarketValue!), new D(0)) : null
  const valueBuckets = [
    ...eventAllocation.map((row) => ({ kind: 'open_positions', id: row.event, value: row.knownValue })),
    { kind: 'cash', id: 'cash', value: knownCash?.toFixed() ?? null },
    { kind: 'pending_entitlements', id: 'pending', value: pendingKnown ? pending.toFixed() : null },
  ]
  // Phase 3 portfolioValue also requires an established opening inventory.
  const inventoryEstablished = confirmedCash !== null && balanceRows.every((row) => row.openingInventoryAt !== null)
  const selectedValueEligible = inventoryEstablished && balanceRows.every((row) => row.portfolioValue !== null)
  const nonnegativeCash = balanceRows.every((row) => row.balance !== null && new D(row.balance).gte(0))
  const cashWeights = selectedValueEligible && openValue !== null && confirmedCash !== null && nonnegativeCash && pendingKnown
    ? concentration(valueBuckets.map((row) => row.value!)) : null
  const knownBasis = instrumentRows.filter((row) => row.basis !== null)
  const basisWeights = concentration(knownBasis.map((row) => row.basis!))
  const cashInclusive = result.status === 'exact' && unsupported.length === 0 && selectedValueEligible && confirmedCash !== null && pendingKnown
    ? { scope: 'selected_evidence', openingCash: confirmedCash.toFixed(), pendingEntitlements: pending.toFixed(),
      worst: confirmedCash.plus(pending).plus(result.worst.payout).toFixed(),
      best: confirmedCash.plus(pending).plus(result.best.payout).toFixed() } : null
  const payoffAfterBasis = (basis: 'acquisitionNotional' | 'feeInclusiveBasis') => {
    if (result.status !== 'exact' || unsupported.length || instrumentRows.some((row) => row.trackedPerformance[basis] === null)) return null
    const total = instrumentRows.reduce((sum, row) => sum.plus(row.trackedPerformance[basis]!), new D(0))
    return { basis: total.toFixed(), worst: new D(result.worst.payout).minus(total).toFixed(),
      best: new D(result.best.payout).minus(total).toFixed() }
  }
  return {
    asset, otherObservedAssets: [...new Set(state.cash.filter((row) => row.asset !== asset).map((row) => row.asset))], exposure: { instruments: instrumentRows, byEvent: eventAllocation },
    allocation: { denominatorScope: 'known_marked_open_positions_excluding_cash', unmarkedPositions,
      byInstrument: allocate((row) => row.event === null ? JSON.stringify([row.venue, row.account, row.instrument]) : row.instrument),
      byMarket: allocate((row) => row.market), byCategory: allocate((row) => row.category),
      byEvent: allocate((row) => row.event),
      byVenue: allocate((row) => row.venue), byAccount: allocate((row) => JSON.stringify([row.venue, row.account])),
    },
    liquidity: { scope: 'identified_tracked_positions', methodology: 'observed_top_of_book_known_subset', measuredInstruments: liquidity.length,
      openInstruments: new Set(instrumentRows.map((row) => row.instrument)).size, rows: liquidity },
    allocationBases: {
      cashInclusive: { scope: 'selected_marked_positions_cash_and_pending', denominator: cashWeights?.denominator ?? null, availability: cashWeights ? 'calculated' : 'unavailable',
        reason: cashWeights ? null : confirmedCash === null ? 'cash_scope_incomplete' : !inventoryEstablished
          ? 'opening_inventory_unknown' : 'incomplete_nonpositive_or_negative_balance',
        rows: valueBuckets.map((row, i) => ({ ...row, weight: cashWeights?.weights[i] ?? null })) },
      acquisitionBasis: { scope: 'known_open_position_basis', denominator: basisWeights?.denominator ?? null,
        unavailable: instrumentRows.length - knownBasis.length,
        rows: knownBasis.map(({ account, venue, instrument, basis }, i) => ({
          account, venue, instrument, basis, weight: basisWeights?.weights[i] ?? null,
        })) },
    },
    pendingEntitlements: state.holdings.filter((row) => row.asset === asset && row.entitlements.length > 0)
      .map(({ account, venue, instrument, pending, settlementAvailability, entitlements }) =>
        ({ account, venue, instrument, pending, settlementAvailability, entitlements })),
    settlement: { scope: unsupported.length ? 'supported_subset' : 'supported_selected_positions',
      inventoryScope: 'identified_tracked_positions', grossPayoff: payoffAfterBasis('acquisitionNotional'),
      feeInclusivePayoff: payoffAfterBasis('feeInclusiveBasis'),
      payoutBasis: 'gross_contractual_excluding_cash_fees_and_pending_entitlements',
      unsupported, evidenceTier: 'independently_reviewed_rule', rules: eligibleRules, constraints: applied, cashInclusive, result },
    /** The enumeration inputs, for the joint settlement across settlement assets (not part of the exposure response). */
    jointInputs: { groups, constraints: applied, missing: [...graph].filter((market) => !feasibleIds.has(market)), graphLimit },
    timeline: instrumentRows.filter((row) => row.resolvesAt !== null).sort((a, b) => a.resolvesAt!.localeCompare(b.resolvesAt!)),
    resolutionExposure: { basis: 'event_catalog_schedule_hint', timingIsMarketVerified: false,
      buckets: resolutionBuckets(instrumentRows, state.asOf) },
    undatedPositions: instrumentRows.filter((row) => row.resolvesAt === null).length,
  }
}


function resolutionBuckets(rows: Array<{ resolvesAt: string | null; instrument: string; venue: string; account: string;
  quantity: string; quantityStatus: string; knownMarketValue: string | null }>, asOf: string) {
  const buckets: Record<string, typeof rows> = { overdue: [], within7Days: [], within30Days: [], within90Days: [], later: [], unknown: [] }
  for (const row of rows) {
    buckets[resolutionHorizon(row.resolvesAt, asOf)]!.push(row)
  }
  return Object.entries(buckets).map(([bucket, holdings]) => ({ bucket, holdings,
    knownMarkedExposure: holdings.reduce((total, row) => total.plus(row.knownMarketValue ?? 0), new D(0)).toFixed(),
    unavailableMarks: holdings.filter((row) => row.knownMarketValue === null).length }))
}

export function connectedMarkets(seeds: string[], edges: SettlementConstraint[]) {
  const members = new Set(seeds)
  const neighbors = new Map<string, string[]>()
  for (const { left, right } of edges) {
    neighbors.set(left, [...(neighbors.get(left) ?? []), right])
    neighbors.set(right, [...(neighbors.get(right) ?? []), left])
  }
  const queue = [...members]
  for (let index = 0; index < queue.length; index += 1) {
    for (const id of neighbors.get(queue[index]!) ?? []) {
      if (!members.has(id)) { members.add(id); queue.push(id) }
    }
  }
  return members
}

interface ReportedSnapshot {
  account: string; venue: string; instrument: string; asset: string | null
  sourceRecordId: string; syncRunId: string; observedAt: Date; quantity: string; mark: string | null; markAt: Date | null
}
interface SnapshotCoverage {
  account: string; venue: string; entity: string; status: string; lastSuccessfulRunId: string | null
  lastAttemptStatus: string | null; lastAttemptAt: Date | null; lastSuccessfulSyncAt: Date | null
}
interface ReportedBalance {
  account: string; venue: string; asset: string; sourceRecordId: string; syncRunId: string; observedAt: Date; balance: string
}

export function reportedCashRows(balances: ReportedBalance[], coverage: SnapshotCoverage[], asset: string, asOf: string) {
  const cutoff = Date.parse(asOf)
  return balances.filter((row) => row.asset === asset && row.observedAt.getTime() <= cutoff).map((row) => {
    const scope = coverage.find((entry) => entry.entity === 'cash_balances' && entry.account === row.account && entry.venue === row.venue)
    const recent = cutoff - row.observedAt.getTime() <= 86_400_000
    const eligible = recent && scope?.lastSuccessfulRunId === row.syncRunId
      && scope.lastSuccessfulSyncAt !== null && scope.lastSuccessfulSyncAt.getTime() <= cutoff
    return { ...row, observedAt: row.observedAt.toISOString(), availability: eligible ? 'eligible' as const : recent ? 'uncertain' as const : 'stale' as const }
  })
}

export function analyzeReportedExposure(snapshots: ReportedSnapshot[], coverage: SnapshotCoverage[], asOf: string,
  asset: string, metadata: MarketIdentity[], rules: ReviewedRule[], edges: SettlementConstraint[], graphLimit: boolean, balances: ReportedBalance[] = []) {
  const cutoff = Date.parse(asOf)
  const index = new Map(metadata.map((item) => [item.instrument, item]))
  const rows = snapshots.filter((row) => row.asset === asset && row.observedAt.getTime() <= cutoff).map((row) => {
    const scope = coverage.find((entry) => entry.entity === 'positions' && entry.account === row.account && entry.venue === row.venue)
    const recent = cutoff - row.observedAt.getTime() <= 86_400_000
    const member = scope?.lastSuccessfulRunId === row.syncRunId && (scope.lastAttemptStatus === 'complete' || row.venue === 'kalshi')
      && scope.lastSuccessfulSyncAt !== null && scope.lastSuccessfulSyncAt.getTime() <= cutoff
      && scope.lastAttemptAt !== null && scope.lastAttemptAt.getTime() <= cutoff
    const usableMark = row.mark !== null && row.markAt !== null && row.markAt.getTime() <= cutoff
      && cutoff - row.markAt.getTime() <= 86_400_000
    return { ...row, market: index.get(row.instrument)?.market ?? null, freshness: recent ? 'recent' : 'stale',
      membership: member ? 'seen_in_latest_usable_refresh' : 'uncertain',
      providerCoverage: scope?.status ?? 'unknown',
      eligibleQuantity: recent && member && !new D(row.quantity).isNegative(),
      referenceMark: usableMark ? row.mark : null,
      observedMarketValue: recent && member ? new D(row.quantity).isZero() ? '0' : usableMark ? new D(row.quantity).mul(row.mark!).toFixed() : null : null }
  })
  const eligibleRules = rules.filter((rule) => rule.reviewedAt.toISOString() <= asOf
    && index.get(rule.yes)?.market === rule.market && index.get(rule.no)?.market === rule.market
    && ['open', 'closed'].includes(index.get(rule.yes)?.lifecycle ?? '') && metadata.filter((item) => item.market === rule.market).length === 2)
  const matched = rows.filter((row) => row.eligibleQuantity && new D(row.quantity).gt(0)
    && eligibleRules.some((rule) => rule.asset === asset && (rule.yes === row.instrument || rule.no === row.instrument)))
  const connected = connectedMarkets(matched.flatMap((row) => row.market ?? []), edges)
  const groups = eligibleRules.filter((rule) => connected.has(rule.market)).map((rule) => ({
    id: rule.market, yes: rule.yes, no: rule.no, asset,
    legs: rule.asset !== asset ? [] : matched.filter((row) => row.instrument === rule.yes || row.instrument === rule.no)
      .map((row) => ({ instrument: row.instrument, quantity: row.quantity, account: row.account, venue: row.venue, mark: row.referenceMark })),
  }))
  const result = graphLimit ? { status: 'unavailable' as const, reason: 'reviewed_graph_limit' }
    : settlementRisk(groups, edges.filter((edge) => connected.has(edge.left) && connected.has(edge.right)),
      [...connected].filter((market) => !groups.some((group) => group.id === market)))
  const cash = reportedCashRows(balances, coverage, asset, asOf)
  const knownCash = cash.filter((row) => row.availability === 'eligible').map((row) => row.balance)
  const knownPositions = rows.flatMap((row) => row.observedMarketValue === null ? [] : [row.observedMarketValue])
  const knownSubtotal = (values: string[]) => values.length ? values.reduce((total, value) => total.plus(value), new D(0)).toFixed() : null
  const events = new Map<string, Decimal>()
  for (const row of rows) {
    const event = index.get(row.instrument)?.event
    if (event && row.observedMarketValue !== null && new D(row.observedMarketValue).gt(0)) {
      events.set(event, (events.get(event) ?? new D(0)).plus(row.observedMarketValue))
    }
  }
  const eventRows = [...events].sort(([left], [right]) => left.localeCompare(right))
  const eventMetrics = concentration(eventRows.map(([, value]) => value.toFixed()))
  return { scope: 'provider_reported_known_components', effectivePortfolioReplacement: false,
    cash, knownCashSubtotal: knownSubtotal(knownCash), knownPositionSubtotal: knownSubtotal(knownPositions),
    knownCombinedSubtotal: knownSubtotal([...knownCash, ...knownPositions]),
    portfolioNav: null, valuationScope: 'known_components_only',
    eventAllocation: { denominator: eventMetrics?.denominator ?? null, hhi: eventMetrics?.hhi ?? null,
      rows: eventRows.map(([id, value], index) => ({ id, value: value.toFixed(), weight: eventMetrics!.weights[index]! })) },
    rows, settlement: { scope: 'eligible_observed_positions_only', unsupportedCount: rows.filter((row) => !matched.includes(row)).length,
      result } }
}

/**
 * Settlement of every settlement asset together, in one reporting currency. Each asset's reviewed groups keep their
 * legs; a unit payout becomes that asset's FX reference rate (marks are converted the same way), so one joint
 * enumeration respects reviewed constraints that link markets across venues and assets (an NBA champion is one team
 * everywhere). A group whose asset has no FX reference makes the result unavailable; nothing is assumed at parity.
 */
/** One settlement enumeration across settlement assets. A group's legs are held in the part (asset) that lists them;
 *  elsewhere the group is a zero-leg logic group. Payouts and marks are converted at each asset's rate. */
export function jointSettlement(parts: Array<{ asset: string; rate: string | null
  jointInputs: { groups: BinaryGroup[]; constraints: SettlementConstraint[]; missing: string[]; graphLimit: boolean } }>, currency: string) {
  if (parts.some((part) => part.jointInputs.graphLimit)) return { status: 'unavailable' as const, reason: 'reviewed_graph_limit' }
  const rates = new Map(parts.map((part) => [part.asset, part.rate]))
  const groups = new Map<string, BinaryGroup>()
  for (const part of parts) {
    for (const group of part.jointInputs.groups) {
      const own = group.legs.length > 0
      if (!own && groups.has(group.id)) continue
      if (own) {
        const rate = rates.get(part.asset)
        if (!rate) return { status: 'unavailable' as const, reason: 'missing_fx_reference' }
        groups.set(group.id, { ...group, asset: currency, unitPayout: new D(group.unitPayout ?? '1').mul(rate).toFixed(),
          legs: group.legs.map((leg) => ({ ...leg, asset: part.asset, mark: leg.mark === null ? null : new D(leg.mark).mul(rate).toFixed() })) })
      } else if (!groups.get(group.id)?.legs.length) groups.set(group.id, { ...group, asset: currency, unitPayout: '1', legs: [] })
    }
  }
  if ([...groups.values()].every((group) => group.legs.length === 0)) return { status: 'unavailable' as const, reason: 'no_supported_groups' }
  const constraints = new Map(parts.flatMap((part) => part.jointInputs.constraints).map((edge) => [`${edge.left}|${edge.right}|${edge.kind}`, edge]))
  const missing = [...new Set(parts.flatMap((part) => part.jointInputs.missing))].filter((id) => !groups.has(id))
  const ids = new Set([...groups.keys(), ...missing])
  return settlementRisk([...groups.values()], [...constraints.values()].filter((edge) => ids.has(edge.left) && ids.has(edge.right))
    .map(({ left, right, kind }) => ({ left, right, kind })), missing, true)
}

