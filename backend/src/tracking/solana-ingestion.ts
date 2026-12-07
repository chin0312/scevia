import { portfolios } from '../db/schema.js'
import { and, asc, eq, inArray, isNull, lte, sql } from 'drizzle-orm'
import type { Database } from '../db/client.js'
import { accountTracking, providerAccounts, solanaExecutionEvidence, solanaIngestionCheckpoints, solanaIngestionFailures } from '../db/schema.js'
import { jupiterPredictionProgram } from '../providers/jupiter/prediction.js'
import { decodeJupiterPredictionTransaction, finalizedTransaction } from '../providers/solana/jupiter-program.js'
import { recordDecoded } from '../providers/solana/evidence.js'
import type { HeliusTransactions } from '../providers/solana/helius.js'

const backfillIntervalMs = 5 * 60_000
const maxBackoffMs = 60 * 60_000
const backoff = (failures: number) => Math.min(maxBackoffMs, 30_000 * 2 ** Math.min(failures, 10))
const scopeFor = (address: string) => 'jupiter_wallet:' + address

type Source = Pick<HeliusTransactions, 'transaction' | 'signaturesForAddress' | 'finalizedSlot'>

export type StreamState = { status: 'disabled' | 'connecting' | 'subscribed' | 'reconnecting'; heartbeatAt: string | null; subscriptions: number }

/**
 * Finalized Solana ingestion for tracked Jupiter wallets.
 *
 * - Checkpoints: one row per wallet with the last processed finalized slot. A new wallet starts at the current
 *   finalized slot; its earlier history comes from the Jupiter account history pass, which is chain-verified.
 * - Backfill: `getTransactionsForAddress` from the checkpoint slot inclusively with a durable cursor, ascending, so downtime and dropped
 *   WebSocket notifications are recovered.
 * - Stream: finalized `logsSubscribe` per wallet; each notification is processed like a backfill row.
 * - Deduplication: a signature already decoded is not fetched again.
 * - Failure recovery: a signature that cannot be fetched or decoded is recorded with exponential backoff and
 *   retried; the checkpoint never advances past it silently.
 * - Credits: every Helius call is charged to the durable `helius` budget.
 * A wallet transaction that touches the Jupiter Prediction program makes that account's history sync due now.
 */
export class SolanaWalletIngestion {
  readonly stream: StreamState = { status: 'disabled', heartbeatAt: null, subscriptions: 0 }

  constructor(private readonly db: Database, private readonly source: Source, private readonly accountIds: readonly string[]) {}

  private async wallets() {
    if (!this.accountIds.length) return []
    return this.db.select({ id: providerAccounts.id, address: providerAccounts.externalAccountId }).from(providerAccounts)
      .innerJoin(portfolios, eq(portfolios.id, providerAccounts.portfolioId))
      .where(and(inArray(providerAccounts.id, [...this.accountIds]), eq(providerAccounts.providerCode, 'jupiter'),
        eq(providerAccounts.kind, 'public_wallet'), isNull(providerAccounts.disabledAt), isNull(portfolios.archivedAt)))
  }

  /** Ensures a checkpoint per tracked wallet. */
  async initialize(signal: AbortSignal) {
    const wallets = await this.wallets()
    if (!wallets.length) return wallets
    const existing = new Set((await this.db.select({ scope: solanaIngestionCheckpoints.scope }).from(solanaIngestionCheckpoints)
      .where(inArray(solanaIngestionCheckpoints.scope, wallets.map((row) => scopeFor(row.address))))).map((row) => row.scope))
    const missing = wallets.filter((row) => !existing.has(scopeFor(row.address)))
    if (missing.length) {
      const slot = await this.source.finalizedSlot(signal)
      await this.db.insert(solanaIngestionCheckpoints).values(missing.map((row) => ({ scope: scopeFor(row.address), address: row.address,
        lastSlot: slot, backfillFromSlot: slot }))).onConflictDoNothing()
    }
    return wallets
  }

