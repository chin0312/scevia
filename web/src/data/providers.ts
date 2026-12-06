/* Venue capabilities from the backend's provider read model (`GET /v1/providers`).

   The response has three parts, kept apart:
   - `items[]`: account adapters (account kinds, operations, live and account access);
   - `marketData[]`: market-only sources (discovery, current and historical references, refresh, Scenario Lab and
     Historical Replay support), each with its own denomination, `enabled` flag and `authorization`;
   - `forecast`: a qualified string map for one venue's forecast markets (e.g. `partial_registered_mints`).

   Each capability is read separately and never inferred from another: market data for a venue doesn't make account
   connection, reconciliation, verified settlement or background tracking available. Anything the response doesn't
   declare is `undeclared`, which the UI treats as unavailable. Backend codes are kept verbatim in `detail` for
   diagnostics; presentation copy comes from CAPABILITY_LABEL and STATE_LABEL. This module makes no requests. */

export const CAPABILITY_KEYS = [
  'discovery', 'identity', 'currentReferences', 'historicalReferences', 'accountConnection', 'reportedInventory',
  'reconciliation', 'verifiedSettlement', 'backgroundTracking', 'onDemandRefresh', 'scenarioLab', 'historicalReplay', 'underlyingContext',
] as const
export type CapabilityKey = (typeof CAPABILITY_KEYS)[number]
/** available: supported. partial: supported for part of the data (e.g. registered mints only). conditional: supported
 *  only under a stated condition (e.g. no live quote validated yet). unavailable: declared as not supported or
 *  disabled. undeclared: the read model says nothing about it. */
export type CapabilityState = 'available' | 'partial' | 'conditional' | 'unavailable' | 'undeclared'
export interface Capability { state: CapabilityState; detail?: string }
export type VenueSupport = Record<CapabilityKey, Capability>

export const CAPABILITY_LABEL: Record<CapabilityKey, string> = {
  discovery: 'Market discovery', identity: 'Identity verification', currentReferences: 'Current prices', historicalReferences: 'Price history',
  accountConnection: 'Account connection', reportedInventory: 'Reported holdings', reconciliation: 'Financial reconciliation',
  verifiedSettlement: 'Verified settlement', backgroundTracking: 'Background tracking', onDemandRefresh: 'Refresh on request',
  scenarioLab: 'Scenario Lab', historicalReplay: 'Historical Replay', underlyingContext: 'Underlying asset context',
}
export const STATE_LABEL: Record<CapabilityState, string> = {
  available: 'Available', partial: 'Partial', conditional: 'Limited', unavailable: 'Not available', undeclared: 'Not available',
}
export const isUsable = (c: Capability | undefined) => c?.state === 'available' || c?.state === 'partial' || c?.state === 'conditional'

/* ───────────── Contract shapes (as reviewed in the backend's provider route) ───────────── */
export interface ProviderAdapterItem {
  providerCode: string; displayName?: string; adapterKind?: string; accountKinds?: string[]
  liveAccess?: string; accountAccess?: string; operations?: Record<string, string>
  streams?: { name: string; entities: string[]; strategy: 'full_refresh' | 'provider_checkpoint'; snapshotSemantics: Record<string, 'complete' | 'incremental'> }[]
  pagination?: string; incrementalSync?: string
}
export interface MarketDataSource {
  providerCode: string; denomination: string; enabled: boolean; families: string[]; authorization: string
  discovery: boolean; currentReferences: boolean; historicalObservations: boolean; onDemandRefresh: boolean; continuousTracking: boolean
  scenarioLab: boolean; historicalReplay: boolean; actualAccountTracking: boolean; financialReconciliation: boolean
}
export interface ProvidersResponse { items?: ProviderAdapterItem[]; marketData?: MarketDataSource[]; forecast?: Record<string, string> }

export interface ProviderSupport {
  providerCode: string
  /** Display name from the account adapter when it has one; otherwise null (the registry or the code is used). */
  displayName: string | null
  /** Denominations the market-data source declares (e.g. USDC, MANA). */
  denominations: string[]
  /** Market families the source supports, verbatim (e.g. `virtual_binary_cpmm`). */
  families: string[]
  /** False when the source is disabled or not authorized; every capability is then unavailable. */
  enabled: boolean
  authorization: string | null
  support: VenueSupport
}

