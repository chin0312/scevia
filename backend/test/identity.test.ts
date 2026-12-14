import { describe, expect, it } from 'vitest'
import { AccountIdentityResolver, IdentityInputError, IdentityUpstreamError, parsePolymarketInput, verifyTrackedAccount } from '../src/providers/identity.js'
import { generateKeyPairSync } from 'node:crypto'
import { isSolanaWallet, onCurve } from '../src/providers/solana/public-key.js'
import { PolymarketHttpClient } from '../src/providers/polymarket/http.js'

const PROXY = '0x' + 'ab'.repeat(20)
const LOGIN = '0x' + 'cd'.repeat(20)
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const polymarket = (handler: (url: URL) => Response) => new PolymarketHttpClient((async (input: string | URL | Request) => handler(new URL(String(input)))) as typeof fetch)

describe('Polymarket account input', () => {
  it('reads addresses, usernames and profile links without fetching them', () => {
    expect(parsePolymarketInput(' ' + PROXY.toUpperCase().replace('0X', '0x') + ' ')).toEqual({ kind: 'address', value: PROXY })
    expect(parsePolymarketInput('@its.theo')).toEqual({ kind: 'username', value: 'its.theo' })
    expect(parsePolymarketInput('https://polymarket.com/@its.theo?tab=activity')).toEqual({ kind: 'profile_url', value: 'its.theo' })
    expect(parsePolymarketInput('polymarket.com/profile/' + PROXY)).toEqual({ kind: 'profile_url', value: PROXY })
    expect(parsePolymarketInput('https://www.polymarket.com/profile/@someone')).toEqual({ kind: 'profile_url', value: 'someone' })
  })
  it('refuses other hosts, empty addresses, keys and seed phrases', () => {
    for (const bad of ['https://evil.example/@x', 'https://polymarket.com.evil.example/@x', 'https://polymarket.com/event/foo',
      '0x' + '0'.repeat(40), 'a'.repeat(64), 'abandon '.repeat(11) + 'about', '']) {
      expect(() => parsePolymarketInput(bad), bad).toThrow(IdentityInputError)
    }
  })
  it('treats malformed URL encoding as invalid input, not a directory outage', () => {
    expect(() => parsePolymarketInput('https://polymarket.com/@%E0%A4%A')).toThrow(IdentityInputError)
    expect(() => parsePolymarketInput('polymarket.com/profile/%ZZ')).toThrow('invalid_profile_url')
  })
})

describe('Polymarket identity resolution', () => {
  it('resolves a login wallet to its trading (proxy) account, and shows a username only when public', async () => {
    const resolver = new AccountIdentityResolver(polymarket((url) => {
      expect(url.pathname).toBe('/public-profile')
      expect(url.searchParams.get('address')).toBe(LOGIN)
      return json({ proxyWallet: PROXY, name: 'hidden-name', pseudonym: 'Calm-River', displayUsernamePublic: false, createdAt: '2025-01-01T00:00:00Z' })
    }))
    expect(await resolver.polymarketLookup(LOGIN)).toEqual({ venue: 'polymarket', input: 'address', candidates: [{
      address: PROXY, displayName: 'Calm-River', entered: 'login_wallet', enteredAddress: LOGIN, profile: 'found', createdAt: '2025-01-01T00:00:00Z' }] })
  })
  it('keeps an address without a public profile as entered, marked unknown', async () => {
    const resolver = new AccountIdentityResolver(polymarket(() => json({ type: 'not found' }, 404)))
    const result = await resolver.polymarketLookup(PROXY)
    expect(result.candidates).toEqual([expect.objectContaining({ address: PROXY, entered: 'unknown', profile: 'none' })])
  })
  it('returns every matching profile for the person to choose, exact public username first, never picking one', async () => {
    const other = '0x' + 'ef'.repeat(20)
    const resolver = new AccountIdentityResolver(polymarket((url) => {
      expect(url.pathname).toBe('/public-search')
      expect(url.searchParams.get('search_profiles')).toBe('true')
      return json({ profiles: [
        { proxyWallet: other, name: 'theodore', pseudonym: 'A', displayUsernamePublic: true },
        { proxyWallet: PROXY, name: 'theo', pseudonym: 'B', displayUsernamePublic: true },
        { proxyWallet: PROXY, name: 'theo', pseudonym: 'B', displayUsernamePublic: true },
        { name: 'no-wallet' },
      ] })
    }))
    const result = await resolver.polymarketLookup('theo')
    expect(result.input).toBe('username')
    expect(result.candidates.map((c) => [c.address, c.displayName, c.exact])).toEqual([[PROXY, 'theo', true], [other, 'theodore', false]])
  })
  it('reports an unavailable directory as such, never as no account', async () => {
    const resolver = new AccountIdentityResolver(polymarket(() => json({}, 503)))
    await expect(resolver.polymarketLookup('theo')).rejects.toThrow('identity_lookup_unavailable')
  })
})

