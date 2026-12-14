import { streamBook } from '../src/tracking/polymarket-stream.js'
import { indexedCandidates, proposeReceiptLinks } from '../src/providers/polymarket/receipt-review.js'
import { PolymarketCollateralReader, polygonPusd } from '../src/providers/polymarket/collateral.js'
import { describe, expect, it } from 'vitest'
import { PolymarketAdapter } from '../src/providers/polymarket/adapter.js'
import { decimalString, PolymarketHttpClient, parseProviderJson } from '../src/providers/polymarket/http.js'
import { PolymarketMarketDataService, supportedPolymarketUrl } from '../src/providers/polymarket/market-data.js'
import type { FetchPageRequest } from '../src/providers/adapter.js'

const WALLET = '0x1234567890abcdef1234567890abcdef12345678'
const NO_ABORT = new AbortController().signal

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })
}

function textResponse(value: string): Response {
  return new Response(value, { status: 200, headers: { 'content-type': 'application/json' } })
}

function request(streamName: FetchPageRequest['streamName'], extra: Partial<FetchPageRequest> = {}): FetchPageRequest {
  return {
    externalAccountId: WALLET,
    streamName,
    cursor: null,
    checkpoint: null,
    signal: NO_ABORT,
    ...extra,
  }
}

describe('Polymarket provider adapter', () => {
  it('identifies receipt transfers by canonical chain and log without assuming contribution', async () => {
    const hash = '0x' + 'b'.repeat(64)
    const transaction = '0x' + 'a'.repeat(64)
    const from = '0x' + '1'.repeat(40)
    const topic = (value: string) => '0x' + value.slice(2).padStart(64, '0')
    const transfer = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
    const filled = '0xd543adfd945773f1a62f74f0ee55a5e3b9b1a28262980ba90b1a89f2ea84d8ee'
    const exchange = '0xe111180000d2663c0091e4f400237545b87b996b'
    const fillData = '0x' + [0, 42, 400000, 1000000, 10000, 0, 0].map((n) => n.toString(16).padStart(64, '0')).join('')
    const reader = new PolymarketCollateralReader(new URL('https://rpc.example'), async (_url, options) => {
      const request = JSON.parse(String(options?.body))
      const block = { hash, number: '0x200', timestamp: '0x6553f100' }
      const responses: Record<string, unknown> = {
        eth_chainId: '0x89', eth_getBlockByNumber: block, eth_call: '0x' + '6'.padStart(64, '0'),
        eth_getTransactionReceipt: { transactionHash: transaction, blockHash: hash, blockNumber: '0x200', status: '0x1',
          logs: [{ address: polygonPusd, topics: [transfer, topic(from), topic(WALLET)], data: '0x' + (2500000).toString(16).padStart(64, '0'),
            logIndex: '0x7' }, { address: exchange, topics: [filled, '0x' + 'c'.repeat(64), topic(WALLET), topic(from)],
            data: fillData, logIndex: '0x8' }] },
      }
      return jsonResponse({ jsonrpc: '2.0', id: 1, result: responses[request.method] })
    })
    expect(await reader.transferEvidence(WALLET, transaction, NO_ABORT)).toMatchObject({ chainId: 137, blockHash: hash,
      items: [{ id: [137, polygonPusd, transaction, 7].join(':'), amount: '2.500000', asset: 'PUSD', classification: 'unresolved_transfer' }], fills: [{ side: 'buy', instrument: '42', grossCollateral: '0.400000', quantity: '1.000000', fee: '0.010000' }] })
  })

  it('reads exact native pUSD at a pinned finalized Polygon block', async () => {
    const hash = '0x' + 'a'.repeat(64)
    const hex = (value: bigint) => '0x' + value.toString(16).padStart(64, '0')
    let chainId = '0x89'
    const reader = new PolymarketCollateralReader(new URL('https://rpc.example'), async (_url, options) => {
      const query = JSON.parse(String(options?.body))
      let result: unknown = chainId
      if (query.method === 'eth_getBlockByNumber') {
        expect(query.params).toEqual(['finalized', false])
        result = { hash, number: '0x123', timestamp: '0x6553f100' }
      }
      if (query.method === 'eth_call') {
        expect(query.params[0].to).toBe(polygonPusd)
        expect(query.params[1]).toEqual({ blockHash: hash, requireCanonical: true })
        result = query.params[0].data === '0x313ce567' ? hex(6n) : hex(14_523_011n)
      }
      expect(options?.redirect).toBe('error')
      return jsonResponse({ jsonrpc: '2.0', id: 1, result })
    })
    const adapter = new PolymarketAdapter(undefined, reader)
    const request = { externalAccountId: WALLET, streamName: 'polygon_pusd_balance', signal: NO_ABORT, cursor: null, checkpoint: null }
    const page = await adapter.fetchPage(request)
    expect(adapter.normalizePage(page, request.streamName)).toMatchObject([{ kind: 'cash_balance', assetCode: 'PUSD',
      balance: '14.523011', rawPayload: { blockHash: hash, chainId: 137, finality: 'finalized' } }])
    chainId = '0x1'
    await expect(adapter.fetchPage(request)).rejects.toThrow('polymarket_polygon_chain_mismatch')
  })

  it('preserves JSON number lexemes for canonical decimal validation', () => {
    const parsed = parseProviderJson('{"size":0.123456789012345678,"price":1.2300e-2}') as Record<string, unknown>
    expect(parsed.size).toBe('0.123456789012345678')
    expect(parsed.price).toBe('1.2300e-2')
    expect(decimalString('1e999')).toBeNull()
    expect(decimalString('1e-99')).toBeNull()
    expect(decimalString('1.1234567890123456789')).toBeNull()
    expect(decimalString('0.000000000000000001')).toBe('0.000000000000000001')
  })

  it('requests open archived positions and preserves provider state without claiming a complete snapshot', async () => {
    const calls: URL[] = []
    const client = new PolymarketHttpClient(async (input) => {
      const url = new URL(String(input))
      calls.push(url)
      return textResponse('{"data":[{"proxy_wallet":"' + WALLET + '","condition_id":"condition-a","token_id":"101","opposite_token_id":"102","title":"Will it happen?","outcome":"Yes","opposite_outcome":"No","current_size":1.234567890123456789,"avg_price":0.25,"current_price":0.4,"current_value":0.493827156049382716,"realized_pnl":0,"unrealized_pnl":0.18518518318518518,"total_pnl":0.18518518318518518,"entry_cost_usdc":0.3086419725,"entry_fees_usdc":0,"total_cost_usdc":0.3086419725,"total_size":1.234567890123456789,"percent_pnl":60,"status":"REDEEMABLE","redeemable":true,"mergeable":false,"archived":true,"timestamp":1795564800}],"pagination":{"next_cursor":null}}')
    })
    const adapter = new PolymarketAdapter(client)
    const page = await adapter.fetchPage(request('positions'))
    const records = adapter.normalizePage(page, 'positions')
    const position = records.find((record) => record.kind === 'position')

    expect(calls[0]?.pathname).toBe('/v2/positions')
    expect(calls[0]?.searchParams.get('status')).toBe('OPEN')
    expect(calls[0]?.searchParams.get('include_archived')).toBe('true')
    expect(calls[0]?.searchParams.get('filter_amount')).toBe('0')
    expect(position?.kind).toBe('position')
    if (position?.kind !== 'position') throw new Error('position record missing')
    expect(position.quantity).toBe('1.234567890123456789')
    expect(position.providerStatus).toBe('REDEEMABLE')
    expect(position.redeemable).toBe(true)
    expect(position.archived).toBe(true)
    expect(position.providerReported?.currentValue).toBe('0.493827156049382716')
    expect(position.markAt).toBeNull()
    expect(page.coverage.positions?.status).toBe('partial')
  })

  it('refreshes OPEN independently and retains CLOSED as historical evidence', async () => {
    const calls: URL[] = []
    const client = new PolymarketHttpClient(async (input) => {
      const url = new URL(String(input))
      calls.push(url)
      return url.searchParams.get('status') === 'OPEN'
        ? jsonResponse({ data: [], pagination: { next_cursor: null } })
        : jsonResponse({ data: [{ proxy_wallet: WALLET, condition_id: 'condition-a', token_id: '101', current_size: null, status: 'CLOSED' }], pagination: { next_cursor: null } })
    })
    const adapter = new PolymarketAdapter(client)
    const openPage = await adapter.fetchPage(request('positions'))
    expect(openPage.nextCursor).toBeNull()
    const closedPage = await adapter.fetchPage(request('closed_positions'))
    // The live v2 API rejects include_archived for CLOSED (400), so it's sent for OPEN only.
    expect(calls.find((url) => url.searchParams.get('status') === 'CLOSED')?.searchParams.has('include_archived')).toBe(false)
    const history = adapter.normalizePage(closedPage, 'closed_positions')
    expect(calls.map((url) => url.searchParams.get('status'))).toEqual(['OPEN', 'CLOSED'])
    expect(history).toMatchObject([{ kind: 'activity_fact', activityType: 'POSITION_CLOSURE' }])
  })

  it('retains invalid position and trade values as unresolved facts instead of publishing them as holdings or fills', async () => {
    const adapter = new PolymarketAdapter(new PolymarketHttpClient(async () => jsonResponse({ data: [] })))
    const positionPage = await adapter.fetchPage(request('positions'))
    positionPage.payload = {
      stream: 'positions',
      positionStatus: 'OPEN',
      rows: [{
        proxy_wallet: WALLET,
        condition_id: 'condition-a',
        token_id: '101',
        current_size: '-2',
        avg_price: '1.2',
        current_price: '0.4',
      }],
      tokenRows: [],
      retrievedAt: '2026-11-25T10:00:00Z',
    }
    const unresolvedPosition = adapter.normalizePage(positionPage, 'positions').find((record) => record.kind === 'activity_fact')
    expect(unresolvedPosition).toMatchObject({
      kind: 'activity_fact', classification: 'unresolved', resolutionReason: 'position_fields_invalid',
      quantity: '-2', sourceEndpoint: 'positions',
    })
    if (unresolvedPosition?.kind === 'activity_fact') {
      expect(unresolvedPosition.rawPayload.avg_price).toBe('1.2')
    }

    const tradePage = {
      payload: {
        stream: 'trades',
        rows: [{ id: 'invalid-price', transaction_hash: '0xinvalid-price', condition_id: 'condition-a', token_id: '101', side: 'BUY', size: '2', price: '1.2', timestamp: 1795564800 }],
        tokenRows: [
          { token_id: '101', opposite_token_id: '102', condition_id: 'condition-a', title: 'Market A', outcome: 'Yes', outcome_index: 0 },
          { token_id: '102', opposite_token_id: '101', condition_id: 'condition-a', title: 'Market A', outcome: 'No', outcome_index: 1 },
        ],
        retrievedAt: '2026-11-25T10:00:00Z',
      },
      nextCursor: null,
      checkpoint: null,
      coverage: { fills: { status: 'partial' as const, coverageStart: null, coverageEnd: null, sourceAsOf: null, reasonCode: 'provider_trade_id_not_exposed' }, markets: { status: 'partial' as const, coverageStart: null, coverageEnd: null, sourceAsOf: null, reasonCode: 'wallet_scoped_market_metadata' } },
      diagnostics: { upstreamRowsReceived: 1 },
    }
    const unresolvedTrade = adapter.normalizePage(tradePage, 'trades').find((record) => record.kind === 'activity_fact')
    expect(unresolvedTrade).toMatchObject({
      kind: 'activity_fact', classification: 'unresolved', resolutionReason: 'trade_fields_invalid',
      activityType: 'TRADE_UNRESOLVED', price: '1.2', sourceEndpoint: 'trades',
    })
    expect(adapter.normalizePage(tradePage, 'trades').some((record) => record.kind === 'fill')).toBe(false)
  })

  it('excludes mismatched account rows, accepts user-scoped rows without an echoed wallet, and retains counters', async () => {
    const client = new PolymarketHttpClient(async () => jsonResponse({
      data: [
        { proxy_wallet: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', condition_id: 'wrong', token_id: '1', current_size: '2' },
        { proxy_wallet: 'malformed', condition_id: 'invalid', token_id: '2', current_size: '2' },
        { proxy_wallet: 123, condition_id: 'non-string-account', token_id: '3', current_size: '2' },
        { condition_id: 'condition-a', token_id: '101', opposite_token_id: '102', title: 'Market A', current_size: '3' },
      ],
      pagination: { next_cursor: null },
    }))
    const adapter = new PolymarketAdapter(client)
    const page = await adapter.fetchPage(request('positions'))
    const records = adapter.normalizePage(page, 'positions')
    expect(records.filter((record) => record.kind === 'position')).toHaveLength(1)
    expect(page.diagnostics).toMatchObject({ upstreamRowsReceived: 4, excludedRecords: 3, sourceRowsRetained: 1, invalidRecords: 0 })
    expect(page.coverage.positions?.reasonCode).toBe('account_identity_mismatch')
  })

  it('pages initial and resumed trade history and creates stable native fill identities', async () => {
    const calls: URL[] = []
    const tokens = [
      { token_id: '101', opposite_token_id: '102', condition_id: 'condition-a', title: 'Market A', outcome: 'Yes', outcome_index: 0, module: 'v1' },
      { token_id: '102', opposite_token_id: '101', condition_id: 'condition-a', title: 'Market A', outcome: 'No', outcome_index: 1, module: 'v1' },
    ]
    const client = new PolymarketHttpClient(async (input) => {
      const url = new URL(String(input))
      calls.push(url)
      if (url.pathname.endsWith('/v2/trades')) {
        return textResponse('{"data":[{"proxy_wallet":"' + WALLET + '","id":"native-fill","transaction_hash":"0xabc","condition_id":"condition-a","token_id":"101","side":"BUY","size":0.123456789012345678,"price":0.4,"timestamp":1795564800,"title":"Market A"}],"pagination":{"next_cursor":null}}')
      }
      const ids = new Set((url.searchParams.get('token_id') ?? '').split(','))
      return jsonResponse({ data: tokens.filter((token) => ids.has(token.token_id)) })
    })
    const adapter = new PolymarketAdapter(client)
    const firstPage = await adapter.fetchPage(request('trades'))
    const records = adapter.normalizePage(firstPage, 'trades')
    const fill = records.find((record) => record.kind === 'fill')
    const repeated = adapter.normalizePage(firstPage, 'trades').find((record) => record.kind === 'fill')
    const resumePage = await adapter.fetchPage(request('trades', {
      cursor: 'cursor-2',
      checkpoint: JSON.stringify({ start: 1, end: 1_795_564_800 }),
    }))

    expect(calls[0]?.searchParams.get('start')).toBe('1')
    expect(calls[0]?.searchParams.get('taker_only')).toBe('false')
    expect(fill?.kind).toBe('fill')
    if (fill?.kind !== 'fill') throw new Error('fill record missing')
    expect(fill.quantity).toBe('0.123456789012345678')
    expect(fill.feeAmount).toBeNull()
    expect(fill.feeStatus).toBe('unavailable')
    expect(fill.externalId).toBe(repeated?.kind === 'fill' ? repeated.externalId : null)
    const resumedTradesCall = calls.find((url) => url.pathname.endsWith('/v2/trades') && url.searchParams.has('cursor'))
    expect(resumedTradesCall?.searchParams.get('cursor')).toBe('cursor-2')
    expect(resumedTradesCall?.searchParams.get('start')).toBe('1')
    expect(resumePage.nextCursor).toBeNull()
    expect(firstPage.coverage.fills?.reasonCode).toBe('provider_trade_id_not_exposed')
  })

  it('retains trade observations when token metadata is missing and groups indistinguishable same-transaction observations', async () => {
    const tradeRow = { transaction_hash: '0xabc', condition_id: 'condition-a', token_id: '999', side: 'BUY', size: '2', price: '0.25', timestamp: 1795564800 }
    const client = new PolymarketHttpClient(async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/v2/trades')) return jsonResponse({ data: [tradeRow, tradeRow], pagination: { next_cursor: null } })
      return jsonResponse({ data: [] })
    })
    const adapter = new PolymarketAdapter(client)
    const page = await adapter.fetchPage(request('trades'))
    const facts = adapter.normalizePage(page, 'trades').filter((record) => record.kind === 'activity_fact')
    expect(facts).toHaveLength(2)
    expect(facts.map((fact) => fact.kind === 'activity_fact' ? fact.resolutionReason : null)).toEqual([
      'token_metadata_missing', 'token_metadata_missing',
    ])
    expect(facts.map((fact) => fact.kind === 'activity_fact' ? fact.quantity : null)).toEqual(['2', '2'])
    expect(facts[0]?.kind === 'activity_fact' && facts[1]?.kind === 'activity_fact'
      ? facts[0].externalId === facts[1].externalId
      : false).toBe(true)
  })

  it('identifies v2 fills by transaction, sums one transaction’s rows exactly, and reads boundary transactions whole', async () => {
    const tx = (n: number) => '0x' + String(n).padStart(64, '0')
    const fill = (hash: string, size: string, price = '0.25', timestamp = 1795564800) => ({ proxy_wallet: WALLET, transaction_hash: hash,
      condition_id: 'condition-a', token_id: '101', side: 'BUY', size, price, timestamp })
    const tokens = [{ token_id: '101', opposite_token_id: '102', condition_id: 'condition-a', outcome: 'Yes', title: 'Will it happen?' },
      { token_id: '102', opposite_token_id: '101', condition_id: 'condition-a', outcome: 'No', title: 'Will it happen?' }]
    const calls: URL[] = []
    // Page 1 ends inside transaction 2, whose third row is on page 2; the exact-timestamp read returns all three.
    const client = new PolymarketHttpClient(async (input) => {
      const url = new URL(String(input))
      calls.push(url)
      if (url.pathname.endsWith('/v2/tokens')) return jsonResponse({ data: tokens })
      if (url.searchParams.get('condition')) return jsonResponse({ data: [fill(tx(2), '1.5', '0.25', 1795564900), fill(tx(2), '1.5', '0.25', 1795564900), fill(tx(2), '0.000000000000000001', '0.25', 1795564900)], pagination: { next_cursor: null } })
      return url.searchParams.get('cursor')
        ? jsonResponse({ data: [fill(tx(2), '0.000000000000000001', '0.25', 1795564900), fill(tx(3), '4', '0.3')], pagination: { next_cursor: null } })
        : jsonResponse({ data: [fill(tx(1), '2'), fill(tx(1), '2'), fill(tx(1), '1', '0.26'), fill(tx(2), '1.5', '0.25', 1795564900), fill(tx(2), '1.5', '0.25', 1795564900)], pagination: { next_cursor: 'next' } })
    })
    const adapter = new PolymarketAdapter(client)
    const first = adapter.fetchPage(request('trades'))
    const page1 = await first
    const fills1 = adapter.normalizePage(page1, 'trades').filter((record) => record.kind === 'fill')
    const page2 = await adapter.fetchPage({ ...request('trades'), cursor: page1.nextCursor, checkpoint: page1.checkpoint })
    const fills2 = adapter.normalizePage(page2, 'trades').filter((record) => record.kind === 'fill')
    const view = (fills: typeof fills1) => fills.map((record) => record.kind === 'fill' ? [record.externalId.split(':')[2] + ':' + record.price, record.quantity] : null)
    // Identical rows in one transaction are summed, never collapsed; a different price is its own fill.
    expect(view(fills1)).toEqual([['0x' + '0'.repeat(63) + '1:0.25', '4'], ['0x' + '0'.repeat(63) + '1:0.26', '1'], ['0x' + '0'.repeat(63) + '2:0.25', '3.000000000000000001']])
    // The transaction split across the boundary has the same identity and the same complete quantity on both pages.
    expect(view(fills2)).toContainEqual(['0x' + '0'.repeat(63) + '2:0.25', '3.000000000000000001'])
    expect(fills2).toHaveLength(2)
    expect(fills2.map((record) => record.externalId)).toContain(fills1[2]!.externalId)
    expect(calls.filter((url) => url.searchParams.get('condition') === 'condition-a').every((url) => url.searchParams.get('taker_only') === 'false')).toBe(true)
  })

  it('promotes a fill to final only when the wallet’s own fills in a finalized receipt account for it exactly', async () => {
    const tx = (n: number) => '0x' + String(n).padStart(64, '0')
    const word = (value: bigint | number) => BigInt(value).toString(16).padStart(64, '0')
    const pad = (address: string) => '0x' + word(BigInt(address))
    const v2 = (maker: string, side: 0 | 1, token: number, makerAmount: number, takerAmount: number, fee: number, logIndex: number) => ({
      address: '0xe2222d279d744050d28e00520010520000310f59', logIndex: '0x' + logIndex.toString(16), removed: false,
      topics: ['0xd543adfd945773f1a62f74f0ee55a5e3b9b1a28262980ba90b1a89f2ea84d8ee', '0x' + word(logIndex), pad(maker), pad('0x' + '9'.repeat(40))],
      data: '0x' + [side, token, makerAmount, takerAmount, fee, 0, 0].map(word).join('') })
    const v1 = (maker: string, makerAsset: number, takerAsset: number, makerAmount: number, takerAmount: number, fee: number, logIndex: number) => ({
      address: '0xc5d563a36ae78145c45a50134d48a1215220f80a', logIndex: '0x' + logIndex.toString(16), removed: false,
      topics: ['0xd0a08e8c493f9c94f29311604c9de1b4e8c8d4c06bd0c789af57f2d65bfec0f6', '0x' + word(logIndex), pad(maker), pad('0x' + '9'.repeat(40))],
      data: '0x' + [makerAsset, takerAsset, makerAmount, takerAmount, fee].map(word).join('') })
    const other = '0x' + '7'.repeat(40)
    const receipts: Record<string, { block: number; logs: unknown[] }> = {
      // Two maker fills of the wallet's order (4 shares for 1.00 plus a 0.02 fee), and a counterparty's log.
      [tx(1)]: { block: 90, logs: [v2(WALLET, 0, 101, 600000, 2400000, 12000, 1), v2(WALLET, 0, 101, 400000, 1600000, 8000, 2), v2(other, 1, 101, 1600000, 400000, 0, 3)] },
      // A V1 buy charged a fee in the received shares: the event doesn't settle it.
      [tx(2)]: { block: 91, logs: [v1(WALLET, 0, 101, 300000, 1000000, 1503, 1)] },
      // The chain shows less than the venue reports.
      [tx(3)]: { block: 92, logs: [v1(WALLET, 0, 101, 300000, 900000, 0, 1)] },
      // Not finalized yet.
      [tx(4)]: { block: 101, logs: [v2(WALLET, 0, 101, 300000, 1000000, 0, 1)] },
      // A fee-free V1 fill verifies.
      [tx(5)]: { block: 93, logs: [v1(WALLET, 102, 0, 2000000, 1400000, 0, 4)] },
    }
    let batches = 0
    const answer = (body: { id: number; method: string; params: unknown[] }) => {
      const result = body.method === 'eth_chainId' ? '0x89'
        : body.method === 'eth_getBlockByNumber' ? body.params[0] === 'finalized' ? { hash: '0x' + 'f'.repeat(64), number: '0x64', timestamp: '0x1' }
          : { hash: '0x' + word(Number(body.params[0])), number: body.params[0], timestamp: '0x1' }
        : body.method === 'eth_getTransactionReceipt' ? (() => {
          const hash = String(body.params[0]); const receipt = receipts[hash]!
          return { transactionHash: hash, blockNumber: '0x' + receipt.block.toString(16), blockHash: '0x' + word(receipt.block), status: '0x1', logs: receipt.logs }
        })() : null
      return { jsonrpc: '2.0', id: body.id, result }
    }
    // Endpoints that answer JSON-RPC batches get two requests per page; others are read one transaction at a time.
    const reader = (batching: boolean) => new PolymarketCollateralReader(new URL('https://polygon.invalid'), async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Parameters<typeof answer>[0] | Parameters<typeof answer>[0][]
      if (!Array.isArray(body)) return jsonResponse(answer(body))
      if (!batching) return new Response('batch unsupported', { status: 400 })
      batches += 1
      return jsonResponse(body.map(answer))
    })
    const fill = (hash: string, size: string, price: string, timestamp: number, side = 'BUY', token = '101') => ({ proxy_wallet: WALLET, transaction_hash: hash,
      condition_id: 'condition-a', token_id: token, side, size, price, timestamp })
    const tokens = [{ token_id: '101', opposite_token_id: '102', condition_id: 'condition-a', outcome: 'Yes', title: 'Will it happen?' },
      { token_id: '102', opposite_token_id: '101', condition_id: 'condition-a', outcome: 'No', title: 'Will it happen?' }]
    const calls: URL[] = []
    const client = new PolymarketHttpClient(async (input) => {
      const url = new URL(String(input))
      calls.push(url)
      if (url.pathname.endsWith('/v2/tokens')) return jsonResponse({ data: tokens })
      return jsonResponse({ data: [fill(tx(1), '2', '0.25', 1795564800), fill(tx(1), '2', '0.25', 1795564800), fill(tx(2), '1', '0.3', 1795564810),
        fill(tx(3), '1', '0.3', 1795564820), fill(tx(4), '1', '0.3', 1795564830), fill(tx(5), '2', '0.7', 1795564840, 'SELL', '102')], pagination: { next_cursor: null } })
    })
    for (const batching of [true, false]) {
    calls.length = 0
    batches = 0
    const adapter = new PolymarketAdapter(client, reader(batching))
    // A window saved before verification existed is read again from the start.
    const page = await adapter.fetchPage(request('trades', { checkpoint: JSON.stringify({ start: 1, end: 1795564000 }) }))
    expect(batches).toBe(batching ? 2 : 0)
    expect(calls.find((url) => url.pathname.endsWith('/v2/trades'))!.searchParams.get('start')).toBe('1')
    const fills = adapter.normalizePage(page, 'trades').flatMap((record) => record.kind === 'fill' ? [record] : [])
    const byTx = (n: number) => fills.find((record) => record.externalId.includes(tx(n)))!
    expect(byTx(1)).toMatchObject({ quantity: '4', finality: 'final', verifiedNotional: '1', feeAmount: '0.02', feeStatus: 'reported' })
    expect(byTx(5)).toMatchObject({ quantity: '2', direction: 'sell', finality: 'final', verifiedNotional: '1.4', feeAmount: '0', feeStatus: 'reported' })
    for (const [n, reason] of [[2, 'polygon_v1_fee_settlement_unverified'], [3, 'polygon_fill_quantity_mismatch'], [4, 'polygon_block_not_finalized']] as const) {
      expect(byTx(n)).toMatchObject({ finality: 'unknown', feeStatus: 'unavailable' })
      expect((byTx(n).rawPayload as { chain_verification: { reason: string } }).chain_verification.reason).toBe(reason)
    }
    // The unfinalized fill holds the next pass's start at or before it.
    const saved = JSON.parse(page.checkpoint!) as { verified: boolean; hold: number; end: number }
    expect(saved).toMatchObject({ verified: true, hold: 1795564830 })
    calls.length = 0
    await adapter.fetchPage(request('trades', { checkpoint: page.checkpoint }))
    expect(Number(calls.find((url) => url.pathname.endsWith('/v2/trades'))!.searchParams.get('start'))).toBe(1795564830 - 7 * 24 * 60 * 60)
    }
  })

  it('maps deposits and withdrawals as signed cash flows while keeping other account events unreconciled', async () => {
    const client = new PolymarketHttpClient(async () => jsonResponse({
      data: [
        { id: 'deposit-confirmed', type: 'DEPOSIT', transaction_hash: '0x01', proxy_wallet: WALLET, timestamp: 1795564800, usdc_size: '10.25' },
        { id: 'withdrawal-confirmed', type: 'WITHDRAWAL', transaction_hash: '0x02', proxy_wallet: WALLET, timestamp: 1795564801, usdc_size: '3' },
        { type: 'WITHDRAWAL', transaction_hash: '0x07', proxy_wallet: WALLET, timestamp: 1795564801, usdc_size: '5' },
        { type: 'WITHDRAWAL', transaction_hash: '0x07', proxy_wallet: WALLET, timestamp: 1795564801, usdc_size: '6' },
        { type: 'REDEEM', transaction_hash: '0x03', proxy_wallet: WALLET, timestamp: 1795564802, condition_id: 'condition-a', token_id: '101', size: '4', usdc_size: '4' },
        { type: 'MERGE', transaction_hash: '0x04', proxy_wallet: WALLET, timestamp: 1795564803, size: '2' },
        { type: 'TRADE', transaction_hash: '0x05', proxy_wallet: WALLET, timestamp: 1795564804, size: '1', is_combo: false },
        { type: 'TRADE', transaction_hash: '0x06', proxy_wallet: WALLET, timestamp: 1795564805, size: '1', is_combo: true },
      ],
      pagination: { next_cursor: null },
    }))
    const adapter = new PolymarketAdapter(client)
    const page = await adapter.fetchPage(request('activity'))
    const records = adapter.normalizePage(page, 'activity')
    const cash = records.filter((record) => record.kind === 'cash_movement')
    const facts = records.filter((record) => record.kind === 'activity_fact')

    expect(cash).toHaveLength(2)
    expect(cash.map((record) => record.kind === 'cash_movement' ? record.signedAmount : null)).toEqual(['10.25', '-3'])
    expect(facts.map((record) => record.kind === 'activity_fact' ? record.activityType : null)).toEqual(['WITHDRAWAL', 'WITHDRAWAL', 'REDEEM', 'MERGE', 'TRADE', 'TRADE'])
    expect(facts.slice(0, 2)).toMatchObject([
      { amount: '-5', resolutionReason: 'cash_movement_identity_ambiguous' },
      { amount: '-6', resolutionReason: 'cash_movement_identity_ambiguous' },
    ])
    expect(facts.filter((record) => record.kind === 'activity_fact' && record.classification === 'overlap_candidate')).toHaveLength(2)
    expect(page.coverage.activity?.status).toBe('partial')
    expect(page.coverage.cash_movements?.status).toBe('partial')
  })

  it('rejects invalid wallet identifiers and surfaces Retry-After without exposing response bodies', async () => {
    const adapter = new PolymarketAdapter(new PolymarketHttpClient(async () => new Response('provider internals', {
      status: 429,
      headers: { 'retry-after': '2' },
    })))
    await expect(adapter.fetchPage(request('positions', { externalAccountId: 'not-an-address' }))).rejects.toMatchObject({ code: 'invalid_polymarket_wallet_address' })
    await expect(adapter.fetchPage(request('positions'))).rejects.toMatchObject({ code: 'polymarket_rate_limited', retryAfterMs: 2_000 })
  })
})

