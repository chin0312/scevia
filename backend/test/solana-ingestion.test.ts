import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { decodeJupiterPredictionTransaction } from '../src/providers/solana/jupiter-program.js'
import { verifyJupiterHistoryRow, type ChainVerification } from '../src/providers/solana/evidence.js'
import { HeliusError, HeliusTransactions } from '../src/providers/solana/helius.js'
import { JupiterAccountAdapter, normalizeJupiterHistory } from '../src/providers/jupiter/account.js'
import type { JupiterHistoryEvent } from '../src/providers/jupiter/prediction.js'
import { defaultProviderLimits } from '../src/providers/budget.js'

/*
 * Fixtures are finalized mainnet transactions of the Jupiter Prediction program, trimmed to the fields the decoder
 * reads. The v1 fixtures (`FillBuyOrder`, `FillSellOrder`, `ClaimPayout`, `CloseLostPosition`) are pseudonymized:
 * the wallet, its accounts, order ids, signature and slot are synthetic, and amounts and program logs are real.
 * `forecast-issuer` is the native Forecast issuer transaction from Phase 9A, a negative case.
 */
const fixture = (name: string) => JSON.parse(readFileSync(new URL('./fixtures/solana/' + name + '.json', import.meta.url), 'utf8'))
const signal = new AbortController().signal
const jupusd = 'JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD'

function historyRow(overrides: Partial<JupiterHistoryEvent>): JupiterHistoryEvent {
  return { id: 1, eventType: 'order_filled', signature: '1'.repeat(64), slot: '1', timestamp: 1_760_000_000,
    ownerPubkey: '11111111111111111111111111111111', marketId: 'POLY-1', eventId: 'POLY-E1', isYes: true, isBuy: true,
    marketMetadata: { status: 'open', title: 'Market' }, eventMetadata: { title: 'Event' }, ...overrides } as JupiterHistoryEvent
}

describe('Jupiter Prediction program decoder', () => {
  it('decodes v1 and v2 fills with exact notional, full on-chain friction and a verified JUPUSD transfer', () => {
    const [buy2] = decodeJupiterPredictionTransaction(fixture('FillBuyOrder2'))
    expect(buy2).toMatchObject({ kind: 'buy_fill', instruction: 'FillBuyOrder2', contracts: '625.76', price: '0.58', notional: '362.9408',
      fee: '7.258808', settlementAmount: '370.199608', settlementMint: jupusd, transferVerified: true })
    const [sell2] = decodeJupiterPredictionTransaction(fixture('FillSellOrder2'))
    expect(sell2).toMatchObject({ kind: 'sell_fill', contracts: '5.8', notional: '2.262', settlementAmount: '2.14777', transferVerified: true })
    // v1 fills have an extra leading account; owner and position anchor on the vault authority.
    const [buy1] = decodeJupiterPredictionTransaction(fixture('FillBuyOrder'))
    expect(buy1).toMatchObject({ kind: 'buy_fill', instruction: 'FillBuyOrder', owner: expect.stringMatching(/^Synthetic/),
      positionAccount: expect.stringMatching(/^Pseudo/), contracts: '7.57', notional: '4.6177', settlementAmount: '4.74383', transferVerified: true })
    const [sell1] = decodeJupiterPredictionTransaction(fixture('FillSellOrder'))
    expect(sell1).toMatchObject({ kind: 'sell_fill', contracts: '10.06', notional: '4.587', settlementAmount: '4.23766', transferVerified: true })
  })

  it('decodes payouts and lost-position closures, one per program invocation', () => {
    expect(decodeJupiterPredictionTransaction(fixture('ClaimPayout2'))).toMatchObject([{ kind: 'payout_claimed', side: 'yes',
      contracts: '6.61', settlementAmount: '6.61', settlementMint: jupusd, transferVerified: true }])
    expect(decodeJupiterPredictionTransaction(fixture('ClaimPayout'))).toMatchObject([{ kind: 'payout_claimed', contracts: '7.23', transferVerified: true }])
    const lost = decodeJupiterPredictionTransaction(fixture('CloseLostPosition'))
    expect(lost).toHaveLength(3)
    expect(new Set(lost.map((row) => row.positionAccount)).size).toBe(3)
    expect(lost.every((row) => row.kind === 'lost_position_closed' && row.settlementAmount === '0' && row.transferVerified)).toBe(true)
  })

  it('never treats the native Forecast issuer transaction as a Jupiter Prediction trade', () => {
    expect(decodeJupiterPredictionTransaction(fixture('forecast-issuer'))).toEqual([])
  })

  it('rejects malformed transactions and unverifies a tampered settlement transfer', () => {
    expect(() => decodeJupiterPredictionTransaction({ slot: 1 })).toThrow()
    const tampered = fixture('FillBuyOrder2')
    for (const group of tampered.meta.innerInstructions) for (const ix of group.instructions) {
      if (ix.parsed?.info?.tokenAmount) ix.parsed.info.tokenAmount.amount = '1'
      if (ix.parsed?.info?.amount) ix.parsed.info.amount = '1'
    }
    const [row] = decodeJupiterPredictionTransaction(tampered)
    expect(row!.transferVerified).toBe(false)
  })
})

