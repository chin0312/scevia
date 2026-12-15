/* Typed read models for the authoritative backend (PR #11 contracts: tracking valuation, analytics scope, performance,
   exposure, market references). Every parser validates the fields the product presents and keeps the qualifiers that
   make a figure honest: availability, reasons, quality, coverage, clocks and revisions. Nothing here calculates a
   financial result; amounts stay as the backend's decimal strings until a view formats them.

   Units are explicit. The backend expresses ratios (TWR, drawdown, volatility, allocation weights, HHI, top shares,
   relative spread, fee-to-notional) as fractions: "0.155" is 15.5%. They are typed `Ratio` and must be formatted with
   `fmtRatio`, never with `pct` (which takes percentage points). */
import { readDecimal } from '../workspace'

/** A decimal string from the backend, kept verbatim. */
export type Dec = string
/** A fraction (0.155 = 15.5%). */
export type Ratio = { readonly unit: 'ratio'; readonly value: number }
export const ratio = (v: unknown): Ratio | null => { const n = readDecimal(v); return n == null ? null : { unit: 'ratio', value: n } }

/** Thrown when a response doesn't match its contract: shown as an invalid response, never as empty data. */
export class ContractError extends Error {
  readonly field: string
  readonly kind = 'invalid_response' as const
  constructor(field: string) { super(`invalid_response:${field}`); this.field = field }
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const obj = (v: unknown, field: string): Obj => { if (!isObj(v)) throw new ContractError(field); return v }
const arr = (v: unknown, field: string): unknown[] => { if (!Array.isArray(v)) throw new ContractError(field); return v }
const str = (v: unknown, field: string): string => { if (typeof v !== 'string' || !v) throw new ContractError(field); return v }
const optStr = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const dec = (v: unknown, field: string): Dec => { if (typeof v !== 'string' || readDecimal(v) == null) throw new ContractError(field); return v }
const optDec = (v: unknown, field: string): Dec | null => (v == null ? null : dec(v, field))
const nat = (v: unknown, field: string): number => { if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new ContractError(field); return v }
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], field: string): T => { if (!allowed.includes(v as T)) throw new ContractError(field); return v as T }

/* ── Metrics with availability ─────────────────────────────── */
export type Quality = 'unavailable' | 'carry_forward_reference_estimate' | 'reconstructed_selected_value'
const QUALITIES = ['unavailable', 'carry_forward_reference_estimate', 'reconstructed_selected_value'] as const
export interface RatioMetric { value: Ratio | null; reason: string | null; quality: Quality | null }
function ratioMetric(v: unknown, field: string): RatioMetric {
  const m = obj(v, field)
  const availability = oneOf(m.availability, ['calculated', 'unavailable'] as const, field + '.availability')
  const value = availability === 'calculated' ? ratio(m.value) : null
  if (availability === 'calculated' && value == null) throw new ContractError(field + '.value')
  return { value, reason: availability === 'unavailable' ? optStr(m.reason) ?? 'unavailable' : null, quality: m.quality == null ? null : oneOf(m.quality, QUALITIES, field + '.quality') }
}

/* ── Tracking valuation (GET /portfolios/:id/tracking/valuation?currency=) ── */
export interface CashBucket { venue: string; account: string; asset: string; balance: Dec | null; portfolioValue: Dec | null; openingInventoryAt: string | null; reporting?: { balance: Dec | null; portfolioValue: Dec | null } }
/** One native amount converted by the backend's FX reference. `availability` is the reference state (identity, available,
    stale, missing, conflict, unsupported, work_limit); a missing rate leaves `reportingValue` null, never converted at 1. */
export interface ReportingComponent { asset: string; value: Dec | null; reportingValue: Dec | null; rate: Dec | null; availability: string; rateAsOf: string | null; sources: string[]; fallback: boolean; qualification: string | null }
/** Performance of the selected tracked inventory of one holding (account + instrument), independent of cash coverage.
 *  `availability`: available, mark_unavailable, execution_notional_unavailable, fee_inclusive_basis_unavailable,
 *  unresolved_evidence. Returns are ratios. Unknown fees leave the net figures null. */
