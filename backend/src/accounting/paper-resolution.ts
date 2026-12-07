import { Decimal } from 'decimal.js'
import { and, eq, inArray } from 'drizzle-orm'
import type { Database } from '../db/client.js'
import { instruments, markets } from '../db/schema.js'
import { canonicalInstrumentKeys, instrumentKey } from '../analytics/scope.js'
import { conflictingResolution, verifiedBinaryResolution, lifecycleAt } from '../tracking/lifecycle.js'
import { digest } from './decisions.js'
import type { Evidence, FinancialObservation } from './model.js'

export async function paperResolutionEvidence(db: Pick<Database, 'select'>, evidence: Evidence[], cutoff: string): Promise<Evidence[]> {
  const verified = canonicalInstrumentKeys(evidence, cutoff)
  const positions = new Map<string, FinancialObservation>()
  for (const { observation: row, unresolvedReason } of evidence) {
    if (!unresolvedReason && row.instrument && row.timestamp <= cutoff &&
      ['buy', 'opening_position'].includes(row.type) && verified.has(instrumentKey(row, row.instrument))) {
      positions.set(JSON.stringify([row.venue, row.account, row.asset, row.instrument]), row)
    }
  }
  if (!positions.size) return []
  const catalog = await db.select({ instrument: instruments.id, native: instruments.externalId, market: markets.id,
    venue: markets.providerCode, asset: instruments.settlementAssetCode, marketAsset: markets.settlementAssetCode })
    .from(instruments).innerJoin(markets, eq(markets.id, instruments.marketId))
    .where(inArray(instruments.id, [...new Set([...positions.values()].map((row) => row.instrument!))]))
  const lookup = new Map(catalog.map((row) => [row.instrument, row]))
  const journal = await lifecycleAt(db, [...new Set(catalog.map((row) => row.market))], cutoff)
  const result: Evidence[] = []
  const posted = new Map(evidence.flatMap(({ observation }) => observation.type === 'settlement'
    && observation.id?.startsWith('paper-resolution:') && observation.timestamp <= cutoff ? [[observation.id, observation] as const] : []))
  for (const [identity, position] of positions) {
    const leg = lookup.get(position.instrument!)
    if (!leg || leg.venue !== position.venue || leg.asset !== position.asset || leg.marketAsset !== position.asset) continue
    const rows = journal.get(leg.market) ?? []
    const firstTerminal = rows.find((row) => row.lifecycle === 'closed' || row.lifecycle === 'resolved')
    const firstResolved = rows.find((row) => row.lifecycle === 'resolved')
    const proof = verifiedBinaryResolution(rows, leg.venue, cutoff)
    const winner = proof?.resolution?.winningInstrument
    const [winningLeg] = winner ? await db.select({ id: instruments.id }).from(instruments)
      .where(and(eq(instruments.marketId, leg.market), eq(instruments.externalId, winner),
        eq(instruments.settlementAssetCode, position.asset))).limit(1) : []
    const id = 'paper-resolution:' + digest(identity)
    const common = { venue: position.venue, account: position.account, asset: position.asset, instrument: position.instrument,
      canonicalInstrumentId: position.instrument!, quantity: null, amount: null, fee: null, feeAsset: null }
    const settled = posted.get(id)
    if (settled) {
      const original = rows.find((row) => row.revision === settled.resolutionEvidenceRevision)
      let conflicting: typeof rows[number] | undefined
      let lastContrary: typeof rows[number]['resolution'] = null
      for (const row of rows) {
        if (row.retrievedAt.toISOString() < settled.timestamp) continue
        const differs = conflictingResolution(original?.resolution, row.resolution)
        if (row.conflict || (differs && (!lastContrary || conflictingResolution(lastContrary, row.resolution)))) conflicting = row
        if (row.resolution) lastContrary = differs || row.conflict ? row.resolution : null
      }
      const upheld = conflicting && evidence.some(({ observation, unresolvedReason }) =>
        !unresolvedReason && observation.type === 'paper_resolution_review' && observation.relatedEventId === id
        && observation.venue === settled.venue && observation.account === settled.account && observation.timestamp <= cutoff
        && observation.paperResolutionReview?.conflictRevision === conflicting.revision
        && !rows.some((row) => row.retrievedAt.toISOString() > observation.timestamp
          && (row.conflict || conflictingResolution(
            rows.find((proof) => proof.revision === observation.paperResolutionReview?.corroboratingRevision)?.resolution, row.resolution))))
      if (conflicting && !upheld) result.push({ batchId: id + ':review', row: 1, acquisition: 'paper',
        unresolvedReason: 'paper_posted_resolution_requires_review', observation: {
          ...common, id: id + ':review', timestamp: conflicting.retrievedAt.toISOString(), type: 'unresolved_activity',
          sequence: null, price: null, relatedEventId: id, resolutionEvidenceRevision: conflicting.revision,
        } })
      continue
    }
    if (proof?.resolution && winningLeg) {
      const timestamp = [proof.retrievedAt.toISOString(), proof.resolution.knownAt].sort().at(-1)!
      result.push({ batchId: id, row: 1, acquisition: 'paper', observation: { ...common, id, timestamp, sequence: 1,
        type: 'settlement', price: leg.native === winner ? '1' : '0', resolutionEvidenceRevision: proof.revision,
        simulatedResolution: { effect: 'entitlement', timing: 'at_resolution_evidence' } } })
      result.push({ batchId: id, row: 2, acquisition: 'paper', observation: { ...common, id: id + ':credit', timestamp, sequence: 2,
        type: 'redemption', price: null, entitlementId: id, resolutionEvidenceRevision: proof.revision,
        simulatedResolution: { effect: 'payout', timing: 'at_resolution_evidence' } } })
    } else if (firstResolved || firstTerminal) {
      const terminal = firstResolved ?? firstTerminal!
      result.push({ batchId: id, row: 1, acquisition: 'paper', observation: { ...common, id, timestamp: terminal.retrievedAt.toISOString(),
        sequence: 1, type: 'mark', price: null, resolutionEvidenceRevision: terminal.revision,
        ...(firstResolved ? { simulatedResolution: { effect: 'unverified_resolution', timing: 'at_resolution_evidence' } }
          : { terminalMarketReference: true }) } })
    }
  }
  return result
}

