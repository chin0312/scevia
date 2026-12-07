export const financialEventTypes = ['opening_cash', 'opening_inventory', 'history_complete', 'opening_position', 'buy', 'sell', 'deposit', 'withdrawal', 'fee', 'rebate', 'reward', 'settlement', 'redemption', 'mark', 'split', 'merge'] as const

export interface FinancialObservation {
  venue: string
  account: string
  id: string | null
  timestamp: string
  sequence: number | null
  type: typeof financialEventTypes[number] | 'unresolved_activity' | 'paper_resolution_review'
  instrument: string | null
  canonicalInstrumentId?: string
  asset: string
  quantity: string | null
  price: string | null
  amount: string | null
  verifiedNotional?: string
  declaredNotional?: string
  openingAcquisitionNotional?: string
  openingAcquisitionFees?: string
  fee: string | null
  feeAsset: string | null
  terminalMarketReference?: true
  paperInceptionReference?: { price: string; revision: string; asOf: string; source: string }
  resolutionEvidenceRevision?: string
  paperResolutionReview?: { conflictRevision: string; corroboratingRevision: string; note: string; correctedRate?: string; previousRate?: string }
  simulatedResolution?: { effect: 'entitlement' | 'payout' | 'unverified_resolution'; timing: 'at_resolution_evidence' | 'declared_simulated_time' }
  coveredThrough?: string
  entitlementId?: string
  relatedEventId?: string
  feeTiming?: 'execution_evidence' | 'separate_cash_flow'
  completeSet?: { counterInstrument: string; primaryBasisFraction: string }
}

export type EvidenceReference =
  | { batchId: string; row: number }
  | { providerAccountId: string; sourceRecordId: string; payloadSha256: string }

export type Evidence = EvidenceReference & {
  observation: FinancialObservation
  unresolvedReason?: string
  instrumentMetadata?: { market: string; event: string; title: string; instrument: string }
  providerActivity?: {
    type: string; classification: string; occurredAt: string | null; transactionHash: string | null
    externalId: string; market: string | null; instrument: string | null; side: string | null
    largestObservedRunCount: number | null; identityKind: string; reason: string | null
  }
  marketReference?: { source: string; method: string; revision: string; retrievedAt: string; observedAt: string | null; liquidity?: import('../providers/hyperliquid/outcomes.js').OutcomeBookEvidence }
  acquisition?: 'manual' | 'demo' | 'paper'
  linkedSourceRecordId?: string
  originalObservation?: FinancialObservation
  authority?: "user_accepted"
}

export type LegacyPortfolioDecision = {
  action: 'include' | 'distinct' | 'exclude' | 'correct' | 'duplicate'
  evidenceRevision: string
  correction?: FinancialObservation
  duplicateOf?: string
  duplicateRevision?: string
}

export interface ComposedDecision {
  membership?: 'included' | 'excluded'
  membershipRevision?: string
  identity?: { mode: 'include' | 'distinct'; revision: string }
  financial?: { values: FinancialObservation; revision: string }
  duplicate?: { target: string; revision: string; sourceRevision?: string }
}
export type PortfolioDecision = LegacyPortfolioDecision | ComposedDecision
