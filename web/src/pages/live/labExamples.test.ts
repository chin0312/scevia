import { expect, it } from 'vitest'
import type { InstrumentRow } from '../../data/live/contracts'
import type { Baseline } from '../../data/live/scenarios'
import { applyExample, liveExamples } from './labExamples'

const row = (account: string, instrument: string, knownMarketValue: string) => ({
  account, instrument, knownMarketValue, lifecycle: 'open', mark: '0.5', quantity: '10',
}) as InstrumentRow

it('ranks across venues using comparable reporting values and omits unknown FX', () => {
  const examples = liveExamples([
    { asset: 'USD', rows: [row('kalshi', 'usd', '80')] },
    { asset: 'USDC', rows: [row('hyperliquid', 'usdc', '50')] },
    { asset: 'PUSD', rows: [row('polymarket', 'pusd', '999')] },
  ], new Map([['USD', '1'], ['USDC', '2'], ['PUSD', null]]))
  expect(examples).toEqual([expect.objectContaining({
    id: 'reduce-largest', steps: [{ account: 'hyperliquid', instrument: 'usdc', factor: 0.5 }],
  })])
})

it('binds the exact account, makes fee exclusion explicit and rejects incomplete examples', () => {
  const baseline = {
    buckets: [{ id: 'one', account: 'selected' }, { id: 'two', account: 'other' }],
    holdings: [
      { bucket: 'one', instrument: 'market', mark: '0.5', quantity: '10', quantityKnown: true },
      { bucket: 'two', instrument: 'market', mark: '0.5', quantity: '30', quantityKnown: true },
    ],
    instruments: [{ id: 'market', feeSchedule: false }],
  } as Baseline
  const step = { account: 'selected', instrument: 'market', factor: 0.5 }
  const example = { id: 'halve', name: 'Halve', steps: [step] }
  expect(applyExample(example, baseline)).toEqual({
    changes: [{ key: 'one|market', bucket: 'one', instrument: 'market', target: '5', price: '0.5' }],
    fee: 'excluded',
  })
  expect(applyExample({ ...example, steps: [step, { ...step, account: 'missing' }] }, baseline)).toBeNull()
})

it('keeps live position examples available when a reporting FX reference is missing', () => {
  const sport = { ...row('jupiter', 'nba', '3'), category: 'Sports', mark: '0.2' }
  const stale = { ...sport, instrument: 'stale', knownMarketValue: null }
  const examples = liveExamples([{ asset: 'JUPUSD', rows: [sport, stale] }], new Map())
  expect(examples).toEqual([
    expect.objectContaining({ id: 'exit-longshots', steps: [{ account: 'jupiter', instrument: 'nba', factor: 0 }] }),
    expect.objectContaining({ name: 'Halve an eligible position', steps: [{ account: 'jupiter', instrument: 'nba', factor: 0.5 }] }),
  ])
  expect(liveExamples([{ asset: 'JUPUSD', rows: [stale] }], new Map())).toEqual([])
})
