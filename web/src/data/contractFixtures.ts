/* INTEGRATION-TEST FIXTURES. Sanitized, representative responses shaped after the reviewed backend contracts
   (provider capabilities, market references, reference history, Demo, underlying context). Ids are placeholders,
   prices and times are illustrative, and nothing here came from a live request. Used by unit tests and, behind the
   development flag only, to render the reference and context components. Never shown as real market data. */
import type { ProvidersResponse } from './providers'
import type { HistoryPageDto, MarketReferencesResponse } from '../lib/references'
import type { HyperliquidUnderlyingDto, SpotContextDto } from '../lib/underlying'

export const FIXTURE_NOTE = 'Integration-test fixture'
export const IDS = {
  current: '00000000-0000-4000-8000-000000000001',
  stale: '00000000-0000-4000-8000-000000000002',
  terminal: '00000000-0000-4000-8000-000000000003',
  hourly: '00000000-0000-4000-8000-000000000004',
  unknown: '00000000-0000-4000-8000-00000000ffff',
  portfolio: '00000000-0000-4000-8000-0000000000aa',
} as const

export const PROVIDERS_FIXTURE: ProvidersResponse = {
  marketData: [
    { providerCode: 'hyperliquid', denomination: 'USDC', enabled: true, families: ['btc_usdc_perpetual_mark_touch'], authorization: 'internal_evaluation_only',
      discovery: true, currentReferences: true, historicalObservations: true, onDemandRefresh: true, continuousTracking: false, scenarioLab: true, historicalReplay: true, actualAccountTracking: false, financialReconciliation: false },
    { providerCode: 'manifold', denomination: 'MANA', enabled: true, families: ['virtual_binary_cpmm'], authorization: 'internal_evaluation_only',
      discovery: true, currentReferences: true, historicalObservations: true, onDemandRefresh: true, continuousTracking: false, scenarioLab: true, historicalReplay: true, actualAccountTracking: false, financialReconciliation: false },
  ],
  forecast: {
    venue: 'jupiter', discovery: 'enabled', identityVerification: 'enabled', walletRegistration: 'enabled', reportedInventory: 'partial_registered_mints',
    currentReferences: 'conditional_no_live_quote_validated', historicalObservations: 'unavailable', financialReconciliation: 'unavailable', settlement: 'unavailable',
    underlyingContext: 'enabled', externalUse: 'unconfirmed',
  },
  items: [
    { providerCode: 'kalshi', displayName: 'Kalshi', adapterKind: 'api', accountKinds: ['exchange_account'], liveAccess: 'authorized', accountAccess: 'credential_verification_required', operations: { positions: 'supported' } },
    { providerCode: 'polymarket', displayName: 'Polymarket', adapterKind: 'public_wallet', accountKinds: ['wallet'], liveAccess: 'unavailable' },
  ],
}

const t = (h: number) => new Date(Date.UTC(2026, 10, 24, h)).toISOString()
export const REFERENCES_FIXTURE: MarketReferencesResponse = {
  asOf: t(14), revision: 'fixture-revision',
  references: [
    { instrumentId: IDS.current, marketId: 'mkt-1', nativeMarket: 'example-market-1', nativeInstrument: 'example-yes', provider: 'polymarket', asset: 'USDC', lifecycle: 'open',
      availability: 'recent_reference', acquisition: 'stream', price: '0.4150', lastKnownPrice: null,
      liquidity: { bestBid: '0.41', bestAsk: '0.42', bidQuantity: '1250', askQuantity: '830.5', absoluteSpread: '0.01', relativeSpread: '0.0241' },
      method: 'order_book_midpoint', observedAt: '2026-11-24T13:59:30.000Z', retrievedAt: '2026-11-24T13:59:31.000Z', marketRevision: 'r1' },
    { instrumentId: IDS.stale, marketId: 'mkt-2', nativeMarket: 'example-market-2', nativeInstrument: 'example-no', provider: 'manifold', asset: 'MANA', lifecycle: 'open',
      availability: 'stale_reference', acquisition: 'poll', price: '0.62', lastKnownPrice: '0.62', liquidity: null,
      method: 'cpmm_probability', observedAt: '2026-11-24T09:00:00.000Z', retrievedAt: '2026-11-24T09:00:02.000Z', marketRevision: 'r2' },
    { instrumentId: IDS.terminal, marketId: 'mkt-3', nativeMarket: 'example-market-3', provider: 'kalshi', asset: 'USD', lifecycle: 'resolved',
      availability: 'terminal', acquisition: null, price: null, lastKnownPrice: null, liquidity: null, method: null, observedAt: null, retrievedAt: null, marketRevision: null },
    { instrumentId: IDS.unknown, availability: 'unavailable' },
  ],
}

const obs = (id: string, iso: string, price: string) => ({ instrumentId: id, asset: 'USDC', price, observedAt: iso, effectiveAt: iso, retrievedAt: '2026-11-24T14:00:05.000Z', method: 'historical_close', source: 'hyperliquid_historical_reference', revision: `rev-${iso}` })
/** Two 48-hour pages of hourly closes for one fixed request (newest page first, observations newest first). The first
 *  page misses one close that the second page doesn't cover either, and reports partial coverage while a cursor remains. */
