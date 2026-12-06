import { and, eq, inArray, sql } from 'drizzle-orm'
import { Decimal } from 'decimal.js'
import type { Database } from '../../db/client.js'
import { jupiterPositionMarkets, solanaExecutionEvidence } from '../../db/schema.js'
import { jupiterPredictionProgram, type JupiterHistoryEvent } from '../jupiter/prediction.js'
import { decodeJupiterPredictionTransaction, finalizedTransaction, type DecodedJupiterInstruction } from './jupiter-program.js'

const micro = (value: string | null | undefined) => value == null ? null : new Decimal(value).div(1_000_000)
const same = (left: Decimal | null, right: string | null) => left !== null && right !== null && left.eq(right)

export type ChainVerification =
  | { status: 'verified'; slot: number; instructionIndex: number; blockTime: string | null; executionPrice?: string; priceSource?: 'chain_notional' }
  | { status: 'mismatch' | 'not_found' | 'not_finalized'; reason: string }

/**
 * Matches one Jupiter-reported history row against its finalized transaction. A fill is verified only when the
 * settlement log in the same program instruction has the same order id, owner, position, contracts, notional
 * and fee, and its JUPUSD settlement amount moved in an exact SPL transfer. A payout must match owner,
 * position, contracts and amount with a verified transfer. A lost position must match owner and position and
 * move no tokens.
 */
export function verifyJupiterHistoryRow(row: JupiterHistoryEvent, decoded: DecodedJupiterInstruction[]): ChainVerification {
  const owner = row.ownerPubkey
  if (row.eventType === 'order_filled') {
    const contracts = micro(row.filledContractsMicro)
    const price = micro(row.avgFillPriceUsd)
    const fee = micro(row.feeUsd)
    const kind = row.isBuy ? 'buy_fill' : 'sell_fill'
    const match = decoded.find((item) => item.kind === kind && item.orderId === row.orderId)
    if (!match) return { status: 'not_found', reason: 'settlement_log_not_found' }
    if (match.owner !== owner || match.positionAccount !== row.positionPubkey) return { status: 'mismatch', reason: 'owner_or_position_mismatch' }
    if (!same(contracts, match.contracts)) return { status: 'mismatch', reason: 'contracts_mismatch' }
    if (!match.notional) return { status: 'mismatch', reason: 'execution_notional_missing' }
    // Jupiter's average price is rounded to micro-dollars. The chain notional is authoritative; its per-contract price
    // is used only when it is an exact decimal, so quantity × price reproduces the settled notional.
    let executionPrice: string | undefined
    if (!price || !contracts!.mul(price).eq(match.notional)) {
      const exact = new Decimal(match.notional).div(contracts!).toDecimalPlaces(18)
      if (!exact.mul(contracts!).eq(match.notional)) return { status: 'mismatch', reason: 'execution_price_not_exact' }
      executionPrice = exact.toFixed()
    }
    // The reported fee must equal the whole on-chain friction, so ledger cash equals the transferred amount.
    const chainFee = match.settlementAmount === null ? null : row.isBuy
      ? new Decimal(match.settlementAmount).minus(match.notional) : new Decimal(match.notional).minus(match.settlementAmount)
    if (fee === null || chainFee === null || !fee.eq(chainFee)) return { status: 'mismatch', reason: 'fee_mismatch' }
    if (!match.transferVerified) return { status: 'mismatch', reason: 'settlement_transfer_unverified' }
    return { status: 'verified', slot: 0, instructionIndex: match.instructionIndex, blockTime: null,
      ...(executionPrice ? { executionPrice, priceSource: 'chain_notional' as const } : {}) }
  }
  if (row.eventType === 'payout_claimed') {
    const match = decoded.find((item) => item.kind === 'payout_claimed' && item.positionAccount === row.positionPubkey)
    if (!match) return { status: 'not_found', reason: 'payout_log_not_found' }
    if (match.owner !== owner || !same(micro(row.contractsSettledMicro), match.contracts)
      || !same(micro(row.payoutAmountUsd), match.settlementAmount)) return { status: 'mismatch', reason: 'payout_mismatch' }
    if (!match.transferVerified) return { status: 'mismatch', reason: 'payout_transfer_unverified' }
    return { status: 'verified', slot: 0, instructionIndex: match.instructionIndex, blockTime: null }
  }
  if (row.eventType === 'position_lost') {
    const match = decoded.find((item) => item.kind === 'lost_position_closed' && item.positionAccount === row.positionPubkey)
    if (!match) return { status: 'not_found', reason: 'lost_position_log_not_found' }
    if (match.owner !== owner || !match.transferVerified) return { status: 'mismatch', reason: 'lost_position_mismatch' }
    return { status: 'verified', slot: 0, instructionIndex: match.instructionIndex, blockTime: null }
  }
  return { status: 'not_found', reason: 'unsupported_event_type' }
}

