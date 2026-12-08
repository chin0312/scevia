/* Presentation registry for execution venues, settlement assets and market categories.

   An execution venue is where a contract trades and settles (e.g. Polymarket, Kalshi). It is not a market catalog
   provider, a data acquisition provider, a blockchain network, a financial account or a settlement asset: those are
   separate fields. A provider that returns data about another venue's market never creates a venue or a second
   instrument here.

   Components read venue names, logos, link hosts, settlement assets and capabilities from this registry, never from
   literals. Capabilities describe what this build actually supports (fixture or not). An entry doesn't make a venue
   available: account methods carry their own status, and only `available` ones are operational. At integration the
   backend's venue/capability read model replaces these entries (see docs/DEVELOPMENT.md › Provider readiness). */

import type { ProviderSupport, VenueSupport } from './providers'

export type VenueId = string
export type AccountMethodKind = 'public-wallet' | 'read-only-account' | 'csv' | 'manual'
export interface AccountMethod { kind: AccountMethodKind; label: string; status: 'available' | 'not-available'; note?: string }
export interface VenueInfo {
  id: VenueId
  name: string
  /** Blockchain network the venue settles on, when it has one. */
  network?: string
  /** Settlement assets the venue's markets are known to use. A market's own asset comes from market metadata; this
   *  list is never used to infer it. */
  settlementAssets: string[]
  /** Hosts whose market links can be resolved (exact, never arbitrary URLs). */
  linkHosts: string[]
  accountMethods: AccountMethod[]
  capabilities: { marketDiscovery: boolean; currentReference: boolean; historicalReference: boolean; positions: boolean; accountHistory: boolean; settlement: string[] }
  /** Chart color token for the venue. */
  color?: string
  /** Brand mark drawn by PlatformBadge; other venues get a neutral initials badge. */
  logo?: 'polymarket' | 'kalshi' | 'jupiter' | 'hyperliquid'
  /** Development fixture: identified as such wherever it appears. */
  fixture?: boolean
  /** The backend's provider code for this venue (e.g. `polymarket`), used to apply `/v1/providers` capabilities. */
  providerCode?: string
  /** Capabilities declared by the backend's provider read model, one by one (see data/providers.ts). Absent until
   *  the read model has been applied; `capabilities` above is the build's own summary. */
  support?: VenueSupport
}

const BUILTIN: VenueInfo[] = [
  {
    id: 'pm', providerCode: 'polymarket', name: 'Polymarket', network: 'Polygon', settlementAssets: ['USDC', 'PUSD'], linkHosts: ['polymarket.com'], logo: 'polymarket', color: 'var(--color-platform-polymarket)',
    accountMethods: [
      { kind: 'public-wallet', label: 'Track a Polymarket wallet', status: 'not-available', note: 'Read-only, by public address. An address identifies a wallet. It isn’t proof you own it.' },
      { kind: 'csv', label: 'CSV import', status: 'available' }, { kind: 'manual', label: 'Manual records', status: 'available' },
    ],
    capabilities: { marketDiscovery: true, currentReference: true, historicalReference: false, positions: true, accountHistory: true, settlement: ['binary'] },
  },
  {
    id: 'ks', providerCode: 'kalshi', name: 'Kalshi', settlementAssets: ['USD'], linkHosts: ['kalshi.com'], logo: 'kalshi', color: 'var(--color-platform-kalshi)',
    accountMethods: [
      { kind: 'read-only-account', label: 'Connect a Kalshi account', status: 'not-available', note: 'Read-only access, with your explicit consent.' },
      { kind: 'csv', label: 'CSV import', status: 'available' }, { kind: 'manual', label: 'Manual records', status: 'available' },
    ],
    capabilities: { marketDiscovery: true, currentReference: true, historicalReference: false, positions: true, accountHistory: true, settlement: ['binary'] },
  },
  {
    id: 'jupiter', providerCode: 'jupiter', name: 'Jupiter', network: 'Solana', settlementAssets: ['JUPUSD', 'USDC'], linkHosts: [], logo: 'jupiter', color: 'var(--color-platform-jupiter)',
    accountMethods: [{ kind: 'manual', label: 'Manual records', status: 'available' }],
    capabilities: { marketDiscovery: true, currentReference: true, historicalReference: true, positions: true, accountHistory: false, settlement: ['binary'] },
  },
  {
    id: 'hyperliquid', providerCode: 'hyperliquid', name: 'Hyperliquid', settlementAssets: ['USDC'], linkHosts: [], logo: 'hyperliquid', color: 'var(--color-platform-hyperliquid)',
    accountMethods: [{ kind: 'manual', label: 'Manual records', status: 'available' }],
    capabilities: { marketDiscovery: true, currentReference: true, historicalReference: true, positions: true, accountHistory: false, settlement: ['binary'] },
  },
]
const registry = new Map<VenueId, VenueInfo>(BUILTIN.map((v) => [v.id, v]))

