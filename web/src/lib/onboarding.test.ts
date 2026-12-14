import { describe, expect, it } from 'vitest'
import { DEMO_ID, DEMO_SUMMARY, type WorkspaceSummary } from '../data/workspace'
import { accountEvidence, connectableWallets, kalshiKeyConnection, validAddress, type AccountEvidence } from '../data/live/sources'
import type { Valuation } from '../data/live/contracts'
import { BackendError } from '../data/liveWorkspace'
import { NO_WORKSPACE, initialSelection, readAccess } from './workspaceContext'
import { emptyStage, syncLine } from '../components/PortfolioStart'
import { identityRefusal, syncOutcome, type ReadOutcome } from '../components/AddAccount'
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
  const product = { readOnlyDemo: false, runtime: { continuousAccountTrackingConfigured: true, accountAcquisition: { accepted: ['jupiter'], evaluation: ['polymarket', 'hyperliquid'] } } }
  const providers = {
    items: [{ providerCode: 'polymarket', liveAccess: 'enabled', accountKinds: ['public_wallet'] }, { providerCode: 'kalshi', liveAccess: 'authorized', accountKinds: ['authenticated_account'] }],
    marketData: [{ providerCode: 'hyperliquid', actualAccountTracking: true }],
    jupiterPrediction: { walletTracking: 'positions, fills, payouts and lost positions from Jupiter history' },
  }
  it('offers only what the environment reports as implemented and authorized', () => {
    expect(connectableWallets(product, providers)).toEqual(['polymarket', 'hyperliquid', 'jupiter'])
    expect(connectableWallets(product, { items: [{ providerCode: 'polymarket', liveAccess: 'unavailable', accountKinds: ['public_wallet'] }], marketData: [{ providerCode: 'hyperliquid', actualAccountTracking: false }], jupiterPrediction: { walletTracking: 'disabled' } })).toEqual([])
  })
  it('offers a venue only once its acquisition passed acceptance, or to a local operator evaluating it', () => {
    const accepted = { ...product, runtime: { ...product.runtime, accountAcquisition: { accepted: ['jupiter'], evaluation: [] } } }
    expect(connectableWallets(accepted, providers)).toEqual(['jupiter'])
    expect(connectableWallets({ ...product, runtime: { continuousAccountTrackingConfigured: true } }, providers)).toEqual([])
  })
  it('offers all three public-wallet venues once accepted, and Kalshi only through a read-only key connection', () => {
    const accepted = { ...product, runtime: { ...product.runtime, accountAcquisition: { accepted: ['polymarket', 'hyperliquid', 'jupiter'], evaluation: [] } } }
    expect(connectableWallets(accepted, providers)).toEqual(['polymarket', 'hyperliquid', 'jupiter'])
    const keyed = { ...providers, items: [...providers.items.slice(0, 1), { providerCode: 'kalshi', liveAccess: 'authorized', accountAccess: 'read_only_key', accountKinds: ['authenticated_account'] }] }
    expect(kalshiKeyConnection(accepted, keyed)).toBe(true)
    expect(kalshiKeyConnection(accepted, providers)).toBe(false)
    expect(kalshiKeyConnection({ ...accepted, readOnlyDemo: true }, keyed)).toBe(false)
    expect(kalshiKeyConnection(null, null)).toBe(false)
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
  const ready = (accounts: FinancialAccount[], syncs: [string, AccountSync][] = []) => ({ state: 'ready' as const, accounts, syncs: new Map(syncs) })
  it('distinguishes no sources, reading, interrupted, unread, unusable, no activity and awaiting records', () => {
    expect(emptyStage({ state: 'loading' })).toBe('loading')
    expect(emptyStage(ready([]))).toBe('no_sources')
    expect(emptyStage(ready([wallet('a')], [['a', sync('running')]]))).toBe('reading')
    expect(emptyStage(ready([wallet('a')], [['a', sync('continuing')]]))).toBe('reading') // background tracking really continues it
    expect(emptyStage(ready([wallet('a')], [['a', sync('interrupted')]]))).toBe('interrupted')
    expect(emptyStage(ready([wallet('a')], [['a', sync('needs_attention')]]))).toBe('interrupted')
    expect(emptyStage(ready([wallet('a')], [['a', sync('complete')]]))).toBe('no_activity')
    // Records stored but nothing reconstructed: never an empty account.
    expect(emptyStage(ready([wallet('a')], [['a', sync('complete', { recordsStored: 7 })]]))).toBe('unusable')
    // Registered but never read (e.g. onboarding closed first): named, with a read action.
    expect(emptyStage(ready([wallet('a')]))).toBe('unread')
    expect(emptyStage(ready([wallet('a')], [['a', sync('never')]]))).toBe('unread')
    expect(emptyStage(ready([wallet('a'), manual('m')], [['a', sync('complete')]]))).toBe('awaiting_records') // a manual account waits for its records
  })
  it('offers a read only where nothing else will run one', () => {
    expect(syncLine(undefined).retry).toBe('read')
    expect(syncLine(sync('continuing')).retry).toBeNull()
    expect(syncLine(sync('running')).retry).toBeNull()
    expect(syncLine(sync('interrupted', { currentComplete: true }))).toEqual({ text: 'History interrupted · current positions read', retry: 'retry' })
    expect(syncLine(sync('complete')).retry).toBeNull()
  })
})

