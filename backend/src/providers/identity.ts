/* Public account identification for read-only tracking.
   Turns what a person knows about their account (a Polymarket username, profile link or address; a Hyperliquid
   address) into the canonical trading account that holds positions, with the evidence for that mapping. It reads
   public provider directories only: it never fetches a user-supplied URL, never asks for keys or signatures, and an
   address lookup never proves ownership. Several matches are returned for the person to choose; none is picked. */
import { z } from 'zod'
import { PolymarketHttpClient, PolymarketRequestError } from './polymarket/http.js'

export type AccountRole = 'trading_account' | 'login_wallet' | 'subaccount' | 'agent_wallet' | 'unknown'
export interface AccountCandidate {
  /** The address Scevia tracks: Polymarket's proxy (trading) wallet, Hyperliquid's master or subaccount. */
  address: string
  /** Public display name, only when the profile makes it public; else the provider's pseudonym. */
  displayName: string | null
  /** What the entered value turned out to be, relative to `address`. */
  entered: AccountRole
  /** The entered address when it differs from the tracked one (a login wallet, or an agent wallet). */
  enteredAddress: string | null
  /** Hyperliquid only: the master account of a subaccount. Tracking stays on the subaccount itself. */
  masterAddress?: string | null
  profile: 'found' | 'none'
  createdAt: string | null
  /** The public username equals what was searched (username searches only). Directory results are fuzzy. */
  exact?: boolean
}
export interface LookupResult {
  venue: 'polymarket' | 'hyperliquid'
  input: 'address' | 'username' | 'profile_url'
  candidates: AccountCandidate[]
}

/** The input or the account itself is refused: malformed input (`invalid_account_input`, `invalid_profile_url`), a
 *  confirmed unsupported account (`vault_not_supported`, `agent_wallet_not_trading_account`,
 *  `polymarket_login_wallet`) or a confirmed missing one (`hyperliquid_account_missing`). Never retried, and never
 *  bypassed by adding the address as entered. */
export class IdentityInputError extends Error {}
/** The directory didn't answer (`identity_lookup_unavailable`, `identity_lookup_rate_limited`,
 *  `identity_lookup_invalid_response`): nothing is known about the account. */
export class IdentityUpstreamError extends Error {}

const EVM = /^0x[0-9a-fA-F]{40}$/
const USERNAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,49}$/
const MAX_CANDIDATES = 5

