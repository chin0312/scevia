/* Phase 10A compatibility: the frontend boundaries read the reviewed backend contract shapes (sanitized
   integration-test fixtures in data/contractFixtures.ts). No request is made. */
import { describe, expect, it } from 'vitest'
import { DEMO_FIXTURE, DEMO_REFRESHED_FIXTURE, HISTORY_PAGES, HISTORY_REQUEST, HYPERLIQUID_UNDERLYING_FIXTURE, IDS, JUPITER_UNDERLYING_FIXTURE, PROVIDERS_FIXTURE, REFERENCES_FIXTURE } from '../data/contractFixtures'
import { fromCode, supportFromProviders } from '../data/providers'
import { applyProviderSupport, assetsNeedingRates, isVirtualAsset, realMoneyTotal, venueInfo, venueName } from '../data/venues'
import { interpretDemo, interpretRefresh, refreshRequest } from './demo'
import { fixtureFx, convert } from './fx'
import { fmtContractPrice, fmtNative, pricePlaces } from './format'
import { instrumentKey } from './finance'
import { collectHistory, decimal, referenceBatches, referenceView, type HistoryPageDto } from './references'
import { underlyingFromHyperliquid, underlyingFromJupiter } from './underlying'

describe('venue capabilities from /v1/providers', () => {
  const by = Object.fromEntries(supportFromProviders(PROVIDERS_FIXTURE).map((p) => [p.providerCode, p]))
  it('reads market-data sources capability by capability, never inferring account features from market data', () => {
    for (const code of ['hyperliquid', 'manifold']) {
      const s = by[code].support
      expect(s.discovery.state).toBe('available')
      expect(s.currentReferences.state).toBe('available')
      expect(s.historicalReferences.state).toBe('available')
      expect(s.onDemandRefresh.state).toBe('available')
      expect(s.accountConnection.state).toBe('unavailable')
      expect(s.backgroundTracking.state).toBe('unavailable')
      expect(s.reconciliation.state).toBe('unavailable')
      expect(s.verifiedSettlement.state).toBe('undeclared')
    }
    expect(by.manifold.denominations).toEqual(['MANA'])
    expect(by.hyperliquid.families).toEqual(['btc_usdc_perpetual_mark_touch'])
  })
  it('keeps the forecast qualifications (partial, conditional, unavailable) distinct', () => {
    const j = by.jupiter.support
    expect(j.reportedInventory).toEqual({ state: 'partial', detail: 'partial_registered_mints' })
    expect(j.currentReferences).toEqual({ state: 'conditional', detail: 'conditional_no_live_quote_validated' })
    expect(j.historicalReferences.state).toBe('unavailable')
    expect(j.verifiedSettlement.state).toBe('unavailable')
    expect(j.backgroundTracking.state).toBe('undeclared')
    expect(fromCode('something_new').state).toBe('undeclared')
  })
  it('reads account adapters separately and disables everything for a disabled source', () => {
    expect(by.kalshi.support.accountConnection.state).toBe('conditional')
    expect(by.kalshi.displayName).toBe('Kalshi')
    expect(by.polymarket.support.accountConnection.state).toBe('undeclared')
    const off = supportFromProviders({ marketData: [{ ...PROVIDERS_FIXTURE.marketData![0], enabled: false, authorization: 'disabled' }] })[0]
    expect(off.enabled).toBe(false)
    expect(off.support.discovery.state).toBe('unavailable')
    expect(supportFromProviders({})).toEqual([])
  })
  it('applies the declaration to the registry without claiming account connection or tracking', () => {
    applyProviderSupport(supportFromProviders(PROVIDERS_FIXTURE))
    const m = venueInfo('manifold')
    expect(m.name).toBe('manifold')
    expect(m.settlementAssets).toEqual(['MANA'])
    expect(m.accountMethods).toEqual([])
    expect(m.capabilities.marketDiscovery).toBe(true)
    expect(m.support!.accountConnection.state).toBe('unavailable')
    expect(m.support!.backgroundTracking.state).toBe('unavailable')
    expect(venueName('pm')).toBe('Polymarket')
    expect(venueInfo('pm').support!.accountConnection.state).toBe('undeclared')
    expect(venueInfo('ks').support!.accountConnection.state).toBe('conditional')
  })
})