export interface TrackedPerformance {
  availability: string; acquisitionNotional: Dec | null; acquisitionFees: Dec | null; feeInclusiveBasis: Dec | null
  averageExecutionPrice: Dec | null; averageFeeInclusiveBasis: Dec | null; grossUnrealized: Dec | null; netUnrealized: Dec | null
  grossReturn: Ratio | null; netReturn: Ratio | null; grossRealized: Dec | null; netRealized: Dec | null
}
/** One reconstructed holding of the valuation (state at the valuation's cutoff). */
export interface ValuedHolding {
  venue: string; account: string; asset: string; instrument: string; quantity: Dec; basis: Dec | null; mark: Dec | null; markAt: string | null
  marketValue: Dec | null; referenceMarketValue: Dec | null; markStatus: string; valuationQualification: string; quantityStatus: string; basisAvailability: string
  tracked: TrackedPerformance | null
  pendingQuantity?: Dec | null
  reporting?: { basis: Dec | null; value: Dec | null; unrealized: Dec | null }
}
export interface ReportingBlock { currency: string; completeValue: Dec | null; knownSubtotal: Dec | null; components: ReportingComponent[] }
export interface Valuation {
  valuationClock?: 'authorized_capture' | 'request_time'
  asOf: string; revision: string; financialRevision: string; marketRevision: string; fxRevision: string | null; status: string
  cash: CashBucket[]
  holdings: ValuedHolding[]
  reporting: { currency: string; completeValue: Dec | null; knownSubtotal: Dec | null; reconstructedKnownSubtotal: Dec | null; coverage: string; components: ReportingComponent[]
    /** Eligible marked open holdings in the reporting currency. Its `completeValue` covers the selected tracked holdings only. */
    trackedHoldings: ReportingBlock | null }
}
function readComponents(r: Record<string, unknown>): ReportingComponent[] {
  return (Array.isArray(r.components) ? r.components : []).map((c, i) => {
    const o = obj(c, `reporting.components[${i}]`), ref = isObj(o.reference) ? o.reference : {}
    const legs = (Array.isArray(ref.legs) ? ref.legs : []).filter(isObj)
    const observed = legs.flatMap((l) => optStr(l.observedAt) ?? []).sort()
    return { asset: str(o.asset, `reporting.components[${i}].asset`), value: optDec(o.value, 'component.value'), reportingValue: optDec(o.reportingValue, 'component.reportingValue'),
      rate: optDec(ref.rate, 'component.rate'), availability: optStr(ref.availability) ?? 'missing', rateAsOf: observed[0] ?? null,
      sources: [...new Set(legs.flatMap((l) => optStr(l.source) ?? []))], fallback: ref.fallback === true, qualification: optStr(ref.qualification) }
  })
}
function readTracked(v: unknown): TrackedPerformance | null {
  if (!isObj(v)) return null
  const d = (k: string) => optDec(v[k], 'trackedPerformance.' + k)
  const rt = (k: string) => { const x = d(k); return x == null ? null : ratio(x) }
  return { availability: optStr(v.availability) ?? 'unavailable', acquisitionNotional: d('acquisitionNotional'), acquisitionFees: d('acquisitionFees'), feeInclusiveBasis: d('feeInclusiveBasis'),
    averageExecutionPrice: d('averageExecutionPrice'), averageFeeInclusiveBasis: d('averageFeeInclusiveBasis'), grossUnrealized: d('grossUnrealized'), netUnrealized: d('netUnrealized'),
    grossReturn: rt('grossReturn'), netReturn: rt('netReturn'), grossRealized: d('grossRealized'), netRealized: d('netRealized') }
}
export function readValuation(raw: unknown): Valuation {
  const v = obj(raw, 'valuation')
  const r = obj(v.reporting, 'reporting')
  return {
    valuationClock: v.valuationClock === 'authorized_capture' ? 'authorized_capture' : 'request_time',
    asOf: str(v.asOf, 'asOf'), revision: str(v.revision, 'revision'), financialRevision: str(v.financialRevision, 'financialRevision'),
    marketRevision: str(v.marketRevision, 'marketRevision'), fxRevision: optStr(v.fxRevision), status: optStr(v.status) ?? 'unknown',
    cash: arr(v.cash, 'cash').map((c, i) => {
      const o = obj(c, `cash[${i}]`)
      return { venue: str(o.venue, `cash[${i}].venue`), account: str(o.account, `cash[${i}].account`), asset: str(o.asset, `cash[${i}].asset`),
        balance: optDec(o.balance, `cash[${i}].balance`), portfolioValue: optDec(o.portfolioValue, `cash[${i}].portfolioValue`), openingInventoryAt: optStr(o.openingInventoryAt),
        ...(isObj(o.reporting) ? { reporting: { balance: optDec(o.reporting.balance, 'cash.reporting.balance'), portfolioValue: optDec(o.reporting.portfolioValue, 'cash.reporting.portfolioValue') } } : {}) }
    }),
    reporting: {
      currency: str(r.currency, 'reporting.currency'), completeValue: optDec(r.completeValue, 'reporting.completeValue'),
      knownSubtotal: optDec(r.knownSubtotal, 'reporting.knownSubtotal'), reconstructedKnownSubtotal: optDec(r.reconstructedKnownSubtotal, 'reporting.reconstructedKnownSubtotal'),
      coverage: optStr(r.coverage) ?? 'partial_or_unavailable',
      components: readComponents(r),
      trackedHoldings: isObj(r.trackedHoldings) ? { currency: optStr(r.trackedHoldings.currency) ?? str(r.currency, 'reporting.currency'), completeValue: optDec(r.trackedHoldings.completeValue, 'trackedHoldings.completeValue'),
        knownSubtotal: optDec(r.trackedHoldings.knownSubtotal, 'trackedHoldings.knownSubtotal'), components: readComponents(r.trackedHoldings) } : null,
    },
    holdings: (Array.isArray(v.holdings) ? v.holdings : []).flatMap((h, i) => {
      if (!isObj(h) || typeof h.instrument !== 'string') return []
      const f = `holdings[${i}]`
      return [{ venue: str(h.venue, f + '.venue'), account: str(h.account, f + '.account'), asset: str(h.asset, f + '.asset'), instrument: h.instrument,
        quantity: dec(h.quantity, f + '.quantity'), pendingQuantity: optDec(h.pendingQuantity, f + '.pendingQuantity'), basis: optDec(h.basis, f + '.basis'), mark: optDec(h.mark, f + '.mark'), markAt: optStr(h.markAt),
        marketValue: optDec(h.marketValue, f + '.marketValue'), referenceMarketValue: optDec(h.referenceMarketValue, f + '.referenceMarketValue'),
        markStatus: optStr(h.markStatus) ?? 'unavailable', valuationQualification: optStr(h.valuationQualification) ?? 'unavailable',
        quantityStatus: optStr(h.quantityStatus) ?? 'unknown', basisAvailability: optStr(h.basisAvailability) ?? 'unavailable', tracked: readTracked(h.trackedPerformance),
        ...(isObj(h.reporting) ? { reporting: { basis: optDec(h.reporting.basis, f + '.reporting.basis'),
          value: optDec(h.reporting.value, f + '.reporting.value'), unrealized: optDec(h.reporting.unrealized, f + '.reporting.unrealized') } } : {}) }]
    }),
  }
}

/* ── Readiness (GET /portfolios/:id/tracking/readiness) ── */
const READINESS_STATES = ['ready', 'updating', 'initial_sync', 'temporary_interruption', 'recovery_required', 'unsupported', 'empty'] as const
/** Current figures: judged per held instrument and per required conversion (the headline state). */
export type CurrentReadiness = { state: Readiness['state']; held: number; valued: number; unpriced: Record<string, number>; undemanded: number
  currency: string; fxMissing: string[]; completeValue: boolean }
/** History behind period reports: recovery work for every instrument ever held and the FX paths it needs. */
export type HistoryReadiness = { state: 'complete' | 'recovering' | 'limited' | 'incomplete'; pending: number; running: number; failed: number
  exhausted: number; unsupported: number }
export type Readiness = { state: (typeof READINESS_STATES)[number]
  asOf: string; held: number | null; markets: Record<string, number> | null; recovery: { pending: number; failed: number } | null
  current: CurrentReadiness | null; history: HistoryReadiness | null
  /** Whether the backend's tracking worker is running (it keeps held quotes current); null when not reported. */
  trackerRunning: boolean | null }
