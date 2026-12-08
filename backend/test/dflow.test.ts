import { describe, expect, it, vi } from 'vitest'
import { DFlowMarketData, normalizeDFlowMarket } from '../src/providers/dflow/market-data.js'
import { solanaUsdcMint } from '../src/providers/jupiter/solana.js'

const at = new Date('2026-01-01T01:00:00Z')
const market = {
  ticker: 'KXFIXTURE-YES', eventTicker: 'KXFIXTURE', title: 'Synthetic DFlow market', status: 'active',
  openTime: 1767225600, closeTime: 1767232800,
  yesBid: '0.2400', yesAsk: '0.2600', noBid: '0.74', noAsk: '0.76',
  accounts: {
    [solanaUsdcMint]: { isInitialized: true, marketLedger: '2'.repeat(32), yesMint: '3'.repeat(32),
      noMint: '4'.repeat(32), redemptionStatus: 'pending' },
    ['5'.repeat(32)]: { isInitialized: true, marketLedger: '6'.repeat(32), yesMint: '7'.repeat(32), noMint: '8'.repeat(32) },
  },
}
const signal = AbortSignal.timeout(5000)

describe('DFlow read-only evidence', () => {
  it('separates the USD upstream quote, USDC wrapper and unverified payout', () => {
    expect(normalizeDFlowMarket(market, at)).toMatchObject({
      venue: 'kalshi', acquisition: 'dflow', lifecycle: 'open', upstreamQuotes: { yes: { denomination: 'USD', midpoint: '0.25', observedAt: null } },
      wrapper: { chain: 'solana-mainnet', collateralMint: solanaUsdcMint, asset: 'USDC', yesMint: '3'.repeat(32) },
    })
    expect(normalizeDFlowMarket({ ...market, status: 'finalized', result: 'yes' }, at)).toMatchObject({
      lifecycle: 'closed', payoutEvidence: 'provider_reported_requires_verification', upstreamQuotes: { yes: null, no: null },
    })
    expect(normalizeDFlowMarket({ ...market, accounts: { ['5'.repeat(32)]: market.accounts['5'.repeat(32)] } }, at).wrapper).toBeNull()
    expect(normalizeDFlowMarket({ ...market, yesAsk: '0.23' }, at).upstreamQuotes.yes).toBeNull()
  })

  it('scopes transport, validates the returned market identity, and rejects out-of-window prices', async () => {
    const gateway = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ markets: [market], cursor: 3 }))
      .mockResolvedValueOnce(Response.json({ markets: [market] }))
      .mockResolvedValueOnce(Response.json({ ticker: market.ticker, candlesticks: [
        { end_period_ts: 1767225600, price: { close: '0.241' } },
        { end_period_ts: 1767232800, price: { close: '0.95' } },
      ] }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
    const service = new DFlowMarketData(gateway)
    expect((await service.list({ status: 'active', cursor: 2 }, signal)).nextCursor).toBe(3)
    const endpoint = new URL(String(gateway.mock.calls[0]?.[0]))
    expect(endpoint.origin).toBe('https://dev-prediction-markets-api.dflow.net')
    expect(endpoint.searchParams.get('limit')).toBe('10')
    await expect(service.lookup('KXWRONG-YES', signal)).rejects.toThrow('dflow_market_identity_unverified')
    expect(await service.history(market.ticker, 1767225600, 1767229600, signal)).toMatchObject({
      denomination: 'USD', outcome: 'yes', observations: [{ price: '0.241', observedAt: new Date(1767225600000) }],
    })
    await expect(service.lookup(market.ticker, signal)).rejects.toThrow('dflow_rate_limited')
  })
})