/** Reads what was pasted without fetching it: a Polymarket profile URL, `@username`, a username or an address. */
export function parsePolymarketInput(raw: string): { kind: 'address' | 'username' | 'profile_url'; value: string } {
  const text = raw.trim()
  if (!text || text.length > 300) throw new IdentityInputError('invalid_account_input')
  if (EVM.test(text)) {
    if (/^0x0{40}$/i.test(text)) throw new IdentityInputError('invalid_account_input')
    return { kind: 'address', value: text.toLowerCase() }
  }
  if (/^(https?:\/\/)?(www\.)?polymarket\.com\//i.test(text)) {
    let url: URL
    try { url = new URL(/^https?:\/\//i.test(text) ? text : 'https://' + text) } catch { throw new IdentityInputError('invalid_profile_url') }
    if (!['polymarket.com', 'www.polymarket.com'].includes(url.hostname.toLowerCase())) throw new IdentityInputError('invalid_profile_url')
    let parts: string[]
    try { parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent) } catch { throw new IdentityInputError('invalid_profile_url') }
    // polymarket.com/@name, polymarket.com/profile/0x…, polymarket.com/profile/@name
    const segment = parts[0]?.startsWith('@') ? parts[0] : parts[0] === 'profile' ? parts[1] : undefined
    if (!segment) throw new IdentityInputError('invalid_profile_url')
    const value = segment.replace(/^@/, '')
    if (EVM.test(value) && !/^0x0{40}$/i.test(value)) return { kind: 'profile_url', value: value.toLowerCase() }
    if (USERNAME.test(value)) return { kind: 'profile_url', value }
    throw new IdentityInputError('invalid_profile_url')
  }
  const name = text.replace(/^@/, '')
  if (USERNAME.test(name)) return { kind: 'username', value: name }
  throw new IdentityInputError('invalid_account_input')
}

const profileSchema = z.object({
  proxyWallet: z.string().regex(EVM).nullish(),
  name: z.string().max(200).nullish(),
  pseudonym: z.string().max(200).nullish(),
  displayUsernamePublic: z.boolean().nullish(),
  createdAt: z.string().max(60).nullish(),
}).passthrough()
type Profile = z.infer<typeof profileSchema>
const displayName = (p: Profile) => (p.displayUsernamePublic && p.name?.trim()) || p.pseudonym?.trim() || null

export class AccountIdentityResolver {
  constructor(
    private readonly polymarket = new PolymarketHttpClient(),
    private readonly hyperliquidFetch: typeof fetch = fetch,
  ) {}

  async polymarketLookup(raw: string, signal?: AbortSignal): Promise<LookupResult> {
    const input = parsePolymarketInput(raw)
    const kind = input.kind === 'profile_url' ? 'profile_url' : input.kind
    if (EVM.test(input.value)) {
      const profile = await this.polymarketProfile(input.value, signal)
      if (!profile?.proxyWallet) {
        // No public profile: the address may still be a trading account; tracking will say whether it has activity.
        return { venue: 'polymarket', input: kind, candidates: [{ address: input.value, displayName: null, entered: 'unknown',
          enteredAddress: null, profile: 'none', createdAt: null }] }
      }
      const proxy = profile.proxyWallet.toLowerCase()
      return { venue: 'polymarket', input: kind, candidates: [{ address: proxy, displayName: displayName(profile),
        entered: proxy === input.value ? 'trading_account' : 'login_wallet', enteredAddress: proxy === input.value ? null : input.value,
        profile: 'found', createdAt: profile.createdAt ?? null }] }
    }
    let reply: unknown
    try {
      reply = await this.polymarket.getGamma('public-search', new URLSearchParams({ q: input.value, search_profiles: 'true',
        search_tags: 'false', limit_per_type: String(MAX_CANDIDATES) }), signal)
    } catch (error) { throw upstream(error) }
    const profiles = z.object({ profiles: z.array(z.unknown()).max(50).nullish() }).passthrough().safeParse(reply)
    if (!profiles.success) throw new IdentityUpstreamError('identity_lookup_invalid_response')
    const wanted = input.value.toLowerCase()
    const seen = new Set<string>()
    const candidates = (profiles.data.profiles ?? []).flatMap((row) => {
      const p = profileSchema.safeParse(row)
      if (!p.success || !p.data.proxyWallet) return []
      const address = p.data.proxyWallet.toLowerCase()
      if (seen.has(address)) return []
      seen.add(address)
      return [{ p: p.data, address }]
    })
      // An exact public username first; otherwise the provider's order. The person always chooses.
      .sort((a, b) => Number(b.p.displayUsernamePublic === true && b.p.name?.toLowerCase() === wanted)
        - Number(a.p.displayUsernamePublic === true && a.p.name?.toLowerCase() === wanted))
      .slice(0, MAX_CANDIDATES)
      .map(({ p, address }): AccountCandidate => ({ address, displayName: displayName(p), entered: 'trading_account',
        enteredAddress: null, profile: 'found', createdAt: p.createdAt ?? null, exact: p.displayUsernamePublic === true && p.name?.toLowerCase() === wanted }))
    return { venue: 'polymarket', input: kind, candidates }
  }

  private async polymarketProfile(address: string, signal?: AbortSignal): Promise<Profile | null> {
    try {
      const parsed = profileSchema.safeParse(await this.polymarket.getGamma('public-profile', new URLSearchParams({ address }), signal))
      if (!parsed.success) throw new IdentityUpstreamError('identity_lookup_invalid_response')
      return parsed.data
    } catch (error) {
      if (error instanceof PolymarketRequestError && error.code === 'polymarket_not_found') return null
      throw upstream(error)
    }
  }

  /** Hyperliquid's `userRole`. `user` doesn't prove the account exists or has activity; an agent (API) wallet holds
   *  nothing itself and resolves to the account it trades for. Vaults aren't personal accounts. */
  async hyperliquidLookup(raw: string, signal?: AbortSignal): Promise<LookupResult> {
    const address = raw.trim()
    if (!EVM.test(address) || /^0x0{40}$/i.test(address)) throw new IdentityInputError('invalid_account_input')
    const user = address.toLowerCase()
    let reply: unknown
    try {
      const response = await this.hyperliquidFetch('https://api.hyperliquid.xyz/info', { method: 'POST', redirect: 'error',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'userRole', user }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(6500)]) : AbortSignal.timeout(6500) })
      if (!response.ok) throw new IdentityUpstreamError('identity_lookup_unavailable')
      const text = await response.text()
      if (text.length > 4096) throw new IdentityUpstreamError('identity_lookup_invalid_response')
      reply = JSON.parse(text)
    } catch (error) { throw upstream(error) }
    const role = z.discriminatedUnion('role', [
      z.object({ role: z.literal('user') }),
      z.object({ role: z.literal('missing') }),
      z.object({ role: z.literal('vault') }),
      z.object({ role: z.literal('agent'), data: z.object({ user: z.string().regex(EVM) }) }),
      z.object({ role: z.literal('subAccount'), data: z.object({ master: z.string().regex(EVM) }) }),
    ]).safeParse(reply)
    if (!role.success) throw new IdentityUpstreamError('identity_lookup_invalid_response')
    const base = { displayName: null, profile: 'none' as const, createdAt: null }
    switch (role.data.role) {
      case 'vault': throw new IdentityInputError('vault_not_supported')
      case 'agent': return { venue: 'hyperliquid', input: 'address', candidates: [{ ...base, address: role.data.data.user.toLowerCase(), entered: 'agent_wallet', enteredAddress: user }] }
      case 'subAccount': return { venue: 'hyperliquid', input: 'address', candidates: [{ ...base, address: user, entered: 'subaccount', enteredAddress: null, masterAddress: role.data.data.master.toLowerCase() }] }
      // `missing`: Hyperliquid has never seen this address. `user` doesn't prove activity; tracking says whether it has any.
      case 'missing': throw new IdentityInputError('hyperliquid_account_missing')
      default: return { venue: 'hyperliquid', input: 'address', candidates: [{ ...base, address: user, entered: 'trading_account', enteredAddress: null }] }
    }
  }
}

