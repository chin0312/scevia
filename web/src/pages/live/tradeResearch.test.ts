import { describe, expect, it } from 'vitest'
import { bandOrder, cohortPresets, groupOptions } from './TradeResearch'

describe('Maker/Taker applicability', () => {
  it('offers no Maker/Taker preset or Liquidity role grouping without reported role evidence', () => {
    expect(cohortPresets(false)).toEqual(['Entry price', 'YES/NO', 'Custom'])
    expect(groupOptions(false)).not.toContain('liquidityRole')
  })
  it('offers both once an exit in the scope and period has a reported maker or taker role', () => {
    expect(cohortPresets(true)).toContain('Maker/Taker')
    expect(groupOptions(true)).toContain('liquidityRole')
  })
})

describe('band order', () => {
  it('shows price, size and duration bands in ascending order and keeps any other grouping as reported', () => {
    const ids = (xs: { id: string }[]) => bandOrder(xs, (x) => x.id).map((x) => x.id)
    expect(ids([{ id: '0_to_0.25' }, { id: '0.50_to_0.75' }, { id: '0.25_to_0.50' }, { id: '0.75_or_more' }])).toEqual(['0_to_0.25', '0.25_to_0.50', '0.50_to_0.75', '0.75_or_more'])
    expect(ids([{ id: '30_days_or_more' }, { id: 'under_1_day' }])).toEqual(['under_1_day', '30_days_or_more'])
    expect(ids([{ id: 'sports' }, { id: 'crypto' }])).toEqual(['sports', 'crypto'])
  })
})