describe('Polymarket public market data', () => {
  it('uses exact condition, exchange token and position identities for a tracked midpoint', async () => {
    const conditionId = '0x' + 'a'.repeat(64)
    const requests: URL[] = []
    let closed = false
    const source = new PolymarketMarketDataService(new PolymarketHttpClient(async (input, init) => {
      const url = new URL(String(input))
      requests.push(url)
      if (url.pathname === '/markets') {
        expect(url.searchParams.get('condition_ids')).toBe(conditionId)
        expect(url.searchParams.get('closed')).toBe('any')
        return Response.json([{ conditionId, active: !closed, closed, version: 'v2',
          acceptingOrdersTimestamp: '2025-01-01T00:00:00Z', closedTime: '2025-04-02T00:00:00Z',
          clobTokenIds: ['1234', '5678'], positionIds: ['9876', '5432'] }])
      }
      expect(JSON.parse(String(init?.body))).toEqual([{ token_id: '1234' }, { token_id: '5678' }])
      return Response.json({ 1234: '0.65', 5678: '0.35' })
    }))
    const signal = new AbortController().signal
    expect(await source.trackingSnapshot(conditionId, signal)).toMatchObject({ lifecycle: 'open',
      quotes: [{ id: '9876', asset: 'PUSD', price: '0.65' }, { id: '5432', asset: 'PUSD', price: '0.35' }] })
    closed = true
    expect(await source.trackingSnapshot(conditionId, signal)).toEqual({ lifecycle: 'closed', quotes: [],
      tradingOpensAt: '2025-01-01T00:00:00.000Z', tradingClosesAt: '2025-04-02T00:00:00.000Z',
    })
    expect(requests).toHaveLength(3)
  })

  it('searches events, preserves multi-outcome identities and distinguishes missing batch prices', async () => {
    const calls: Array<{ url: URL; init: RequestInit | undefined }> = []
    const marketRows = Array.from({ length: 50 }, (_, marketIndex) => ({
      id: `market-${marketIndex}`,
      version: 'v1',
      slug: `market-${marketIndex}`,
      conditionId: `condition-${marketIndex}`,
      question: `Question ${marketIndex}`,
      outcomes: JSON.stringify(Array.from({ length: 11 }, (_, i) => `Outcome ${i}`)),
      clobTokenIds: JSON.stringify(Array.from({ length: 11 }, (_, i) => `${marketIndex * 11 + i + 1}`)),
      closed: false,
      active: true,
      negRisk: marketIndex === 0,
      description: 'Provider market description',
      feesEnabled: marketIndex === 0 || marketIndex === 2,
      feeSchedule: marketIndex === 0
        ? { rate: 0.05, exponent: 1, takerOnly: true, rebateRate: 0.25 }
        : marketIndex === 2 ? { rate: -0.05, exponent: -1, takerOnly: true, rebateRate: 1.5 } : null,
    }))
    const client = new PolymarketHttpClient(async (input, init) => {
      const url = new URL(String(input))
      calls.push({ url, init })
      if (url.pathname.endsWith('/public-search')) {
        return jsonResponse({ events: [{ id: 'event-1', slug: 'event-one', title: 'Event One' }], profiles: [{ id: 'profile-1' }], pagination: { hasMore: false, totalResults: 1 } })
      }
      if (url.pathname.endsWith('/events/slug/event-one')) {
        return jsonResponse({ id: 'event-1', slug: 'event-one', title: 'Event One', active: true, markets: marketRows })
      }
      const body = JSON.parse(String(init?.body)) as Array<{ token_id: string }>
      expect(body).toHaveLength(500)
      return jsonResponse(Object.fromEntries(body.map(({ token_id }) => [token_id, '0.4200'])))
    })
    const service = new PolymarketMarketDataService(client)
    const result = await service.search('event one', 5, 2)
    const resultItems = result.items as Array<Record<string, unknown>>
    const firstEvent = resultItems[0]!
    const markets = firstEvent.markets as Array<Record<string, unknown>>
    const outcomes = markets[0]!.outcomes as Array<Record<string, unknown>>
    const lastOutcomes = markets[49]!.outcomes as Array<Record<string, unknown>>

    expect(calls.map(({ url }) => url.hostname)).toEqual(['gamma-api.polymarket.com', 'gamma-api.polymarket.com', 'clob.polymarket.com'])
    expect(markets).toHaveLength(50)
    expect(markets[0]?.negativeRisk).toBe(true)
    expect(markets[0]?.feeMetadata).toMatchObject({ status: 'known', rate: '0.05', exponent: 1, takerOnly: true, amountUnit: 'USDC' })
    expect(markets[1]?.feeMetadata).toMatchObject({ status: 'fee_free', enabled: false })
    expect(markets[2]?.feeMetadata).toMatchObject({ status: 'incomplete', rate: null, exponent: null, rebateRate: null })
    expect(outcomes).toHaveLength(11)
    expect(outcomes[0]?.assetId).toBe('1')
    expect(outcomes[0]?.assetIdType).toBe('clob_token_id')
    expect(outcomes[0]?.referencePrice).toMatchObject({ value: '0.42', sourceTimestamp: null })
    expect(lastOutcomes[10]?.referencePrice).toMatchObject({ value: null, freshness: 'not_requested_due_to_batch_limit' })
    expect(calls[0]?.url.searchParams.get('page')).toBe('2')
    expect(result.pagination).toMatchObject({ page: 2, pageSize: 5, hasMore: false, continuationAvailable: false })
  })

  it('resolves supported event links with all candidate markets and rejects SSRF-style inputs before fetching', async () => {
    let requestCount = 0
    const service = new PolymarketMarketDataService(new PolymarketHttpClient(async (input) => {
      requestCount += 1
      const url = new URL(String(input))
      if (url.pathname.endsWith('/events/slug/event-one')) {
        return jsonResponse({
          id: 'event-1', slug: 'event-one', title: 'Event One', active: true,
          markets: [
            { id: 'm1', slug: 'market-one', conditionId: 'c1', question: 'First?', outcomes: '["A","B"]', clobTokenIds: '["11","12"]', active: true },
            { id: 'm2', slug: 'market-two', conditionId: 'c2', question: 'Second?', outcomes: '["C","D"]', clobTokenIds: '["21","22"]', active: true },
          ],
        })
      }
      return jsonResponse({ '11': '0.5', '12': '0.5', '21': '0.3', '22': '0.7' })
    }))
    const resolved = await service.resolve('https://www.polymarket.com/event/event-one?utm_source=share&ref=invite')
    const item = resolved.item as Record<string, unknown>
    expect(resolved.resolvedAs).toBe('event')
    expect((item.markets as unknown[])).toHaveLength(2)
    expect(supportedPolymarketUrl('https://polymarket.com/market/market-one').kind).toBe('market')

    for (const unsafe of [
      'http://polymarket.com/event/event-one',
      'https://polymarket.com.evil.test/event/event-one',
      'https://user@polymarket.com/event/event-one',
      'https://polymarket.com:8443/event/event-one',
      'https://polymarket.com/event/event-one?redirect=http://127.0.0.1',
      'https://127.0.0.1/event/event-one',
    ]) {
      expect(() => supportedPolymarketUrl(unsafe)).toThrow()
    }
    await expect(service.resolve('https://polymarket.com@127.0.0.1/event/evil')).rejects.toMatchObject({ httpStatus: 400 })
    expect(resolved.sourceUrl).toBe('https://polymarket.com/event/event-one')
    expect(requestCount).toBe(1)
  })

  it('returns historical source timestamps and refuses automatic redirects', async () => {
    const urls: URL[] = []
    const service = new PolymarketMarketDataService(new PolymarketHttpClient(async (input) => {
      const url = new URL(String(input))
      urls.push(url)
      return textResponse('{"data":[{"timestamp":1795564800,"price":0.123456789012345678,"resolution_seconds":3600},{"timestamp":1795564801,"price":2,"resolution_seconds":3600}],"pagination":{"next_cursor":"next"}}')
    }))
    const result = await service.priceHistory({ tokenId: '123', interval: '1w', bucketSeconds: 3600 })
    const items = result.items as Array<Record<string, unknown>>
    expect(urls[0]?.pathname).toBe('/v2/prices-history')
    expect(urls[0]?.searchParams.get('bucket_seconds')).toBe('3600')
    expect(items[0]).toMatchObject({ price: '0.123456789012345678', timestampBasis: 'provider_observation', resolutionSeconds: 3600 })
    expect(result.nextCursor).toBe('next')
    expect(result).toMatchObject({ invalidPointCount: 1, complete: false })

    const redirectingClient = new PolymarketHttpClient(async (_input, init) => {
      expect(init?.redirect).toBe('error')
      throw new TypeError('redirect rejected')
    })
    await expect(redirectingClient.getData('positions', new URLSearchParams())).rejects.toMatchObject({ code: 'polymarket_upstream_unavailable' })
  })
})

