import { z } from 'zod'
import { baseUnits, resolutionPayout, resolutionRate, type PolygonPositionLedger, type PositionResolution } from './position-ledger.js'

/* Verified Polymarket position conversions and settlements, from a wallet's own Polygon ledger movements:
   - REDEEM: every outcome token that leaves the wallet is resolved on its ledger, and the collateral that reaches the
     wallet equals exactly the ledger's payout for those quantities.
   - SPLIT / MERGE: the wallet gains (loses) equal quantities of both outcomes of one condition for exactly that much
     collateral.
   A transaction that doesn't match exactly stays unreconciled provider activity. */

const units = z.string().regex(/^\d{1,40}\.\d{6}$/)
const hash = z.string().regex(/^0x[0-9a-f]{64}$/)
const token = z.string().regex(/^\d{1,78}$/)
const condition = z.string().regex(/^0x[0-9a-f]{64}$/)
const collateralAsset = z.enum(['PUSD', 'USDC.e'])

export const resolutionEvidenceSchema = z.object({
  ledger: z.enum(['ctf', 'pm']), token, condition, outcomeIndex: z.number().int().min(0).max(255),
  numerator: z.string().regex(/^\d{1,40}$/), denominator: z.string().regex(/^[1-9]\d{0,39}$/), rate: z.string().regex(/^(0|1)(\.\d{1,40})?$/),
  resolvedBlock: z.string().regex(/^\d{1,20}$/), resolvedBlockHash: hash, resolvedAt: z.string().datetime(),
}).strict()
export type ResolutionEvidence = z.infer<typeof resolutionEvidenceSchema>

export const positionTransactionSchema = z.union([
  z.object({ status: z.literal('verified'), kind: z.literal('redeem'), transactionHash: hash, blockNumber: z.string().regex(/^\d{1,20}$/), blockHash: hash,
    occurredAt: z.string().datetime(), collateral: collateralAsset.nullable(), received: units,
    legs: z.array(z.object({ quantity: units, payout: units, resolution: resolutionEvidenceSchema }).strict()).min(1).max(64) }).strict(),
  z.object({ status: z.literal('verified'), kind: z.enum(['split', 'merge']), transactionHash: hash, blockNumber: z.string().regex(/^\d{1,20}$/), blockHash: hash,
    occurredAt: z.string().datetime(), collateral: collateralAsset, ledger: z.enum(['ctf', 'pm']), condition,
    primary: token, counter: token, quantity: units }).strict(),
  z.object({ status: z.literal('verified'), kind: z.enum(['deposit', 'withdrawal']), transactionHash: hash, blockNumber: z.string().regex(/^\d{1,20}$/), blockHash: hash,
    occurredAt: z.string().datetime(), collateral: collateralAsset, amount: units }).strict(),
  z.object({ status: z.enum(['not_finalized', 'failed']), reason: z.string().regex(/^[a-z0-9_]{1,64}$/) }).strict(),
])
export type PositionTransactionEvidence = z.infer<typeof positionTransactionSchema>

export function resolutionEvidence(resolution: Extract<PositionResolution, { status: 'resolved' }>): ResolutionEvidence | null {
  const rate = resolutionRate(resolution)
  if (rate === null) return null
  const { status: _status, ...rest } = resolution
  return { ...rest, rate }
}

/** One REDEEM, SPLIT or MERGE transaction of `wallet`, verified against its finalized receipt and the ledgers' results.
 *  `conditions` are the provider's condition ids for the transaction: candidates only, each confirmed on chain. */
