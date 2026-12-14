import { expect, it } from 'vitest'
import { monthsOf, normalizedReturn, type ReportPoint } from './Report'

it('rejects invalid opening indices and retains a complete loss', () => {
  expect(normalizedReturn(-1, -1)).toBeNull()
  expect(normalizedReturn(-1.01, 0)).toBeNull()
  expect(normalizedReturn(0, Infinity)).toBeNull()
  expect(normalizedReturn(0, -1)).toBe(-1)
})

it('does not replace missing calendar boundaries with nearby observations', () => {
  const point = (t: string, ret: number): ReportPoint => ({ t, ret, value: null, pnl: null, realized: null, fees: null, dd: null })
  const from = '2025-12-01T00:00:00.000Z', through = '2026-01-31T23:59:59.999Z'
  const opening = point(from, 0), early = point('2025-12-30T23:59:59.999Z', 0.1), ending = point(through, -1)
  expect(monthsOf([opening, early, ending], false, 'month', { from, through }).map((row) => row.value)).toEqual([null, null])
  const boundary = point('2025-12-31T23:59:59.999Z', 0.1)
  expect(monthsOf([opening, boundary, ending], false, 'month', { from, through })[1]?.value).toBe(-1)
})


it('uses exact UTC daily and weekly boundaries and compounds the backend return index', () => {
  const get = (t: string, ret: number | null): ReportPoint => ({ t, ret, value: null, pnl: null, realized: null, fees: null, dd: null })
  const from = '2025-12-29T10:00:00.000Z', through = '2026-01-01T12:00:00.000Z'
  const points = [get(from, 0), get('2025-12-29T23:59:59.999Z', 0.1),
    get('2025-12-30T23:59:59.999Z', 0.21), get('2025-12-31T23:59:59.999Z', null), get(through, 0.331)]
  const daily = monthsOf(points, true, 'day', { from, through })
  expect(daily[0]?.value).toBeCloseTo(0.1)
  expect(daily[1]?.value).toBeCloseTo(0.1)
  expect(daily.slice(2).map((row) => row.value)).toEqual([null, null])
  const weekly = monthsOf(points, true, 'week', { from, through })
  expect(weekly).toHaveLength(1)
  expect(weekly[0]?.periodKey).toBe('2025-12-29')
  expect(weekly[0]?.value).toBeCloseTo(0.331)
})
