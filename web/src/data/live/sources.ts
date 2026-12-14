/* Read-only public-wallet sources for an Actual portfolio. Only methods the backend reports as implemented and
   authorized in this environment are offered (`/v1/product-capabilities` and `/v1/providers`); nothing here asks for a
   private key, seed phrase or trading credential. Registering a wallet and its first synchronization are separate
   steps with their own outcomes: a failed sync leaves a registered account that can be synced again, and is never
   reported as connected data. Records and accounting come from the backend's own sync. */
import { BackendError, backendRequest } from '../liveWorkspace'
import { readValuation, type Valuation } from './contracts'
import { isSolanaWallet } from '../../lib/solanaKey'

export const WALLET_NAME = { polymarket: 'Polymarket', hyperliquid: 'Hyperliquid', jupiter: 'Jupiter' } as const
export type WalletVenue = keyof typeof WALLET_NAME
/** Venues read automatically: public wallets, and Kalshi through the owner's read-only API key. */
export const VENUE_NAME = { ...WALLET_NAME, kalshi: 'Kalshi' } as const
export type AutoVenue = keyof typeof VENUE_NAME

type Product = { readOnlyDemo?: boolean; runtime?: { continuousAccountTrackingConfigured?: boolean; accountAcquisition?: { accepted?: unknown; evaluation?: unknown } } }
type Providers = {
  items?: { providerCode?: string; accountKinds?: string[]; liveAccess?: string; accountAccess?: string }[]
  marketData?: { providerCode?: string; actualAccountTracking?: boolean }[]
  jupiterPrediction?: { walletTracking?: string }
}

/** The public-wallet venues this environment can register and keep tracking. Empty in the public demo and wherever
 *  account tracking isn't configured (hosted environments), so no method is offered that would be refused. A venue
 *  is offered only once its account acquisition passed acceptance (`runtime.accountAcquisition.accepted`), or to a
 *  local operator evaluating it (`evaluation`). */
export function connectableWallets(product: unknown, providers: unknown): WalletVenue[] {
  const p = (product ?? {}) as Product, d = (providers ?? {}) as Providers
  if (p.readOnlyDemo === true || p.runtime?.continuousAccountTrackingConfigured !== true) return []
  const listed = (x: unknown) => Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : []
  const offered = new Set([...listed(p.runtime.accountAcquisition?.accepted), ...listed(p.runtime.accountAcquisition?.evaluation)])
  const poly = Array.isArray(d.items) && d.items.some((x) => x?.providerCode === 'polymarket' && x.liveAccess === 'enabled' && !!x.accountKinds?.includes('public_wallet'))
  const hyper = Array.isArray(d.marketData) && d.marketData.some((x) => x?.providerCode === 'hyperliquid' && x.actualAccountTracking === true)
  const jupiter = typeof d.jupiterPrediction?.walletTracking === 'string' && d.jupiterPrediction.walletTracking.startsWith('positions,')
  return [...(poly ? ['polymarket' as const] : []), ...(hyper ? ['hyperliquid' as const] : []), ...(jupiter ? ['jupiter' as const] : [])].filter((v) => offered.has(v))
}

/** Whether owners can connect a Kalshi account with their own read-only API key here (`accountAccess: read_only_key`).
 *  Never in the public demo. */
export function kalshiKeyConnection(product: unknown, providers: unknown): boolean {
  const p = (product ?? {}) as Product, d = (providers ?? {}) as Providers
  if (p.readOnlyDemo === true) return false
  return Array.isArray(d.items) && d.items.some((x) => x?.providerCode === 'kalshi' && x.accountAccess === 'read_only_key')
}

let cached: Promise<{ wallets: WalletVenue[]; kalshiKey: boolean }> | null = null
const capabilities = (transport: typeof fetch) => (cached ??= Promise.all([backendRequest('product-capabilities', undefined, transport), backendRequest('providers', undefined, transport)])
  .then(([product, providers]) => ({ wallets: connectableWallets(product, providers), kalshiKey: kalshiKeyConnection(product, providers) }),
    () => { cached = null; return { wallets: [], kalshiKey: false } }))
/** Read once per page load; a failed read is retried on the next call and offers nothing meanwhile. */
export const availableWallets = (transport: typeof fetch = fetch) => capabilities(transport).then((x) => x.wallets)
export const availableKalshiKey = (transport: typeof fetch = fetch) => capabilities(transport).then((x) => x.kalshiKey)
export const resetAvailableWallets = () => { cached = null }

/** Connects a Kalshi account with a read-only API key. The backend asks Kalshi to confirm the key can only read before
 *  storing it sealed; it is never stored in the browser and never returned. */