const empty = (): VenueSupport => Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, { state: 'undeclared' }])) as VenueSupport
const fromBool = (v: unknown, field: string): Capability => (v === true ? { state: 'available', detail: field } : v === false ? { state: 'unavailable', detail: field } : { state: 'undeclared' })
/** A qualified string from the backend: `enabled` → available, `disabled` / `unavailable` → unavailable,
 *  `partial_*` → partial, `conditional_*` → conditional. Anything else is kept as undeclared (never guessed). */
export function fromCode(v: unknown): Capability {
  if (typeof v !== 'string') return { state: 'undeclared' }
  if (v === 'enabled' || v === 'available' || v === 'authorized') return { state: 'available', detail: v }
  if (v === 'disabled' || v === 'unavailable') return { state: 'unavailable', detail: v }
  if (v.startsWith('partial')) return { state: 'partial', detail: v }
  if (v.startsWith('conditional') || v.endsWith('_required')) return { state: 'conditional', detail: v }
  return { state: 'undeclared', detail: v }
}
// `forecast` keys → capability keys. Keys not listed (e.g. `venue`, `externalUse`) aren't capabilities.
const FORECAST_KEYS: Record<string, CapabilityKey> = {
  discovery: 'discovery', identityVerification: 'identity', walletRegistration: 'accountConnection', reportedInventory: 'reportedInventory',
  currentReferences: 'currentReferences', historicalObservations: 'historicalReferences', financialReconciliation: 'reconciliation',
  settlement: 'verifiedSettlement', underlyingContext: 'underlyingContext',
}

/** Per-provider support from a `/v1/providers` response. Unknown or malformed parts are ignored, never filled in. */
export function supportFromProviders(res: ProvidersResponse): ProviderSupport[] {
  const out = new Map<string, ProviderSupport>()
  const get = (code: string) => {
    let p = out.get(code)
    if (!p) { p = { providerCode: code, displayName: null, denominations: [], families: [], enabled: true, authorization: null, support: empty() }; out.set(code, p) }
    return p
  }
  for (const m of Array.isArray(res.marketData) ? res.marketData : []) {
    if (!m || typeof m.providerCode !== 'string') continue
    const p = get(m.providerCode)
    if (typeof m.denomination === 'string' && !p.denominations.includes(m.denomination)) p.denominations.push(m.denomination)
    p.families = [...new Set([...p.families, ...(Array.isArray(m.families) ? m.families.filter((f) => typeof f === 'string') : [])])]
    p.authorization = typeof m.authorization === 'string' ? m.authorization : null
    p.enabled = m.enabled === true && m.authorization !== 'disabled'
    Object.assign(p.support, {
      discovery: fromBool(m.discovery, 'discovery'), currentReferences: fromBool(m.currentReferences, 'currentReferences'),
      historicalReferences: fromBool(m.historicalObservations, 'historicalObservations'), onDemandRefresh: fromBool(m.onDemandRefresh, 'onDemandRefresh'),
      backgroundTracking: fromBool(m.continuousTracking, 'continuousTracking'), scenarioLab: fromBool(m.scenarioLab, 'scenarioLab'),
      historicalReplay: fromBool(m.historicalReplay, 'historicalReplay'), accountConnection: fromBool(m.actualAccountTracking, 'actualAccountTracking'),
      reconciliation: fromBool(m.financialReconciliation, 'financialReconciliation'),
    })
  }
  const f = res.forecast
  if (f && typeof f === 'object' && typeof f.venue === 'string') {
    const p = get(f.venue)
    for (const [k, key] of Object.entries(FORECAST_KEYS)) if (k in f) p.support[key] = fromCode(f[k])
  }
  for (const it of Array.isArray(res.items) ? res.items : []) {
    if (!it || typeof it.providerCode !== 'string') continue
    const p = get(it.providerCode)
    if (typeof it.displayName === 'string' && it.displayName.trim()) p.displayName = it.displayName.trim()
    // Account access is only what the adapter declares; a missing field leaves the market-data declaration as is.
    if (it.accountAccess !== undefined) p.support.accountConnection = fromCode(it.accountAccess)
  }
  // A disabled source supports nothing, whatever its booleans say.
  for (const p of out.values()) if (!p.enabled) for (const k of CAPABILITY_KEYS) if (p.support[k].state !== 'undeclared') p.support[k] = { state: 'unavailable', detail: p.authorization ?? 'disabled' }
  return [...out.values()]
}
