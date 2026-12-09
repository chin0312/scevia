import { expect, it } from 'vitest'
import { emptyInput, type Baseline, type DenominationResult } from '../../data/live/scenarios'
import { mergeBaselines, mergeEvaluation, splitInput } from './labMulti'

const baseline = (asset: string): Baseline => {
  const asOf = '2026-12-01T00:00:00Z'
  return {
    asset, asOf, token: asset,
    source: { mode: 'scratch', asset, asOf, buckets: [], catalog: [] },
    buckets: [{ id: 'same', venue: 'polymarket', account: 'same', cash: '10', pending: null, inventoryComplete: true }],
    holdings: [], instruments: [], rules: [],
  }
}

it('routes identically named venue accounts by native settlement asset', () => {
  const baselines = [baseline('USDC'), baseline('PUSD')]
  expect(mergeBaselines(baselines, 'USD').buckets.map((b) => b.id)).toEqual(['USDC~same', 'PUSD~same'])
  const parts = splitInput({
    ...emptyInput(),
    funding: [{ bucket: 'PUSD~same', added: '20' }, { bucket: 'USDC~same', added: '7' }],
  }, baselines)
  expect(parts.map((p) => p.input.funding)).toEqual([
    [{ bucket: 'same', added: '7' }], [{ bucket: 'same', added: '20' }],
  ])
})

it('preserves authoritative totals and keeps missing FX and conditional payouts distinct', () => {
  const payout = { status: 'exact', reason: null, worst: '31', best: '38', payoutWorst: '4', payoutBest: '11', cash: '27' }
  const result: DenominationResult = {
    currency: 'USD', startingValue: '30', endingValue: null, investmentGain: null, fees: null,
    rates: [{ asset: 'PUSD', rate: null, availability: 'unavailable' }], components: [],
    jointSettlement: null, digest: null,
    joint: { before: payout, verified: { ...payout, status: 'unavailable', worst: null, best: null }, conditional: payout }, payoffs: null,
  }
  const evaluation = mergeEvaluation(result)
  expect(evaluation.bridge).toMatchObject({ startingValue: '30', endingValue: null, normalizedChange: null, fees: null })
  expect(evaluation.settlement.verified.worst).toBeNull()
  expect(evaluation.settlement.conditional.worst).toBe('31')
})
