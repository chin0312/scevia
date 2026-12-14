import { describe, expect, it } from 'vitest'
import { PolymarketCollateralReader } from '../src/providers/polymarket/collateral.js'
import { PolygonPositionLedger, polygonConditionalTokens, polygonPositionManager } from '../src/providers/polymarket/position-ledger.js'
import { verifyPositionTransaction } from '../src/providers/polymarket/position-evidence.js'
import { PolymarketAdapter } from '../src/providers/polymarket/adapter.js'
import { PolymarketHttpClient } from '../src/providers/polymarket/http.js'

/* An in-memory Polygon: a finalized head, one legacy CTF condition resolved at block 700 (YES pays 1), one V2 binary
   condition, a redemption and a split by the wallet. Calls are answered by selector and block, as the node would. */

const wallet = '0x' + '1'.repeat(40)
const usdce = '0x2791bca1f2de4661ed88a30c99a7a9449aa84174'
const pusd = '0xc011a7e12a19f7b1f670d46f03b03f3342e82dfb'
const binaryModule = '0x1000008dd9001b968442c1000017eae6e0da00ba'
const condition = '0x' + 'c0'.repeat(32)
const yes = 111n, no = 222n
const v2Condition = (1n << 248n) | (0xabcdefn << 8n)
const v2Yes = v2Condition | 0n, v2No = v2Condition | 1n
const redeemTx = '0x' + 'a1'.repeat(32), splitTx = '0x' + 'b2'.repeat(32), shortTx = '0x' + 'd4'.repeat(32)
const FINALIZED = 1000n, RESOLVED = 700n
const hash = (n: bigint) => '0x' + n.toString(16).padStart(64, '0')
const word = (n: bigint) => n.toString(16).padStart(64, '0')
const topicAddress = (a: string) => '0x' + a.slice(2).padStart(64, '0')
const transferSingle = '0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62'
const transferBatch = '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb'
const erc20Transfer = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const zero = '0x' + '0'.repeat(40)

function receipt(tx: string, block: bigint, logs: unknown[]) {
  return { transactionHash: tx, blockNumber: '0x' + block.toString(16), blockHash: hash(block), status: '0x1', logs }
}
const receipts: Record<string, unknown> = {
  // Burns 10 YES shares on the CTF and receives exactly 10 USDC.e.
  [redeemTx]: receipt(redeemTx, 800n, [
    { address: polygonConditionalTokens, topics: [transferSingle, topicAddress(wallet), topicAddress(wallet), topicAddress(zero)], data: '0x' + word(yes) + word(10_000_000n) },
    { address: usdce, topics: [erc20Transfer, topicAddress(polygonConditionalTokens), topicAddress(wallet)], data: '0x' + word(10_000_000n) },
  ]),
  // Same burn, but only 9 USDC.e arrives: not an exact payout.
  [shortTx]: receipt(shortTx, 810n, [
    { address: polygonConditionalTokens, topics: [transferSingle, topicAddress(wallet), topicAddress(wallet), topicAddress(zero)], data: '0x' + word(yes) + word(10_000_000n) },
    { address: usdce, topics: [erc20Transfer, topicAddress(polygonConditionalTokens), topicAddress(wallet)], data: '0x' + word(9_000_000n) },
  ]),
  // Splits 5 pUSD into 5 YES and 5 NO of a V2 condition.
  [splitTx]: receipt(splitTx, 900n, [
    { address: pusd, topics: [erc20Transfer, topicAddress(wallet), topicAddress(polygonPositionManager)], data: '0x' + word(5_000_000n) },
    { address: polygonPositionManager, topics: [transferBatch, topicAddress(wallet), topicAddress(zero), topicAddress(wallet)],
      data: '0x' + word(64n) + word(160n) + word(2n) + word(v2Yes) + word(v2No) + word(2n) + word(5_000_000n) + word(5_000_000n) },
  ]),
}

