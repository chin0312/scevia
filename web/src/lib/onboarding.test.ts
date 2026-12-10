import { describe, expect, it } from 'vitest'
import { DEMO_ID, DEMO_SUMMARY, type WorkspaceSummary } from '../data/workspace'
import { connectableWallets, validAddress } from '../data/live/sources'
import { NO_WORKSPACE, initialSelection } from './workspaceContext'

const p = (id: string, mode: WorkspaceSummary['mode'], archivedAt: string | null = null): WorkspaceSummary => ({ id, name: id, mode, blurb: '', accountCount: 0, archivedAt })

describe('initial workspace selection (native onboarding)', () => {
  it('a first-time owner with no portfolios gets the start state, never the Sample', () => {
    expect(initialSelection([DEMO_SUMMARY], null)).toBe(NO_WORKSPACE)
    expect(initialSelection([], null)).toBe(NO_WORKSPACE)
  })
  it('a returning owner resumes a remembered portfolio that is still listed', () => {
    const list = [DEMO_SUMMARY, p('a', 'actual'), p('b', 'paper')]
    expect(initialSelection(list, 'b')).toBe('b')
    expect(initialSelection(list, DEMO_ID)).toBe(DEMO_ID) // the Sample, when it was chosen
    expect(initialSelection(list, NO_WORKSPACE)).toBe(NO_WORKSPACE) // the start state, when it was chosen
  })
  it('a remembered portfolio that is gone (or another owner’s) falls back to the first own portfolio', () => {
    expect(initialSelection([DEMO_SUMMARY, p('a', 'actual')], 'someone-else')).toBe('a')
    expect(initialSelection([DEMO_SUMMARY], 'deleted')).toBe(NO_WORKSPACE)
  })
  it('prefers an active Actual portfolio, then Paper, and never opens an archived one by itself', () => {
    expect(initialSelection([DEMO_SUMMARY, p('paper', 'paper'), p('act', 'actual')], null)).toBe('act')
    expect(initialSelection([DEMO_SUMMARY, p('paper', 'paper')], null)).toBe('paper')
    expect(initialSelection([DEMO_SUMMARY, p('old', 'actual', '2026-01-01T00:00:00Z')], null)).toBe(NO_WORKSPACE)
    expect(initialSelection([DEMO_SUMMARY, p('old', 'actual', '2026-01-01T00:00:00Z')], 'old')).toBe('old') // explicitly reopened
  })
})

describe('connectable public wallets', () => {
  const product = { readOnlyDemo: false, runtime: { continuousAccountTrackingConfigured: true } }
  const providers = {
    items: [{ providerCode: 'polymarket', liveAccess: 'enabled', accountKinds: ['public_wallet'] }, { providerCode: 'kalshi', liveAccess: 'authorized', accountKinds: ['authenticated_account'] }],
    marketData: [{ providerCode: 'hyperliquid', actualAccountTracking: true }],
    jupiterPrediction: { walletTracking: 'positions, fills, payouts and lost positions from Jupiter history' },
  }
  it('offers only what the environment reports as implemented and authorized', () => {
    expect(connectableWallets(product, providers)).toEqual(['polymarket', 'hyperliquid', 'jupiter'])
    expect(connectableWallets(product, { items: [{ providerCode: 'polymarket', liveAccess: 'unavailable', accountKinds: ['public_wallet'] }], marketData: [{ providerCode: 'hyperliquid', actualAccountTracking: false }], jupiterPrediction: { walletTracking: 'disabled' } })).toEqual([])
  })
  it('offers nothing in the public demo, without account tracking, or when capabilities are unknown', () => {
    expect(connectableWallets({ ...product, readOnlyDemo: true }, providers)).toEqual([])
    expect(connectableWallets({ runtime: { continuousAccountTrackingConfigured: false } }, providers)).toEqual([])
    expect(connectableWallets(null, providers)).toEqual([])
    expect(connectableWallets(product, null)).toEqual([])
  })
  it('accepts only a public address in the venue’s format', () => {
    expect(validAddress('polymarket', '0x' + 'a'.repeat(40))).toBe(true)
    expect(validAddress('hyperliquid', ' 0x' + 'B'.repeat(40) + ' ')).toBe(true)
    expect(validAddress('polymarket', '0x' + '0'.repeat(40))).toBe(false)
    expect(validAddress('polymarket', 'a'.repeat(64))).toBe(false) // e.g. a pasted private key
    expect(validAddress('jupiter', '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU')).toBe(true)
    expect(validAddress('jupiter', '1'.repeat(32))).toBe(false)
    expect(validAddress('jupiter', 'abandon '.repeat(11) + 'about')).toBe(false) // a seed phrase is never an address
  })
})
