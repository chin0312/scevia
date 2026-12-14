import { describe, expect, it } from 'vitest'
import { HyperliquidAccountAdapter } from '../src/providers/hyperliquid/account.js'
import type { FetchPageRequest } from '../src/providers/adapter.js'

// The reviewed-instrument lookup: `#11` and `#10` are the YES and NO legs of registered market 1.
const rows = [{ instrument: '#10', side: 'yes', market: '1' }, { instrument: '#11', side: 'no', market: '1' }]
const chain = { from: () => chain, innerJoin: () => chain, where: () => chain, limit: async () => rows }
const db = { select: () => chain } as never

const fill = (time: number, tid: number) => ({ coin: '#10', px: '0.5', sz: '1', side: 'B', tid, hash: '0x' + '1'.repeat(64), time })
const request = (extra: Partial<FetchPageRequest>): FetchPageRequest => ({ externalAccountId: '0x' + '2'.repeat(40), providerAccountId: '00000000-0000-4000-8000-000000000001',
  streamName: 'fills', cursor: null, checkpoint: null, signal: new AbortController().signal, ...extra })

async function pass(history: ReturnType<typeof fill>[], checkpoint: string | null = null) {
  const starts: number[] = []
  const adapter = new HyperliquidAccountAdapter(db, { accountBalances: async () => [],
    accountFillsByTime: async (_user, start) => { starts.push(start); return history.filter((row) => row.time >= start).slice(0, 2000) } })
  const ids = new Set<string>()
  let cursor: string | null = null
  let page
  do {
    page = await adapter.fetchPage(request({ cursor, checkpoint }))
    // Every page stays within the ingestion record limit.
    expect((page.payload as unknown[]).length).toBeLessThanOrEqual(500)
    for (const record of adapter.normalizePage(page)) if (record.kind === 'fill') ids.add(record.externalId)
    cursor = page.nextCursor
  } while (cursor)
  return { starts, ids, checkpoint: page.checkpoint, coverage: page.coverage!.fills }
}

