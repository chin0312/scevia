/* The authoritative synchronization state of a provider account, from its stream checkpoints rather than from
   grouping recent runs by time. A checkpoint holds each stream's last outcome, its resume cursor and error; the
   account lock holds the lease of a run in progress. Background continuation is reported only when the tracking
   worker actually has the account enrolled and running. */

/** A run that stopped at its own time or page budget: the next run resumes from the cursor. */
export const CONTINUABLE_ERRORS = new Set(['sync_deadline_exceeded', 'provider_page_limit_reached'])
/** Failures a later run can be expected to get past without anyone changing anything. */
export const TRANSIENT_ERRORS = new Set([...CONTINUABLE_ERRORS, 'provider_page_timeout', 'provider_rate_limited', 'provider_unavailable',
  'provider_page_unavailable', 'provider_sync_failed', 'interrupted', 'sync_lease_lost', 'sync_finish_failed', 'provider_budget_exceeded'])
/** Background attempts without a complete run after which the account is reported as stalled, not still reading. */
export const STALLED_AFTER_FAILURES = 5

export interface StreamCheckpoint {
  syncName: string
  status: string
  cursor: string | null
  lastCompletedAt: Date | null
  lastErrorCode: string | null
}
export interface StreamState {
  name: string
  /** `current` streams carry positions or cash snapshots; `history` streams carry executions and activity. */
  kind: 'current' | 'history'
  state: 'never' | 'complete' | 'partial' | 'failed' | 'interrupted'
  /** Stopped at a budget with a resume point: a later run continues rather than starting over. */
  resumable: boolean
  errorCode: string | null
  lastCompletedAt: string | null
}
export type AccountSyncState = 'never' | 'running' | 'complete' | 'continuing' | 'interrupted' | 'needs_attention'
export interface AccountSyncStatus {
  state: AccountSyncState
  /** What the stored execution history covers, from data coverage: `complete` (everything the venue returns),
   *  `bounded` (a provider window or row limit, e.g. recent fills only), `partial` (still incomplete), `none`. */
  historyCoverage: 'complete' | 'bounded' | 'partial' | 'none'
  historyCoverageReason: string | null
  /** What the venue's current-position list covers, from data coverage: `complete`, `partial` (e.g. only some
   *  instruments are listed, so open positions also come from history), or `none` (not recorded). */
  currentCoverage: 'complete' | 'partial' | 'none'
  /** Every current (positions, cash) stream completed its last run. */
  currentComplete: boolean
  /** Every history stream completed its last run (the venue's available history, not necessarily lifetime). */
  historyComplete: boolean
  lastSuccessAt: string | null
  streams: StreamState[]
  /** Background tracking will run this account again without anyone asking. */
  continuation: { active: boolean; nextAttemptAt: string | null; failures: number }
}

export function accountSyncStatus(input: {
  now: Date
  lock: { leaseToken: string | null; leaseExpiresAt: Date | null } | undefined
  checkpoints: StreamCheckpoint[]
  /** The adapter's streams; `null` when the adapter isn't available here (only stored checkpoints are known). */
  streams: { name: string; kind: 'current' | 'history' }[] | null
  continuation: { enrolled: boolean; workerRunning: boolean; nextAttemptAt: Date | null; failures: number }
  /** Stored coverage of the account's executions (`fills`), when recorded. */
  fills?: { status: string; reasonCode: string | null } | undefined
  /** Stored coverage of the account's current positions (`positions`), when recorded. */
  positions?: { status: string; reasonCode: string | null } | undefined
}): AccountSyncStatus {
  const running = !!input.lock?.leaseToken && !!input.lock.leaseExpiresAt && input.lock.leaseExpiresAt > input.now
  const byName = new Map(input.checkpoints.filter((c) => c.syncName.startsWith('stream:')).map((c) => [c.syncName.slice(7), c]))
  const configured = input.streams ?? [...byName.keys()].map((name) => ({ name, kind: 'history' as const }))
  const streams: StreamState[] = configured.map(({ name, kind }) => {
    const c = byName.get(name)
    const errorCode = c?.lastErrorCode ?? null
    const state: StreamState['state'] = !c || (c.status === 'idle' && !c.lastCompletedAt) ? 'never'
      // A stream left `running` without a live account lease was cut off (a restart); its cursor still holds.
      : c.status === 'running' ? running ? 'partial' : 'interrupted'
        : c.status === 'complete' ? 'complete' : c.status === 'partial' ? 'partial' : c.status === 'failed' ? 'failed' : 'never'
    return { name, kind, state, errorCode: state === 'interrupted' ? errorCode ?? 'interrupted' : errorCode,
      resumable: state !== 'complete' && (c?.cursor != null || CONTINUABLE_ERRORS.has(errorCode ?? '')),
      lastCompletedAt: c?.lastCompletedAt?.toISOString() ?? null }
  })
  const active = input.continuation.enrolled && input.continuation.workerRunning
  const stalled = input.continuation.failures >= STALLED_AFTER_FAILURES
  const open = streams.filter((s) => s.state !== 'complete')
  const permanent = open.some((s) => (s.state === 'failed' || s.state === 'partial') && s.errorCode !== null && !TRANSIENT_ERRORS.has(s.errorCode))
  const state: AccountSyncState = running ? 'running'
    : streams.length > 0 && streams.every((s) => s.state === 'never') ? 'never'
      : open.length === 0 ? 'complete'
        : permanent ? 'needs_attention'
          : active && !stalled ? 'continuing' : 'interrupted'
  const done = streams.flatMap((s) => s.state === 'complete' && s.lastCompletedAt ? [s.lastCompletedAt] : []).sort()
  const fills = input.fills
  const bounded = fills?.status === 'partial' && !!fills.reasonCode && !fills.reasonCode.endsWith('_in_progress')
  return {
    state,
    historyCoverage: !fills || fills.status === 'unavailable' ? 'none' : fills.status === 'complete' ? 'complete' : bounded ? 'bounded' : 'partial',
    historyCoverageReason: fills?.reasonCode ?? null,
    currentCoverage: !input.positions || input.positions.status === 'unavailable' ? 'none' : input.positions.status === 'complete' ? 'complete' : 'partial',
    currentComplete: streams.filter((s) => s.kind === 'current').every((s) => s.state === 'complete'),
    historyComplete: streams.filter((s) => s.kind === 'history').every((s) => s.state === 'complete'),
    lastSuccessAt: done.at(-1) ?? null,
    streams,
    continuation: { active, nextAttemptAt: active ? input.continuation.nextAttemptAt?.toISOString() ?? null : null, failures: input.continuation.failures },
  }
}
