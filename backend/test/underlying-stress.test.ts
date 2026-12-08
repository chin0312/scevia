import { describe, expect, it } from 'vitest'
import { determine, positionPayoffs, stressScenario, type UnderlyingMapping } from '../src/analytics/underlying-stress.js'

const asOf = new Date('2026-12-06T00:00:00Z')
const mapping = (overrides: Partial<UnderlyingMapping>): UnderlyingMapping => ({ market: '00000000-0000-4000-8000-000000000002', underlying: 'bitcoin', condition: 'close_above',
  threshold: '100000', observationStartsAt: null, observationEndsAt: new Date('2026-12-31T00:00:00Z'), yesOutcome: 'condition_true', ...overrides })
const scenario = (terminal: string, path: 'monotonic' | { high: string; low: string } = 'monotonic') => ({ label: 's', terminal, path })

describe('underlying stress determinations', () => {
  it('decides close conditions from the terminal price, inclusive or exclusive as written', () => {
    expect(determine(mapping({}), scenario('100000'), '90000', asOf, null).outcome).toBe('no')
    expect(determine(mapping({ condition: 'close_at_or_above' }), scenario('100000'), '90000', asOf, null).outcome).toBe('yes')
    expect(determine(mapping({ condition: 'close_below' }), scenario('100000'), '90000', asOf, null).outcome).toBe('no')
    expect(determine(mapping({ condition: 'close_at_or_below' }), scenario('100000'), '90000', asOf, null).outcome).toBe('yes')
    expect(determine(mapping({ yesOutcome: 'condition_false' }), scenario('120000'), '90000', asOf, null).outcome).toBe('no')
  })

  it('requires explicit settlement-reference duration and keeps unknown past touch open', () => {
    const touch = mapping({ condition: 'touch_at_or_below', threshold: '40000', requiredTouchSeconds: 3 })
    const run = (seconds: number, pastTouch?: 'assumed_not_satisfied') => ({ ...scenario('38000'),
      contractAssumptions: { [touch.market]: { futureContinuousTouchSeconds: seconds, ...(pastTouch ? { pastTouch } : {}) } } })
    expect(determine(touch, scenario('38000'), '44949', asOf, null).outcome).toBeNull()
    expect(determine(touch, run(0), '44949', asOf, null)).toMatchObject({ outcome: null, reason: 'past_touch_status_unknown' })
    expect(determine(touch, run(0, 'assumed_not_satisfied'), '44949', asOf, null).outcome).toBe('no')
    expect(determine(touch, run(2, 'assumed_not_satisfied'), '44949', asOf, null).outcome).toBeNull()
    expect(determine(touch, run(3), '44949', asOf, null)).toMatchObject({ outcome: 'yes', reason: 'assumed_settlement_reference_touch' })
  })

  it('leaves ended windows and up/down markets without an opening reference undetermined', () => {
    expect(determine(mapping({ observationEndsAt: new Date('2026-12-01T00:00:00Z') }), scenario('1'), '2', asOf, null))
      .toMatchObject({ outcome: null, reason: 'observation_window_ended' })
    const updown = mapping({ condition: 'close_up', threshold: null, observationStartsAt: new Date('2026-12-05T00:00:00Z') })
    expect(determine(updown, scenario('100'), '90', asOf, null)).toMatchObject({ outcome: null, reason: 'opening_reference_unavailable' })
    expect(determine(updown, scenario('100'), '90', asOf, '95').outcome).toBeNull()
    const explicit = { ...scenario('100'), contractAssumptions: { [updown.market]: { openingReference: '100' } } }
    expect(determine(updown, explicit, '90', asOf, '95').outcome).toBe('yes')
    expect(determine({ ...updown, condition: 'close_down' }, explicit, '90', asOf, '95').outcome).toBe('no')
  })

  it('validates scenarios strictly and reports net payoff only when basis is known', () => {
    expect(stressScenario.safeParse(scenario('0')).success).toBe(false)
    expect(stressScenario.safeParse({ ...scenario('1'), extra: 1 }).success).toBe(false)
    const key = JSON.stringify(['jupiter', 'a', 'i'])
    const rows = positionPayoffs([{ market: 'm', instrument: 'i', account: 'a', venue: 'jupiter', payout: '100', changeFromReference: null },
      { market: 'm', instrument: 'j', account: 'a', venue: 'jupiter', payout: '0', changeFromReference: null }], new Map([[key, '54']]))
    expect(rows.map((row) => row.net)).toEqual(['46', null])
  })
})