/** The registration boundary: the address about to be tracked must be the account that holds the positions, not a
 *  login wallet, an API (agent) wallet or a vault. Fails closed: when the directory can't answer, nothing is
 *  registered, because tracking the wrong address would silently change which account the portfolio reports. */
export async function verifyTrackedAccount(resolver: Pick<AccountIdentityResolver, 'polymarketLookup' | 'hyperliquidLookup'>,
  venue: 'polymarket' | 'hyperliquid', address: string, signal?: AbortSignal): Promise<void> {
  const value = address.toLowerCase()
  const result = venue === 'polymarket' ? await resolver.polymarketLookup(value, signal) : await resolver.hyperliquidLookup(value, signal)
  const [candidate] = result.candidates
  if (!candidate) throw new IdentityUpstreamError('identity_lookup_invalid_response')
  if (candidate.entered === 'agent_wallet') throw new IdentityInputError('agent_wallet_not_trading_account')
  if (candidate.entered === 'login_wallet' || candidate.address !== value) throw new IdentityInputError('polymarket_login_wallet')
}

function upstream(error: unknown) {
  if (error instanceof IdentityUpstreamError || error instanceof IdentityInputError) return error
  if (error instanceof PolymarketRequestError && error.code === 'polymarket_rate_limited') return new IdentityUpstreamError('identity_lookup_rate_limited')
  return new IdentityUpstreamError('identity_lookup_unavailable', { cause: error })
}