/** Adds venues supplied by a read model or a development fixture. Existing ids are replaced, never merged. */
export function registerVenues(list: VenueInfo[]) { for (const v of list) registry.set(v.id, v) }
/** Applies the backend's declared capabilities to the registry. A known venue keeps its presentation (name, logo,
 *  link hosts) and gets the declared support; its summary flags follow the declaration, never the reverse. A provider
 *  the registry doesn't know becomes a neutral venue (its display name or code, its declared denominations) with no
 *  account methods. Nothing is inferred: account connection stays unavailable unless declared. */
export function applyProviderSupport(list: ProviderSupport[]) {
  const ok = (s: VenueSupport, k: keyof VenueSupport) => ['available', 'partial', 'conditional'].includes(s[k].state)
  for (const p of list) {
    const known = [...registry.values()].find((v) => v.providerCode === p.providerCode || v.id === p.providerCode)
    const base: VenueInfo = known ?? { id: p.providerCode, providerCode: p.providerCode, name: p.displayName ?? p.providerCode, settlementAssets: p.denominations, linkHosts: [], accountMethods: [], capabilities: { marketDiscovery: false, currentReference: false, historicalReference: false, positions: false, accountHistory: false, settlement: [] } }
    registry.set(base.id, {
      ...base, support: p.support,
      settlementAssets: [...new Set([...base.settlementAssets, ...p.denominations])],
      capabilities: { ...base.capabilities, marketDiscovery: ok(p.support, 'discovery'), currentReference: ok(p.support, 'currentReferences'), historicalReference: ok(p.support, 'historicalReferences') },
    })
  }
}
/** The venue's entry, or a neutral one for an id this build doesn't know (shown by id, no capabilities). */
export function venueInfo(id: VenueId): VenueInfo {
  // Backend portfolios name venues by provider code (`polymarket`); the fixture by its own ids (`pm`). Both resolve here.
  return registry.get(id) ?? [...registry.values()].find((v) => v.providerCode === id) ?? { id, name: id, settlementAssets: [], linkHosts: [], accountMethods: [], capabilities: { marketDiscovery: false, currentReference: false, historicalReference: false, positions: false, accountHistory: false, settlement: [] } }
}
export const venueName = (id: VenueId) => venueInfo(id).name
const VENUE_FALLBACK_COLORS = ['var(--color-data-3)', 'var(--color-data-2)', 'var(--color-data-4)', 'var(--color-data-5)', 'var(--color-data-6)']
/** The venue's chart color, or a stable one from a bounded palette for venues without their own. */
export function venueColor(id: VenueId): string {
  const c = venueInfo(id).color
  if (c) return c
  const h = [...id].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7)
  return VENUE_FALLBACK_COLORS[h % VENUE_FALLBACK_COLORS.length]
}
export const knownVenues = () => [...registry.values()]
/** Venue ids in a stable order: registry order first, then any others alphabetically. */
export function orderVenues(ids: Iterable<VenueId>): VenueId[] {
  const set = new Set(ids), order = [...registry.keys()]
  return [...set].sort((a, b) => { const ia = order.indexOf(a), ib = order.indexOf(b); return ia >= 0 && ib >= 0 ? ia - ib : ia >= 0 ? -1 : ib >= 0 ? 1 : a.localeCompare(b) })
}
/** The venues a portfolio actually holds accounts on: the source for filters, loops and per-venue figures. */
export const venuesOf = (accounts: { venue: VenueId }[]) => orderVenues(accounts.map((a) => a.venue))
/** Display names of venues whose market links can be resolved (for messages; never a fixed list). */
export const linkVenueNames = () => knownVenues().filter((v) => v.linkHosts.length > 0).map((v) => v.name)
/** The venue whose link host matches exactly, or null. Hosts come only from the registry. */
export function venueForHost(host: string): VenueId | null {
  const h = host.toLowerCase().replace(/^www\./, '')
  return knownVenues().find((v) => v.linkHosts.includes(h))?.id ?? null
}

/** Venues a scenario can hold virtual funds on: the portfolio's own venues (unless it starts empty), any venue its
 *  funding already names, and venues whose markets can be discovered. No fixed list. */
