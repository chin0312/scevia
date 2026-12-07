import { describe, expect, it } from 'vitest'
import { parseCatalogLink } from '../src/tracking/market-link.js'

describe('catalog link routing', () => {
  it('qualifies event choice separately from exact market selection', () => {
    expect(parseCatalogLink('https://polymarket.com/event/bitcoin?utm_source=sample')).toEqual({
      status: 'supported', provider: 'polymarket', kind: 'event', url: 'https://polymarket.com/event/bitcoin',
    })
    expect(parseCatalogLink('https://kalshi.com/markets/KXTEST?utm_source=sample')).toMatchObject({
      status: 'supported', provider: 'kalshi', kind: 'market', url: 'https://kalshi.com/markets/KXTEST',
    })
    expect(parseCatalogLink('https://jup.ag/predict')).toMatchObject({ status: 'native_identifier_required', provider: 'jupiter' })
  })

  it('rejects unsafe URLs without choosing a provider API', () => {
    for (const url of ['http://polymarket.com/event/example', 'https://user@polymarket.com/event/example',
      'https://polymarket.com:444/event/example', 'https://polymarket.com/event/%2fexample',
      'https://kalshi.com/markets/KXTEST?redirect=https://127.0.0.1', 'https://polymarket.com\\@other.test/event/example']) {
      expect(parseCatalogLink(url).status).toBe('invalid_link')
    }
    expect(parseCatalogLink('https://polymarket.com.other.test/event/example').status).toBe('unsupported_link')
    expect(parseCatalogLink('https://127.0.0.1/')).toMatchObject({ status: 'unsupported_link' })
  })
})