  /** Fetches, decodes and stores one finalized signature. Returns whether it touched the Jupiter Prediction program. */
  async process(signature: string, scope: string, signal: AbortSignal) {
    const [known] = await this.db.select({ id: solanaExecutionEvidence.id }).from(solanaExecutionEvidence)
      .where(eq(solanaExecutionEvidence.signature, signature)).limit(1)
    if (known) return { jupiter: true, duplicate: true }
    try {
      const raw = await this.source.transaction(signature, signal)
      if (raw === null) throw new Error('transaction_not_finalized')
      const tx = finalizedTransaction.parse(raw)
      if (!tx.transaction.signatures.includes(signature)) throw new Error('transaction_signature_mismatch')
      const touches = tx.transaction.message.instructions.some((item) => item.programId === jupiterPredictionProgram)
      if (touches) await recordDecoded(this.db, signature, tx.slot, tx.blockTime, decodeJupiterPredictionTransaction(tx), 'unattributed')
      await this.db.update(solanaIngestionFailures).set({ resolvedAt: new Date() })
        .where(and(eq(solanaIngestionFailures.signature, signature), eq(solanaIngestionFailures.scope, scope), isNull(solanaIngestionFailures.resolvedAt)))
      return { jupiter: touches, duplicate: false }
    } catch (error) {
      const code = error instanceof Error && /^[a-z_]{1,48}$/.test(error.message) ? error.message : 'transaction_decode_failed'
      const [row] = await this.db.insert(solanaIngestionFailures).values({ signature, scope, lastError: code,
        nextAttemptAt: new Date(Date.now() + backoff(0)) }).onConflictDoUpdate({
        target: [solanaIngestionFailures.signature, solanaIngestionFailures.scope],
        set: { attempts: sql`${solanaIngestionFailures.attempts} + 1`, lastError: code, resolvedAt: null,
          nextAttemptAt: sql`now() + make_interval(secs => least(${maxBackoffMs / 1000}, 30 * power(2, least(${solanaIngestionFailures.attempts}, 10))))` },
      }).returning({ attempts: solanaIngestionFailures.attempts })
      return { jupiter: false, duplicate: false, failed: code, attempts: row?.attempts ?? 1 }
    }
  }

  private async markDue(address: string) {
    const [account] = await this.db.select({ id: providerAccounts.id }).from(providerAccounts)
      .where(and(eq(providerAccounts.externalAccountId, address), eq(providerAccounts.providerCode, 'jupiter'),
        inArray(providerAccounts.id, [...this.accountIds]))).limit(1)
    if (account) await this.db.update(accountTracking).set({ nextAttemptAt: new Date() })
      .where(and(eq(accountTracking.accountId, account.id), inArray(accountTracking.scope, ['current', 'history']), isNull(accountTracking.leaseToken)))
  }

  /** One backfill step for the most overdue wallet checkpoint. */
  async backfill(signal: AbortSignal, now = new Date()) {
    await this.initialize(signal)
    const [checkpoint] = await this.db.select().from(solanaIngestionCheckpoints)
      .where(and(lte(solanaIngestionCheckpoints.nextAttemptAt, now), sql`${solanaIngestionCheckpoints.scope} like 'jupiter_wallet:%'`,
        inArray(solanaIngestionCheckpoints.address, (await this.wallets()).map((row) => row.address))))
      .orderBy(asc(solanaIngestionCheckpoints.nextAttemptAt)).limit(1)
    if (!checkpoint) return null
    try {
      let token = checkpoint.backfillCursor
      const fromSlot = token ? checkpoint.backfillFromSlot : checkpoint.lastSlot
      let slot = checkpoint.lastSlot
      let signature = checkpoint.lastSignature
      let processed = 0
      let activity = false
      let blocked = false
      for (let page = 0; page < 5 && !blocked; page++) {
        const result = await this.source.signaturesForAddress(checkpoint.address, { fromSlot, paginationToken: token, limit: 100 }, signal)
        for (const row of result.rows) {
          if (!row.err) {
            const outcome = await this.process(row.signature, checkpoint.scope, signal)
            if ('failed' in outcome) { blocked = true; break }
            processed++
            activity ||= outcome.jupiter && !outcome.duplicate
          }
          if (slot === null || row.slot >= slot) { slot = row.slot; signature = row.signature }
        }
        if (blocked) break
        if (token && token === result.paginationToken) throw new Error('solana_backfill_cursor_stalled')
        token = result.paginationToken
        if (!token) break
      }
      if (activity) await this.markDue(checkpoint.address)
      // An incomplete page is retried from its start. Reading the frontier slot inclusively covers a
      // late-indexed signature at the same slot without relying on signature ordering.
      await this.db.update(solanaIngestionCheckpoints).set({ lastSlot: slot, lastSignature: signature,
        backfillFromSlot: token ? fromSlot : slot, backfillCursor: token, lastSuccessAt: new Date(),
        failures: 0, nextAttemptAt: new Date(Date.now() + (blocked ? backoff(0) : token ? 1_000 : backfillIntervalMs)), updatedAt: new Date() })
        .where(eq(solanaIngestionCheckpoints.scope, checkpoint.scope))
      return { scope: checkpoint.scope, processed, activity, blocked, slot }
    } catch (error) {
      await this.db.update(solanaIngestionCheckpoints).set({ failures: checkpoint.failures + 1,
        nextAttemptAt: new Date(Date.now() + backoff(checkpoint.failures + 1)), updatedAt: new Date() })
        .where(eq(solanaIngestionCheckpoints.scope, checkpoint.scope))
      throw error
    }
  }

