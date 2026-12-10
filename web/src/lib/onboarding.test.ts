import { describe, expect, it } from 'vitest'
import { DEMO_ID, DEMO_SUMMARY, type WorkspaceSummary } from '../data/workspace'
import { connectableWallets, validAddress } from '../data/live/sources'
import { NO_WORKSPACE, initialSelection, readAccess } from './workspaceContext'
import { emptyStage } from '../components/PortfolioStart'
import { syncOutcome } from '../components/AddAccount'
import type { AccountSync, SyncResult } from '../data/live/sources'
import type { FinancialAccount } from '../data/live/records'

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

describe('access is fail-closed', () => {
  it('grants owner or public only on an explicit answer', async () => {
    expect(await readAccess({ access: async () => 'owner' })).toBe('owner')
    expect(await readAccess({ access: async () => 'public' })).toBe('public')
  })
  it('a failed, malformed or missing capability answer is unverified, never owner', async () => {
    expect(await readAccess({ access: async () => { throw new Error('network') } })).toBe('unverified')
    expect(await readAccess({ access: async () => 'admin' as never })).toBe('unverified')
    expect(await readAccess({ access: async () => undefined as never })).toBe('unverified')
    expect(await readAccess({})).toBe('unverified')
  })
})

describe('what an empty Actual portfolio is waiting for', () => {
  const wallet = (id: string): FinancialAccount => ({ id, venue: 'polymarket', label: id, kind: 'public_wallet', manual: false })
  const manual = (id: string): FinancialAccount => ({ id, venue: 'kalshi', label: id, kind: 'file_import', manual: true })
  const sync = (state: AccountSync['state'], continues = false): AccountSync => ({ state, at: '2026-12-10T00:00:00Z', records: 0, continues })
  const ready = (accounts: FinancialAccount[], syncs: [string, AccountSync][] = []) => ({ state: 'ready' as const, accounts, syncs: new Map(syncs) })
  it('distinguishes no sources, reading, interrupted, no activity and awaiting records', () => {
    expect(emptyStage({ state: 'loading' })).toBe('loading')
    expect(emptyStage(ready([]))).toBe('no_sources')
    expect(emptyStage(ready([wallet('a')], [['a', sync('running')]]))).toBe('reading')
    expect(emptyStage(ready([wallet('a')], [['a', sync('partial', true)]]))).toBe('reading') // budget reached: continues
    expect(emptyStage(ready([wallet('a')], [['a', sync('failed')]]))).toBe('interrupted')
    expect(emptyStage(ready([wallet('a')], [['a', sync('complete')]]))).toBe('no_activity')
    expect(emptyStage(ready([wallet('a')]))).toBe('awaiting_records') // registered, never read
    expect(emptyStage(ready([wallet('a'), manual('m')], [['a', sync('complete')]]))).toBe('awaiting_records') // a manual account waits for its records
  })
})

describe('first-sync outcome', () => {
  const r = (o: Partial<SyncResult>): SyncResult => ({ status: 'complete', persisted: 0, known: 0, unresolved: 0, continues: false, ...o })
  it('never reports an empty or partial read as synchronized', () => {
    expect(syncOutcome('polymarket', r({ persisted: 12 }), null).title).toBe('Account synchronized')
    expect(syncOutcome('polymarket', r({ status: 'partial', persisted: 12, continues: true }), null).title).toBe('Initial portfolio available')
    expect(syncOutcome('polymarket', r({ status: 'partial', continues: true }), null).title).toBe('Reading investment history')
    expect(syncOutcome('polymarket', r({}), null).title).toBe('No investment activity found')
    expect(syncOutcome('hyperliquid', r({}), null).text).toContain('recent fills')
    expect(syncOutcome('polymarket', r({ status: 'partial' }), null).retry).toBe(true)
    expect(syncOutcome('polymarket', null, 'Scevia couldn’t be reached.')).toMatchObject({ title: 'Synchronization interrupted', retry: true, ready: false })
    expect(syncOutcome('polymarket', r({ known: 40 }), null).title).toBe('Account synchronized') // a repeat read of a known account
  })
})