describe('Hyperliquid identity resolution', () => {
  const hl = (body: unknown) => new AccountIdentityResolver(undefined, (async () => json(body)) as unknown as typeof fetch)
  it('resolves an agent (API) wallet to the account it trades for', async () => {
    const result = await hl({ role: 'agent', data: { user: PROXY } }).hyperliquidLookup(LOGIN)
    expect(result.candidates).toEqual([expect.objectContaining({ address: PROXY, entered: 'agent_wallet', enteredAddress: LOGIN })])
  })
  it('keeps a subaccount as the tracked account, with its master', async () => {
    const result = await hl({ role: 'subAccount', data: { master: PROXY } }).hyperliquidLookup(LOGIN)
    expect(result.candidates).toEqual([expect.objectContaining({ address: LOGIN, entered: 'subaccount', masterAddress: PROXY })])
  })
  it('refuses vaults and malformed answers', async () => {
    await expect(hl({ role: 'vault' }).hyperliquidLookup(LOGIN)).rejects.toThrow('vault_not_supported')
    await expect(hl({ role: 'agent' }).hyperliquidLookup(LOGIN)).rejects.toThrow('identity_lookup_invalid_response')
  })
  it('names an address Hyperliquid has never seen as missing, a refusal rather than an outage', async () => {
    const missing = hl({ role: 'missing' }).hyperliquidLookup(LOGIN)
    await expect(missing).rejects.toThrow(IdentityInputError)
    await expect(missing).rejects.toThrow('hyperliquid_account_missing')
  })
})

describe('Registration boundary', () => {
  const hl = (body: unknown, status = 200) => new AccountIdentityResolver(undefined, (async () => json(body, status)) as unknown as typeof fetch)
  it('accepts a main account and a subaccount as entered', async () => {
    await expect(verifyTrackedAccount(hl({ role: 'user' }), 'hyperliquid', LOGIN)).resolves.toBeUndefined()
    await expect(verifyTrackedAccount(hl({ role: 'subAccount', data: { master: PROXY } }), 'hyperliquid', LOGIN)).resolves.toBeUndefined()
  })
  it('refuses a vault, an agent wallet and a missing account, whatever the client offered', async () => {
    await expect(verifyTrackedAccount(hl({ role: 'vault' }), 'hyperliquid', LOGIN)).rejects.toThrow('vault_not_supported')
    await expect(verifyTrackedAccount(hl({ role: 'agent', data: { user: PROXY } }), 'hyperliquid', LOGIN)).rejects.toThrow('agent_wallet_not_trading_account')
    await expect(verifyTrackedAccount(hl({ role: 'missing' }), 'hyperliquid', LOGIN)).rejects.toThrow('hyperliquid_account_missing')
  })
  it('refuses a Polymarket login wallet, and accepts an address with no public profile', async () => {
    const login = new AccountIdentityResolver(polymarket(() => json({ proxyWallet: PROXY })))
    await expect(verifyTrackedAccount(login, 'polymarket', LOGIN)).rejects.toThrow('polymarket_login_wallet')
    await expect(verifyTrackedAccount(login, 'polymarket', PROXY)).resolves.toBeUndefined()
    const none = new AccountIdentityResolver(polymarket(() => json({ type: 'not found' }, 404)))
    await expect(verifyTrackedAccount(none, 'polymarket', PROXY)).resolves.toBeUndefined()
  })
  it('fails closed when the directory is unavailable', async () => {
    await expect(verifyTrackedAccount(hl({}, 503), 'hyperliquid', LOGIN)).rejects.toThrow(IdentityUpstreamError)
    await expect(verifyTrackedAccount(new AccountIdentityResolver(polymarket(() => json({}, 503))), 'polymarket', PROXY)).rejects.toThrow(IdentityUpstreamError)
  })
})

describe('Solana wallet addresses', () => {
  it('accepts on-curve public keys and refuses program-derived, short and non-base58 addresses', () => {
    expect(isSolanaWallet('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')).toBe(true)
    // 32 bytes of 0x01 decompress to a curve point; 32 bytes of 0x02 don't (no key can sign for such an address, like
    // a program-derived token account).
    expect(isSolanaWallet('4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi')).toBe(true)
    expect(isSolanaWallet('8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR')).toBe(false)
    // Every freshly generated ed25519 key is on the curve.
    for (let i = 0; i < 20; i += 1) {
      const raw = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)
      expect(onCurve(raw)).toBe(true)
    }
    for (const bad of ['', '1'.repeat(31), '0OIl' + 'A'.repeat(40), 'A'.repeat(45)]) expect(isSolanaWallet(bad), bad).toBe(false)
  })
})
