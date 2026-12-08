import { describe, expect, it } from 'vitest'
import { cmp, div, divides, isZero, mul, parseDecimal } from './decimal'

describe('exact decimal input', () => {
  it('keeps the typed value exactly and rejects what the backend would refuse', () => {
    expect(parseDecimal('0.70')).toEqual({ ok: true, text: '0.70' })
    expect(parseDecimal('1,250.5')).toEqual({ ok: true, text: '1250.5' })
    expect(parseDecimal('007')).toEqual({ ok: true, text: '7' })
    expect(parseDecimal('.5')).toEqual({ ok: true, text: '0.5' })
    expect(parseDecimal('')).toEqual({ ok: false, empty: true })
    expect(parseDecimal('-1')).toMatchObject({ ok: false, reason: 'format' })
    expect(parseDecimal('1e3')).toMatchObject({ ok: false, reason: 'format' })
    expect(parseDecimal('0.' + '1'.repeat(19))).toMatchObject({ ok: false, reason: 'too-precise' })
    expect(parseDecimal('1'.repeat(21))).toMatchObject({ ok: false, reason: 'too-large' })
  })
  it('previews without floating point', () => {
    expect(mul('0.1', '0.2')).toBe('0.02')
    expect(mul('250', '0.70')).toBe('175')
    expect(div('10', '3')).toBe('3.333333333333333333')
    expect(div('1', '0')).toBeNull()
    expect(divides('175', '250')).toBe(true)
    expect(divides('10', '3')).toBe(false)
    expect(isZero('0.000')).toBe(true)
    expect(cmp('0.30', '0.3')).toBe(0)
    expect(cmp('12345678901234567890.1', '12345678901234567890.09')).toBe(1)
  })
})

describe('add', () => {
  it('adds exactly', async () => {
    const { add } = await import('./decimal')
    expect(add('80', '1.2')).toBe('81.2')
    expect(add('0.1', '0.2')).toBe('0.3')
    expect(add('4046.42', '-4046.42')).toBe('0')
    expect(add('0.95', '-0.79')).toBe('0.16')
  })
})