export async function registerKalshiKey(portfolioId: string, keyId: string, privateKey: string, label?: string, transport: typeof fetch = fetch): Promise<RegisteredWallet> {
  const r = await backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/sources/kalshi`, { keyId: keyId.trim(), privateKey, ...(label ? { label } : {}) }, transport) as { id?: unknown; label?: unknown; alreadyRegistered?: unknown }
  if (typeof r?.id !== 'string') throw new Error('invalid_source_response')
  return { id: r.id, label: typeof r.label === 'string' ? r.label : 'Kalshi', alreadyRegistered: r.alreadyRegistered === true }
}

/** A public address in the venue's own format: EVM for Polymarket and Hyperliquid; for Solana a 32-byte public key
 *  on the ed25519 curve (a token or program account can't hold a wallet's positions). The backend checks the same. */
export function validAddress(venue: WalletVenue, address: string) {
  const a = address.trim()
  return venue === 'jupiter' ? !/^1+$/.test(a) && isSolanaWallet(a) : /^0x[0-9a-fA-F]{40}$/.test(a) && !/^0x0{40}$/i.test(a)
}

export interface RegisteredWallet { id: string; label: string; alreadyRegistered: boolean }
export async function registerWallet(portfolioId: string, venue: WalletVenue, address: string, label?: string, transport: typeof fetch = fetch): Promise<RegisteredWallet> {
  const r = await backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/sources/${venue}`, { walletAddress: address.trim(), ...(label ? { label } : {}) }, transport) as { id?: unknown; label?: unknown; alreadyRegistered?: unknown }
  if (typeof r?.id !== 'string') throw new Error('invalid_source_response')
  return { id: r.id, label: typeof r.label === 'string' ? r.label : WALLET_NAME[venue], alreadyRegistered: r.alreadyRegistered === true }
}

export interface SyncResult {
  status: 'complete' | 'partial' | 'failed'
  /** New records stored by this run. */
  persisted: number
  /** Records already held (a repeat read), so "nothing new" isn't "nothing at all". */
  known: number
  unresolved: number
  /** The run stopped at its time or page budget; the next run resumes from its checkpoint. */
  continues: boolean
}
const SYNC_BUDGET_CODES = ['sync_deadline_exceeded', 'provider_page_limit_reached']
/** One bounded read-only synchronization of a registered account. A run already in progress (the background tracker,
 *  or another tab) is `partial` and continuing, never a failure. */
export async function syncAccount(accountId: string, transport: typeof fetch = fetch): Promise<SyncResult> {
  let r: { status?: unknown; streams?: { recordsPersisted?: unknown; exactDuplicates?: unknown; unresolvedRecords?: unknown; status?: unknown; errorCode?: unknown }[] }
  try { r = await backendRequest(`provider-accounts/${encodeURIComponent(accountId)}/sync`, {}, transport) as typeof r }
  catch (e) {
    if (e instanceof BackendError && e.status === 409 && e.code === 'sync_already_running') return { status: 'partial', persisted: 0, known: 0, unresolved: 0, continues: true }
    throw e
  }
  const status = r?.status === 'complete' || r?.status === 'partial' ? r.status : 'failed'
  const streams = Array.isArray(r?.streams) ? r.streams : []
  const sum = (k: 'recordsPersisted' | 'unresolvedRecords' | 'exactDuplicates') => streams.reduce((t, s) => t + (typeof s?.[k] === 'number' ? s[k] as number : 0), 0)
  const continues = streams.some((s) => typeof s?.errorCode === 'string' && SYNC_BUDGET_CODES.includes(s.errorCode))
  return { status, persisted: sum('recordsPersisted'), known: sum('exactDuplicates'), unresolved: sum('unresolvedRecords'), continues }
}

/** A public account the venue's directory resolved, for the owner to confirm (see backend `providers/identity.ts`). */
export interface AccountCandidate {
  address: string
  displayName: string | null
  entered: 'trading_account' | 'login_wallet' | 'subaccount' | 'agent_wallet' | 'unknown'
  enteredAddress: string | null
  masterAddress?: string | null
  profile: 'found' | 'none'
  /** Username searches: the public username equals the query. */
  exact?: boolean
}
const ROLES = ['trading_account', 'login_wallet', 'subaccount', 'agent_wallet', 'unknown']
/** Looks up a username, profile link or address. The query goes in the request body, never a URL. */
export async function lookupAccount(venue: 'polymarket' | 'hyperliquid', query: string, transport: typeof fetch = fetch): Promise<AccountCandidate[]> {
  const r = await backendRequest('account-lookup', { venue, query: query.trim() }, transport) as { candidates?: unknown }
  if (!Array.isArray(r?.candidates)) throw new BackendError('invalid_response', 'invalid_account_lookup')
  return r.candidates.flatMap((c: Record<string, unknown>) => typeof c?.address === 'string' && /^0x[0-9a-f]{40}$/.test(c.address) && ROLES.includes(String(c.entered))
    ? [{ address: c.address, displayName: typeof c.displayName === 'string' ? c.displayName : null, entered: c.entered as AccountCandidate['entered'],
      enteredAddress: typeof c.enteredAddress === 'string' ? c.enteredAddress : null, masterAddress: typeof c.masterAddress === 'string' ? c.masterAddress : null,
      profile: c.profile === 'found' ? 'found' as const : 'none' as const, ...(typeof c.exact === 'boolean' ? { exact: c.exact } : {}) }] : [])
}

