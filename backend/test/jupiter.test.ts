import { describe, expect, it, vi } from 'vitest'
import { JupiterForecastService, normalizeForecast, token2022Program } from '../src/providers/jupiter/market-data.js'
import { HeliusMintVerifier, solanaUsdcMint } from '../src/providers/jupiter/solana.js'
import { readUnderlyingReferences } from '../src/fx/coingecko.js'

const pda = '11111111111111111111111111111111'
const eventId = 'BISON-' + pda
const at = new Date('2026-01-01T00:05:00Z')
const timestamp = at.getTime() / 1000
const example = {
  eventId, metadata: { title: 'Synthetic BTC round' },
  markets: (['up', 'down'] as const).map((outcomeSide, index) => ({
    marketId: eventId + '-' + outcomeSide.toUpperCase(), marketPda: pda, provider: 'bisonfi', outcomeSide,
    outcomeMint: String(index + 2).repeat(32), outcomeTokenProgram: token2022Program,
    openTime: timestamp - 60, closeTime: timestamp + 60, status: 'open', tradable: true,
    pricing: { buyYesPriceUsd: 650000, sellYesPriceUsd: 630000 },
  })),
}
const signal = new AbortController().signal

describe('Jupiter Forecast evidence', () => {
  it('uses exact complementary mints and never reuses closed-round marks', () => {
    expect(normalizeForecast(example, at)).toMatchObject({ lifecycle: 'open', outcomes: [{ side: 'up', price: '0.64' }, { side: 'down', price: '0.64' }] })
    expect(normalizeForecast(example, new Date(at.getTime() + 61_000))).toMatchObject({
      lifecycle: 'closed', outcomes: [{ price: null }, { price: null }],
    })
    expect(() => normalizeForecast({ ...example, markets: [example.markets[0], example.markets[0]] }, at))
      .toThrow('jupiter_forecast_identity')
    const wrongFamily = { ...example, markets: [{ ...example.markets[0], provider: 'polymarket' }, example.markets[1]] }
    expect(() => normalizeForecast(wrongFamily, at)).toThrow()
  })

  it('uses the fixed API gateway, bounds pagination, and redacts transport failures', async () => {
    const gateway = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [example], pagination: { hasNext: false } }))
    expect((await new JupiterForecastService('test-key', gateway).list(4, signal)).markets).toHaveLength(1)
    expect(gateway).toHaveBeenCalledWith(expect.stringContaining('start=4&end=8'), expect.objectContaining({
      redirect: 'error', headers: { 'x-api-key': 'test-key' },
    }))
    const denied = new JupiterForecastService('test-key', async () => { throw new Error('secret test-key') })
    await expect(denied.lookup(eventId, signal)).rejects.toThrow(/^jupiter_response_unavailable$/)
    const throttled = new JupiterForecastService('test-key', async () => new Response(null, { status: 429 }))
    await expect(throttled.lookup(eventId, signal)).rejects.toThrow('jupiter_rate_limited')
  })

  it('requires mainnet and verifies the exact finalized mint and token program', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 1, result: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' }))
      .mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 1, result: { context: { slot: 1 }, value: {
        owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', executable: false,
        data: { parsed: { type: 'mint', info: { decimals: 6, isInitialized: true } } },
      } } }))
    expect(await new HeliusMintVerifier('test-key', request).verify([], signal)).toMatchObject([{ mint: solanaUsdcMint, finalizedSlot: 1 }])
    expect(JSON.parse(String(request.mock.lastCall?.[1]?.body)).params[1].commitment).toBe('finalized')
    const failed = new HeliusMintVerifier('test-key', async () => { throw new Error('secret test-key') })
    await expect(failed.verify([], signal)).rejects.toThrow(/^helius_read_unavailable$/)
  })

  it('uses isolated CoinGecko hosts and headers for Pro and Demo credentials', async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({
      bitcoin: { usd: 100000, last_updated_at: timestamp },
    }))
    await readUnderlyingReferences({ proKey: 'test-pro' }, signal, request)
    await readUnderlyingReferences('test-demo', signal, request)
    expect(request).toHaveBeenNthCalledWith(1, expect.stringMatching(/^https:\/\/pro-api\.coingecko\.com\//),
      expect.objectContaining({ headers: { 'x-cg-pro-api-key': 'test-pro' }, redirect: 'error' }))
    expect(request).toHaveBeenNthCalledWith(2, expect.stringMatching(/^https:\/\/api\.coingecko\.com\//),
      expect.objectContaining({ headers: { 'x-cg-demo-api-key': 'test-demo' }, redirect: 'error' }))
  })
})

it('loads dotted and legacy aliases, rejecting conflicts without including values', async () => {
  const { parse } = await import('dotenv')
  const { providerCredential } = await import('../src/providers/credentials.js')
  const env = parse('PREDICTION.COM_API_KEY=fixture-prediction\nCOINGEKCO_API_KEY=fixture-analyst')
  expect(providerCredential('prediction', env)).toBe('fixture-prediction')
  expect(providerCredential('coingecko', env)).toBe('fixture-analyst')
  expect(providerCredential('predexon', { PREDEXON_API_KEY: 'fixture' })).toBe('fixture')
  expect(providerCredential('helius', {})).toBeUndefined()
  expect(() => providerCredential('prediction', { ...env, PREDICTION_COM_API_KEY: 'different-fixture' }))
    .toThrow(/^Conflicting credential aliases for prediction$/)
})

