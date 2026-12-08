import type { FeeSchedule } from '../lib/fees'
/**
 * Domain model for a portfolio. Any data source (the bundled sample, or a future Polymarket/Kalshi
 * import) must produce a `PortfolioData`; every calculation in lib/finance.ts reads only this shape.
 * Dates are ISO `YYYY-MM-DD` (UTC). Prices are per-share in dollars (0–1). Amounts are USD.
 */
/** Execution venue id (see data/venues.ts). Any venue the read model supplies; never a data provider or network. */
export type Platform = string
export type Side = 'YES' | 'NO'
/** Market category as supplied by the source; empty means uncategorized. Presentation: data/venues.ts. */
export type Category = string
/** The bundled sample's categories (fixture data only). */
export type KnownCategory = 'Economics' | 'Climate' | 'Crypto' | 'Politics' | 'Sports'

/** Deposits > 0, withdrawals < 0. Never counted as performance. */
export interface CashFlow { date: string; platform: Platform; amount: number }

export interface Fill { date: string; shares: number; price: number; fee: number }

/** How records reach an account. An acquisition method, never a trading venue. */
export type AcquisitionKind = 'api' | 'csv' | 'manual'
/** A financial account at one venue (e.g. one Polymarket wallet). Several accounts can share a venue, and one account
 *  can be fed by several acquisition sources (an API connection supplemented by a CSV file). */
export interface AccountRef {
  id: string; venue: Platform; label: string
  /** How the account was added: connected (API / address tracking), imported (CSV only) or manual. */
  kind: 'connected' | 'imported' | 'manual'
  sources: AcquisitionKind[]
  /** Native denomination of the account's cash and contracts. USD, USDC and PUSD are separate assets. */
  denomination: Denomination
}
/** Native settlement and cash asset of an account. Combined reporting across them is indicative only. */
/** Settlement assets this build supports. MANA is virtual: shown natively, never converted or added to real money. */
export type Denomination = 'USD' | 'USDC' | 'PUSD' | 'JUPUSD' | 'MANA'

export interface OpenPosition {
  id: string; market: string; eventId: string; category: Category; platform: Platform; side: Side
  /** The financial account holding this position. Two accounts can hold the same instrument. */
  accountId: string
  /** Provider-native market id. A position id is account-specific; the market id identifies the contract. */
  marketId: string
  /** Canonical instrument (outcome) UUID from the backend, when established; used to look up market references. */
  instrumentId?: string
  /** Fee parameters of this market for hypothetical trades (null = not published / unknown). Not used for history. */
  feeSchedule: FeeSchedule | null
  /** Last traded price on the source platform ("mark"). */
  mark: number
  /** Mark at the user's previous visit, for "What changed". */
  markAtLastVisit: number
  resolves: string
  fills: Fill[]
}

/** Geographic subject of an event (what it is about, not where the user or venue is). */
export type Geography = { scope: 'global' } | { scope: 'non_geographic' } | { scope: 'subjects'; regions: string[] }
/** Positions are grouped by the event that decides their payoff. Classification fields are recorded metadata; null or
 *  absent is unclassified, never inferred from the title. */
export interface RiskEvent {
  id: string; name: string; short: string; category: Category
  subcategory?: string | null
  /** Financial underlyings the event references; [] = none (e.g. a sports result), null = not recorded. */
  underlying?: string[] | null
  /** Recorded descriptive event subject for Composition. */
  underlyingSubject?: string
  geography?: Geography | null
  /** Payoff structure; every sample market is a binary YES/NO contract. */
  contract?: 'Binary' | null
}

export type ClosedOutcome = 'Won' | 'Lost' | 'Closed early'
export interface ClosedTrade {
  id: string; market: string; category: Category; platform: Platform; side: Side
  /** Canonical market identity and account, when the source provides them. Grouping uses these over the title. */
  marketId?: string; accountId?: string
  /** Settlement asset of the trade's account, when known. Native amounts in different assets are never put on one scale. */
  denomination?: Denomination
  opened: string; closed: string; shares: number; entry: number; exit: number
  /** Total fees for the round trip. */
  fees: number
  /** false when the source didn't report fees and the value is an estimate. */
  feeKnown: boolean
  outcome: ClosedOutcome
  /** For trades closed early: would holding to resolution have paid out? */
  heldWouldWin?: boolean
  /** Liquidity role of the opening fill as the venue reported it; absent when not reported (never assumed). */
  liquidity?: 'maker' | 'taker'
}

/** Where a venue's records come from. `label` names the venue's data; `provider` is the acquisition provider when it
 *  differs from the venue (e.g. an RPC or aggregator). A provider never becomes a venue or a second instrument. */
export interface DataSource { label: string; asOf: string; stale: boolean; provider?: string }

/** `implies` is directional: `a` resolving YES means `b` resolves YES (never the reverse). `complementary`: exactly one resolves YES. */
export type RelClass = 'equivalent' | 'complementary' | 'mutex' | 'implies' | 'related' | 'unknown'
/** Where a relationship comes from. Only 'verified' (source facts, e.g. settlement rules) and 'hypothetical' (a scenario's
 *  own assumption) constrain feasible outcomes; 'annotation' is a descriptive note and never removes an outcome. */
export type RelProvenance = 'verified' | 'annotation' | 'hypothetical'
export interface Relation { a: string; b: string; cls: RelClass; provenance: RelProvenance; note?: string }

export interface PortfolioData {
  /** Date the data describes ("today"). */
  asOf: string
  /** First date with data; periods before it are reported as unavailable. */
  historyStart: string
  /** Previous visit, for "since your last visit" summaries. */
  lastVisit: string
  /** True for the bundled sample portfolio. The UI labels sample data as such. */
  isSample: boolean
  /** Financial accounts that contribute to this portfolio. */
  accounts: AccountRef[]
  cashFlows: CashFlow[]
  openPositions: OpenPosition[]
  closedTrades: ClosedTrade[]
  events: RiskEvent[]
  /** Confirmed or default relationships between events. User overrides are applied on top. */
  relations: Relation[]
  sources: Partial<Record<Platform, DataSource>>
}