export async function corroboratePaperSettlement(db: Pick<Database, 'select'>, settlement: FinancialObservation,
  conflictAt: string, asOf: string, mode: 'keep' | 'correct' = 'keep') {
  if (!settlement.instrument) return null
  const [leg] = await db.select({ market: instruments.marketId, native: instruments.externalId }).from(instruments)
    .where(eq(instruments.id, settlement.instrument))
  if (!leg) return null
  const journal = (await lifecycleAt(db, [leg.market], asOf, 501)).get(leg.market) ?? []
  if (journal.length > 500) return null
  const proof = verifiedBinaryResolution(journal.filter((row) => row.retrievedAt.toISOString() > conflictAt), settlement.venue, asOf)
  const original = journal.find((row) => row.revision === settlement.resolutionEvidenceRevision)?.resolution
  if (!original || !proof?.resolution || (mode === 'correct') !== conflictingResolution(original, proof.resolution)
    || !new Decimal(settlement.price ?? '-1').equals(leg.native === original.winningInstrument ? 1 : 0)) return null
  const winner = await db.select({ id: instruments.id }).from(instruments).where(and(
    eq(instruments.marketId, leg.market), eq(instruments.externalId, proof.resolution.winningInstrument),
    eq(instruments.settlementAssetCode, settlement.asset))).limit(1)
  if (!winner.length) return null
  return { revision: proof.revision, rate: leg.native === proof.resolution.winningInstrument ? '1' : '0' }

}