describe('MANA is a virtual denomination', () => {
  it('is shown in its own unit, never with a currency symbol, and has no exchange rate', () => {
    expect(isVirtualAsset('MANA')).toBe(true)
    expect(fmtNative(1250, 'MANA', 0)).toBe('1,250 MANA')
    expect(fmtNative(-3.5, 'MANA')).not.toContain('$')
    const fx = fixtureFx()
    expect(fx.reference('MANA', 'USD').rate).toBeNull()
    expect(fx.reference('USD', 'MANA').rate).toBeNull()
    expect(convert(100, fx.reference('MANA', 'EUR'))).toBeNull()
  })
  it('never needs a rate, never raises a missing-rate warning and is never added to real money', () => {
    expect(assetsNeedingRates(['USD', 'USDC', 'MANA', 'PUSD'])).toEqual(['PUSD', 'USDC'])
    expect(realMoneyTotal([{ amount: 100, asset: 'USD' }, { amount: 50, asset: 'USDC' }, { amount: 1000, asset: 'MANA' }])).toEqual({ total: 150, virtual: [{ asset: 'MANA', amount: 1000 }] })
    expect(realMoneyTotal([{ amount: null, asset: 'USDC' }]).total).toBeNull()
  })
})

describe('market references', () => {
  const v = Object.fromEntries(REFERENCES_FIXTURE.references.map((r) => [r.instrumentId, referenceView(r)]))
  it('parses decimal strings without defaulting to zero', () => {
    expect(decimal('0.4150')).toBeCloseTo(0.415)
    expect(decimal(null)).toBeNull()
    expect(decimal('')).toBeNull()
    expect(decimal('1e3')).toBeNull()
  })
  it('reads a current reference with liquidity; the spread is a ratio and the midpoint is indicative', () => {
    const c = v[IDS.current]
    expect(c.state).toBe('current')
    expect(c.price).toBeCloseTo(0.415)
    expect(c.liquidity).toMatchObject({ bid: 0.41, ask: 0.42, bidQty: 1250, askQty: 830.5, spread: 0.01, spreadRatio: 0.0241 })
    expect(c.liquidity!.mid).toBeCloseTo(0.415)
    expect(c.observedAt).toBe('2026-11-24T13:59:30.000Z')
    expect(c.retrievedAt).toBe('2026-11-24T13:59:31.000Z')
  })
  it('keeps the source precision of contract prices and never rounds distinct prices to the same text', () => {
    expect(v[IDS.current].places).toBe(3) // 0.4150, 0.41, 0.42: significant places only
    expect(pricePlaces('0.046905')).toBe(6)
    expect(pricePlaces('0.5', '0.55')).toBe(2)
    expect(pricePlaces('0.123456789')).toBe(8)
    expect(pricePlaces(null, undefined, 'x')).toBe(2)
    const p = pricePlaces('0.0469', '0.04691')
    expect(fmtContractPrice(0.0469, p, 'USDC')).not.toBe(fmtContractPrice(0.04691, p, 'USDC'))
    expect(fmtContractPrice(0.046905, 6, 'USDC')).toBe('0.046905 USDC')
    expect(fmtContractPrice(0.01, 3)).toBe('0.010')
  })
  it('never presents a stale price as current, and terminal or unknown references carry no price', () => {
    expect(v[IDS.stale]).toMatchObject({ state: 'stale', price: null, lastKnown: 0.62, asset: 'MANA' })
    expect(v[IDS.terminal]).toMatchObject({ state: 'terminal', price: null, liquidity: null, lifecycle: 'resolved' })
    expect(v[IDS.unknown]).toMatchObject({ state: 'unavailable', price: null, liquidity: null })
  })
  it('requests canonical instrument ids only, in batches of at most 50', () => {
    const ids = Array.from({ length: 120 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
    const b = referenceBatches([...ids, ids[0], 'pm:market:YES'])
    expect(b.map((x) => x.length)).toEqual([50, 50, 20])
  })
  it('keys an instrument by its canonical outcome id when it has one', () => {
    expect(instrumentKey({ provider: 'pm', marketId: 'm', outcome: 'YES', canonicalOutcomeId: IDS.current })).toBe(`instrument:${IDS.current}`)
    expect(instrumentKey({ provider: 'pm', marketId: 'm', outcome: 'YES' })).toBe('pm:m:YES')
  })
})

describe('reference history pagination', () => {
  it('keeps an explicit source fixed across pages and returns an opaque cursor unchanged', async () => {
    const bodies: { source?: string; cursor?: string }[] = []
    const opaque = 'page:eyJzY29wZSI6IngifQ'
    await collectHistory({ ...HISTORY_REQUEST, source: 'auto' }, async (body) => { bodies.push(body); return body.cursor ? { ...HISTORY_PAGES.second, nextCursor: null } : { ...HISTORY_PAGES.first, nextCursor: opaque } })
    expect(bodies.map((b) => b.source)).toEqual(['auto', 'auto'])
    expect(bodies[1].cursor).toBe(opaque)
  })
  it('walks pages for one fixed range, merges them and reports remaining gaps', async () => {
    const bodies: unknown[] = []
    const r = await collectHistory(HISTORY_REQUEST, async (body) => { bodies.push(body); return body.cursor ? HISTORY_PAGES.second : HISTORY_PAGES.first })
    expect(bodies).toEqual([HISTORY_REQUEST, { ...HISTORY_REQUEST, cursor: HISTORY_PAGES.first.nextCursor }])
    expect(r.observations.map((o) => o.t)).toEqual(['2026-11-20T14:00:00.000Z', '2026-11-22T13:00:00.000Z', '2026-11-22T14:00:00.000Z', '2026-11-24T13:00:00.000Z', '2026-11-24T14:00:00.000Z'])
    expect(r.observations[0].retrievedAt).toBe('2026-11-24T14:00:05.000Z')
    expect(r.opening).toEqual({ t: '2026-11-20T14:00:00.000Z', price: 0.47 })
    expect(r.queried).toEqual({ from: '2026-11-20T14:00:00.000Z', through: '2026-11-24T14:00:00.000Z' })
    expect(r.missingHourlyCloses).toEqual(['2026-11-23T03:00:00.000Z'])
    expect(r.partial).toBe(true)
    expect(r.incomplete).toBe(false)
  })
  it('stops on a repeated cursor or the page limit and says the history is incomplete', async () => {
    const loop: HistoryPageDto = { ...HISTORY_PAGES.second, nextCursor: '123', missingHourlyCloses: [] }
    const r = await collectHistory(HISTORY_REQUEST, async () => loop, 5)
    expect(r.incomplete).toBe(true)
    const limited = await collectHistory(HISTORY_REQUEST, async (b) => ({ ...loop, nextCursor: String(Number(b.cursor ?? 0) + 1) }), 3)
    expect(limited.incomplete).toBe(true)
  })
})

describe('real-market Demo boundary', () => {
  it('refreshes the same portfolio with its revision and reports each market', () => {
    expect(refreshRequest(DEMO_FIXTURE)).toEqual({ portfolioId: IDS.portfolio, revision: DEMO_FIXTURE.revision })
    const r = interpretRefresh(DEMO_FIXTURE, 200, DEMO_REFRESHED_FIXTURE)
    expect(r.kind).toBe('refreshed')
    if (r.kind !== 'refreshed') return
    expect(r.demo.portfolioId).toBe(IDS.portfolio)
    expect(r.markets.map((m) => m.outcome)).toEqual(['refreshed', 'unchanged', 'closed', 'unavailable'])
    expect([r.attempted, r.total]).toEqual([4, 4])
  })
  it('rejects a stale revision, another portfolio and failures without falling back to Sample', () => {
    expect(interpretRefresh(DEMO_FIXTURE, 409, { error: { code: 'demo_workspace_changed' } }).kind).toBe('changed')
    expect(interpretRefresh(DEMO_FIXTURE, 409, { error: { code: 'demo_resolution_conflict' } }).kind).toBe('resolution_conflict')
    expect(interpretRefresh(DEMO_FIXTURE, 200, { ...DEMO_REFRESHED_FIXTURE, portfolioId: IDS.current }).kind).toBe('unavailable')
    expect(interpretRefresh(DEMO_FIXTURE, 503, { status: 'unavailable', reason: 'authorized_demo_dataset_unavailable' }).kind).toBe('unavailable')
    expect(interpretDemo(503, { status: 'unavailable', reason: 'authorized_demo_dataset_unavailable' })).toEqual({ kind: 'unavailable', reason: 'authorized_demo_dataset_unavailable' })
    expect(interpretDemo(200, { status: 'initialization_required' }).kind).toBe('initialization_required')
    expect(refreshRequest({ portfolioId: IDS.portfolio, revision: 'short' })).toBeNull()
  })
})

describe('underlying-asset context', () => {
  it('reads the Jupiter shape as indicative context with coverage and volatility', () => {
    const u = underlyingFromJupiter(JUPITER_UNDERLYING_FIXTURE)
    expect(u).toMatchObject({ asset: 'BTC', currency: 'USD', source: 'coingecko', mode: 'current', contract: null })
    expect(u.quote).toEqual({ price: 95120.5, observedAt: '2026-11-24T13:40:00.000Z' })
    expect(u.history).toHaveLength(8)
    expect(u.volatility).toEqual({ annualized: 0.4812, days: 7 })
  })
  it('keeps the Hyperliquid settlement terms: spot isn’t the settlement reference, and the payout is hypothetical, not verified', () => {
    const u = underlyingFromHyperliquid(HYPERLIQUID_UNDERLYING_FIXTURE)
    expect(u.quote).toBeNull()
    expect(u.contract).toMatchObject({ threshold: 100000, spotUsedForSettlement: false, verifiedPayout: false, settlementReference: 'BTC-USDC perpetual mark' })
    expect(u.contract!.hypotheticalPayout).toEqual({ asset: 'USDC', authority: 'hypothetical_binary_assumption' })
  })
})

describe('simulation services and replay comparison gate', async () => {
  const { simulationPath, simulationError } = await import('./simulations')
  it('builds only contract paths with canonical ids', () => {
    const c = IDS.portfolio, s = IDS.current
    expect(simulationPath('scenarios', c, '/evaluate')).toBe(`/v1/simulations/${c}/scenarios/evaluate`)
    expect(simulationPath('replays', c, '/duplicate', s)).toBe(`/v1/simulations/${c}/replays/${s}/duplicate`)
    expect(simulationPath('replays', c, '/rebase', s)).toBeNull()
    expect(simulationPath('scenarios', 'pm:1')).toBeNull()
    expect(simulationError('stale_replay_revision').reload).toBe(true)
    expect(simulationError('something_else').message).toMatch(/couldn’t be completed/)
  })
  it('refuses a shared return chart for incompatible replays, with reasons', async () => {
    const { comparisonGate } = await import('./replay')
    const base = { funding: 'funded', quality: { complete: true }, series: [{ value: 100 }], byDenomination: [{ denomination: 'USDC' }] }
    const cmp = (diff: string[]) => ({ differences: ['period', 'assets', 'fees'].map((key) => ({ key, label: key, differs: diff.includes(key) })), amountsComparable: false, returnComparable: false, reasons: [] })
    expect(comparisonGate([base, base] as never, cmp([]) as never)).toEqual({ ok: true, reasons: [] })
    expect(comparisonGate([base, base] as never, cmp(['period', 'assets']) as never).reasons).toEqual(['the periods differ', 'their native assets or rates differ'])
    const mana = { ...base, byDenomination: [{ denomination: 'USDC' }, { denomination: 'MANA' }] }
    expect(comparisonGate([base, mana] as never, cmp([]) as never).reasons).toContain('a virtual currency can’t be combined with other assets')
    expect(comparisonGate([base, { ...base, quality: { complete: false } }] as never, cmp([]) as never).ok).toBe(false)
    expect(comparisonGate([base, { ...base, funding: 'unfunded' }] as never, cmp([]) as never).ok).toBe(false)
    expect(comparisonGate([base] as never, null).ok).toBe(false)
  })
})
