/* Read-only public-wallet sources for an Actual portfolio. Only methods the backend reports as implemented and
   authorized in this environment are offered (`/v1/product-capabilities` and `/v1/providers`); nothing here asks for a
   private key, seed phrase or trading credential. Registering a wallet and its first synchronization are separate
   steps with their own outcomes: a failed sync leaves a registered account that can be synced again, and is never
   reported as connected data. Records and accounting come from the backend's own sync. */
import { BackendError, backendRequest } from '../liveWorkspace'

export const WALLET_NAME = { polymarket: 'Polymarket', hyperliquid: 'Hyperliquid', jupiter: 'Jupiter' } as const
export type WalletVenue = keyof typeof WALLET_NAME

type Product = { readOnlyDemo?: boolean; runtime?: { continuousAccountTrackingConfigured?: boolean } }
type Providers = {
  items?: { providerCode?: string; accountKinds?: string[]; liveAccess?: string }[]
  marketData?: { providerCode?: string; actualAccountTracking?: boolean }[]
  jupiterPrediction?: { walletTracking?: string }
}

/** The public-wallet venues this environment can register and keep tracking. Empty in the public demo and wherever
 *  account tracking isn't configured (hosted environments), so no method is offered that would be refused. */
export function connectableWallets(product: unknown, providers: unknown): WalletVenue[] {
  const p = (product ?? {}) as Product, d = (providers ?? {}) as Providers
  if (p.readOnlyDemo === true || p.runtime?.continuousAccountTrackingConfigured !== true) return []
  const poly = Array.isArray(d.items) && d.items.some((x) => x?.providerCode === 'polymarket' && x.liveAccess === 'enabled' && !!x.accountKinds?.includes('public_wallet'))
  const hyper = Array.isArray(d.marketData) && d.marketData.some((x) => x?.providerCode === 'hyperliquid' && x.actualAccountTracking === true)
  const jupiter = typeof d.jupiterPrediction?.walletTracking === 'string' && d.jupiterPrediction.walletTracking.startsWith('positions,')
  return [...(poly ? ['polymarket' as const] : []), ...(hyper ? ['hyperliquid' as const] : []), ...(jupiter ? ['jupiter' as const] : [])]
}

let cached: Promise<WalletVenue[]> | null = null
/** Read once per page load; a failed read is retried on the next call and offers nothing meanwhile. */
export const availableWallets = (transport: typeof fetch = fetch) => (cached ??= Promise.all([backendRequest('product-capabilities', undefined, transport), backendRequest('providers', undefined, transport)])
  .then(([product, providers]) => connectableWallets(product, providers), () => { cached = null; return [] }))
export const resetAvailableWallets = () => { cached = null }

/** A public address in the venue's own format (EVM for Polymarket and Hyperliquid, base58 for Solana). */
export function validAddress(venue: WalletVenue, address: string) {
  const a = address.trim()
  return venue === 'jupiter' ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a) && !/^1+$/.test(a) : /^0x[0-9a-fA-F]{40}$/.test(a) && !/^0x0{40}$/i.test(a)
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

/** The latest synchronization of each provider account in a portfolio, from its recorded runs (one request). */
export interface AccountSync { state: 'running' | 'complete' | 'partial' | 'failed'; at: string; records: number; continues: boolean }
export async function latestSyncs(portfolioId: string, transport: typeof fetch = fetch): Promise<Map<string, AccountSync>> {
  const r = await backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/sync-runs?limit=100`, undefined, transport) as { items?: unknown }
  if (!Array.isArray(r?.items)) throw new BackendError('invalid_response', 'invalid_sync_runs')
  // Runs are newest first; an account's latest attempt groups its streams started within a minute of the newest one.
  const out = new Map<string, AccountSync & { started: number }>()
  for (const row of r.items as Record<string, unknown>[]) {
    const id = row?.providerAccountId, started = Date.parse(String(row?.startedAt))
    if (typeof id !== 'string' || !Number.isFinite(started)) continue
    const status = String(row.status)
    const runState: AccountSync['state'] = status === 'running' ? 'running' : status === 'complete' ? 'complete' : status === 'partial' ? 'partial' : 'failed'
    const records = (typeof row.recordsPersisted === 'number' ? row.recordsPersisted : 0) + (typeof row.exactDuplicates === 'number' ? row.exactDuplicates : 0)
    const continues = typeof row.errorCode === 'string' && SYNC_BUDGET_CODES.includes(row.errorCode)
    const cur = out.get(id)
    if (!cur) { out.set(id, { state: runState, at: String(row.finishedAt ?? row.startedAt), records, continues, started }); continue }
    if (cur.started - started > 60_000) continue
    const rank = { running: 0, failed: 1, partial: 2, complete: 3 } as const
    out.set(id, { ...cur, state: rank[runState] < rank[cur.state] ? runState : cur.state, records: cur.records + records, continues: cur.continues || continues })
  }
  return new Map([...out].map(([k, { started: _s, ...v }]) => [k, v]))
}