export async function verifyPositionTransaction(ledger: PolygonPositionLedger, wallet: string, transaction: string, type: 'REDEEM' | 'SPLIT' | 'MERGE' | 'DEPOSIT' | 'WITHDRAWAL',
  conditions: readonly string[], finalized: { number: bigint; hash: string }, signal: AbortSignal, reportedAmount?: string): Promise<PositionTransactionEvidence> {
  const movements = await ledger.movements(wallet, transaction, finalized, signal)
  if (movements.status !== 'verified') return movements
  const base = { status: 'verified' as const, transactionHash: movements.transactionHash, blockNumber: movements.blockNumber,
    blockHash: movements.blockHash, occurredAt: movements.occurredAt }
  if (movements.collateral.length > 1) return { status: 'failed', reason: 'polygon_collateral_movement_ambiguous' }
  const collateral = movements.collateral[0]
  if (type === 'DEPOSIT' || type === 'WITHDRAWAL') {
    // Collateral that enters (leaves) the wallet with no outcome tokens moving; the provider's amount must agree to
    // the share unit (it reports a float).
    const deposit = type === 'DEPOSIT'
    if (movements.tokens.length || !collateral || (BigInt(collateral.units) > 0n) !== deposit) return { status: 'failed', reason: 'polygon_cash_movement_unexpected' }
    const amount = BigInt(collateral.units) < 0n ? -BigInt(collateral.units) : BigInt(collateral.units)
    const reported = reportedAmount === undefined ? null : Math.round(Number(reportedAmount) * 1_000_000)
    if (reported === null || !Number.isSafeInteger(reported) || Math.abs(reported - Number(amount)) > 1) return { status: 'failed', reason: 'polygon_cash_amount_mismatch' }
    return { ...base, kind: deposit ? 'deposit' : 'withdrawal', collateral: collateral.asset, amount: baseUnits(amount) }
  }
  if (type === 'REDEEM') {
    if (!movements.tokens.length || movements.tokens.some((item) => BigInt(item.units) >= 0n)) return { status: 'failed', reason: 'polygon_redemption_movement_unexpected' }
    if (collateral && BigInt(collateral.units) <= 0n) return { status: 'failed', reason: 'polygon_redemption_movement_unexpected' }
    const legs: { quantity: string; payout: string; resolution: ResolutionEvidence }[] = []
    let paid = 0n
    for (const item of movements.tokens) {
      const resolution = await ledger.resolution(item.ledger, item.token, conditions, finalized, signal)
      if (resolution.status === 'unresolved') return { status: 'failed', reason: 'polygon_redeemed_position_unresolved' }
      if (resolution.status === 'failed') return resolution
      const burned = -BigInt(item.units)
      const payout = resolutionPayout(resolution, burned)
      const evidence = resolutionEvidence(resolution)
      if (payout === null || evidence === null) return { status: 'failed', reason: 'polygon_redemption_rounding_unverified' }
      paid += payout
      legs.push({ quantity: baseUnits(burned), payout: baseUnits(payout), resolution: evidence })
    }
    if (paid !== (collateral ? BigInt(collateral.units) : 0n)) return { status: 'failed', reason: 'polygon_redemption_payout_mismatch' }
    return { ...base, kind: 'redeem', collateral: collateral?.asset ?? null, received: baseUnits(paid), legs }
  }
  const split = type === 'SPLIT'
  const [first, second] = movements.tokens
  if (movements.tokens.length !== 2 || !first || !second || first.ledger !== second.ledger || first.units !== second.units
    || (BigInt(first.units) > 0n) !== split || !collateral || BigInt(collateral.units) !== -BigInt(first.units)) {
    return { status: 'failed', reason: 'polygon_complete_set_movement_unexpected' }
  }
  const outcomes = await Promise.all([first, second].map((item) => ledger.outcome(item.ledger, item.token, conditions, finalized, signal)))
  const [a, b] = outcomes
  if (!a || !b || a.condition !== b.condition || new Set([a.outcomeIndex, b.outcomeIndex]).size !== 2 || Math.max(a.outcomeIndex, b.outcomeIndex) !== 1) {
    return { status: 'failed', reason: 'polygon_complete_set_outcomes_unverified' }
  }
  const [primary, counter] = a.outcomeIndex === 0 ? [first, second] : [second, first]
  const quantity = BigInt(first.units) < 0n ? -BigInt(first.units) : BigInt(first.units)
  return { ...base, kind: split ? 'split' : 'merge', collateral: collateral.asset, ledger: first.ledger, condition: a.condition,
    primary: primary.token, counter: counter.token, quantity: baseUnits(quantity) }
}