export function readReadiness(raw: unknown): Readiness {
  const v = obj(raw, 'readiness')
  const counts = (x: unknown) => isObj(x) ? Object.fromEntries(Object.entries(x).filter(([, n]) => typeof n === 'number')) as Record<string, number> : null
  const nat = (x: unknown, f: string) => { if (typeof x !== 'number' || !Number.isInteger(x) || x < 0) throw new ContractError(f); return x }
  const c = isObj(v.current) ? v.current : null, h = isObj(v.history) ? v.history : null
  return { state: oneOf(v.state, READINESS_STATES, 'readiness.state'),
    asOf: str(v.asOf, 'readiness.asOf'), held: typeof v.held === 'number' ? v.held : null, markets: counts(v.markets),
    recovery: isObj(v.recovery) && typeof v.recovery.pending === 'number' && typeof v.recovery.failed === 'number'
      ? { pending: v.recovery.pending, failed: v.recovery.failed } : null,
    current: c ? { state: oneOf(c.state, READINESS_STATES, 'readiness.current.state'), held: nat(c.held, 'readiness.current.held'),
      valued: nat(c.valued, 'readiness.current.valued'), unpriced: counts(c.unpriced) ?? {}, undemanded: nat(c.undemanded, 'readiness.current.undemanded'),
      currency: str(c.currency, 'readiness.current.currency'), fxMissing: arr(c.fxMissing, 'readiness.current.fxMissing').map((x, i) => str(x, `readiness.current.fxMissing[${i}]`)),
      completeValue: c.completeValue === true } : null,
    history: h ? { state: oneOf(h.state, ['complete', 'recovering', 'limited', 'incomplete'] as const, 'readiness.history.state'),
      pending: nat(h.pending, 'readiness.history.pending'), running: nat(h.running, 'readiness.history.running'), failed: nat(h.failed, 'readiness.history.failed'),
      exhausted: nat(h.exhausted, 'readiness.history.exhausted'), unsupported: nat(h.unsupported, 'readiness.history.unsupported') } : null,
    trackerRunning: isObj(v.tracker) && typeof v.tracker.running === 'boolean' ? v.tracker.running : null }
}

/* ── Scope discovery (GET /portfolios/:id/analytics/scope) ── */
export interface Scope { status: 'available' | 'partial'; accounts: { id: string; venue: string; assets: string[] }[] }
export function readScope(raw: unknown): Scope {
  const v = obj(raw, 'scope')
  return { status: oneOf(v.status, ['available', 'partial'] as const, 'scope.status'),
    accounts: arr(v.accounts, 'scope.accounts').map((a, i) => { const o = obj(a, `accounts[${i}]`)
      return { id: str(o.id, `accounts[${i}].id`), venue: str(o.venue, `accounts[${i}].venue`), assets: arr(o.assets, `accounts[${i}].assets`).map((x, j) => str(x, `accounts[${i}].assets[${j}]`)) } }) }
}
/** Every evidence asset in scope, each once, in a stable order. Never truncated. */
export const scopeAssets = (s: Scope) => [...new Set(s.accounts.flatMap((a) => a.assets))].sort()

/* ── Native denominations (GET /analytics/denominations?asOf=) ── */
/** Native groups only. The backend's indicative USD total needs a user-assumed stablecoin rate, which the product never
    assumes, so it isn't read here. */
export interface Denomination { asset: string; value: Dec | null; knownValue: Dec | null; complete: boolean; accounts: { venue: string; account: string; balance: Dec | null; portfolioValue: Dec | null }[] }
export function readDenominations(raw: unknown): { asOf: string; groups: Denomination[]; unknownAccounts: number } {
  const v = obj(raw, 'denominations')
  return { asOf: str(v.asOf, 'denominations.asOf'), unknownAccounts: Array.isArray(v.unknownAccounts) ? v.unknownAccounts.length : 0,
    groups: arr(v.groups, 'denominations.groups').map((g, i) => { const o = obj(g, `groups[${i}]`), f = `groups[${i}]`
      return { asset: str(o.asset, f + '.asset'), value: optDec(o.value, f + '.value'), knownValue: optDec(o.knownValue, f + '.knownValue'),
        complete: o.coverage === 'selected_asset_buckets',
        accounts: arr(o.accounts, f + '.accounts').map((a, j) => { const x = obj(a, `${f}.accounts[${j}]`)
          return { venue: str(x.venue, `${f}.accounts[${j}].venue`), account: str(x.account, `${f}.accounts[${j}].account`),
            balance: optDec(x.balance, `${f}.accounts[${j}].balance`), portfolioValue: optDec(x.portfolioValue, `${f}.accounts[${j}].portfolioValue`) } }) } }) }
}

/* ── Performance (GET /analytics/performance) ── */
export interface ValuePoint { asOf: string; value: Dec | null; knownValue: Dec | null; quality: Quality; staleReferenceCount: number; drawdown: Ratio | null; returnIndex: Dec | null
  /** The backend's investment gain since the period opening (after external flows), or null when unavailable. */
  gain: Dec | null
  /** History points only: return over the interval ending here, the index quality, and known flows (cumulative and interval). */
  dailyReturn: Ratio | null; indexQuality: Quality | null; cumulativeContributions: Dec | null; intervalFlows: Dec | null }