function chain(options: { logs?: boolean; throttleFirst?: number; balances?: Record<string, bigint> } = {}) {
  const calls: string[] = []
  let throttled = 0
  const at = (block: unknown) => typeof block === 'string' ? BigInt(block) : FINALIZED
  const answer = (method: string, params: unknown[]): unknown => {
    if (method === 'eth_chainId') return '0x89'
    if (method === 'eth_getBlockByNumber') {
      const number = params[0] === 'finalized' ? FINALIZED : BigInt(params[0] as string)
      return { hash: hash(number), number: '0x' + number.toString(16), timestamp: '0x' + (1_700_000_000n + number).toString(16) }
    }
    if (method === 'eth_getTransactionReceipt') return receipts[params[0] as string] ?? null
    if (method === 'eth_getLogs') {
      if (options.logs === false) throw new Error('range')
      const filter = params[0] as { address: string; topics: string[] }
      return filter.address === polygonConditionalTokens && filter.topics[1] === condition ? [{ blockNumber: '0x' + RESOLVED.toString(16) }] : []
    }
    const { to, data } = params[0] as { to: string; data: string }
    const selector = data.slice(2, 10), args = data.slice(10)
    const block = at(params[1])
    calls.push(selector)
    if (to === polygonConditionalTokens) {
      if (selector === '00fdd58e') return '0x' + word(options.balances?.[BigInt('0x' + args.slice(64)).toString()] ?? 0n)
      if (selector === 'd42dc0c2') return '0x' + word(2n)
      if (selector === 'dd34de67') return '0x' + word(block >= RESOLVED && args === condition.slice(2) ? 1n : 0n)
      if (selector === '0504c814') return '0x' + word(args.endsWith(word(0n)) ? 1n : 0n)
      if (selector === '856296f7') return '0x' + word(BigInt('0x' + args.slice(64 + 64 + 56)) + 0xc011n)
      if (selector === '39dd7530') {
        const [collateral, collection] = [args.slice(24, 64), BigInt('0x' + args.slice(64))]
        const index = collection - 0xc011n
        return '0x' + word('0x' + collateral === usdce ? index === 1n ? yes : no : 9n)
      }
    }
    if (to === polygonPositionManager && selector === '00fdd58e') return '0x' + word(0n)
    if (to === binaryModule) {
      if (selector === '8b005065') return '0x' + word(0n)
    }
    return '0x'
  }
  const transport: typeof fetch = async (_url, init) => {
    if (options.throttleFirst && throttled < options.throttleFirst) { throttled += 1; return new Response('', { status: 429, headers: { 'retry-after': '0' } }) }
    const body = JSON.parse(String(init?.body)) as { method: string; params: unknown[]; id: number }
    try { return Response.json({ jsonrpc: '2.0', id: body.id, result: answer(body.method, body.params) }) }
    catch { return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32602, message: 'range too large' } }) }
  }
  return { reader: new PolymarketCollateralReader(new URL('https://polygon-' + Math.random().toString(36).slice(2) + '.invalid'), transport), calls }
}

const signal = () => AbortSignal.timeout(20_000)

