import { and, eq, inArray, isNull, ne, or } from 'drizzle-orm'
import { Decimal } from 'decimal.js'
import type { Database } from '../../db/client.js'
import { jupiterPositionMarkets, solanaExecutionEvidence } from '../../db/schema.js'
import { jupiterPredictionProgram, type JupiterHistoryEvent } from '../jupiter/prediction.js'
import { decodeJupiterPredictionTransaction, finalizedTransaction, type DecodedJupiterInstruction } from './jupiter-program.js'

const micro = (value: string | null | undefined) => value == null ? null : new Decimal(value).div(1_000_000)
const same = (left: Decimal | null, right: string | null) => left !== null && right !== null && left.eq(right)

export type ChainVerification =
  | { status: 'verified'; slot: number; instructionIndex: number; blockTime: string | null; executionPrice?: string; executionNotional?: string; priceSource?: 'chain_notional' }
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
    const fee = micro(row.feeUsd)
    const kind = row.isBuy ? 'buy_fill' : 'sell_fill'
    const matches = decoded.filter((item) => item.kind === kind && item.orderId === row.orderId)
    if (matches.length > 1) return { status: 'mismatch', reason: 'ambiguous_instruction' }
    const match = matches[0]
    if (!match) return { status: 'not_found', reason: 'settlement_log_not_found' }
    if (match.owner !== owner || match.positionAccount !== row.positionPubkey
      || row.orderPubkey && match.orderAccount !== row.orderPubkey) return { status: 'mismatch', reason: 'owner_or_position_mismatch' }
    if (!same(contracts, match.contracts)) return { status: 'mismatch', reason: 'contracts_mismatch' }
    if (!match.notional) return { status: 'mismatch', reason: 'execution_notional_missing' }
    if (row.isYes == null || (match.side !== null && match.side !== (row.isYes ? 'yes' : 'no'))) {
      return { status: 'mismatch', reason: 'outcome_side_mismatch' }
    }
    const executionNotional = new Decimal(match.notional)
    if (executionNotional.lte(0) || !contracts?.gt(0) || executionNotional.gte(contracts)) {
      return { status: 'mismatch', reason: 'execution_notional_out_of_range' }
    }
    const executionPrice = executionNotional.div(contracts).toDecimalPlaces(18).toFixed()
    // The reported fee must equal the whole on-chain friction, so ledger cash equals the transferred amount.
    const chainFee = match.settlementAmount === null ? null : row.isBuy
      ? new Decimal(match.settlementAmount).minus(match.notional) : new Decimal(match.notional).minus(match.settlementAmount)
    if (fee === null || chainFee === null || !fee.eq(chainFee)) return { status: 'mismatch', reason: 'fee_mismatch' }
    if (!match.transferVerified) return { status: 'mismatch', reason: 'settlement_transfer_unverified' }
    return { status: 'verified', slot: 0, instructionIndex: match.instructionIndex, blockTime: null,
      executionPrice, executionNotional: executionNotional.toFixed(), priceSource: 'chain_notional' }
  }
  if (row.eventType === 'payout_claimed') {
    const matches = decoded.filter((item) => item.kind === 'payout_claimed' && item.positionAccount === row.positionPubkey)
    if (matches.length > 1) return { status: 'mismatch', reason: 'ambiguous_instruction' }
    const match = matches[0]
    if (!match) return { status: 'not_found', reason: 'payout_log_not_found' }
    if (match.owner !== owner || match.side !== null && match.side !== (row.isYes ? 'yes' : 'no')
      || !same(micro(row.contractsSettledMicro), match.contracts)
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
  const result = verifyJupiterHistoryRow(row, decoded)
  const reported = row.isYes == null ? null : row.isYes ? 'yes' : 'no'
  const conflict = await db.transaction(async (trx) => {
    await recordDecoded(trx, row.signature, tx.data.slot, tx.data.blockTime, decoded, 'unattributed')
    // A keeper transaction can batch other owners' instructions; an earlier generation attributed them to this
    // wallet. Instructions in a finalized transaction this wallet does not own return to unattributed.
    await trx.update(solanaExecutionEvidence).set({ attribution: 'unattributed', nativeMarket: null })
      .where(and(eq(solanaExecutionEvidence.signature, row.signature), eq(solanaExecutionEvidence.attribution, 'jupiter_history_attributed'),
        or(isNull(solanaExecutionEvidence.owner), ne(solanaExecutionEvidence.owner, row.ownerPubkey))))
    if (result.status !== 'verified' || !row.positionPubkey) return false
    // Lost-position rows can omit the side; it is then the side of the same position account, owner and market
    // recorded from an earlier verified fill. Without that identity the instruction stays unattributed.
    const known = reported ? null : (await trx.select().from(jupiterPositionMarkets)
      .where(eq(jupiterPositionMarkets.positionAccount, row.positionPubkey)).limit(1))[0]
    const side = reported ?? (row.eventType === 'position_lost' && known?.marketId === row.marketId && known.owner === row.ownerPubkey && (known.side === 'yes' || known.side === 'no') ? known.side : null)
    if (!side) return false
    const [prior] = await trx.select().from(solanaExecutionEvidence).where(and(
      eq(solanaExecutionEvidence.signature, row.signature),
      eq(solanaExecutionEvidence.instructionIndex, result.instructionIndex))).for('update').limit(1)
    if (prior?.attribution === 'jupiter_instruction_verified'
      && (prior.nativeMarket !== row.marketId || prior.side !== side)) return true
    await trx.insert(jupiterPositionMarkets).values({ positionAccount: row.positionPubkey, marketId: row.marketId,
      owner: row.ownerPubkey, side, source: 'jupiter_history', retrievedAt: new Date() }).onConflictDoNothing()
    const [identity] = await trx.select().from(jupiterPositionMarkets)
      .where(eq(jupiterPositionMarkets.positionAccount, row.positionPubkey)).limit(1)
    if (!identity || identity.marketId !== row.marketId || identity.owner !== row.ownerPubkey || identity.side !== side) return true
    const matched = decoded.filter((item) => item.instructionIndex === result.instructionIndex)
    await recordDecoded(trx, row.signature, tx.data.slot, tx.data.blockTime, matched, 'jupiter_instruction_verified',
      { marketId: row.marketId, side })
    const [recorded] = await trx.select().from(solanaExecutionEvidence).where(and(
      eq(solanaExecutionEvidence.signature, row.signature), eq(solanaExecutionEvidence.instructionIndex, result.instructionIndex))).limit(1)
    return recorded?.nativeMarket !== row.marketId || recorded.side !== side
  })
  if (conflict) return { status: 'mismatch', reason: 'conflicting_market_attribution' }
  return result.status === 'verified'
    ? { ...result, slot: tx.data.slot, blockTime: tx.data.blockTime ? new Date(tx.data.blockTime * 1000).toISOString() : null } : result
}

/** Persists decoded settlement instructions. Idempotent on signature and instruction index. */
export async function recordDecoded(db: Pick<Database, 'insert' | 'update'>, signature: string, slot: number, blockTime: number | null,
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
    await db.update(solanaExecutionEvidence).set({ nativeMarket: market.marketId, attribution, transferVerified: true, side: market.side, retrievedAt: new Date() })
      .where(and(eq(solanaExecutionEvidence.signature, signature), inArray(solanaExecutionEvidence.instructionIndex, rows.map((item) => item.instructionIndex)),
        inArray(solanaExecutionEvidence.attribution, ['unattributed', 'jupiter_history_attributed'])))
  }
  return inserted.length
}