/** One period of the backend's periodic returns. TWR is the backend's; a partial period covers less than the full span. */
export interface PeriodicReturn { from: string; through: string; openingValue: Dec | null; endingValue: Dec | null; partial: boolean; knownNetExternalFlows: Dec | null; twr: RatioMetric; fills: number | null; grossNotional: Dec | null; netExecutionFees: Dec | null }
export const PERIODICITIES = ['daily', 'weekly', 'monthly'] as const
export type Periodicity = (typeof PERIODICITIES)[number]
function periodic(v: unknown): Record<Periodicity, PeriodicReturn[]> | null {
  if (!isObj(v)) return null
  return Object.fromEntries(PERIODICITIES.map((k) => [k, (Array.isArray(v[k]) ? v[k] as unknown[] : []).map((p, i) => { const f = `periodicReturns.${k}[${i}]`, o = obj(p, f)
    const tr = isObj(o.trading) ? o.trading : null, fe = isObj(o.fees) ? o.fees : null
    return { from: str(o.from, f + '.from'), through: str(o.through, f + '.through'), openingValue: optDec(o.openingValue, f + '.openingValue'), endingValue: optDec(o.endingValue, f + '.endingValue'),
      partial: o.partial === true, knownNetExternalFlows: optDec(o.knownNetExternalFlows, f + '.knownNetExternalFlows'), twr: ratioMetric(o.twr, f + '.twr'),
      fills: tr && tr.fills != null ? nat(tr.fills, f + '.trading.fills') : null, grossNotional: tr ? optDec(tr.grossNotional, f + '.trading.grossNotional') : null, netExecutionFees: fe ? optDec(fe.netExecutionFees, f + '.fees.netExecutionFees') : null } })])) as Record<Periodicity, PeriodicReturn[]>
}
export interface Performance {
  /** The account selection the backend evaluated (context.accounts); repeated on follow-up requests. */
  accounts: string[]
  asset: string; from: string; asOf: string; evidenceRevision: string; coverageRevision: string; catalogRevision: string
  opening: ValuePoint; ending: ValuePoint; history: ValuePoint[]
  twr: RatioMetric; annualizedMwr: RatioMetric; annualizedVolatility: RatioMetric; maximumDrawdown: RatioMetric
  /** Null when the backend didn't return them (never zero). */
  grossNotional: Dec | null; feeToNotional: RatioMetric; netExecutionFees: Dec | null; unknownFeeEffects: number | null
  periodicReturns: Record<Periodicity, PeriodicReturn[]> | null
  /** The backend's maximum-drawdown episode on its own index: peak, trough and recovery (null if not recovered). */
  drawdownEpisode: { peak: string; trough: string; recovery: string | null } | null
  trackedGroups: Record<TrackedGroup, TrackedGroupRow[]> | null
  /** Selected tracked inventory at the ending cutoff: known subtotals with eligible and unavailable position counts. */
  trackedHoldings: TrackedTotals | null
  /** Per holding (account + instrument) tracked results at the opening and ending, and the change between them. */
  trackedAttribution: TrackedAttributionRow[]
  /** The backend's trailing windows ending at the cutoff (7, 30, 90, 182, 365 days); a window without an exact
   *  eligible daily boundary keeps its coverage reason and a null value. */
  trailing: TrailingReturn[]
  /** Present only when the request carried compareFrom/compareThrough. */
  comparison: PeriodComparison | null
}
export interface TrailingReturn { days: number; from: string | null; through: string; value: number | null; coverage: string }
export interface ComparedPeriod { from: string; through: string; twr: number | null; twrReason: string | null; gain: Dec | null; gainReason: string | null }
export interface PeriodComparison { current: ComparedPeriod; comparison: ComparedPeriod; comparable: boolean; difference: number | null; reason: string | null }
function trailing(v: unknown): TrailingReturn[] {
  return (Array.isArray(v) ? v : []).filter(isObj).flatMap((t, i) => {
    if (typeof t.windowDays !== 'number' || !optStr(t.through)) return []
    const value = t.value == null ? null : ratio(t.value)?.value ?? null
    if (t.value != null && value == null) throw new ContractError(`trailingReturns[${i}].value`)
    return [{ days: t.windowDays, from: optStr(t.from), through: t.through as string, value, coverage: optStr(t.coverage) ?? 'unknown' }]
  })
}
function comparedPeriod(v: unknown, f: string): ComparedPeriod {
  const o = obj(v, f), twr = isObj(o.twr) ? o.twr : {}, gain = isObj(o.netInvestmentGain) ? o.netInvestmentGain : {}
  return { from: str(o.from, f + '.from'), through: str(o.through, f + '.through'), twr: twr.value == null ? null : ratio(twr.value)?.value ?? null, twrReason: optStr(twr.reason),
    gain: optDec(gain.value, f + '.netInvestmentGain.value'), gainReason: optStr(gain.reason) }
}
function periodComparison(v: unknown): PeriodComparison | null {
  if (!isObj(v)) return null
  return { current: comparedPeriod(v.current, 'periodComparison.current'), comparison: comparedPeriod(v.comparison, 'periodComparison.comparison'),
    comparable: v.comparable === true, difference: v.twrDifference == null ? null : ratio(v.twrDifference)?.value ?? null, reason: optStr(v.reason) }
}
export interface TrackedSubtotal { knownSubtotal: Dec | null; eligiblePositions: number; unavailablePositions: number }
/** A metric the backend didn't return is null (unavailable), never an empty subtotal with zero counts. */
export interface TrackedTotals { markedValue: TrackedSubtotal | null; grossUnrealized: TrackedSubtotal | null; netUnrealized: TrackedSubtotal | null; grossRealized: TrackedSubtotal | null; netRealized: TrackedSubtotal | null }
export const TRACKED_METRICS = ['grossUnrealized', 'netUnrealized', 'grossRealized', 'netRealized'] as const
export type TrackedMetric = (typeof TRACKED_METRICS)[number]
export interface TrackedAttributionRow { venue: string; account: string; instrument: string; opening: TrackedPerformance | null; ending: TrackedPerformance | null; changes: Record<TrackedMetric, Dec | null>
  /** 'tracked' (held at the opening), 'no_selected_inventory_at_opening' (established in the period) or 'unavailable'. */
  openingStatus: string | null; event: string | null; market: string | null; category: string | null }
function trackedTotals(v: unknown): TrackedTotals | null {
  if (!isObj(v)) return null
  const sub = (k: string): TrackedSubtotal | null => (isObj(v[k]) ? subtotal(v[k], 'trackedHoldings.' + k) : null)
  return { markedValue: sub('markedValue'), grossUnrealized: sub('grossUnrealized'), netUnrealized: sub('netUnrealized'), grossRealized: sub('grossRealized'), netRealized: sub('netRealized') }
}
const subtotal = (v: unknown, field: string): TrackedSubtotal => { const o = obj(v, field)
  return { knownSubtotal: optDec(o.knownSubtotal, field + '.knownSubtotal'), eligiblePositions: nat(o.eligiblePositions, field + '.eligiblePositions'), unavailablePositions: nat(o.unavailablePositions, field + '.unavailablePositions') } }
