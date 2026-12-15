import { describe, expect, it } from 'vitest'
import { cohortPresets, groupOptions } from './TradeResearch'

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
