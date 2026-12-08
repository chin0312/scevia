import { normalizedRecordSchema, type NormalizedPosition } from '../../domain/model.js'
import type { PredexonClient } from './client.js'

type WalletSnapshot = Awaited<ReturnType<PredexonClient['walletPositions']>>
export type ReviewedPolymarketPosition = {
  conditionId: string
  clobToken: string
  nativePosition: string
  asset: 'USDC' | 'PUSD'
}

/** Only independently mapped provider-reported inventory can join the portfolio. */
export function predexonPositionEvidence(snapshot: WalletSnapshot, reviewed: readonly ReviewedPolymarketPosition[]) {
  const records: NormalizedPosition[] = []
  let unmapped = 0
  for (const position of snapshot.positions) {
    const matches = reviewed.filter((item) => item.conditionId === position.conditionId && item.clobToken === position.clobToken)
    const binding = matches.length === 1 ? matches[0] : undefined
    if (!binding) {
      unmapped++
      continue
    }
    const record = normalizedRecordSchema.parse({
      kind: 'position',
      externalId: binding.nativePosition,
      externalMarketId: position.conditionId,
      externalInstrumentId: binding.nativePosition,
      observedAt: snapshot.retrievedAt,
      quantity: position.quantity,
      averageCostPrice: position.averageEntry,
      // The position snapshot has no independent clock for the displayed mark.
      markPrice: null,
      markAt: null,
      settlementAssetCode: binding.asset,
      origin: 'provider_reported',
      reconciliationStatus: 'not_started',
      providerStatus: position.status,
      rawPayload: { source: 'predexon_wallet_positions', providerObservedAt: null,
        retrievedAt: snapshot.retrievedAt, conditionId: position.conditionId, clobToken: position.clobToken },
    })
    if (record.kind === 'position') records.push(record)
  }
  return { records, unmapped, nextCursor: snapshot.nextCursor, authoritative: false as const }
}
