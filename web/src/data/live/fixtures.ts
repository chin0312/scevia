/* Representative backend responses for deterministic tests (unit and browser). Shapes follow the PR #11 contracts
   (backend/src/analytics/contracts.ts, http/accounting.ts, fx/reference.ts). Figures follow the documented two-market
   Hyperliquid Demo run (backend/docs/PHASE9_MULTIPLATFORM.md): 100 USDC opening capital; 10 BTC YES entered at 0.28793
   (bid/ask 0.31848/0.32134, mid 0.31991); 7 HYPE NO entered at 0.82377 (mid 0.666825); cash 91.35431; marked 7.866875;
   total 99.221185 USDC; TWR unavailable; verified payout unavailable.
   Fields the document doesn't state (titles, the HYPE book, reference rates, timestamps) are illustrative and only
   exercise presentation rules. These are fixtures: nothing here is shown as live data. */

export const PORTFOLIO = '3f6c2a1e-8b4d-4e7a-9c15-2d0b7e6f4a91'
export const ACCOUNT = 'demo-hyperliquid'
export const AS_OF = '2026-12-06T10:46:52.000Z'
export const OPENED = '2026-12-06T10:40:00.000Z'
export const BTC = { instrument: '6b0e3d4c-1a2f-4c5b-8d7e-9f0a1b2c3d4e', market: '583790', event: 'b7a1c2d3-4e5f-4a6b-8c7d-9e0f1a2b3c4d', outcome: 'Yes', title: 'BTC price touch · Dec 2026' }
export const HYPE = { instrument: '9c8d7e6f-5a4b-4c3d-8e2f-1a0b9c8d7e6f', market: '538921', event: 'c1d2e3f4-5a6b-4c7d-8e9f-0a1b2c3d4e5f', outcome: 'No', title: 'HYPE price touch · Dec 2026' }

const rates: Record<string, { rate: string | null; availability: string; source?: string }> = {
  USD: { rate: '0.99987', availability: 'available', source: 'stablecoin_reference' },
  EUR: { rate: '0.95108', availability: 'available', source: 'stablecoin_reference' },
  GBP: { rate: null, availability: 'missing' },
}
const times = (a: string, b: string) => (Number(a) * Number(b)).toFixed(6).replace(/0+$/, '').replace(/\.$/, '')

export function valuation(currency = 'USD', marketRevision = 'm1') {
  const r = rates[currency] ?? { rate: null, availability: 'unsupported' }
  const reportingValue = r.rate ? times('99.221185', r.rate) : null
  return {
    asOf: AS_OF, financialRevision: 'f1', marketRevision, revision: 'v-' + marketRevision + '-' + currency, status: 'reconstructed',
    cash: [{ venue: 'hyperliquid', account: ACCOUNT, asset: 'USDC', balance: '91.35431', portfolioValue: '99.221185', openingInventoryAt: OPENED, reporting: { balance: r.rate ? times('91.35431', r.rate) : null, portfolioValue: reportingValue } }],
    holdings: [
      { venue: 'hyperliquid', account: ACCOUNT, asset: 'USDC', instrument: BTC.instrument, quantity: '10', basis: '2.8793', mark: '0.31991', markAt: '2026-12-06T10:46:52.000Z', marketValue: '3.1991', referenceMarketValue: '3.1991', markStatus: 'observed', valuationQualification: 'reference_mark', quantityStatus: 'reconstructed', basisAvailability: 'available',
        trackedPerformance: { availability: 'available', acquisitionNotional: '2.8793', acquisitionFees: null, feeInclusiveBasis: null, averageExecutionPrice: null, averageFeeInclusiveBasis: null, grossUnrealized: '0.3198', netUnrealized: null, grossReturn: '0.111069', netReturn: null, grossRealized: null, netRealized: null } },
      { venue: 'hyperliquid', account: ACCOUNT, asset: 'USDC', instrument: HYPE.instrument, quantity: '7', basis: '5.76639', mark: '0.666825', markAt: '2026-12-06T10:46:52.000Z', marketValue: '4.667775', referenceMarketValue: '4.667775', markStatus: 'observed', valuationQualification: 'reference_mark', quantityStatus: 'reconstructed', basisAvailability: 'available',
        trackedPerformance: { availability: 'available', acquisitionNotional: '5.76639', acquisitionFees: null, feeInclusiveBasis: null, averageExecutionPrice: null, averageFeeInclusiveBasis: null, grossUnrealized: '-1.098615', netUnrealized: null, grossReturn: '-0.190520', netReturn: null, grossRealized: null, netRealized: null } },
    ],
    reporting: {
      currency, methodology: 'point_in_time_reference', fundsTransferable: false,
      completeValue: reportingValue, knownSubtotal: reportingValue,
      coverage: reportingValue ? 'selected_reconstructed_buckets' : 'partial_or_unavailable',
      components: [{ asset: 'USDC', value: '99.221185', reportingValue, reference: { availability: r.availability, rate: r.rate, fallback: false,
        legs: r.rate ? [{ base: 'USDC', quote: currency, source: r.source, rate: r.rate, observedAt: '2026-12-06T10:45:00.000Z', retrievedAt: '2026-12-06T10:45:03.000Z', publishedAt: null, inverted: false }] : [] } }],
      revision: 'fx-' + currency, reconstructedKnownSubtotal: reportingValue, observedSelectedAssetSubtotal: null,
    },
    fxRevision: 'fx-' + currency,
  }
}