describe('standard Polygon resolution and stream contracts', () => {
  it('requires exact standard CTF position identities and a finalized binary unit payout', async () => {
    const condition = '0x' + 'a'.repeat(64)
    const hash = '0x' + 'b'.repeat(64)
    const word = (value: number) => '0x' + value.toString(16).padStart(64, '0')
    let mode = 'binary'
    const reader = new PolymarketCollateralReader(new URL('https://fixture.invalid'), async (_url, init) => {
      const request = JSON.parse(String(init?.body))
      let result: unknown
      if (request.method === 'eth_chainId') result = '0x89'
      else if (request.method === 'eth_getBlockByNumber') result = { hash, number: '0x100', timestamp: '0x6955b900' }
      else {
        expect(request.params[1]).toEqual({ blockHash: hash, requireCanonical: true })
        const data = request.params[0].data as string
        const index = Number.parseInt(data.slice(-2), 16)
        switch (data.slice(2, 10)) {
          case 'd42dc0c2': result = word(2); break
          case 'dd34de67': result = word(2); break
          case '0504c814': result = word(mode === 'binary' ? index === 0 ? 0 : 2 : 1); break
          case '856296f7': result = word(index); break
          case '39dd7530': result = word(100 + index); break
          default: throw new Error('unexpected read')
        }
      }
      return jsonResponse({ jsonrpc: '2.0', id: 1, result })
    })
    expect(await reader.standardCtfResolution(condition, ['101', '102'], NO_ABORT)).toMatchObject({
      source: 'polygon_ctf', winningInstrument: '102', unitPayout: '1', finalizedBlockHash: hash, settlementTime: null,
    })
    expect(await reader.standardCtfResolution(condition, ['102', '101'], NO_ABORT)).toBeNull()
    mode = 'nonstandard'
    expect(await reader.standardCtfResolution(condition, ['101', '102'], NO_ABORT)).toBeNull()
  })

  it('accepts only scoped and timely two-sided stream frames', () => {
    const now = new Date('2026-01-02T00:00:00Z')
    const tokens = new Map([['123', { id: 'instrument', token: '123', market: 'condition' }]])
    const quote = { asset_id: '123', market: 'condition', timestamp: String(now.getTime()),
      event_type: 'book', bids: [{ price: '0.3' }, { price: '0.5' }], asks: [{ price: '0.7' }] }
    expect(streamBook(quote, tokens, now)).toMatchObject({ price: '0.6', instrumentId: 'instrument', observedAt: now })
    expect(streamBook({ ...quote, market: 'other' }, tokens, now)).toBeNull()
    expect(streamBook({ ...quote, timestamp: String(now.getTime() - 121_000) }, tokens, now)).toBeNull()
  })

  it('deduplicates indexed evidence without conflating fills in the same transaction', () => {
    const start = new Date('2026-01-01T00:00:00Z')
    const end = new Date('2026-01-02T00:00:00Z')
    const row = { chainId: 137, exchange: '0xe111180000d2663c0091e4f400237545b87b996b', wallet: '0x' + '3'.repeat(40),
      transactionHash: '0x' + '4'.repeat(64), logIndex: 2, occurredAt: start.toISOString(), provider: 'fixture' }
    expect(indexedCandidates([row, row, { ...row, logIndex: 3 }], row.wallet, start, end).map((entry) => entry.logIndex)).toEqual([2, 3])
    expect(() => indexedCandidates([row], '0x' + '9'.repeat(40), start, end)).toThrow('indexed_candidate_outside_approved_account_window')
    expect(() => indexedCandidates([row, { ...row, occurredAt: end.toISOString() }], row.wallet, start, end))
      .toThrow('indexed_candidate_timestamp_conflict')
  })

  it('leaves identical multiple executions unresolved during native receipt review', () => {
    const result = { fills: [{ id: '137:exchange:tx:1', exchange: 'exchange', logIndex: '1', instrument: '123',
      side: 'buy', grossCollateral: '2', quantity: '5', asset: 'PUSD' }] } as unknown as
      Awaited<ReturnType<PolymarketCollateralReader['transferEvidence']>>
    const row = { id: 'source', instrument: '123', side: 'BUY', quantity: '5', price: '0.4', asset: 'PUSD' }
    expect(proposeReceiptLinks(result, [row])).toMatchObject([{ sourceRecordId: 'source', status: 'exact_review_candidate' }])
    expect(proposeReceiptLinks(result, [{ ...row, asset: 'USDC' }])).toMatchObject([{ status: 'unresolved' }])
    expect(proposeReceiptLinks({ ...result, fills: [...result.fills, { ...result.fills[0]!, id: '137:exchange:tx:2', logIndex: '2' }] }, [row]))
      .toMatchObject([{ status: 'unresolved' }, { status: 'unresolved' }])
  })
})