  /** Retries due failed signatures. */
  async retryFailures(signal: AbortSignal, now = new Date()) {
    const scopes = (await this.wallets()).map((row) => scopeFor(row.address))
    if (!scopes.length) return { due: 0, resolved: 0 }
    const due = await this.db.select().from(solanaIngestionFailures)
      .where(and(inArray(solanaIngestionFailures.scope, scopes), isNull(solanaIngestionFailures.resolvedAt), lte(solanaIngestionFailures.nextAttemptAt, now))).limit(10)
    let resolved = 0
    for (const row of due) {
      const outcome = await this.process(row.signature, row.scope, signal)
      if (!('failed' in outcome)) {
        resolved++
        if (outcome.jupiter && row.scope.startsWith('jupiter_wallet:')) await this.markDue(row.scope.slice('jupiter_wallet:'.length))
      }
    }
    return { due: due.length, resolved }
  }

  /**
   * Finalized `logsSubscribe` for every tracked wallet over one Helius WebSocket, reconnecting with backoff.
   * The URL carries the key and is never logged.
   */
  async runStream(key: string, signal: AbortSignal, log: (code: string) => void) {
    let attempt = 0
    while (!signal.aborted) {
      const wallets = await this.initialize(signal).catch(() => [])
      if (!wallets.length) { await sleep(5_000, signal); continue }
      this.stream.status = attempt ? 'reconnecting' : 'connecting'
      const closed = await new Promise<string>((resolve) => {
        const socket = new WebSocket('wss://mainnet.helius-rpc.com/?' + new URLSearchParams({ 'api-key': key }))
        const ids = new Map<number, string>()
        const subscriptions = new Map<number, string>()
        let ping: ReturnType<typeof setInterval> | undefined
        const stop = () => socket.close()
        signal.addEventListener('abort', stop, { once: true })
        socket.addEventListener('open', () => {
          wallets.forEach((wallet, index) => {
            ids.set(index + 1, wallet.address)
            socket.send(JSON.stringify({ jsonrpc: '2.0', id: index + 1, method: 'logsSubscribe',
              params: [{ mentions: [wallet.address] }, { commitment: 'finalized' }] }))
          })
          ping = setInterval(() => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'getHealth' })), 30_000)
        })
        const roster = wallets.map((wallet) => wallet.address).sort().join(',')
        const checkRoster = setInterval(() => {
          void this.wallets().then((current) => {
            if (current.map((wallet) => wallet.address).sort().join(',') !== roster) socket.close()
          }).catch(() => log('solana_stream_roster_unavailable'))
        }, 5_000)
        socket.addEventListener('message', (event) => {
          let message: { id?: number; result?: unknown; method?: string; params?: { subscription?: number; result?: { value?: { signature?: string; err?: unknown } } } }
          try { message = JSON.parse(String(event.data)) } catch { return }
          this.stream.heartbeatAt = new Date().toISOString()
          if (typeof message.id === 'number' && typeof message.result === 'number' && ids.has(message.id)) {
            subscriptions.set(message.result, ids.get(message.id)!)
            this.stream.subscriptions = subscriptions.size
            if (subscriptions.size === wallets.length) { this.stream.status = 'subscribed'; attempt = 0 }
            return
          }
          const value = message.method === 'logsNotification' ? message.params?.result?.value : undefined
          const address = message.params?.subscription !== undefined ? subscriptions.get(message.params.subscription) : undefined
          if (!value?.signature || value.err || !address || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value.signature)) return
          void this.wallets().then((current) => current.some((wallet) => wallet.address === address)
            ? this.process(value.signature!, scopeFor(address), signal) : null)
            .then(async (outcome) => { if (outcome?.jupiter && !outcome.duplicate) await this.markDue(address) })
            .catch(() => log('solana_stream_processing_failed'))
        })
        socket.addEventListener('error', () => log('solana_stream_error'))
        socket.addEventListener('close', () => {
          clearInterval(ping)
          clearInterval(checkRoster)
          signal.removeEventListener('abort', stop)
          this.stream.subscriptions = 0
          resolve('closed')
        })
      })
      if (signal.aborted) break
      log('solana_stream_' + closed)
      attempt++
      await sleep(Math.min(60_000, 1_000 * 2 ** Math.min(attempt, 6)), signal)
    }
    this.stream.status = 'disabled'
  }

  async status() {
    const wallets = await this.wallets()
    const checkpoints = wallets.length ? await this.db.select().from(solanaIngestionCheckpoints)
      .where(inArray(solanaIngestionCheckpoints.address, wallets.map((row) => row.address))) : []
    const [failures] = await this.db.select({ open: sql<number>`count(*) filter (where ${solanaIngestionFailures.resolvedAt} is null)::int`,
      resolved: sql<number>`count(*) filter (where ${solanaIngestionFailures.resolvedAt} is not null)::int` }).from(solanaIngestionFailures)
    return { stream: this.stream, wallets: checkpoints.map((row) => ({ scope: row.scope.replace(/:.+$/, ''), lastSlot: row.lastSlot,
      lastSuccessAt: row.lastSuccessAt?.toISOString() ?? null, failures: row.failures, nextAttemptAt: row.nextAttemptAt.toISOString() })),
    failures: failures ?? { open: 0, resolved: 0 } }
  }
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
  })
}