/** Tracked attribution grouped by the backend (event, market, category, venue, account); the frontend never sums rows. */
export const TRACKED_GROUPS = ['byEvent', 'byMarket', 'byCategory', 'byVenue', 'byAccount'] as const
export type TrackedGroup = (typeof TRACKED_GROUPS)[number]
export interface TrackedGroupRow { id: string | null; changes: Record<TrackedMetric, TrackedSubtotal | null> }
function trackedGroups(v: unknown): Record<TrackedGroup, TrackedGroupRow[]> | null {
  if (!isObj(v) || !TRACKED_GROUPS.some((g) => Array.isArray(v[g]))) return null
  return Object.fromEntries(TRACKED_GROUPS.map((g) => [g, (Array.isArray(v[g]) ? v[g] as unknown[] : []).filter(isObj).map((r, i) => { const ch = isObj(r.changes) ? r.changes : {}
    return { id: optStr(r.id), changes: Object.fromEntries(TRACKED_METRICS.map((m) => [m, isObj(ch[m]) ? subtotal(ch[m], `trackedAttribution.${g}[${i}].${m}`) : null])) as Record<TrackedMetric, TrackedSubtotal | null> } })])) as Record<TrackedGroup, TrackedGroupRow[]>
}
function trackedAttribution(v: unknown): TrackedAttributionRow[] {
  if (!isObj(v) || !Array.isArray(v.instruments)) return []
  return v.instruments.filter(isObj).map((r, i) => { const ch = isObj(r.changes) ? r.changes : {}
    return { venue: str(r.venue, `trackedAttribution[${i}].venue`), account: str(r.account, `trackedAttribution[${i}].account`), instrument: str(r.instrument, `trackedAttribution[${i}].instrument`),
      opening: readTracked(r.opening), ending: readTracked(r.ending), openingStatus: optStr(r.openingStatus), event: optStr(r.event), market: optStr(r.market), category: optStr(r.category),
      changes: Object.fromEntries(TRACKED_METRICS.map((m) => [m, optDec(ch[m], `trackedAttribution[${i}].changes.${m}`)])) as Record<TrackedMetric, Dec | null> } })
}
function valuePoint(v: unknown, field: string): ValuePoint {
  const o = obj(v, field)
  return { asOf: str(o.asOf, field + '.asOf'), value: optDec(o.value, field + '.value'), knownValue: optDec(o.knownValue, field + '.knownValue'),
    quality: oneOf(o.valuationQuality, QUALITIES, field + '.valuationQuality'), staleReferenceCount: nat(o.staleReferenceCount ?? 0, field + '.staleReferenceCount'),
    drawdown: ratio(o.drawdown), returnIndex: optDec(o.returnIndex, field + '.returnIndex'), gain: optDec(o.investmentGainSinceOpening, field + '.investmentGainSinceOpening'),
    dailyReturn: ratio(o.dailyReturn), indexQuality: o.indexQuality == null ? null : oneOf(o.indexQuality, QUALITIES, field + '.indexQuality'),
    cumulativeContributions: optDec(o.knownCumulativeNetContributions, field + '.knownCumulativeNetContributions'), intervalFlows: optDec(o.knownIntervalExternalFlows, field + '.knownIntervalExternalFlows') }
}
export function readPerformance(raw: unknown): Performance {
  const v = obj(raw, 'performance'), ctx = obj(v.context, 'context'), r = obj(v.returns, 'returns')
  const trading = isObj(v.trading) ? v.trading : {}, fees = isObj(v.fees) ? v.fees : {}
  return {
    accounts: Array.isArray(ctx.accounts) ? ctx.accounts.filter((a): a is string => typeof a === 'string') : [],
    asset: str(ctx.asset, 'context.asset'), from: str(v.from, 'from'), asOf: str(ctx.asOf, 'context.asOf'),
    evidenceRevision: str(ctx.evidenceRevision, 'context.evidenceRevision'), coverageRevision: str(ctx.coverageRevision, 'context.coverageRevision'),
    catalogRevision: str(v.catalogRevision, 'catalogRevision'),
    opening: valuePoint(v.opening, 'opening'),
    // The period's ending gain is the bridge's net investment gain (the ending point itself carries none).
    ending: (() => { const e = valuePoint(v.ending, 'ending'), b = isObj(v.bridge) && isObj(v.bridge.netInvestmentGain) ? v.bridge.netInvestmentGain : null
      return e.gain == null && b ? { ...e, gain: optDec(b.value, 'bridge.netInvestmentGain.value') } : e })(),
    history: arr(v.history, 'history').map((p, i) => valuePoint(p, `history[${i}]`)),
    twr: ratioMetric(r.twr, 'returns.twr'), annualizedMwr: ratioMetric(r.annualizedMwr, 'returns.annualizedMwr'),
    annualizedVolatility: ratioMetric(r.annualizedVolatility, 'returns.annualizedVolatility'), maximumDrawdown: ratioMetric(r.maximumDrawdown, 'returns.maximumDrawdown'),
    grossNotional: optDec(trading.grossNotional, 'trading.grossNotional'),
    feeToNotional: isObj(trading.netExecutionFeeToNotional) ? ratioMetric(trading.netExecutionFeeToNotional, 'trading.netExecutionFeeToNotional') : { value: null, reason: 'unavailable', quality: null },
    netExecutionFees: optDec(fees.netExecutionFees, 'fees.netExecutionFees'), unknownFeeEffects: fees.unknownEffects == null ? null : nat(fees.unknownEffects, 'fees.unknownEffects'),
    trackedHoldings: trackedTotals(isObj(v.ending) ? v.ending.trackedHoldings : null), trackedAttribution: trackedAttribution(v.trackedAttribution),
    periodicReturns: periodic(v.periodicReturns), trackedGroups: trackedGroups(v.trackedAttribution),
    trailing: trailing(v.trailingReturns), comparison: periodComparison(v.periodComparison),
    drawdownEpisode: isObj(r.drawdownEpisode) && optStr(r.drawdownEpisode.peak) && optStr(r.drawdownEpisode.trough) ? { peak: r.drawdownEpisode.peak as string, trough: r.drawdownEpisode.trough as string, recovery: optStr(r.drawdownEpisode.recovery) } : null,
  }
}

