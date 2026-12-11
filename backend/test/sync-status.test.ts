import { describe, expect, it } from 'vitest'
import { accountSyncStatus, STALLED_AFTER_FAILURES, type StreamCheckpoint } from '../src/ingestion/status.js'

const now = new Date('2026-12-11T00:00:00Z')
const earlier = new Date('2026-12-10T23:59:00Z')
const streams = [{ name: 'positions', kind: 'current' as const }, { name: 'fills', kind: 'history' as const }]
const cp = (name: string, status: string, extra: Partial<StreamCheckpoint> = {}): StreamCheckpoint =>
  ({ syncName: 'stream:' + name, status, cursor: null, lastCompletedAt: status === 'idle' ? null : earlier, lastErrorCode: null, ...extra })
const tracked = { enrolled: true, workerRunning: true, nextAttemptAt: now, failures: 0 }
const untracked = { enrolled: false, workerRunning: false, nextAttemptAt: null, failures: 0 }
const status = (checkpoints: StreamCheckpoint[], continuation = tracked, lock?: { leaseToken: string | null; leaseExpiresAt: Date | null }) =>
  accountSyncStatus({ now, lock, checkpoints, streams, continuation })

describe('account synchronization state', () => {
  it('is never synchronized before any stream has run', () => {
    expect(status([]).state).toBe('never')
  })
  it('reports a run in progress only while its account lease is live', () => {
    const lease = { leaseToken: 'x', leaseExpiresAt: new Date(now.getTime() + 60_000) }
    expect(status([cp('positions', 'running'), cp('fills', 'idle')], tracked, lease).state).toBe('running')
    // A worker restart leaves a stream `running` with an expired lease: interrupted, resumable from its cursor.
    const cut = status([cp('positions', 'complete'), cp('fills', 'running', { cursor: 'page-3' })], untracked, { leaseToken: 'x', leaseExpiresAt: earlier })
    expect(cut.state).toBe('interrupted')
    expect(cut.streams[1]).toMatchObject({ state: 'interrupted', resumable: true, errorCode: 'interrupted' })
  })
  it('uses the latest outcome of every stream: a recovery after a failure is complete', () => {
    // Checkpoints hold each stream's last run, so an older failed attempt can't override a later success.
    const s = status([cp('positions', 'complete'), cp('fills', 'complete')])
    expect(s).toMatchObject({ state: 'complete', currentComplete: true, historyComplete: true, lastSuccessAt: earlier.toISOString() })
  })
  it('continues a budget-cut history only where background tracking runs the account', () => {
    const cut = [cp('positions', 'complete'), cp('fills', 'partial', { cursor: 'page-2', lastErrorCode: 'sync_deadline_exceeded' })]
    expect(status(cut)).toMatchObject({ state: 'continuing', currentComplete: true, historyComplete: false, continuation: { active: true } })
    expect(status(cut, untracked)).toMatchObject({ state: 'interrupted', continuation: { active: false, nextAttemptAt: null } })
    // Enrolled but the worker isn't running (e.g. hosted, or stopped): nothing continues it.
    expect(status(cut, { ...tracked, workerRunning: false }).state).toBe('interrupted')
  })
  it('reports streams the budget never reached as not yet read, continuing in the background', () => {
    expect(status([cp('positions', 'complete'), cp('fills', 'idle')]).state).toBe('continuing')
  })
  it('stops claiming progress after repeated background attempts without a complete run', () => {
    const cut = [cp('positions', 'complete'), cp('fills', 'failed', { lastErrorCode: 'sync_deadline_exceeded' })]
    expect(status(cut, { ...tracked, failures: STALLED_AFTER_FAILURES }).state).toBe('interrupted')
  })
  it('asks for attention on a permanent provider error rather than retrying it forever', () => {
    const s = status([cp('positions', 'failed', { lastErrorCode: 'account_identity_mismatch' }), cp('fills', 'complete')])
    expect(s.state).toBe('needs_attention')
    expect(s.currentComplete).toBe(false)
  })
  it('states what the stored history covers: complete, a provider bound, or still in progress', () => {
    const at = (fills?: { status: string; reasonCode: string | null }) => accountSyncStatus({ now, lock: undefined, checkpoints: [cp('positions', 'complete'), cp('fills', 'complete')], streams, continuation: tracked, fills })
    expect(at({ status: 'complete', reasonCode: null }).historyCoverage).toBe('complete')
    // e.g. Hyperliquid's recent fills only: the stream completes, but the history it can see is bounded.
    expect(at({ status: 'partial', reasonCode: 'bounded_recent_registered_hyperliquid_fills' })).toMatchObject({ state: 'complete', historyCoverage: 'bounded' })
    expect(at({ status: 'partial', reasonCode: 'jupiter_history_pass_in_progress' }).historyCoverage).toBe('partial')
    expect(at(undefined).historyCoverage).toBe('none')
  })
  it('states what the current-position list covers separately from history', () => {
    const at = (positions?: { status: string; reasonCode: string | null }) => accountSyncStatus({ now, lock: undefined,
      checkpoints: [cp('positions', 'complete'), cp('fills', 'complete')], streams, continuation: tracked, fills: { status: 'complete', reasonCode: null }, positions })
    // e.g. Jupiter lists only registered forecast mints: its streams complete, but current positions are partial.
    expect(at({ status: 'partial', reasonCode: 'registered_forecast_mints_only' })).toMatchObject({ state: 'complete', historyCoverage: 'complete', currentCoverage: 'partial' })
    expect(at({ status: 'complete', reasonCode: null }).currentCoverage).toBe('complete')
    expect(at(undefined).currentCoverage).toBe('none')
  })
})