export const HISTORY_REQUEST = { instrumentId: IDS.hourly, from: '2026-11-20T14:00:00.000Z', through: '2026-11-24T14:00:00.000Z' }
export const HISTORY_PAGES: Record<string, HistoryPageDto> = {
  first: {
    instrumentId: IDS.hourly, coverage: 'observations_only', openingReference: null,
    observationRange: { earliestReturned: '2026-11-22T14:00:00.000Z', latestReturned: '2026-11-24T14:00:00.000Z', continuityEstablished: false },
    requestedRange: { from: HISTORY_REQUEST.from, through: HISTORY_REQUEST.through }, queriedRange: { from: '2026-11-22T14:00:00.000Z', through: '2026-11-24T14:00:00.000Z' },
    partialCoverage: true, missingHourlyCloses: ['2026-11-23T03:00:00.000Z'], cached: false, nextCursor: String(Date.parse('2026-11-22T13:59:59.999Z')),
    observations: [obs(IDS.hourly, '2026-11-24T14:00:00.000Z', '0.55'), obs(IDS.hourly, '2026-11-24T13:00:00.000Z', '0.54'), obs(IDS.hourly, '2026-11-22T14:00:00.000Z', '0.50')], truncated: true,
  },
  second: {
    instrumentId: IDS.hourly, coverage: 'observations_only', openingReference: obs(IDS.hourly, '2026-11-20T14:00:00.000Z', '0.47'),
    observationRange: { earliestReturned: '2026-11-20T14:00:00.000Z', latestReturned: '2026-11-22T13:00:00.000Z', continuityEstablished: false },
    requestedRange: { from: HISTORY_REQUEST.from, through: HISTORY_REQUEST.through }, queriedRange: { from: '2026-11-20T14:00:00.000Z', through: '2026-11-22T13:59:59.999Z' },
    partialCoverage: false, missingHourlyCloses: [], cached: true, nextCursor: null,
    observations: [obs(IDS.hourly, '2026-11-22T13:00:00.000Z', '0.49'), obs(IDS.hourly, '2026-11-22T14:00:00.000Z', '0.50'), obs(IDS.hourly, '2026-11-20T14:00:00.000Z', '0.47')], truncated: false,
  },
}

const spotHistory = Array.from({ length: 8 }, (_, i) => ({ observedAt: new Date(Date.UTC(2026, 10, 17 + i)).toISOString(), price: String(91000 + i * 650 - (i % 3) * 900) }))
export const JUPITER_UNDERLYING_FIXTURE: SpotContextDto = {
  mode: 'current', asOf: '2026-11-24T14:00:00.000Z', coverage: { observations: spotHistory.length, first: spotHistory[0].observedAt, last: spotHistory.at(-1)!.observedAt },
  underlying: 'BTC', currency: 'USD', source: 'coingecko', methodology: 'indicative_market_reference',
  quote: { observedAt: '2026-11-24T13:40:00.000Z', price: '95120.50' }, history: spotHistory,
  volatility: { annualized: '0.4812', dailyReturns: spotHistory.length - 1, method: 'sample_daily_log_returns_365' },
}
export const HYPERLIQUID_UNDERLYING_FIXTURE: HyperliquidUnderlyingDto = {
  marketId: 'mkt-hl-1', nativeMarket: 'example-btc-touch', outcomes: [],
  underlying: { ...JUPITER_UNDERLYING_FIXTURE, quote: null },
  contract: {
    observationStartsAt: null, deadline: '2026-12-31T23:59:59.000Z', threshold: '100000', settlementReference: 'BTC-USDC perpetual mark',
    condition: 'touch_threshold_for_three_seconds', spotUsedForSettlement: false, verifiedPayout: null,
    conditionalPayoutPerUnit: { asset: 'USDC', yesOutcome: { yes: '1', no: '0' }, noOutcome: { yes: '0', no: '1' }, authority: 'hypothetical_binary_assumption' },
  },
}

const REV = 'a'.repeat(64), REV2 = 'b'.repeat(64)
export const DEMO_FIXTURE = {
  status: 'available' as const, portfolioId: IDS.portfolio, mode: 'demo' as const, revision: REV, catalogRevision: REV, capturedAt: '2026-11-20T00:00:00.000Z',
  marketEvidence: 'captured' as const, transactions: 'hypothetical' as const, markets: [], trades: [], quotes: [],
}
export const DEMO_REFRESHED_FIXTURE = {
  ...DEMO_FIXTURE, revision: REV2,
  refresh: [{ provider: 'hyperliquid', market: 'example-btc-touch', status: 'recent_reference' }, { provider: 'manifold', market: 'example-market-2', status: 'stale_reference' },
    { provider: 'kalshi', market: 'example-market-3', status: 'closed' }, { provider: 'jupiter', market: 'example-market-4', status: 'acquisition_unavailable' }],
  refreshCoverage: { attempted: 4, total: 4 },
}