/* ── Exposure (GET /analytics/exposure) ── */
export interface InstrumentRow {
  account: string; venue: string; instrument: string; market: string | null; event: string | null; outcome: string | null
  category: string | null; title: string | null; lifecycle: string; quantity: Dec; quantityStatus: string; basis: Dec | null
  mark: Dec | null; markAt: string | null; markStatus: string; knownMarketValue: Dec | null; resolvesAt: string | null
  tracked: TrackedPerformance | null
}
/** Allocation dimensions the backend computes over known marked open positions (cash excluded). */
export const ALLOCATION_DIMENSIONS = ['byEvent', 'byMarket', 'byCategory', 'byVenue', 'byAccount', 'byInstrument'] as const
export type AllocationDimension = (typeof ALLOCATION_DIMENSIONS)[number]
/** Cash-inclusive basis: open positions by event, cash and pending entitlements over one denominator. */
export interface CashInclusiveBasis { availability: 'calculated' | 'unavailable'; reason: string | null; denominator: Dec | null; rows: { kind: string; id: string; value: Dec | null; weight: Ratio | null }[] }
/** Acquisition-basis weights: known open-position cost basis per holding. */
export interface AcquisitionBasis { denominator: Dec | null; unavailable: number; rows: { account: string; venue: string; instrument: string; basis: Dec; weight: Ratio | null }[] }
/** Contractual payout range after the selected tracked basis (gross = acquisition notional, fee-inclusive). */
export interface PayoffAfterBasis { basis: Dec; worst: Dec; best: Dec }
export interface Allocation {
  availability: 'unavailable' | 'known_subset' | 'known_marked_scope'; denominator: Dec | null
  coverage: { identifiedHoldings: number; unmappedHoldings: number; unmappedKnownValue: Dec; identifiedKnownValue: Dec }
  rows: { id: string; knownValue: Dec; weight: Ratio | null }[]
  concentration: { hhi: Ratio; effectiveExposures: Dec; topShares: { count: number; weight: Ratio }[] } | null
}
export interface LiquidityRow { instrument: string; source: string | null; observedAt: string | null; retrievedAt: string | null; bestBid: Dec; bestAsk: Dec | null; bidQuantity: Dec; quantity: Dec; visibleBidQuantity: Dec; visibleBidValue: Dec; unpricedBeyondTopBid: Dec; relativeSpread: Ratio | null; absoluteSpread: Dec | null }
export const BUCKETS = ['overdue', 'within7Days', 'within30Days', 'within90Days', 'later', 'unknown'] as const
export type Bucket = (typeof BUCKETS)[number]
export type SettlementView =
  | { status: 'exact'; worstPayout: Dec; bestPayout: Dec; downside: Dec | null; feasibleCount: string; scope: string; unsupported: number }
  | { status: 'unavailable'; reason: string; scope: string; unsupported: number; subset: { worstPayout: Dec; bestPayout: Dec } | null }