/** Fetches, decodes, persists and verifies the finalized transaction behind one history row. */
export async function verifyAndRecord(db: Database, source: { transaction(sig: string, signal: AbortSignal): Promise<unknown | null> },
  row: JupiterHistoryEvent, signal: AbortSignal): Promise<ChainVerification> {
  const raw = await source.transaction(row.signature, signal)
  if (raw === null) return { status: 'not_finalized', reason: 'transaction_not_finalized' }
  const tx = finalizedTransaction.safeParse(raw)
  if (!tx.success) return { status: 'mismatch', reason: 'transaction_shape_invalid' }
  if (!tx.data.transaction.signatures.includes(row.signature)) return { status: 'mismatch', reason: 'signature_mismatch' }
  if (String(tx.data.slot) !== row.slot) return { status: 'mismatch', reason: 'slot_mismatch' }
  const decoded = decodeJupiterPredictionTransaction(tx.data)
  await recordDecoded(db, row.signature, tx.data.slot, tx.data.blockTime, decoded, 'jupiter_history_attributed',
    { marketId: row.marketId, side: row.isYes == null ? null : row.isYes ? 'yes' : 'no' })
  const result = verifyJupiterHistoryRow(row, decoded)
  if (row.positionPubkey) {
    await db.insert(jupiterPositionMarkets).values({ positionAccount: row.positionPubkey, marketId: row.marketId, owner: row.ownerPubkey,
      side: row.isYes == null ? null : row.isYes ? 'yes' : 'no', source: 'jupiter_history', retrievedAt: new Date() }).onConflictDoNothing()
  }
  return result.status === 'verified'
    ? { ...result, slot: tx.data.slot, blockTime: tx.data.blockTime ? new Date(tx.data.blockTime * 1000).toISOString() : null } : result
}

/** Persists decoded settlement instructions. Idempotent on signature and instruction index. */
export async function recordDecoded(db: Database, signature: string, slot: number, blockTime: number | null,
  decoded: DecodedJupiterInstruction[], attribution: string, market?: { marketId: string; side: 'yes' | 'no' | null }) {
  const rows = decoded.filter((item) => item.kind !== 'unsupported')
  if (!rows.length) return 0
  const inserted = await db.insert(solanaExecutionEvidence).values(rows.map((item) => ({
    signature, instructionIndex: item.instructionIndex, slot, blockTime: blockTime ? new Date(blockTime * 1000) : null, retrievedAt: new Date(),
    program: jupiterPredictionProgram, kind: item.kind, orderId: item.orderId, owner: item.owner, positionAccount: item.positionAccount,
    nativeMarket: market?.marketId ?? null, attribution: market ? attribution : 'unattributed', side: item.side ?? market?.side ?? null,
    settlementMint: item.settlementMint, contracts: item.contracts, price: item.price, notional: item.notional, fee: item.fee,
    integratorFee: item.integratorFee, protocolFee: item.protocolFee, settlementAmount: item.settlementAmount,
    transferVerified: item.transferVerified, payload: { instruction: item.instruction, orderAccount: item.orderAccount, marketHash: item.marketHash },
  }))).onConflictDoNothing().returning({ id: solanaExecutionEvidence.id })
  if (market) {
    // A later attribution upgrades an earlier unattributed decode of the same instruction.
    await db.update(solanaExecutionEvidence).set({ nativeMarket: market.marketId, attribution, side: sql`coalesce(${solanaExecutionEvidence.side}, ${market.side})` })
      .where(and(eq(solanaExecutionEvidence.signature, signature), inArray(solanaExecutionEvidence.instructionIndex, rows.map((item) => item.instructionIndex)),
        eq(solanaExecutionEvidence.attribution, 'unattributed')))
  }
  return inserted.length
}