export const scope = { asOf: AS_OF, status: 'available', accounts: [{ id: ACCOUNT, venue: 'hyperliquid', assets: ['USDC'], assetEvidence: [{ asset: 'USDC', evidence: ['inventory_declaration', 'selected_position_activity', 'reference_mark'] }] }] }

export const denominations = { asOf: AS_OF, scope: 'selected_financial_evidence_only', unknownAccounts: [], indicativeUsd: null, conversionAvailability: 'assumption_required',
  groups: [{ asset: 'USDC', knownValue: '99.221185', value: '99.221185', coverage: 'selected_asset_buckets', observedCash: [],
    accounts: [{ venue: 'hyperliquid', account: ACCOUNT, balance: '91.35431', portfolioValue: '99.221185' }] }] }

const context = { asOf: AS_OF, asset: 'USDC', accounts: [ACCOUNT], evidenceRevision: 'e1', coverageRevision: 'c1',
  accountIdentities: [{ venue: 'hyperliquid', account: ACCOUNT, knownAssets: ['USDC'], selectedAssetEvidence: 'observed' }],
  accountingScope: 'available_evidence', fullAccountCoverage: 'unverified' }
const point = (asOf: string, value: string, drawdown: string, quality = 'carry_forward_reference_estimate') => ({ asOf, knownValue: value, value, accounts: 1,
  oldestReferenceMarkAt: asOf, staleReferenceCount: 0, returnEligible: false, valuationQuality: quality, returnIndex: null, dailyReturn: null, drawdown,
  indexQuality: 'unavailable', knownCumulativeNetContributions: '100', knownIntervalExternalFlows: null, investmentGainSinceOpening: (Number(value) - 100).toFixed(6) })

export const performance = {
  context, catalogRevision: 'k1', from: OPENED, sampling: 'daily',
  opening: point(OPENED, '100', '0', 'reconstructed_selected_value'), ending: point(AS_OF, '99.221185', '-0.00778815'),
  history: [point(OPENED, '100', '0', 'reconstructed_selected_value'), point(AS_OF, '99.221185', '-0.00778815')],
  periodicReturns: { daily: [], weekly: [], monthly: [] },
  returns: {
    twr: { value: null, availability: 'unavailable', reason: 'return_index_unavailable', quality: 'unavailable' },
    annualizedMwr: { value: null, availability: 'unavailable', reason: 'insufficient_period', quality: 'unavailable' },
    annualizedVolatility: { value: null, availability: 'unavailable', reason: 'insufficient_history', quality: 'unavailable' },
    maximumDrawdown: { value: '-0.00778815', availability: 'calculated', reason: null, quality: 'carry_forward_reference_estimate' },
  },
  trading: { grossNotional: '8.64569', netExecutionFeeToNotional: { value: null, availability: 'unavailable', reason: 'fee_evidence_unavailable' } },
  fees: { asset: 'USDC', netExecutionFees: '0', unknownEffects: 2 },
}

const allocation = (rows: { id: string; knownValue: string; weight: string }[]) => ({ denominator: '7.866875', availability: 'known_marked_scope',
  mappingCoverage: { identifiedHoldings: 2, unmappedHoldings: 0, unmappedKnownValue: '0', identifiedKnownValue: '7.866875' }, rows,
  concentration: { denominator: '7.866875', hhi: '0.517426', effectiveExposures: '1.932641', topShares: [{ count: 1, weight: '0.593343' }, { count: 3, weight: '1' }] } })
const byEvent = allocation([{ id: HYPE.event, knownValue: '4.667775', weight: '0.593343' }, { id: BTC.event, knownValue: '3.1991', weight: '0.406657' }])
const instrument = (x: typeof BTC, quantity: string, basis: string, mark: string, value: string) => ({ account: ACCOUNT, venue: 'hyperliquid', instrument: x.instrument,
  market: x.market, event: x.event, outcome: x.outcome, category: 'Crypto', title: x.title, lifecycle: 'open', quantity, quantityStatus: 'reconstructed',
  basis, mark, markAt: '2026-12-06T10:46:52.000Z', markStatus: 'observed', knownMarketValue: value, resolvesAt: '2026-12-31T00:00:00.000Z' })