describe('Hyperliquid fill history', () => {
  it('pages the whole retained history by time and reports it complete', async () => {
    const base = 1_790_000_000_000
    const history = Array.from({ length: 4500 }, (_, index) => fill(base + Math.floor(index / 3) * 600_000, index))
    const newest = base + 1499 * 600_000
    const result = await pass(history)
    expect(result.ids.size).toBe(4500)
    expect(result.starts[0]).toBe(0)
    // Pages are cut from each full reply, so the venue is read about once per reply, not once per page.
    expect(result.starts.length).toBeLessThanOrEqual(Math.ceil(4500 / 2000) * 2)
    expect(result.coverage).toMatchObject({ status: 'complete', reasonCode: null })
    expect(result.checkpoint).toBe(`v3:${newest}:c`)
    // The next pass starts a day before the newest fill and keeps the complete history flag.
    const next = await pass(history, result.checkpoint)
    expect(next.starts[0]).toBe(newest - 24 * 3_600_000)
    expect(next.coverage).toMatchObject({ status: 'complete' })
  })

  it('reports a history at the venue’s retention as a window, and a millisecond it can’t page as incomplete', async () => {
    const retained = await pass(Array.from({ length: 10_000 }, (_, index) => fill(5_000 + index, index)))
    expect(retained.coverage).toMatchObject({ status: 'partial', reasonCode: 'hyperliquid_fill_history_window' })
    expect(retained.checkpoint).toMatch(/:w$/)
    const crowded = await pass([...Array.from({ length: 2000 }, (_, index) => fill(7_000, index)), fill(7_001, 9_999)])
    expect(crowded.ids.has('#10:9999')).toBe(true)
    expect(crowded.coverage).toMatchObject({ status: 'partial', reasonCode: 'hyperliquid_fill_history_window' })
  })

  it('registers held outcome markets the catalog supports and reports only unsupported outcome tokens as excluded', async () => {
    const supported = [{ id: '7', family: 'tournament_winner', deadline: new Date(Date.now() + 86_400_000), resolvesAt: new Date(Date.now() + 86_400_000),
      eventId: 'q1', eventName: '2027 Cup winner', title: 'Team A', rules: 'template:sportsTournamentWinner', link: 'https://app.hyperliquid.xyz/outcome/a',
      eventLink: 'https://app.hyperliquid.xyz/outcome/a', outcomes: [{ id: '#70', side: 'yes' }, { id: '#71', side: 'no' }] }] as never
    const balances = [{ coin: 'USDC', total: '100' }, { coin: 'HYPE', total: '3' }, { coin: '+10', total: '2' }, { coin: '+70', total: '5' }]
    const adapter = (held: unknown[]) => new HyperliquidAccountAdapter(db, { accountBalances: async () => held,
      accountFillsByTime: async () => [], supportedOutcomes: async () => supported })
    const read = async (held: unknown[]) => {
      const page = await adapter(held).fetchPage(request({ streamName: 'positions' }))
      return { page, records: adapter(held).normalizePage(page) }
    }
    const { page, records } = await read(balances)
    expect(records.filter((record) => record.kind === 'market').map((record) => record.kind === 'market' ? record.externalMarketId : null)).toEqual(['7'])
    expect(records.filter((record) => record.kind === 'position').map((record) => record.kind === 'position' ? [record.externalId, record.quantity] : null))
      .toEqual(expect.arrayContaining([['#10', '2'], ['#70', '5']]))
    // USDC and ordinary spot balances are outside the stream, not excluded rows.
    expect(page.diagnostics?.excludedRecords).toBe(0)
    expect(page.coverage!.positions).toMatchObject({ status: 'complete', reasonCode: null })
    const unsupported = await read([...balances, { coin: '+990', total: '4' }])
    expect(unsupported.page.diagnostics?.excludedRecords).toBe(1)
    expect(unsupported.page.coverage!.positions).toMatchObject({ status: 'partial', reasonCode: 'hyperliquid_outcome_market_unsupported' })
  })

  it('records the venue’s settlement fill as the account’s settlement at its rate, and committed fills as confirmed', async () => {
    const base = 1_790_000_000_000
    const settled = { ...fill(base + 2_000, 7), dir: 'Settlement', side: 'A', px: '1', sz: '3' }
    const losing = { ...fill(base + 2_000, 8), coin: '#11', dir: 'Settlement', side: 'A', px: '0', sz: '2' }
    const adapter = new HyperliquidAccountAdapter(db, { accountBalances: async () => [], accountFillsByTime: async () => [fill(base, 1), settled, losing] })
    const records = adapter.normalizePage(await adapter.fetchPage(request({})))
    expect(records.find((record) => record.kind === 'fill')).toMatchObject({ externalId: '#10:1', finality: 'confirmed' })
    const settlements = records.filter((record) => record.kind === 'settlement')
    expect(settlements).toEqual([
      expect.objectContaining({ externalId: '#10:7', quantity: '3', payoutAmount: '3', assetCode: 'USDC',
        rawPayload: expect.objectContaining({ settlementEvidence: { status: 'verified', kind: 'hyperliquid_settlement_fill', rate: '1' } }) }),
      expect.objectContaining({ externalId: '#11:8', quantity: '2', payoutAmount: '0' }),
    ])
  })

  it('reports outcome fills of unsupported markets and starts a full pass from an earlier checkpoint generation', async () => {
    const base = 1_790_000_000_000
    const history = [fill(base, 1), { ...fill(base + 1_000, 2), coin: '#990' }, fill(base + 5 * 86_400_000, 3)]
    const first = await pass(history)
    expect(first.ids).toEqual(new Set(['#10:1', '#10:3']))
    expect(first.coverage).toMatchObject({ status: 'partial', reasonCode: 'hyperliquid_outcome_market_unsupported' })
    expect(first.checkpoint).toBe(`v3:${base + 5 * 86_400_000}:c`)
    expect((await pass(history, first.checkpoint)).starts).toEqual([base + 5 * 86_400_000 - 24 * 3_600_000])
    for (const earlier of ["v1", "v2"]) expect((await pass(history, `${earlier}:${base + 5 * 86_400_000}:c`)).starts).toEqual([0])
  })
})

describe('Same-millisecond Hyperliquid fills', () => {
  it('take their execution order from the positions they start at, and stay ambiguous otherwise', async () => {
    const { executionOrder } = await import('../src/accounting/provider-evidence.js')
    const sell = { id: 'sell', buy: false, size: '30', start: '100' }
    const buy = { id: 'buy', buy: true, size: '50', start: '70' }
    const first = { id: 'first', buy: true, size: '100', start: '0' }
    expect(executionOrder([sell, buy, first])?.map((item) => item.id)).toEqual(['first', 'sell', 'buy'])
    // A missing start, or two fills that could each come next, leave the order unknown.
    expect(executionOrder([sell, { ...buy, start: null }])).toBeNull()
    expect(executionOrder([first, { id: 'a', buy: false, size: '10', start: '100' }, { id: 'b', buy: true, size: '10', start: '100' }])).toBeNull()
  })
})