describe('Polymarket position ledger', () => {
  it('verifies a redemption exactly against the CTF result, locating the result block from its event', async () => {
    const { reader } = chain()
    const ledger = new PolygonPositionLedger(reader)
    const finalized = await ledger.finalized(signal())
    const evidence = await verifyPositionTransaction(ledger, wallet, redeemTx, 'REDEEM', [condition], finalized, signal())
    expect(evidence).toMatchObject({ status: 'verified', kind: 'redeem', collateral: 'USDC.e', received: '10.000000',
      legs: [{ quantity: '10.000000', payout: '10.000000', resolution: { ledger: 'ctf', token: '111', condition, outcomeIndex: 0, numerator: '1', denominator: '1', rate: '1', resolvedBlock: '700' } }] })
  })

  it('finds the result block by searching when the endpoint refuses whole-history log queries', async () => {
    const { reader } = chain({ logs: false })
    const ledger = new PolygonPositionLedger(reader)
    const finalized = await ledger.finalized(signal())
    const resolution = await ledger.resolution('ctf', '111', [condition], finalized, signal())
    expect(resolution).toMatchObject({ status: 'resolved', resolvedBlock: '700', resolvedBlockHash: hash(700n) })
  })

  it('refuses a redemption whose collateral doesn’t equal the ledger payout', async () => {
    const { reader } = chain()
    const ledger = new PolygonPositionLedger(reader)
    const finalized = await ledger.finalized(signal())
    expect(await verifyPositionTransaction(ledger, wallet, shortTx, 'REDEEM', [condition], finalized, signal()))
      .toEqual({ status: 'failed', reason: 'polygon_redemption_payout_mismatch' })
  })

  it('verifies a split as equal outcome quantities for exactly that much collateral', async () => {
    const { reader } = chain()
    const ledger = new PolygonPositionLedger(reader)
    const finalized = await ledger.finalized(signal())
    expect(await verifyPositionTransaction(ledger, wallet, splitTx, 'SPLIT', [], finalized, signal())).toMatchObject({
      status: 'verified', kind: 'split', collateral: 'PUSD', ledger: 'pm', primary: v2Yes.toString(), counter: v2No.toString(), quantity: '5.000000' })
    // The same transaction isn't a merge.
    expect(await verifyPositionTransaction(ledger, wallet, splitTx, 'MERGE', [], finalized, signal()))
      .toEqual({ status: 'failed', reason: 'polygon_complete_set_movement_unexpected' })
  })

  it('leaves an unresolved V2 position unresolved and an unknown transaction not finalized', async () => {
    const { reader } = chain()
    const ledger = new PolygonPositionLedger(reader)
    const finalized = await ledger.finalized(signal())
    expect(await ledger.resolution('pm', v2Yes.toString(), [], finalized, signal())).toEqual({ status: 'unresolved' })
    expect(await verifyPositionTransaction(ledger, wallet, '0x' + 'ee'.repeat(32), 'REDEEM', [], finalized, signal()))
      .toEqual({ status: 'not_finalized', reason: 'polygon_receipt_not_found' })
  })

  it('waits out a throttled endpoint instead of failing the read', async () => {
    const { reader } = chain({ throttleFirst: 2 })
    expect((await reader.finalizedBlock(signal())).number).toBe(FINALIZED)
  })

  it('settles a resolved position the wallet still holds from its finalized balance, then checks closed positions’ residual shares', async () => {
    const { reader } = chain({ balances: { [yes.toString()]: 2_500_000n } })
    const position = (extra: object) => ({ proxy_wallet: wallet, token_id: yes.toString(), opposite_token_id: no.toString(), condition_id: condition,
      title: 'Will it happen?', outcome: 'Yes', outcome_index: 0, event_id: 'e1', event_slug: 'e1', slug: 'm1', ...extra })
    const statuses: string[] = []
    const fetcher: typeof fetch = async (input) => {
      const url = new URL(String(input))
      statuses.push(url.searchParams.get('status') ?? '')
      const closed = url.searchParams.get('status') === 'CLOSED'
      // The residual share is listed as closed; a fully closed position (no current size) isn't checked.
      const data = closed ? [position({ current_size: '0.000454', size: '0' }), position({ token_id: '333', current_size: '0' })] : [position({ size: '2.5' })]
      return Response.json({ data, pagination: { next_cursor: null } })
    }
    const adapter = new PolymarketAdapter(new PolymarketHttpClient(fetcher), reader)
    expect(adapter.capabilities.streams.find((stream) => stream.name === 'polygon_resolutions')).toMatchObject({ current: true })
    const request = (cursor: string | null) => ({ externalAccountId: wallet, streamName: 'polygon_resolutions', cursor, checkpoint: null, signal: signal(), deadline: Date.now() + 20_000 })
    const first = await adapter.fetchPage(request(null))
    expect(first.nextCursor).toBe('closed:')
    expect(first.coverage?.settlements).toMatchObject({ status: 'complete', reasonCode: 'polygon_finalized_ledger_results' })
    const settlement = adapter.normalizePage(first, 'polygon_resolutions').find((record) => record.kind === 'settlement')
    expect(settlement).toMatchObject({ externalId: 'polymarket-v2:resolution:ctf:111', quantity: '2.500000', payoutAmount: '2.5', assetCode: 'USDC',
      rawPayload: { chainVerification: { status: 'verified', kind: 'polygon_ledger_resolution', resolvedBlock: '700', quantitySource: 'finalized_balance' } } })
    const second = await adapter.fetchPage(request(first.nextCursor))
    expect(statuses).toEqual(['REDEEMABLE', 'CLOSED'])
    expect(second.nextCursor).toBeNull()
    expect((second.payload as { rows: unknown[] }).rows).toHaveLength(1)
  })

  it('reads a page again when the run has no time left to check its rows', async () => {
    const { reader } = chain()
    const adapter = new PolymarketAdapter(new PolymarketHttpClient(async () => Response.json({ data: [], pagination: { next_cursor: null } })), reader)
    const page = await adapter.fetchPage({ externalAccountId: wallet, streamName: 'polygon_resolutions', cursor: 'closed:abc', checkpoint: null, signal: signal(), deadline: Date.now() + 1_200 })
    expect(page.nextCursor).toMatch(/^again:\d+:closed:abc$/)
    expect(page.coverage?.settlements).toMatchObject({ status: 'partial', reasonCode: 'polygon_resolution_pending' })
  })
  it('reads activity saved before cash verification again from the start once, then resumes', async () => {
    const { reader } = chain()
    const starts: string[] = []
    const adapter = new PolymarketAdapter(new PolymarketHttpClient(async (input) => {
      starts.push(new URL(String(input)).searchParams.get('start') ?? '')
      return Response.json({ data: [], pagination: { next_cursor: null } })
    }), reader)
    const request = (checkpoint: string) => ({ externalAccountId: wallet, streamName: 'activity', cursor: null, checkpoint, signal: signal(), deadline: Date.now() + 20_000 })
    const old = await adapter.fetchPage(request(JSON.stringify({ start: 1, end: 1_800_000_000, verified: true })))
    expect(starts[0]).toBe('1')
    expect(JSON.parse(old.checkpoint!)).toMatchObject({ verified: 2 })
    await adapter.fetchPage(request(old.checkpoint!))
    expect(Number(starts[1])).toBeGreaterThan(1_000_000_000)
  })
})