it('keeps historical BTC samples bounded by the cutoff and withholds sparse volatility', async () => {
  const { eligibleBtcHistory, btcDailyVolatility } = await import('../src/providers/jupiter/underlying.js')
  const history = [
    { observedAt: '2026-01-01T00:00:00Z', rate: '100' },
    { observedAt: '2026-01-01T00:00:00.000Z', rate: '100' },
    { observedAt: '2026-01-02T00:00:00Z', rate: '101' },
    { observedAt: '2026-01-02T00:00:00Z', rate: '102' },
    { observedAt: '2026-01-03T00:00:00Z', rate: '0' },
    { observedAt: '2026-01-04T00:00:00Z', rate: '105' },
    { observedAt: '2026-01-05T00:00:00Z', rate: '120' },
  ]
  const selected = eligibleBtcHistory(history, new Date('2026-01-04T12:00:00Z'))
  expect(selected.map((row) => row.rate)).toEqual(['100', '105'])
  expect(btcDailyVolatility(selected)).toBeNull()
})

it('sends the documented tags parameter and qualifies search without market legs', async () => {
  const gateway = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: [example], pagination: { hasNext: false } }))
    .mockResolvedValueOnce(Response.json({ data: [{ ...example, markets: [] }, { eventId: 'POLY-12' }], pagination: { hasNext: false } }))
  const source = new JupiterForecastService('test-key', gateway)
  expect((await source.list(0, signal, { category: 'all', tag: '15m', filter: 'trending' })).markets).toHaveLength(1)
  const list = new URL(String(gateway.mock.calls[0]?.[0]))
  expect(list.searchParams.get('tags')).toBe('15m')
  expect(list.searchParams.has('tag')).toBe(false)
  expect(await source.search('  bitcoin  ', signal)).toMatchObject({
    candidates: [{ eventId, marketEvidence: 'requires_exact_lookup' }], diagnostics: { received: 2, excluded: 1 },
  })
  const search = new URL(String(gateway.mock.calls[1]?.[0]))
  expect(search.searchParams.get('provider')).toBe('bisonfi')
  expect(search.searchParams.get('query')).toBe('bitcoin')
})

it('uses decimal dollar depth and withholds closed books without requesting them', async () => {
  const open = Math.floor(Date.now() / 1000) - 60
  const live = { ...example, markets: example.markets.map((leg) => ({ ...leg, openTime: open, closeTime: open + 120 })) }
  const gateway = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(live))
    .mockResolvedValueOnce(Response.json({ yes_dollars: [['0.0025', 3]], no_dollars: [['0.9800', 2]], yes: [[0, 3]], no: [[98, 2]] }))
    .mockResolvedValueOnce(Response.json(example))
  const source = new JupiterForecastService('test-key', gateway)
  expect(await source.orderbook(eventId, 'up', signal)).toMatchObject({
    observedAt: null, marketId: eventId + '-UP', lifecycle: 'open',
    book: { yes_dollars: [['0.0025', 3]], no_dollars: [['0.9800', 2]] },
  })
  expect(await source.orderbook(eventId, 'down', signal)).toMatchObject({ lifecycle: 'closed', book: null })
  expect(gateway).toHaveBeenCalledTimes(3)
  expect(normalizeForecast({ ...live, markets: live.markets.map((leg) => ({ ...leg, lifecycleStatus: 'resolving' })) }, new Date()))
    .toMatchObject({ lifecycle: 'closed', outcomes: [{ price: null }, { price: null }] })
})

it('filters owner activity to exact native Forecast legs and preserves provider amounts', async () => {
  const owner = '6'.repeat(32)
  const native = { id: 21, ownerPubkey: owner, eventId, marketId: eventId + '-UP', eventType: 'order_filled',
    signature: '7'.repeat(64), slot: '200000', timestamp, filledContractsMicro: '1250000',
    avgFillPriceUsd: '254000', feeUsd: null, isBuy: true }
  const gateway = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [
    native, { ...native, marketId: 'POLY-123' }, { ...native, ownerPubkey: '8'.repeat(32) },
  ], pagination: { hasNext: true } }))
  const source = new JupiterForecastService('test-key', gateway)
  expect(await source.ownerHistory(owner, 20, signal)).toMatchObject({ received: 3, hasNext: true, events: [
    { id: 21, marketId: eventId + '-UP', filledContractsMicro: '1250000', feeUsd: null, avgFillPriceUsd: '254000', observedAt: at },
  ] })
  expect(gateway).toHaveBeenCalledWith(expect.stringContaining('/history?ownerPubkey=' + owner + '&start=20&end=39'), expect.anything())
})
