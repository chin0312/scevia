/* Underlying-asset context for a market whose contract refers to an asset price (e.g. a BTC threshold market).

   Two shapes are read: the Hyperliquid market evidence (`GET /market-evidence/hyperliquid/:id/underlying`, with a
   `contract` block and the BTC spot context in `underlying`) and the Jupiter variant (the spot context spread at the
   top level). The spot context is an indicative market reference from a data provider. It is never the settlement
   reference (when the contract says spot isn't used for settlement, that is shown), never an oracle and never a
   probability of the outcome. A payout stated as a hypothetical assumption is kept apart from a verified payout. */
import { decimal } from './references'

export interface SpotPointDto { observedAt: string; price: string; [k: string]: unknown }
export interface SpotContextDto {
  mode: 'historical_retrospective' | 'current'; asOf: string
  coverage: { observations: number; first: string | null; last: string | null }
  underlying?: string; currency?: string; source?: string; methodology?: string
  quote: SpotPointDto | null
  history: SpotPointDto[]
  volatility: { annualized: string | number | null; dailyReturns: number; method: string } | null
}
export interface ContractDto {
  observationStartsAt: string | null; deadline: string | null; threshold: string | null
  settlementReference: string; condition: string; spotUsedForSettlement: boolean
  verifiedPayout: unknown | null
  conditionalPayoutPerUnit?: { asset: string; yesOutcome: Record<string, string>; noOutcome: Record<string, string>; authority: string } | null
}
export interface HyperliquidUnderlyingDto { marketId: string; nativeMarket: string; underlying: SpotContextDto; contract: ContractDto; [k: string]: unknown }

export interface UnderlyingView {
  asset: string; currency: string; source: string | null
  /** 'current' or 'historical' (as of a past cutoff). */
  mode: 'current' | 'historical'
  asOf: string
  /** Latest quote within the source's freshness window, else null (shown as unavailable, never as zero). */
  quote: { price: number; observedAt: string } | null
  history: { t: string; v: number }[]
  coverage: { observations: number; first: string | null; last: string | null }
  volatility: { annualized: number; days: number } | null
  contract: null | {
    threshold: number | null; deadline: string | null; observationStartsAt: string | null
    settlementReference: string; condition: string; spotUsedForSettlement: boolean
    verifiedPayout: boolean
    /** Payout per unit as stated by the backend, with its authority (e.g. a hypothetical binary assumption). */
    hypotheticalPayout: { asset: string; authority: string } | null
  }
}

const spot = (c: SpotContextDto) => ({
  asset: c.underlying ?? 'BTC', currency: c.currency ?? 'USD', source: c.source ?? null,
  mode: c.mode === 'historical_retrospective' ? 'historical' as const : 'current' as const, asOf: c.asOf,
  quote: c.quote && decimal(String(c.quote.price)) != null ? { price: decimal(String(c.quote.price)) as number, observedAt: c.quote.observedAt } : null,
  history: (c.history ?? []).flatMap((p) => { const v = decimal(String(p.price)); return v == null ? [] : [{ t: p.observedAt, v }] }),
  coverage: c.coverage,
  volatility: (() => { const a = c.volatility?.annualized == null ? null : decimal(String(c.volatility.annualized)); return a == null || !c.volatility ? null : { annualized: a, days: c.volatility.dailyReturns } })(),
})
/** Jupiter shape: the spot context itself (with extra fields). No contract block. */
export function underlyingFromJupiter(c: SpotContextDto): UnderlyingView { return { ...spot(c), contract: null } }
/** Hyperliquid shape: the spot context plus the contract's own settlement terms. */
export function underlyingFromHyperliquid(d: HyperliquidUnderlyingDto): UnderlyingView {
  const k = d.contract
  return {
    ...spot(d.underlying),
    contract: {
      threshold: decimal(k.threshold), deadline: k.deadline, observationStartsAt: k.observationStartsAt,
      settlementReference: k.settlementReference, condition: k.condition, spotUsedForSettlement: k.spotUsedForSettlement === true,
      verifiedPayout: k.verifiedPayout != null,
      hypotheticalPayout: k.conditionalPayoutPerUnit ? { asset: k.conditionalPayoutPerUnit.asset, authority: k.conditionalPayoutPerUnit.authority } : null,
    },
  }
}
/** Plain-language description of a settlement condition code (falls back to the code with underscores as spaces). */
export const conditionText = (c: string) => (c === 'touch_threshold_for_three_seconds' ? 'touches the threshold for three seconds' : c.replace(/_/g, ' '))