describe('history verification against the finalized transaction', () => {
  const [buy] = decodeJupiterPredictionTransaction(fixture('FillBuyOrder2'))
  const buyRow = historyRow({ orderId: buy!.orderId!, ownerPubkey: buy!.owner!, positionPubkey: buy!.positionAccount!,
    filledContractsMicro: '625760000', avgFillPriceUsd: '580000', feeUsd: '7258808' })

  it('verifies a fill only when order, owner, position, contracts, notional and full fee match', () => {
    expect(verifyJupiterHistoryRow(buyRow, [buy!])).toMatchObject({ status: 'verified', instructionIndex: buy!.instructionIndex })
    expect(verifyJupiterHistoryRow({ ...buyRow, feeUsd: '7000000' }, [buy!])).toEqual({ status: 'mismatch', reason: 'fee_mismatch' })
    expect(verifyJupiterHistoryRow({ ...buyRow, filledContractsMicro: '625750000' }, [buy!])).toEqual({ status: 'mismatch', reason: 'contracts_mismatch' })
    expect(verifyJupiterHistoryRow({ ...buyRow, positionPubkey: '11111111111111111111111111111112' }, [buy!]))
      .toEqual({ status: 'mismatch', reason: 'owner_or_position_mismatch' })
    expect(verifyJupiterHistoryRow({ ...buyRow, orderId: '0xdead' }, [buy!])).toEqual({ status: 'not_found', reason: 'settlement_log_not_found' })
    expect(verifyJupiterHistoryRow(buyRow, [{ ...buy!, transferVerified: false }])).toEqual({ status: 'mismatch', reason: 'settlement_transfer_unverified' })
  })

  it('keeps an exact notional when the derived average price does not terminate', () => {
    const [sell] = decodeJupiterPredictionTransaction(fixture('FillSellOrder'))
    // 4.587 / 10.06 does not terminate; Jupiter reports it rounded to micro-dollars.
    const row = historyRow({ isBuy: false, orderId: sell!.orderId!, ownerPubkey: sell!.owner!, positionPubkey: sell!.positionAccount!,
      filledContractsMicro: '10060000', avgFillPriceUsd: '455964', feeUsd: '349340' })
    expect(verifyJupiterHistoryRow(row, [sell!])).toMatchObject({ status: 'verified', executionNotional: '4.587', executionPrice: '0.455964214711729622' })
    // A rounded reported price whose chain notional does terminate is replaced by the exact chain price.
    const exact = { ...buy!, contracts: '8', notional: '4.5', settlementAmount: '4.6', fee: '0.1' }
    const rounded = { ...buyRow, filledContractsMicro: '8000000', avgFillPriceUsd: '562000', feeUsd: '100000' }
    expect(verifyJupiterHistoryRow(rounded, [exact])).toMatchObject({ status: 'verified', executionPrice: '0.5625', priceSource: 'chain_notional' })
  })

  it('rejects ambiguous fills and matching-amount transfers from a different authority', () => {
    expect(verifyJupiterHistoryRow(buyRow, [buy!, { ...buy!, instructionIndex: buy!.instructionIndex + 1 }]))
      .toEqual({ status: 'mismatch', reason: 'ambiguous_instruction' })
    const wrongAuthority = fixture('FillBuyOrder2')
    for (const group of wrongAuthority.meta.innerInstructions) for (const ix of group.instructions) {
      if (['transfer', 'transferChecked'].includes(ix.parsed?.type)) {
        ix.parsed.info.authority = '11111111111111111111111111111111'
      }
    }
    const [changed] = decodeJupiterPredictionTransaction(wrongAuthority)
    expect(changed).toMatchObject({ transferVerified: false })
    expect(verifyJupiterHistoryRow(buyRow, [changed!])).toEqual({ status: 'mismatch', reason: 'settlement_transfer_unverified' })
  })

  it('verifies payouts and lost positions against their program logs', () => {
    const [payout] = decodeJupiterPredictionTransaction(fixture('ClaimPayout2'))
    const row = historyRow({ eventType: 'payout_claimed', ownerPubkey: payout!.owner!, positionPubkey: payout!.positionAccount!,
      contractsSettledMicro: '6610000', payoutAmountUsd: '6610000' })
    expect(verifyJupiterHistoryRow(row, [payout!])).toMatchObject({ status: 'verified' })
    expect(verifyJupiterHistoryRow({ ...row, payoutAmountUsd: '6600000' }, [payout!])).toEqual({ status: 'mismatch', reason: 'payout_mismatch' })
    const lost = decodeJupiterPredictionTransaction(fixture('CloseLostPosition'))
    const target = lost[1]!
    expect(verifyJupiterHistoryRow(historyRow({ eventType: 'position_lost', ownerPubkey: target.owner!, positionPubkey: target.positionAccount! }), lost))
      .toMatchObject({ status: 'verified', instructionIndex: target.instructionIndex })
  })

  it('normalizes verified fills as final and every other fill as provider-reported', () => {
    const verified: ChainVerification = { status: 'verified', slot: 9, instructionIndex: 2, blockTime: null }
    const rows = [buyRow, { ...buyRow, id: 2 }, historyRow({ id: 3, eventType: 'payout_claimed', contractsSettledMicro: '1000000', payoutAmountUsd: '1000000' }),
      historyRow({ id: 4, eventType: 'position_lost', isYes: false, contractsSettledMicro: '2000000' }), historyRow({ id: 5, eventType: 'order_created' })]
    const { records, excluded } = normalizeJupiterHistory(rows, new Map([[1, verified], [3, verified]]))
    expect(excluded).toBe(0)
    const fills = records.filter((record) => record.kind === 'fill')
    expect(fills.map((fill) => fill.kind === 'fill' && fill.finality)).toEqual(['final', 'provider_reported'])
    expect(fills[0]).toMatchObject({ quantity: '625.76', price: '0.58', feeAmount: '7.258808', settlementAssetCode: 'JUPUSD' })
    const settlements = records.filter((record) => record.kind === 'settlement')
    expect(settlements).toMatchObject([{ payoutAmount: '1', externalInstrumentId: 'POLY-1:yes' }, { payoutAmount: '0', externalInstrumentId: 'POLY-1:no' }])
    expect(records.filter((record) => record.kind === 'market')).toHaveLength(1)
  })

  it('excludes rows without a valid Jupiter market identity or side', () => {
    const { records, excluded } = normalizeJupiterHistory([historyRow({ isYes: null }), historyRow({ id: 2, eventId: null })])
    expect(records).toEqual([])
    expect(excluded).toBe(2)
  })
})