export const scenarioVenues = (accounts: { venue: VenueId }[], funding: Record<string, unknown> = {}, scratch = false) =>
  orderVenues([...(scratch ? [] : accounts.map((a) => a.venue)), ...Object.keys(funding), ...knownVenues().filter((v) => v.capabilities.marketDiscovery).map((v) => v.id)])

/* ───────────── Settlement assets ───────────── */
/** Explicitly supported settlement assets. A symbol alone never establishes an asset (native and bridged USDC are
 *  different assets); unknown codes are shown as given and never treated as equivalent to a known one.
 *  A `virtual` asset (e.g. MANA, a play-money denomination) is shown only in its own unit: it is never USD, never
 *  shown with a currency symbol, never converted, never added to another asset and never part of real portfolio value. */
export const SETTLEMENT_ASSETS: Record<string, { label: string; kind: 'fiat' | 'stablecoin' | 'virtual' }> = {
  USD: { label: 'USD', kind: 'fiat' }, USDC: { label: 'USDC', kind: 'stablecoin' }, PUSD: { label: 'pUSD', kind: 'stablecoin' },
  // Jupiter Prediction's own settlement token: never USDC and never assumed equal to USD (its rate comes from the backend).
  JUPUSD: { label: 'JUPUSD', kind: 'stablecoin' },
  MANA: { label: 'MANA', kind: 'virtual' },
}
export const assetDisplay = (code: string) => SETTLEMENT_ASSETS[code]?.label ?? code
/** True for a virtual (play-money) denomination, which has no exchange rate and no real value. */
export const isVirtualAsset = (code: string) => SETTLEMENT_ASSETS[code]?.kind === 'virtual'
/** Assets that need a rate to USD for converted totals: every held asset except USD itself and virtual ones (which are
 *  never converted, so they need no rate and raise no missing-rate warning). */
export const assetsNeedingRates = (codes: Iterable<string>) => [...new Set(codes)].filter((a) => a !== 'USD' && !isVirtualAsset(a)).sort()
/** Sum real-money amounts already in one unit; virtual-asset amounts are set aside (per asset), never added in. */
export function realMoneyTotal(rows: { amount: number | null; asset: string }[]): { total: number | null; virtual: { asset: string; amount: number | null }[] } {
  const real = rows.filter((r) => !isVirtualAsset(r.asset)), v = new Map<string, number | null>()
  for (const r of rows.filter((x) => isVirtualAsset(x.asset))) { const p = v.get(r.asset); v.set(r.asset, p === null || r.amount == null ? null : (p ?? 0) + r.amount) }
  return { total: real.some((r) => r.amount == null) ? null : real.reduce((a, r) => a + (r.amount as number), 0), virtual: [...v].map(([asset, amount]) => ({ asset, amount })) }
}

/* ───────────── Categories ───────────── */
export const KNOWN_CATEGORIES = ['Economics', 'Climate', 'Crypto', 'Politics', 'Sports'] as const
export const UNCATEGORIZED = 'Uncategorized'
const KNOWN_COLOR: Record<string, string> = { Economics: 'var(--color-data-1)', Climate: 'var(--color-data-3)', Crypto: 'var(--color-data-2)', Politics: 'var(--color-data-4)', Sports: 'var(--color-data-5)' }
const EXTRA_COLORS = ['var(--color-data-6)', 'var(--color-data-1)', 'var(--color-data-3)', 'var(--color-data-2)', 'var(--color-data-4)', 'var(--color-data-5)']
/** A category label as supplied, trimmed; empty or missing becomes Uncategorized (never forced into a known one). */
export const categoryLabel = (c: string | null | undefined) => (c && c.trim() ? c.trim() : UNCATEGORIZED)
/** A stable chart color: known categories keep theirs, others get one from a bounded palette by a stable hash. */
export function categoryColor(c: string): string {
  const k = categoryLabel(c)
  if (KNOWN_COLOR[k]) return KNOWN_COLOR[k]
  if (k === UNCATEGORIZED) return 'var(--color-data-6)'
  const h = [...k].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7)
  return EXTRA_COLORS[h % EXTRA_COLORS.length]
}
/** Categories present in the data, known ones first in their usual order, others alphabetically, Uncategorized last. */
export function orderCategories(cs: Iterable<string>): string[] {
  const set = new Set([...cs].map(categoryLabel)), known = KNOWN_CATEGORIES as readonly string[]
  return [...set].sort((a, b) => {
    if (a === UNCATEGORIZED) return 1
    if (b === UNCATEGORIZED) return -1
    const ia = known.indexOf(a), ib = known.indexOf(b)
    return ia >= 0 && ib >= 0 ? ia - ib : ia >= 0 ? -1 : ib >= 0 ? 1 : a.localeCompare(b)
  })
}
