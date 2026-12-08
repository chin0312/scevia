import { describe, expect, it } from 'vitest'
import { squarify } from './Treemap'

describe('squarify', () => {
  it('areas are proportional to values, inside the box, and zero values get no area', () => {
    const box = { x: 0, y: 0, w: 600, h: 300 }
    const vals = [6, 6, 4, 3, 2, 2, 1, 0]
    const rs = squarify(vals, box)
    const total = vals.reduce((a, v) => a + v, 0)
    rs.forEach((r, i) => {
      expect(r.w * r.h).toBeCloseTo((vals[i] / total) * box.w * box.h, 4)
      expect(r.x).toBeGreaterThanOrEqual(-1e-9); expect(r.y).toBeGreaterThanOrEqual(-1e-9)
      expect(r.x + r.w).toBeLessThanOrEqual(box.w + 1e-6); expect(r.y + r.h).toBeLessThanOrEqual(box.h + 1e-6)
    })
    expect(rs[7].w * rs[7].h).toBe(0)
  })
  it('an empty or all-zero input lays out nothing', () => {
    expect(squarify([0, 0], { x: 0, y: 0, w: 10, h: 10 }).every((r) => r.w === 0)).toBe(true)
  })
})