const sync = (state: AccountSync['state'], o: Partial<AccountSync> = {}): AccountSync =>
  ({ state, currentCoverage: 'complete', currentComplete: state === 'complete', historyComplete: state === 'complete', historyCoverage: state === 'complete' ? 'complete' : 'partial', lastSuccessAt: '2026-12-10T00:00:00Z', recordsStored: 0, continuing: state === 'continuing', ...o })

describe('first-sync outcome (from backend checkpoints and accounting, never a row count)', () => {
  const run = (o: Partial<SyncResult> = {}): SyncResult => ({ status: 'complete', persisted: 0, known: 0, unresolved: 0, continues: false, ...o })
  const ev = (o: Partial<AccountEvidence> = {}): AccountEvidence => ({ open: 0, priced: 0, closed: 0, cash: 'none', ...o })
  const out = (s: AccountSync | null, e: AccountEvidence | null, result: SyncResult | null = run(), error: string | null = null) =>
    syncOutcome('polymarket', { result, error, sync: s, evidence: e })
  it('is ready only with reconstructed holdings or known cash, and complete only when the history is', () => {
    expect(out(sync('complete'), ev({ open: 3, priced: 3 }))).toMatchObject({ title: 'Portfolio ready', ready: true, complete: true })
    expect(out(sync('complete'), ev({ open: 3, priced: 1 })).text).toContain('1 with a current price')
    expect(out(sync('complete'), ev({ closed: 4 }))).toMatchObject({ ready: true }) // fully closed: history still analyzable
    // A provider-bounded history is said to be bounded, never complete history.
    expect(syncOutcome('hyperliquid', { result: run(), error: null, sync: sync('complete', { historyCoverage: 'bounded' }), evidence: ev({ open: 1, priced: 1 }) }).text).toContain('recent fills only')
    expect(syncLine(sync('complete', { historyCoverage: 'bounded' })).text).toContain('recent history only')
    expect(out(sync('continuing', { currentComplete: true }), ev({ open: 2, priced: 2 }))).toMatchObject({ title: 'Current portfolio available', ready: true, complete: false, retry: false })
    // No background tracking: never "still being read"; a retry continues it.
    expect(out(sync('interrupted', { currentComplete: true }), ev({ open: 2, priced: 2 }))).toMatchObject({ title: 'Current portfolio available, history incomplete', retry: true })
  })
  it('never treats stored but unresolved records, or a failed read, as an account with nothing in it', () => {
    expect(out(sync('complete', { recordsStored: 40 }), ev(), run({ persisted: 40 }))).toMatchObject({ title: 'Records read, nothing to value yet', ready: false })
    expect(out(sync('complete'), ev())).toMatchObject({ title: 'No investment activity found', ready: false, complete: true })
    expect(syncOutcome('hyperliquid', { result: run(), error: null, sync: sync('complete'), evidence: ev() }).text).toContain('recent fills')
    expect(out(sync('continuing'), ev())).toMatchObject({ title: 'Reading investment history', ready: false })
    expect(out(null, null, null, 'Scevia couldn’t be reached.')).toMatchObject({ title: 'Synchronization interrupted', retry: true, ready: false })
    expect(out(sync('needs_attention'), ev())).toMatchObject({ title: 'Synchronization interrupted', retry: true })
    // A positive run count with an unknown cash bucket only is not a portfolio.
    expect(out(sync('complete', { recordsStored: 5 }), ev({ cash: 'unknown' }), run({ persisted: 5 })).ready).toBe(false)
  })
  it('separates a synchronized account from supported analysis, and states each coverage limit', () => {
    // Open positions with no eligible price anywhere: synchronized, but nothing valued, so never "ready".
    expect(out(sync('complete'), ev({ open: 3 }))).toMatchObject({ title: 'Account synchronized', ready: false, complete: true })
    expect(out(sync('complete'), ev({ open: 3 })).text).toContain('None has a current price')
    expect(out(sync('continuing'), ev({ open: 3 }))).toMatchObject({ title: 'Reading investment history', ready: false })
    // Some priced, some not: ready, with the unpriced ones named.
    expect(out(sync('complete'), ev({ open: 3, priced: 2 }))).toMatchObject({ title: 'Portfolio ready', ready: true })
    // A partial current-position list and unknown cash are stated, without withholding the analysis.
    const limited = syncOutcome('jupiter', { result: run(), error: null, sync: sync('complete', { currentCoverage: 'partial' }), evidence: ev({ open: 1, closed: 160, cash: 'unknown' }) })
    expect(limited).toMatchObject({ title: 'Portfolio ready', ready: true })
    expect(limited.text).toContain('lists only some current positions')
    expect(limited.text).toContain('cash balance isn’t reported')
    // History claims follow coverage: bounded is said as bounded, partial as partial, complete says nothing more.
    expect(out(sync('complete', { historyCoverage: 'partial' }), ev({ closed: 2 })).text).toContain('Part of the history isn’t covered')
    expect(out(sync('complete'), ev({ closed: 2 })).text).not.toMatch(/history|limited/)
    // Fully closed: its realized results are analysis.
    expect(out(sync('complete'), ev({ closed: 4 }))).toMatchObject({ title: 'Portfolio ready', ready: true })
  })
  it('never calls an account empty when its status or figures couldn’t be read', () => {
    const failed = (o: Partial<ReadOutcome>) => syncOutcome('jupiter', { result: run(), error: null, sync: null, evidence: null, ...o })
    expect(failed({ evidenceFailed: true, sync: sync('complete') })).toMatchObject({ title: 'Account added', retry: true, ready: false })
    expect(failed({ evidenceFailed: true, sync: sync('complete') }).text).toContain('figures couldn’t be loaded')
    expect(failed({ statusFailed: true, evidence: ev() })).toMatchObject({ title: 'Account added', retry: true })
    expect(failed({ statusFailed: true, evidence: ev() }).text).toContain('synchronization status couldn’t be loaded')
    expect(failed({ statusFailed: true, evidenceFailed: true, result: null, error: 'Scevia couldn’t be reached.' })).toMatchObject({ title: 'Synchronization interrupted', retry: true })
    for (const o of [{ evidenceFailed: true, sync: sync('complete') }, { statusFailed: true, evidence: ev() }]) expect(failed(o).title).not.toBe('No investment activity found')
  })
  it('counts an account’s own holdings and cash from the valuation', () => {
    const h = (account: string, quantity: string, marketValue: string | null) => ({ account, quantity, marketValue }) as Valuation['holdings'][number]
    const v = { holdings: [h('a', '2', '1.2'), h('a', '1', null), h('a', '0', '0'), h('b', '5', '3')], cash: [{ account: 'a', balance: null } as Valuation['cash'][number]] }
    expect(accountEvidence(v, 'a')).toEqual({ open: 2, priced: 1, closed: 1, cash: 'unknown' })
    expect(accountEvidence(null, 'a')).toBeNull()
  })
})

describe('account identification refusals', () => {
  it('names a refused account and never offers it as entered; a directory outage is retryable', () => {
    const e = (code: string) => new BackendError('backend', code)
    expect(identityRefusal(e('vault_not_supported'), 'hyperliquid')).toContain('vault')
    expect(identityRefusal(e('agent_wallet_not_trading_account'), 'hyperliquid')).toContain('agent')
    expect(identityRefusal(e('hyperliquid_account_missing'), 'hyperliquid')).toContain('no account')
    expect(identityRefusal(e('polymarket_login_wallet'), 'polymarket')).toContain('login wallet')
    expect(identityRefusal(e('identity_lookup_unavailable'), 'polymarket')).toBeNull()
    expect(identityRefusal(new Error('network'), 'polymarket')).toBeNull()
  })
  it('accepts only on-curve 32-byte Solana keys, before anything is created', () => {
    expect(validAddress('jupiter', '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi')).toBe(true)
    expect(validAddress('jupiter', '8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR')).toBe(false) // 32 bytes, off the curve
    expect(validAddress('jupiter', '1111' + '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi'.slice(4))).toBe(false)
    expect(validAddress('jupiter', 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz')).toBe(false) // 33 bytes
  })
})
