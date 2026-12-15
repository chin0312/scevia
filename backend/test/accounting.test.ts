import { describe, expect, it } from 'vitest'
import { normalizeManualEvent, parseFinancialCsv } from '../src/accounting/csv.js'
import { replayAccounting } from '../src/accounting/ledger.js'
import { analyzePerformance } from '../src/analytics/performance.js'

const header = 'venue,account,id,timestamp,sequence,type,instrument,asset,quantity,price,amount,fee,fee_asset'
const time = (hour: number) => `2026-11-25T${String(hour).padStart(2, '0')}:00:00.000Z`
const row = (id: string, hour: number, type: string, options: {
  instrument?: string; quantity?: string; price?: string; amount?: string; fee?: string; asset?: string
} = {}) => [
  'fixture', 'wallet', id, time(hour), '', type, options.instrument ?? '', options.asset ?? 'USDC',
  options.quantity ?? '', options.price ?? '', options.amount ?? '', options.fee ?? '', '',
].join(',')
const evidence = (rows: string[], batchId = 'batch') => {
  const parsed = parseFinancialCsv([header, ...rows].join('\n'))
  expect(parsed.issues).toEqual([])
  return parsed.rows.map((observation, index) => ({ batchId, row: index + 2, observation }))
}

describe('weighted-average replay', () => {
  it('values selected purchases independently of incomplete cash and opening inventory', () => {
    const rows = evidence([
      row('buy', 1, 'buy', { instrument: 'A', quantity: '200', price: '0.40' }),
      row('mark', 2, 'mark', { instrument: 'A', price: '0.55' }),
    ])
    const result = replayAccounting(rows, time(2))
    expect(result.holdings).toMatchObject([{
      quantity: '200', marketValue: '110', unrealized: null,
      trackedPerformance: {
        acquisitionNotional: '80', averageExecutionPrice: '0.4', acquisitionFees: null,
        grossUnrealized: '30', grossReturn: '0.375', netUnrealized: null, netReturn: null,
      },
    }])
    expect(result.cash).toMatchObject([{ balance: null, portfolioValue: null }])
  })

  it('keeps tracked weighted-average exit gains separate from account-wide P&L', () => {
    const rows = evidence([
      row('buy-a', 1, 'buy', { instrument: 'A', quantity: '100', price: '0.4', fee: '1' }),
      row('buy-b', 2, 'buy', { instrument: 'A', quantity: '100', price: '0.6', fee: '1' }),
      row('sale', 3, 'sell', { instrument: 'A', quantity: '80', price: '0.75', fee: '0.2' }),
      row('mark', 4, 'mark', { instrument: 'A', price: '0.55' }),
      row('close', 5, 'sell', { instrument: 'A', quantity: '120', price: '0.55' }),
    ])
    const open = replayAccounting(rows, time(4))
    expect(open.cash).toMatchObject([{ balance: null, portfolioValue: null, realized: null }])
    expect(open.holdings).toMatchObject([{ quantity: '120', trackedPerformance: {
      acquisitionNotional: '60', acquisitionFees: '1.2', feeInclusiveBasis: '61.2',
      averageExecutionPrice: '0.5', averageFeeInclusiveBasis: '0.51',
      grossRealized: '20', netRealized: '19', grossUnrealized: '6', netUnrealized: '4.8',
    } }])
    expect(replayAccounting(rows, time(5)).holdings).toMatchObject([{ quantity: '0', trackedPerformance: {
      grossRealized: '26', netRealized: null, grossReturn: null, netReturn: null,
    } }])
  })

  it('preserves independently declared gross cost and fees for opening holdings', () => {
    const base = { venue: 'fixture', account: 'wallet', id: 'opening', timestamp: time(1),
      type: 'opening_position', instrument: 'A', asset: 'USDC', quantity: '200' }
    const mark = evidence([row('mark', 2, 'mark', { instrument: 'A', price: '0.55' })])
    const tracked = (input: Record<string, string>) => replayAccounting([
      { batchId: 'opening', row: 1, observation: normalizeManualEvent({ ...base, ...input }) }, ...mark,
    ], time(2)).holdings[0]?.trackedPerformance
    expect(tracked({ openingAcquisitionNotional: '80', openingAcquisitionFees: '2' })).toMatchObject({
      acquisitionNotional: '80', acquisitionFees: '2', feeInclusiveBasis: '82', grossUnrealized: '30', netUnrealized: '28',
    })
    expect(tracked({ amount: '82' })).toMatchObject({
      acquisitionNotional: null, acquisitionFees: null, feeInclusiveBasis: '82', grossUnrealized: null, netUnrealized: '28',
    })
    expect(tracked({ openingAcquisitionFees: '2' })).toMatchObject({
      acquisitionNotional: null, acquisitionFees: '2', feeInclusiveBasis: null,
    })
    expect(() => normalizeManualEvent({ ...base, openingAcquisitionNotional: '80', openingAcquisitionFees: '2', amount: '83' }))
      .toThrow('inconsistent_opening_basis')
  })

  it('posts exact verified buy and sell notionals despite rounded execution prices', () => {
    const rows = evidence([
      row('opening', 0, 'opening_cash', { amount: '100' }),
      row('inventory', 0, 'opening_inventory'),
      row('buy', 1, 'buy', { instrument: 'A', quantity: '6.86', price: '0.68', fee: '0.1' }),
      row('sell', 2, 'sell', { instrument: 'A', quantity: '6.86', price: '0.71', fee: '0.2' }),
    ])
    rows[2]!.observation.verifiedNotional = '4.664798'
    rows[3]!.observation.verifiedNotional = '4.870123'
    const afterBuy = replayAccounting(rows, time(1))
    expect(afterBuy.cash).toMatchObject([{ balance: '95.235202' }])
    expect(afterBuy.holdings).toMatchObject([{ quantity: '6.86', basis: '4.764798' }])
    const afterSell = replayAccounting(rows, time(2))
    expect(afterSell.cash).toMatchObject([{ balance: '99.905325' }])
    expect(afterSell.ledger.at(-1)).toMatchObject({ realized: '-0.094675' })
  })

  it('matches the independent example and excludes future marks', () => {
    const rows = evidence([
      row('opening', 0, 'opening_cash', { amount: '0' }),
      row('inventory', 0, 'opening_inventory'),
      row('funding', 1, 'deposit', { amount: '1000' }),
      row('buy-1', 2, 'buy', { instrument: 'A', quantity: '100', price: '0.40', fee: '0' }),
      row('buy-2', 3, 'buy', { instrument: 'A', quantity: '100', price: '0.60', fee: '0' }),
      row('sale', 4, 'sell', { instrument: 'A', quantity: '80', price: '0.75', fee: '0' }),
      row('mark', 5, 'mark', { instrument: 'A', price: '0.55' }),
    ])
    const result = replayAccounting(rows, time(5))
    expect(result.holdings).toMatchObject([{ quantity: '120', basis: '60', averageCost: '0.5', marketValue: '66', unrealized: '6' }])
    expect(result.cash).toMatchObject([{ balance: '960', realized: '20', portfolioValue: '1026', netContributions: '1000' }])
    expect(replayAccounting(rows, time(4)).holdings).toMatchObject([{ mark: null, unrealized: null }])
    expect(replayAccounting(rows, '2026-11-27T00:00:00Z').holdings).toMatchObject([{ markStatus: 'stale', marketValue: null }])
  })

  it('falls back from an expired live quote to the latest archival mark within its own window', () => {
    const rows = evidence([
      row('opening', 0, 'opening_cash', { amount: '0' }),
      row('inventory', 0, 'opening_inventory'),
      row('funding', 1, 'deposit', { amount: '100' }),
      row('buy', 2, 'buy', { instrument: 'A', quantity: '10', price: '0.40', fee: '0' }),
      row('close', 3, 'mark', { instrument: 'A', price: '0.50' }),
      row('book', 4, 'mark', { instrument: 'A', price: '0.60' }),
    ])
    const ref = (source: string, method: string, hour: number) => ({ source, method, revision: 'r', retrievedAt: time(hour), observedAt: time(hour) })
    Object.assign(rows[4]!, { marketReference: ref('hyperliquid_historical_candles', 'historical_close', 3) })
    Object.assign(rows[5]!, { marketReference: ref('hyperliquid_outcome_book', 'book_midpoint', 4) })
    // Within the live window the book quote stands.
    expect(replayAccounting(rows, '2026-11-25T04:01:00.000Z').holdings).toMatchObject([{ mark: '0.6', markStatus: 'estimated' }])
    // After it expires, the archival close (still within 24 hours) values the position, never zero.
    expect(replayAccounting(rows, time(6)).holdings).toMatchObject([{ mark: '0.5', markStatus: 'estimated', marketValue: '5' }])
    const historical = (cutoff: string) => replayAccounting(rows, cutoff, false, { carryForward: true }).holdings
    expect(historical('2026-11-25T02:30:00.000Z')).toMatchObject([{ mark: null, marketValue: null }])
    expect(historical('2026-11-25T03:30:00.000Z')).toMatchObject([{ mark: '0.5', marketValue: '5' }])
    // Past its window and not yet checked against the provider's archive: a provisional value.
    expect(historical(time(6))).toMatchObject([{ mark: '0.6', marketValue: '6', valuationQualification: 'provisional_reference' }])
    // More than 7 days unchecked: no defensible value, never a flat carried line.
    expect(historical('2026-12-03T00:00:00.000Z')).toMatchObject([{ mark: '0.6', marketValue: null, valuationQualification: 'last_known_reference' }])
    const anchors = analyzePerformance(rows, ['wallet'], 'USDC', time(0), '2026-12-05T00:00:00.000Z',
      undefined, [time(6), '2026-12-03T00:00:00.000Z'], undefined, { carryForward: true }).anchors
    expect(anchors).toMatchObject([{ carriedReferenceCount: 1, lastObservationCount: 0, value: '102' }, { value: null }])
    // Once the archive was checked over the interval and published no newer close, the last observation is the value.
    const checked = { batchId: 'archive', row: 0, observation: { ...rows[5]!.observation, id: 'archive-checked:job', price: null,
      coveredThrough: '2026-12-04T00:00:00.000Z' },
    marketReference: { source: 'hyperliquid_archive', method: 'archive_checked', revision: 'job', retrievedAt: time(6), observedAt: null } }
    const withCheck = [...rows, checked]
    expect(replayAccounting(withCheck, '2026-12-03T00:00:00.000Z', false, { carryForward: true }).holdings)
      .toMatchObject([{ mark: '0.6', marketValue: '6', valuationQualification: 'last_observation' }])
    expect(analyzePerformance(withCheck, ['wallet'], 'USDC', time(0), '2026-12-05T00:00:00.000Z', undefined, ['2026-12-03T00:00:00.000Z'],
      undefined, { carryForward: true }).anchors).toMatchObject([{ carriedReferenceCount: 0, lastObservationCount: 1, value: '102' }])
    // A check never values a holding outside the checked range.
    expect(replayAccounting(withCheck, '2026-12-05T00:00:00.000Z', false, { carryForward: true }).holdings).toMatchObject([{ marketValue: null }])
    // With no archival mark left in its window, the value is unavailable.
    expect(replayAccounting(rows, '2026-11-26T03:30:00.000Z').holdings).toMatchObject([{ markStatus: 'stale', marketValue: null }])
  })

  it('reconciles a period from a same-day archival close, not an older carried mark (3M Sample baseline)', () => {
    // The Sample's KXFEDDECISION NO leg: 5 at 0.53 and 5 at 0.58, last marked 0.58 more than 7 days before the
    // period opening, with the provider's daily close of 0.53 on the opening day. Net = realized + ending unrealized
    // − opening unrealized must use the archival close (−0.25 opening), not the older mark (+0.25).
    const day = (d: number, hour = 4) => `2026-09-${String(d).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`
    const line = (id: string, at: string, type: string, o: { instrument?: string; quantity?: string; price?: string; amount?: string; fee?: string } = {}) =>
      ['fixture', 'wallet', id, at, '', type, o.instrument ?? '', 'USD', o.quantity ?? '', o.price ?? '', o.amount ?? '', o.fee ?? '', ''].join(',')
    const parsed = parseFinancialCsv([header,
      line('opening', day(1, 0), 'opening_cash', { amount: '100' }), line('inventory', day(1, 0), 'opening_inventory'),
      line('buy-1', day(1, 1), 'buy', { instrument: 'NO', quantity: '5', price: '0.53', fee: '0' }),
      line('buy-2', day(1, 2), 'buy', { instrument: 'NO', quantity: '5', price: '0.58', fee: '0' }),
      line('sample-mark', day(1), 'mark', { instrument: 'NO', price: '0.58' }),
      line('close', day(9), 'mark', { instrument: 'NO', price: '0.53' }),
      line('end-mark', day(20), 'mark', { instrument: 'NO', price: '0.58' })].join('\n'))
    expect(parsed.issues).toEqual([])
    const rows = parsed.rows.map((observation, index) => ({ batchId: 'b', row: index + 2, observation }))
    const ref = (method: string, at: string) => ({ source: 'kalshi', method, revision: 'r', retrievedAt: at, observedAt: at })
    Object.assign(rows[4]!, { marketReference: ref('book_midpoint', day(1)) })
    Object.assign(rows[5]!, { marketReference: ref('historical_close', day(9)) })
    Object.assign(rows[6]!, { marketReference: ref('book_midpoint', day(20)) })
    const at = (cutoff: string, evidence = rows) => replayAccounting(evidence, cutoff, false, { carryForward: true }).holdings[0]!
    const opening = '2026-09-09T18:52:12.112Z', ending = '2026-09-20T05:00:00.000Z'
    expect(at(opening)).toMatchObject({ mark: '0.53', basis: '5.55', unrealized: '-0.25' })
    expect(at(ending)).toMatchObject({ mark: '0.58', unrealized: '0.25' })
    // Net = 0 realized + 0.25 − (−0.25) = +0.50. Without the archival close, the opening mark is more than 7 days
    // unchecked, so the opening value is unavailable (never the older 0.58, which would give 0.00).
    const withoutClose = rows.filter((_, index) => index !== 5)
    expect(at(opening, withoutClose)).toMatchObject({ mark: '0.58', marketValue: null, valuationQualification: 'last_known_reference' })
  })

  it('releases weighted basis at settlement and realizes no second gain at redemption', () => {
    const rows = evidence([
      row('cash', 0, 'opening_cash', { amount: '100' }),
      row('inventory', 0, 'opening_inventory'),
      row('buy', 1, 'buy', { instrument: 'A', quantity: '10', price: '0.4', fee: '0.10' }),
      row('resolve', 2, 'settlement', { instrument: 'A', quantity: '10', price: '0.8' }),
      row('redeem-1', 3, 'redemption', { instrument: 'A', quantity: '4', amount: '3.2' }),
      row('redeem-2', 4, 'redemption', { instrument: 'A', quantity: '6', amount: '4.8' }),
      row('reopen', 5, 'buy', { instrument: 'A', quantity: '5', price: '0.1', fee: '0' }),
    ])
    const pending = replayAccounting(rows, time(2))
    expect(pending.holdings).toMatchObject([{ quantity: '0', pending: '8' }])
    expect(pending.cash).toMatchObject([{ balance: '95.9', realized: '3.9', portfolioValue: '103.9' }])
    expect(replayAccounting(rows, time(3)).holdings).toMatchObject([{ pending: '4.8', pendingQuantity: '6' }])
    const after = replayAccounting(rows, time(5))
    expect(after.holdings).toMatchObject([{ quantity: '5', basis: '0.5', pending: '0' }])
    expect(after.cash).toMatchObject([{ balance: '103.4', realized: '3.9', knownFees: '0.1' }])
  })

  it('groups overlaps, excludes conflicting revisions, and preserves unresolved observations', () => {
    const a = row('same', 1, 'deposit', { amount: '12' })
    const conflict = row('same', 1, 'deposit', { amount: '13' })
    const ambiguous = row('', 2, 'withdrawal', { amount: '2' })
    expect(replayAccounting([...evidence([a]), ...evidence([a], 'overlap')], time(3)).events[0]?.sources).toHaveLength(2)
    const result = replayAccounting([...evidence([a, ambiguous]), ...evidence([conflict], 'correction')], time(3))
    expect(result.events).toEqual([])
    expect(result.discrepancies.map((issue) => issue.reason)).toEqual(['economic_id_missing', 'conflicting_observations'])
  })

  it('reports unknown fees and opening cost without inventing balances', () => {
    const rows = evidence([
      row('cash', 0, 'opening_cash', { amount: '100' }),
      row('open', 1, 'opening_position', { instrument: 'A', quantity: '10' }),
      row('buy', 2, 'buy', { instrument: 'A', quantity: '1', price: '0.4' }),
      row('sale', 3, 'sell', { instrument: 'A', quantity: '5', price: '0.8', fee: '0.1' }),
      row('deposit', 4, 'deposit', { amount: '2', asset: 'USDT' }),
    ])
    const result = replayAccounting(rows, time(5))
    expect(result.holdings).toMatchObject([{ quantity: '6', basis: null }])
    expect(result.cash).toMatchObject([{ asset: 'USDC', balance: null, realized: null }, { asset: 'USDT', opening: null, balance: null }])
  })

  it('keeps oversells and conversions unresolved while retaining fees and contributions', () => {
    const rows = evidence([
      row('cash', 0, 'opening_cash', { amount: '100' }),
      row('withdrawal', 1, 'withdrawal', { amount: '3' }),
      row('buy', 2, 'buy', { instrument: 'A', quantity: '2', price: '0.5', fee: '0.1' }),
      row('oversell', 3, 'sell', { instrument: 'A', quantity: '3', price: '0.75', fee: '0' }),
      row('rebate', 4, 'rebate', { amount: '0.05' }),
      row('reward', 5, 'reward', { amount: '1' }),
      row('split', 6, 'split'),
    ])
    const result = replayAccounting(rows, time(7), true)
    expect(result.status).toBe('partial')
    expect(result.holdings).toMatchObject([{ quantity: '2', basis: '1.1' }])
    expect(result.cash).toMatchObject([{ balance: null, knownDelta: '-3.05', knownDeclaredContributions: '-3', knownFees: '0.05' }])
    expect(result.discrepancies.map((issue) => issue.reason)).toEqual(['insufficient_inventory', 'complete_conversion_legs_required'])
  })

  it('allocates a declared binary conversion without creating split profit', () => {
    const rows = evidence([
      row('cash', 0, 'opening_cash', { amount: '100' }),
      row('inventory', 0, 'opening_inventory'),
      row('split', 1, 'split', { instrument: 'A', quantity: '100', amount: '100' }),
      row('merge', 2, 'merge', { instrument: 'A', quantity: '25', amount: '25' }),
    ])
    for (const item of rows.slice(2)) item.observation.completeSet = { counterInstrument: 'B', primaryBasisFraction: '0.4' }
    const split = replayAccounting(rows, time(1))
    expect(split.cash).toMatchObject([{ balance: '0', realized: '0' }])
    expect(split.holdings).toMatchObject([{ quantity: '100', basis: '40' }, { quantity: '100', basis: '60' }])
    const merge = replayAccounting(rows, time(2))
    expect(merge.cash).toMatchObject([{ balance: '25', realized: '0' }])
    expect(merge.holdings).toMatchObject([{ quantity: '75', basis: '30' }, { quantity: '75', basis: '45' }])
  })

  it('does not repost an explicitly linked fee already attached to a fill', () => {
    const rows = evidence([
      row('cash', 0, 'opening_cash', { amount: '100' }),
      row('inventory', 0, 'opening_inventory'),
      row('buy', 1, 'buy', { instrument: 'A', quantity: '10', price: '0.4', fee: '0.2' }),
      row('charge', 2, 'fee', { amount: '0.2' }),
    ])
    rows[3]!.observation.relatedEventId = 'buy'
    rows[3]!.observation.feeTiming = 'execution_evidence'
    const result = replayAccounting(rows, time(3))
    expect(result.cash).toMatchObject([{ balance: '95.8', knownFees: '0.2' }])
    expect(result.holdings).toMatchObject([{ basis: '4.2' }])
  })

  it('preserves an independently usable account when another has unresolved activity', () => {
    const rows = evidence([
      row('cash', 0, 'opening_cash', { amount: '100' }),
      row('inventory', 0, 'opening_inventory'),
      row('buy', 1, 'buy', { instrument: 'A', quantity: '10', price: '0.4', fee: '0.2' }),
      row('sale', 2, 'sell', { instrument: 'A', quantity: '5', price: '0.7', fee: '0.1' }),
      row('mark', 3, 'mark', { instrument: 'A', price: '0.5' }),
      row('', 2, 'withdrawal', { amount: '3' }).replace(',wallet,', ',separate,'),
    ])
    const result = replayAccounting(rows, time(4))
    expect(result.status).toBe('partial')
    expect(result.cash).toContainEqual(expect.objectContaining({ account: 'wallet', balance: '99.2', realized: '1.3', knownFees: '0.3' }))
    expect(result.holdings).toMatchObject([{ quantity: '5', basis: '2.1', unrealized: '0.4' }])
  })

  it('posts separately paid fees at their economic time and reports unposted execution evidence', () => {
    const rows = evidence([
      row('cash', 0, 'opening_cash', { amount: '100' }),
      row('inventory', 0, 'opening_inventory'),
      row('buy', 1, 'buy', { instrument: 'A', quantity: '10', price: '0.4', fee: '0.2' }),
      row('later', 3, 'fee', { amount: '0.2' }),
      row('missing-inventory', 4, 'sell', { instrument: 'B', quantity: '10', price: '0.5' }),
      row('unsupported-charge', 5, 'fee', { amount: '0.1' }),
    ])
    rows[3]!.observation.relatedEventId = 'buy'
    rows[5]!.observation.relatedEventId = 'missing-inventory'
    rows[5]!.observation.feeTiming = 'execution_evidence'
    expect(replayAccounting(rows, time(2)).cash).toMatchObject([{ balance: '95.8', knownFees: '0.2' }])
    expect(replayAccounting(rows, time(3)).cash).toMatchObject([{ balance: '95.6', knownFees: '0.4' }])
    expect(replayAccounting(rows, time(5)).discrepancies.map(({ reason }) => reason))
      .toEqual(['insufficient_inventory', 'execution_fee_parent_not_posted'])
  })

  it('rejects malformed and out-of-bounds CSV', () => {
    expect(() => parseFinancialCsv(header + '\n"unterminated')).toThrow('invalid_csv_quote')
    expect(() => parseFinancialCsv(header + '\n' + 'x'.repeat(201))).toThrow('csv_limit_exceeded')
    expect(parseFinancialCsv(header + '\n' + row('x', 1, 'deposit', { amount: '1e100' })).issues).toEqual([{ row: 2, code: 'invalid_decimal' }])
  })
})