export interface Exposure {
  asset: string; asOf: string; evidenceRevision: string; coverageRevision: string; catalogRevision: string; settlementEvidenceRevision: string
  instruments: InstrumentRow[]; byEvent: Allocation; byCategory: Allocation
  /** Counts the backend didn't send are null (unavailable), never zero. */
  unmarkedPositions: number | null
  /** Every dimension the response carries; a dimension the backend didn't send is absent, never empty. */
  allocations: Partial<Record<AllocationDimension, Allocation>>
  bases: { cashInclusive: CashInclusiveBasis | null; acquisition: AcquisitionBasis | null }
  /** Null when the response has no liquidity block: unavailable, not an empty book. */
  liquidity: { measured: number | null; open: number | null; rows: LiquidityRow[] } | null
  settlement: SettlementView
  /** Per held instrument, the lowest and highest contractual payout across the verified settlement outcomes of its
   *  event (gross, before basis). Absent for an instrument without a verified rule. */
  marketPayouts: Record<string, { worst: Dec; best: Dec; positions: { instrument: string; account: string; venue: string }[] }>
  payouts: Record<string, { worst: Dec; best: Dec }>
  /** The verified settlement result's worst and best joint outcomes: per held instrument, its payout and the change
   *  from its reference value (gross, before basis). Null when the backend has no exact result for any subset. */
  paths: { worst: PathPart[]; best: PathPart[] } | null
  /** Payout range minus the tracked basis; null when the range, any position or any basis is unavailable. */
  settlementAfterBasis: { gross: PayoffAfterBasis | null; feeInclusive: PayoffAfterBasis | null }
  /** Schedule hints from the event catalog, not verified market timing. */
  timeline: { undated: number | null; buckets: { bucket: Bucket; knownValue: Dec; positions: number; instrumentIds: string[]; unavailableMarks: number }[] } | null
  pendingEntitlements: number | null
}
function allocation(v: unknown, field: string): Allocation {
  const o = obj(v, field), mc = obj(o.mappingCoverage, field + '.mappingCoverage'), c = o.concentration
  return {
    availability: oneOf(o.availability, ['unavailable', 'known_subset', 'known_marked_scope'] as const, field + '.availability'),
    denominator: optDec(o.denominator, field + '.denominator'),
    coverage: { identifiedHoldings: nat(mc.identifiedHoldings, field + '.identifiedHoldings'), unmappedHoldings: nat(mc.unmappedHoldings, field + '.unmappedHoldings'),
      unmappedKnownValue: dec(mc.unmappedKnownValue, field + '.unmappedKnownValue'), identifiedKnownValue: dec(mc.identifiedKnownValue, field + '.identifiedKnownValue') },
    rows: arr(o.rows, field + '.rows').map((r, i) => { const x = obj(r, `${field}.rows[${i}]`); return { id: str(x.id, `${field}.rows[${i}].id`), knownValue: dec(x.knownValue, `${field}.rows[${i}].knownValue`), weight: ratio(x.weight) } }),
    concentration: isObj(c) ? { hhi: ratio(c.hhi) ?? (() => { throw new ContractError(field + '.hhi') })(), effectiveExposures: dec(c.effectiveExposures, field + '.effectiveExposures'),
      topShares: arr(c.topShares, field + '.topShares').map((t, i) => { const x = obj(t, `topShares[${i}]`); const w = ratio(x.weight); if (!w) throw new ContractError(`topShares[${i}].weight`); return { count: nat(x.count, 'topShares.count'), weight: w } }) } : null,
  }
}
function settlementView(v: unknown): SettlementView {
  const s = obj(v, 'settlement'), r = obj(s.result, 'settlement.result')
  const unsupported = Array.isArray(s.unsupported) ? s.unsupported.length : 0, scope = optStr(s.scope) ?? 'supported_subset'
  const payouts = (x: Obj) => ({ worstPayout: dec(obj(x.worst, 'worst').payout, 'worst.payout'), bestPayout: dec(obj(x.best, 'best').payout, 'best.payout') })
  if (r.status === 'exact') return { status: 'exact', ...payouts(r), downside: optDec(r.downside, 'downside'), feasibleCount: str(r.feasibleCountExact, 'feasibleCountExact'), scope, unsupported }
  return { status: 'unavailable', reason: str(r.reason, 'settlement.reason'), scope, unsupported, subset: isObj(r.supportedSubset) && r.supportedSubset.status === 'exact' ? payouts(r.supportedSubset) : null }
}
export interface PathPart { event: string; instrument: string; payout: Dec; change: Dec | null }
function readPaths(v: unknown): Exposure['paths'] {
  if (!isObj(v) || !isObj(v.result)) return null
  const r = v.result, src = isObj(r.worst) && isObj(r.best) ? r : isObj(r.supportedSubset) && isObj(r.supportedSubset.worst) ? r.supportedSubset : null
  if (!src) return null
  const parts = (x: unknown): PathPart[] => (isObj(x) && Array.isArray(x.contributions) ? x.contributions : []).flatMap((c) => (isObj(c) && typeof c.instrument === 'string' && typeof c.market === 'string' && typeof c.payout === 'string' && readDecimal(c.payout) != null
    ? [{ event: c.market, instrument: c.instrument, payout: c.payout, change: typeof c.changeFromReference === 'string' ? c.changeFromReference : null }] : []))
  return { worst: parts(src.worst), best: parts(src.best) }
}
/** Each instrument's payout range from the verified events of the settlement result (or its supported subset). */
function readPayouts(v: unknown): Record<string, { worst: Dec; best: Dec }> {
  const out: Record<string, { worst: Dec; best: Dec }> = {}
  if (!isObj(v) || !isObj(v.result)) return out
  const r = v.result, src = Array.isArray(r.events) ? r : isObj(r.supportedSubset) ? r.supportedSubset : null
  for (const e of src && Array.isArray(src.events) ? src.events : []) {
    if (!isObj(e) || !Array.isArray(e.outcomes)) continue
    const seen = new Map<string, number[]>()
    for (const o of e.outcomes) {
      if (!isObj(o) || o.jointlyFeasible === false || !Array.isArray(o.contributions)) continue
      for (const c of o.contributions) {
        if (!isObj(c) || typeof c.instrument !== 'string' || typeof c.payout !== 'string' || readDecimal(c.payout) == null) continue
        seen.set(c.instrument, [...(seen.get(c.instrument) ?? []), Number(c.payout)])
      }
    }
    for (const [id, xs] of seen) {
      const strs = e.outcomes.flatMap((o) => (isObj(o) && Array.isArray(o.contributions) ? o.contributions : [])).filter((c) => isObj(c) && c.instrument === id).map((c) => (c as Obj).payout as string)
      const lo = Math.min(...xs), hi = Math.max(...xs)
      out[id] = { worst: strs.find((x) => Number(x) === lo)!, best: strs.find((x) => Number(x) === hi)! }
    }
  }
  return out
}
function readMarketPayouts(value: unknown): Exposure['marketPayouts'] {
  if (!isObj(value) || !isObj(value.result)) return {}
  const result = value.result
  const source = Array.isArray(result.events) ? result : isObj(result.supportedSubset) ? result.supportedSubset : null
  if (!source || !Array.isArray(source.events)) return {}
  return Object.fromEntries(source.events.flatMap((event) => {
    if (!isObj(event) || typeof event.id !== 'string' || !Array.isArray(event.outcomes)) return []
    const outcomes = event.outcomes.filter((outcome) => isObj(outcome) && outcome.jointlyFeasible === true)
      .flatMap((outcome) => isObj(outcome) && typeof outcome.payout === 'string' && readDecimal(outcome.payout) !== null ? [outcome] : [])
      .sort((a, b) => Number(a.payout) - Number(b.payout))
    if (!outcomes.length) return []
    const positions = (Array.isArray(outcomes[0].contributions) ? outcomes[0].contributions : []).flatMap((item) => isObj(item) && typeof item.instrument === 'string'
      && typeof item.account === 'string' && typeof item.venue === 'string' ? [{ instrument: item.instrument, account: item.account, venue: item.venue }] : [])
    return [[event.id, { worst: outcomes[0].payout as Dec, best: outcomes.at(-1)!.payout as Dec, positions }]]
  }))
}
function payoff(v: unknown): PayoffAfterBasis | null {
  return isObj(v) ? { basis: dec(v.basis, 'payoff.basis'), worst: dec(v.worst, 'payoff.worst'), best: dec(v.best, 'payoff.best') } : null
}
function readBases(v: unknown): Exposure['bases'] {
  if (!isObj(v)) return { cashInclusive: null, acquisition: null }
  const c = isObj(v.cashInclusive) ? v.cashInclusive : null, a = isObj(v.acquisitionBasis) ? v.acquisitionBasis : null
  return {
    cashInclusive: c && { availability: oneOf(c.availability, ['calculated', 'unavailable'] as const, 'cashInclusive.availability'), reason: optStr(c.reason), denominator: optDec(c.denominator, 'cashInclusive.denominator'),
      rows: arr(c.rows, 'cashInclusive.rows').filter(isObj).map((r, i) => ({ kind: str(r.kind, `cashInclusive.rows[${i}].kind`), id: optStr(r.id) ?? 'unmapped', value: optDec(r.value, `cashInclusive.rows[${i}].value`), weight: ratio(r.weight) })) },
    acquisition: a && { denominator: optDec(a.denominator, 'acquisitionBasis.denominator'), unavailable: typeof a.unavailable === 'number' ? a.unavailable : 0,
      rows: arr(a.rows, 'acquisitionBasis.rows').filter(isObj).map((r, i) => ({ account: str(r.account, `acquisitionBasis.rows[${i}].account`), venue: str(r.venue, `acquisitionBasis.rows[${i}].venue`), instrument: str(r.instrument, `acquisitionBasis.rows[${i}].instrument`), basis: dec(r.basis, `acquisitionBasis.rows[${i}].basis`), weight: ratio(r.weight) })) },
  }
}
export function readExposure(raw: unknown): Exposure {
  const v = obj(raw, 'exposure'), ctx = obj(v.context, 'context'), ex = obj(v.exposure, 'exposure.exposure'), al = obj(v.allocation, 'allocation')
  const liq = isObj(v.liquidity) ? v.liquidity : null, res = isObj(v.resolutionExposure) ? v.resolutionExposure : null
  const optNat = (x: unknown, f: string) => (x == null ? null : nat(x, f))
  return {
    asset: str(v.asset, 'asset'), asOf: str(ctx.asOf, 'context.asOf'), evidenceRevision: str(ctx.evidenceRevision, 'context.evidenceRevision'),
    coverageRevision: str(ctx.coverageRevision, 'context.coverageRevision'), catalogRevision: str(v.catalogRevision, 'catalogRevision'),
    settlementEvidenceRevision: str(v.settlementEvidenceRevision, 'settlementEvidenceRevision'),
    instruments: arr(ex.instruments, 'exposure.instruments').map((x, i) => {
      const o = obj(x, `instruments[${i}]`), f = `instruments[${i}]`
      return { account: str(o.account, f + '.account'), venue: str(o.venue, f + '.venue'), instrument: str(o.instrument, f + '.instrument'),
        market: optStr(o.market), event: optStr(o.event), outcome: optStr(o.outcome), category: optStr(o.category), title: optStr(o.title),
        lifecycle: optStr(o.lifecycle) ?? 'unknown', quantity: dec(o.quantity, f + '.quantity'), quantityStatus: optStr(o.quantityStatus) ?? 'unknown',
        basis: optDec(o.basis, f + '.basis'), mark: optDec(o.mark, f + '.mark'), markAt: optStr(o.markAt), markStatus: optStr(o.markStatus) ?? 'unavailable',
        knownMarketValue: optDec(o.knownMarketValue, f + '.knownMarketValue'), resolvesAt: optStr(o.resolvesAt), tracked: readTracked(o.trackedPerformance) }
    }),
    byEvent: allocation(al.byEvent, 'allocation.byEvent'), byCategory: allocation(al.byCategory, 'allocation.byCategory'),
    allocations: Object.fromEntries(ALLOCATION_DIMENSIONS.flatMap((d) => (isObj(al[d]) ? [[d, allocation(al[d], 'allocation.' + d)]] : []))),
    bases: readBases(v.allocationBases),
    settlementAfterBasis: { gross: payoff(isObj(v.settlement) ? v.settlement.grossPayoff : null), feeInclusive: payoff(isObj(v.settlement) ? v.settlement.feeInclusivePayoff : null) },
    unmarkedPositions: optNat(al.unmarkedPositions, 'allocation.unmarkedPositions'),
    liquidity: liq && { measured: optNat(liq.measuredInstruments, 'liquidity.measuredInstruments'), open: optNat(liq.openInstruments, 'liquidity.openInstruments'),
      rows: (Array.isArray(liq.rows) ? liq.rows : []).map((x, i) => { const o = obj(x, `liquidity[${i}]`), f = `liquidity[${i}]`
        return { instrument: str(o.instrument, f + '.instrument'), source: optStr(o.source), observedAt: optStr(o.observedAt), retrievedAt: optStr(o.retrievedAt),
          bestBid: dec(o.bestBid, f + '.bestBid'), bestAsk: optDec(o.bestAsk, f + '.bestAsk'), bidQuantity: dec(o.bidQuantity, f + '.bidQuantity'),
          quantity: dec(o.quantity, f + '.quantity'), visibleBidQuantity: dec(o.visibleBidQuantity, f + '.visibleBidQuantity'), visibleBidValue: dec(o.visibleBidValue, f + '.visibleBidValue'),
          unpricedBeyondTopBid: dec(o.unpricedBeyondTopBid, f + '.unpricedBeyondTopBid'), relativeSpread: ratio(o.relativeSpread), absoluteSpread: optDec(o.absoluteSpread, f + '.absoluteSpread') } }) },
    settlement: settlementView(v.settlement),
    payouts: readPayouts(v.settlement), marketPayouts: readMarketPayouts(v.settlement),
    paths: readPaths(v.settlement),
    timeline: res && { undated: optNat(v.undatedPositions, 'undatedPositions'),
      buckets: (Array.isArray(res.buckets) ? res.buckets : []).map((b, i) => { const o = obj(b, `resolutionExposure.buckets[${i}]`)
        return { bucket: oneOf(o.bucket, BUCKETS, `buckets[${i}].bucket`), knownValue: dec(o.knownMarkedExposure, `buckets[${i}].knownMarkedExposure`),
          positions: arr(o.holdings, `buckets[${i}].holdings`).length,
          instrumentIds: arr(o.holdings, `buckets[${i}].holdings`).flatMap((h) => (typeof h === 'string' ? [h] : isObj(h) && typeof h.instrument === 'string' ? [h.instrument] : [])), unavailableMarks: nat(o.unavailableMarks, `buckets[${i}].unavailableMarks`) } }) },
    pendingEntitlements: Array.isArray(v.pendingEntitlements) ? v.pendingEntitlements.length : null,
  }
}

/** Revisions that must agree before results computed in separate requests are shown together. */
export function revisionConflicts(perf: Performance | null, exp: Exposure | null, valuationAsOf: string): string[] {
  const out: string[] = []
  if (perf && perf.asOf !== valuationAsOf) out.push('performance_cutoff')
  if (exp && exp.asOf !== valuationAsOf) out.push('exposure_cutoff')
  // Evidence and catalog revisions are digests over each endpoint's own selection (performance's depend on its `from`
  // window, exposure's on the holdings at the cutoff), so they're never compared across endpoints. Account coverage is
  // the shared input both read at one cutoff.
  if (perf && exp && perf.coverageRevision !== exp.coverageRevision) out.push('coverage_revision')
  return out
}
