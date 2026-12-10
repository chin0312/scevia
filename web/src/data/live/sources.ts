/* Read-only public-wallet sources for an Actual portfolio. Only methods the backend reports as implemented and
   authorized in this environment are offered (`/v1/product-capabilities` and `/v1/providers`); nothing here asks for a
   private key, seed phrase or trading credential. Registering a wallet and its first synchronization are separate
   steps with their own outcomes: a failed sync leaves a registered account that can be synced again, and is never
   reported as connected data. Records and accounting come from the backend's own sync. */
import { backendRequest } from '../liveWorkspace'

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
export async function registerWallet(portfolioId: string, venue: WalletVenue, address: string, transport: typeof fetch = fetch): Promise<RegisteredWallet> {
  const r = await backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/sources/${venue}`, { walletAddress: address.trim() }, transport) as { id?: unknown; label?: unknown; alreadyRegistered?: unknown }
  if (typeof r?.id !== 'string') throw new Error('invalid_source_response')
  return { id: r.id, label: typeof r.label === 'string' ? r.label : WALLET_NAME[venue], alreadyRegistered: r.alreadyRegistered === true }
}

export interface SyncResult { status: 'complete' | 'partial' | 'failed'; persisted: number; unresolved: number }
/** One bounded read-only synchronization of a registered account. */
export async function syncAccount(accountId: string, transport: typeof fetch = fetch): Promise<SyncResult> {
  const r = await backendRequest(`provider-accounts/${encodeURIComponent(accountId)}/sync`, {}, transport) as { status?: unknown; streams?: { recordsPersisted?: unknown; unresolvedRecords?: unknown }[] }
  const status = r?.status === 'complete' || r?.status === 'partial' ? r.status : 'failed'
  const streams = Array.isArray(r?.streams) ? r.streams : []
  const sum = (k: 'recordsPersisted' | 'unresolvedRecords') => streams.reduce((t, s) => t + (typeof s?.[k] === 'number' ? s[k] as number : 0), 0)
  return { status, persisted: sum('recordsPersisted'), unresolved: sum('unresolvedRecords') }
}
