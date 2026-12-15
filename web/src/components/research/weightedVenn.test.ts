import { describe, expect, it } from 'vitest'
import { lensShare, overlapDistance } from './charts'

describe('weighted overlap geometry', () => {
  it.each([0.01, 0.25, 0.5, 0.75, 0.99])('the shared area of either circle equals the overlap ratio %f', (ratio) => {
    expect(lensShare(overlapDistance(ratio))).toBeCloseTo(ratio, 9)
  })
  it('separates the circles at 0% and makes them coincide at 100%', () => {
    expect(overlapDistance(0)).toBe(2)
    expect(overlapDistance(1)).toBe(0)
  })
  it('clamps rounding just outside 0..1 instead of failing', () => {
    expect(overlapDistance(1.0000000001)).toBe(0)
    expect(overlapDistance(-1e-12)).toBe(2)
  })
  it('is not linear in distance: half the area needs far less than half the separation', () => {
    expect(overlapDistance(0.5)).toBeCloseTo(0.808, 2)
  })
})