describe('Helius finalized reads', () => {
  it('charges the budget before each request, retries rate limits boundedly, and never leaks the key', async () => {
    const reserve = vi.fn().mockResolvedValue(undefined)
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 429 }))
      .mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 1, result: { slot: 5 } }))
    const helius = new HeliusTransactions('secret-key', { reserve }, transport)
    expect(await helius.transaction('1'.repeat(64), signal)).toEqual({ slot: 5 })
    expect(reserve).toHaveBeenCalledTimes(2)
    const body = JSON.parse(String(transport.mock.calls[0]![1]!.body))
    expect(body.params[1]).toMatchObject({ commitment: 'finalized', encoding: 'jsonParsed' })

    const failing = new HeliusTransactions('secret-key', { reserve }, async () => { throw new Error('secret-key unreachable') })
    await expect(failing.transaction('1'.repeat(64), signal)).rejects.toThrow(/^helius_unavailable$/)
    await expect(helius.transaction('not a signature', signal)).rejects.toThrow()
  })

  it('pages finalized signatures strictly after a slot at the archival cost', async () => {
    const reserve = vi.fn().mockResolvedValue(undefined)
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ result: { data: [{ signature: '2'.repeat(64), slot: 11, err: null }], paginationToken: null } }))
    const page = await new HeliusTransactions('k', { reserve }, transport).signaturesForAddress('11111111111111111111111111111111', { afterSlot: 10 }, signal)
    expect(page.rows).toHaveLength(1)
    expect(reserve).toHaveBeenCalledWith('helius', 10)
    expect(JSON.parse(String(transport.mock.calls[0]![1]!.body)).params[1]).toMatchObject({ commitment: 'finalized', sortOrder: 'asc', filters: { slot: { gt: 10 } } })
    const limited = new HeliusTransactions('k', undefined, async () => Response.json({ error: { code: -32429 } }))
    await expect(limited.finalizedSlot(signal)).rejects.toBeInstanceOf(HeliusError)
  })

  it('keeps durable budgets for every paid or rate-limited provider', () => {
    expect(defaultProviderLimits).toMatchObject({ jupiter: { minute: 57 }, helius: { minute: 600, day: 60_000 },
      coingecko: { month: 300_000 }, predexon: { day: 2000 }, prediction: { month: 900 } })
  })
})

