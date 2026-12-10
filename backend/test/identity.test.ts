import { describe, expect, it } from 'vitest'
import { AccountIdentityResolver, IdentityInputError, parsePolymarketInput } from '../src/providers/identity.js'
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
})