/** Each tracked account's synchronization, from the backend's stream checkpoints (`GET …/account-sync`): the latest
 *  outcome of every stream, a run in progress, and whether background tracking really continues it. One request. */
export type SyncState = 'never' | 'running' | 'complete' | 'continuing' | 'interrupted' | 'needs_attention'
export interface AccountSync {
  state: SyncState
  /** What the venue's current-position list covers; `partial` means open positions also come from history. */
  currentCoverage: 'complete' | 'partial' | 'none'
  /** Current positions and cash were read completely in their latest run. */
  currentComplete: boolean
  /** The venue's available history was read completely (not necessarily lifetime history). */
  historyComplete: boolean
  /** What the stored executions cover: everything the venue returns, a provider bound (e.g. recent fills only), or
   *  still partial. Only `complete` may be described as the account's whole history. */
  historyCoverage: 'complete' | 'bounded' | 'partial' | 'none'
  lastSuccessAt: string | null
  /** Provider records stored for the account, resolved or not. Not a count of usable investment records. */
  recordsStored: number
  /** Background tracking will run the account again by itself. */
  continuing: boolean
}
const SYNC_STATES: SyncState[] = ['never', 'running', 'complete', 'continuing', 'interrupted', 'needs_attention']
export async function accountSync(portfolioId: string, transport: typeof fetch = fetch): Promise<Map<string, AccountSync>> {
  const r = await backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/account-sync`, undefined, transport) as { items?: unknown }
  if (!Array.isArray(r?.items)) throw new BackendError('invalid_response', 'invalid_account_sync')
  return new Map((r.items as Record<string, unknown>[]).flatMap((row) => {
    if (typeof row?.accountId !== 'string' || !SYNC_STATES.includes(row.state as SyncState)) return []
    const c = (row.continuation ?? {}) as { active?: unknown }
    const coverage = ['complete', 'bounded', 'partial', 'none'].includes(String(row.historyCoverage)) ? row.historyCoverage as AccountSync['historyCoverage'] : 'partial'
    const current = ['complete', 'partial', 'none'].includes(String(row.currentCoverage)) ? row.currentCoverage as AccountSync['currentCoverage'] : 'none'
    return [[row.accountId, { state: row.state as SyncState, currentCoverage: current, currentComplete: row.currentComplete === true, historyComplete: row.historyComplete === true, historyCoverage: coverage,
      lastSuccessAt: typeof row.lastSuccessAt === 'string' ? row.lastSuccessAt : null,
      recordsStored: typeof row.recordsStored === 'number' ? row.recordsStored : 0, continuing: c.active === true }] as const]
  }))
}

/** What the backend's accounting made of an account's records at the valuation cutoff: reconstructed holdings (open
 *  and closed), how many open ones have an eligible current price, and its cash. Only these are investment records;
 *  stored observations that didn't resolve to a canonical instrument never appear here. */
export interface AccountEvidence { open: number; priced: number; closed: number; cash: 'known' | 'unknown' | 'none' }
export function accountEvidence(v: Pick<Valuation, 'holdings' | 'cash'> | null, accountId: string): AccountEvidence | null {
  if (!v) return null
  const held = v.holdings.filter((h) => h.account === accountId)
  const open = held.filter((h) => Number(h.quantity) > 0)
  const cash = v.cash.filter((c) => c.account === accountId)
  return { open: open.length, priced: open.filter((h) => h.marketValue != null).length, closed: held.length - open.length,
    cash: cash.some((c) => c.balance != null) ? 'known' : cash.length ? 'unknown' : 'none' }
}
/** The portfolio's valuation, read once after a synchronization to judge what is usable. */
export const readPortfolioValuation = async (portfolioId: string, transport: typeof fetch = fetch) =>
  readValuation(await backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/tracking/valuation`, undefined, transport))