describe('Jupiter account history stream', () => {
  const fill = (id: number) => historyRow({ id, signature: String(id % 9 + 1).repeat(64), filledContractsMicro: '1000000', avgFillPriceUsd: '500000', feeUsd: '10000' })
  const service = (pages: Record<number, { ids: number[]; nextStart: number | null }>) => ({
    positions: vi.fn(),
    history: vi.fn(async (_owner: string, start: number) => {
      const page = pages[start]!
      return { events: page.ids.map(fill), nextStart: page.nextStart, received: page.ids.length, retrievedAt: new Date('2026-12-06T00:00:00Z') }
    }),
  })
  const request = (cursor: string | null, checkpoint: string | null) => ({ streamName: 'history', providerAccountId: 'account',
    externalAccountId: '11111111111111111111111111111111', cursor, checkpoint, signal })

  it('reads one page per call, resumes by cursor, and checkpoints the newest id only after a complete pass', async () => {
    const source = service({ 0: { ids: [10, 9], nextStart: 2 }, 2: { ids: [8, 7], nextStart: null } })
    const adapter = new JupiterAccountAdapter({} as never, undefined, source as never)
    const first = await adapter.fetchPage(request(null, null))
    expect(first).toMatchObject({ nextCursor: 's2:t10:c-', checkpoint: null, coverage: { fills: { status: 'partial' } } })
    const second = await adapter.fetchPage(request(first.nextCursor, null))
    expect(second).toMatchObject({ nextCursor: null, checkpoint: 'v3:10', coverage: { fills: { status: 'complete' } } })
    // The incremental pass stops at the checkpoint and reads one page.
    const incremental = service({ 0: { ids: [11, 10, 9], nextStart: 3 } })
    const next = await new JupiterAccountAdapter({} as never, undefined, incremental as never).fetchPage(request(null, 'v3:10'))
    expect(next).toMatchObject({ nextCursor: null, checkpoint: 'v3:11' })
    expect((next.payload as Array<{ kind: string; externalId?: string }>).filter((row) => row.kind === 'fill').map((row) => row.externalId)).toEqual(['fill:11'])
    expect(incremental.history).toHaveBeenCalledTimes(1)
    await expect(adapter.fetchPage(request('s1:x', null))).rejects.toThrow('jupiter_account_cursor_invalid')
    await expect(adapter.fetchPage(request(null, 'abc'))).rejects.toThrow('jupiter_account_checkpoint_invalid')
  })

  it('re-verifies the whole history once when the checkpoint comes from the earlier verification generation', async () => {
    const legacy = service({ 0: { ids: [11, 10, 9], nextStart: null } })
    const page = await new JupiterAccountAdapter({} as never, undefined, legacy as never).fetchPage(request(null, '10'))
    expect(page.checkpoint).toBe('v3:11')
    expect((page.payload as Array<{ kind: string; externalId?: string }>).filter((row) => row.kind === 'fill').map((row) => row.externalId))
      .toEqual(['fill:11', 'fill:10', 'fill:9'])
    // A v2 checkpoint predates lost-position attribution by position identity and is re-verified the same way.
    const v2 = await new JupiterAccountAdapter({} as never, undefined, service({ 0: { ids: [11, 10, 9], nextStart: null } }) as never)
      .fetchPage(request(null, 'v2:10'))
    expect(v2.checkpoint).toBe('v3:11')
    expect((v2.payload as Array<{ kind: string }>).filter((row) => row.kind === 'fill')).toHaveLength(3)
  })

  it('holds the checkpoint below a fill whose transaction is not finalized yet', async () => {
    const source = service({ 0: { ids: [10, 9, 8], nextStart: null } })
    const chain = { transaction: vi.fn(async (sig: string) => { if (sig === fill(9).signature) return null; throw new Error('helius_unavailable') }) }
    const page = await new JupiterAccountAdapter({} as never, undefined, source as never, chain).fetchPage(request(null, null))
    expect(page.checkpoint).toBe('v3:7')
    const fills = (page.payload as Array<{ kind: string; finality?: string; rawPayload?: { chainVerification: { status: string; reason: string } } }>)
      .filter((row) => row.kind === 'fill')
    expect(fills.every((row) => row.finality === 'provider_reported')).toBe(true)
    expect(fills.map((row) => row.rawPayload!.chainVerification.reason)).toEqual(['helius_unavailable', 'transaction_not_finalized', 'helius_unavailable'])
  })
})