const held = (x: typeof BTC, quantity: string, value: string) => ({ resolvesAt: '2026-12-31T00:00:00.000Z', instrument: x.instrument, venue: 'hyperliquid', account: ACCOUNT, quantity, quantityStatus: 'reconstructed', knownMarketValue: value })
const bucket = (b: string, holdings: ReturnType<typeof held>[], value: string) => ({ bucket: b, holdings, knownMarkedExposure: value, unavailableMarks: 0 })

export const exposure = {
  context, asset: 'USDC', metadataBasis: 'catalog', settlementEvidenceRevision: 's1', catalogRevision: 'k1', snapshotRevision: 'x1',
  exposure: {
    instruments: [instrument(BTC, '10', '2.8793', '0.31991', '3.1991'), instrument(HYPE, '7', '5.76639', '0.666825', '4.667775')],
    byEvent: [{ event: BTC.event, knownValue: '3.1991', unavailableMarks: 0 }, { event: HYPE.event, knownValue: '4.667775', unavailableMarks: 0 }],
  },
  allocation: { byInstrument: allocation([{ id: HYPE.instrument, knownValue: '4.667775', weight: '0.593343' }, { id: BTC.instrument, knownValue: '3.1991', weight: '0.406657' }]),
    byMarket: allocation([{ id: HYPE.market, knownValue: '4.667775', weight: '0.593343' }, { id: BTC.market, knownValue: '3.1991', weight: '0.406657' }]), byEvent,
    byCategory: allocation([{ id: 'Crypto', knownValue: '7.866875', weight: '1' }]), byVenue: allocation([{ id: 'hyperliquid', knownValue: '7.866875', weight: '1' }]),
    byAccount: allocation([{ id: JSON.stringify(['hyperliquid', ACCOUNT]), knownValue: '7.866875', weight: '1' }]), unmarkedPositions: 0 },
  liquidity: { methodology: 'visible_top_of_book', measuredInstruments: 2, openInstruments: 2, rows: [
    { instrument: BTC.instrument, source: 'hyperliquid_book', revision: 'b1', observedAt: '2026-12-06T10:46:52.000Z', retrievedAt: '2026-12-06T10:46:53.000Z',
      bestBid: '0.31848', bestAsk: '0.32134', bidQuantity: '120', askQuantity: '95', absoluteSpread: '0.00286', relativeSpread: '0.008940', quantity: '10',
      visibleBidQuantity: '10', visibleBidValue: '3.1848', unpricedBeyondTopBid: '0' },
    { instrument: HYPE.instrument, source: 'hyperliquid_book', revision: 'b2', observedAt: '2026-12-06T10:46:52.000Z', retrievedAt: '2026-12-06T10:46:53.000Z',
      bestBid: '0.66310', bestAsk: '0.67055', bidQuantity: '4', askQuantity: '30', absoluteSpread: '0.00745', relativeSpread: '0.011172', quantity: '7',
      visibleBidQuantity: '4', visibleBidValue: '2.6524', unpricedBeyondTopBid: '3' },
  ] },
  allocationBases: { cashInclusive: { scope: 'selected', denominator: null, availability: 'unavailable', reason: 'reporting_conversion_required', rows: [] },
    acquisitionBasis: { scope: 'selected', denominator: '8.64569', unavailable: 0, rows: [
      { account: ACCOUNT, venue: 'hyperliquid', instrument: BTC.instrument, basis: '2.8793', weight: '0.333032' },
      { account: ACCOUNT, venue: 'hyperliquid', instrument: HYPE.instrument, basis: '5.76639', weight: '0.666968' }] } },
  pendingEntitlements: [],
  settlement: { scope: 'supported_subset', evidenceTier: 'reviewed', unsupported: [BTC.market, HYPE.market], cashInclusive: null,
    result: { status: 'unavailable', reason: 'verified_payout_unavailable', components: [], supportedSubset: null } },
  resolutionExposure: { buckets: [bucket('overdue', [], '0'), bucket('within7Days', [], '0'), bucket('within30Days', [held(BTC, '10', '3.1991'), held(HYPE, '7', '4.667775')], '7.866875'),
    bucket('within90Days', [], '0'), bucket('later', [], '0'), bucket('unknown', [], '0')] },
  undatedPositions: 0,
}

export const demo = { status: 'available', portfolioId: PORTFOLIO, mode: 'demo', revision: 'reviewed-capture', capturedAt: '2026-12-06T10:46:52.000Z' }
