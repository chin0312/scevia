/* Official venue pages for an event or market. Only a link the backend supplies (`navigation` on market and event
   detail, or a provider URL it returned from discovery) is used; nothing is built from a title or an unknown id, and no
   URL is ever fetched. A link must be https, on the venue's own host, with no credentials, port or fragment. The
   backend's venue-level fallback is kept, but labelled as the venue's home page, never as the event or market. */

export type OfficialKind = 'market' | 'event' | 'venue'
export interface OfficialLink { kind: OfficialKind; url: string; venue: string; label: string; /** Why a venue-level link stands in for the item. */ note?: string
  /** The backend's verification of a direct link: which provider source bound it, and when. */
  verified?: { source: string; at: string | null }
  /** Set for a Jupiter item's separately mapped upstream market: the link is to that venue, not the execution venue. */
  upstream?: boolean }
export type OfficialLinkState =
  | { status: 'available'; link: OfficialLink }
  | { status: 'missing'; reason: string }
  | { status: 'invalid'; reason: string }

/** The hosts each venue's pages live on. A link on any other host is rejected, even from the backend. */
export const OFFICIAL_HOSTS: Record<string, string[]> = {
  polymarket: ['polymarket.com'],
  kalshi: ['kalshi.com'],
  jupiter: ['jup.ag'],
  hyperliquid: ['app.hyperliquid.xyz'],
}
const VENUE_NAME: Record<string, string> = { polymarket: 'Polymarket', kalshi: 'Kalshi', jupiter: 'Jupiter', hyperliquid: 'Hyperliquid' }

export function validateOfficialUrl(raw: unknown, venue: string): URL | null {
  if (typeof raw !== 'string' || raw.length > 2048 || /[\s\\]/.test(raw)) return null
  let url: URL
  try { url = new URL(raw) } catch { return null }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null
  const host = url.hostname.replace(/^www\./, '')
  return (OFFICIAL_HOSTS[venue] ?? []).includes(host) ? url : null
}

/** Reads the backend's `navigation` ({ kind, url }) for a venue. */
export function officialLink(navigation: unknown, venue: string): OfficialLinkState {
  const name = VENUE_NAME[venue] ?? venue
  if (!navigation || typeof navigation !== 'object') return { status: 'missing', reason: `The backend has no official ${name} page for this item.` }
  const { kind, url } = navigation as { kind?: unknown; url?: unknown }
  if (kind !== 'market' && kind !== 'event' && kind !== 'venue') return { status: 'invalid', reason: 'The backend’s link has an unknown kind.' }
  const ok = validateOfficialUrl(url, venue)
  if (!ok) return { status: 'invalid', reason: `The link isn’t on ${name}’s own site, so it isn’t shown.` }
  const label = kind === 'market' ? 'View official market' : kind === 'event' ? 'View official event' : `Open ${name}`
  const { source, verifiedAt } = navigation as { source?: unknown; verifiedAt?: unknown }
  const verified = kind !== 'venue' && typeof source === 'string' && source ? { source, at: typeof verifiedAt === 'string' ? verifiedAt : null } : undefined
  return { status: 'available', link: { kind, url: ok.href, venue, label, ...(verified ? { verified } : {}) } }
}

/** A Jupiter market's separately mapped upstream market (`upstreamNavigation`): the upstream venue's own pages, labelled
 *  as upstream so they're never mistaken for the execution venue. Null when the backend maps no upstream. */
export interface UpstreamNavigation { venue: string; nativeMarket: string | null; market: OfficialLinkState | null; event: OfficialLinkState | null }
export function upstreamNavigation(raw: unknown): UpstreamNavigation | null {
  if (!raw || typeof raw !== 'object') return null
  const { venue, nativeMarket, market, event } = raw as { venue?: unknown; nativeMarket?: unknown; market?: unknown; event?: unknown }
  if (typeof venue !== 'string' || !OFFICIAL_HOSTS[venue]) return null
  const name = VENUE_NAME[venue] ?? venue
  const relabel = (st: OfficialLinkState | null, what: string): OfficialLinkState | null => !st || st.status !== 'available' || st.link.kind === 'venue' ? null
    : { status: 'available', link: { ...st.link, upstream: true, label: `View upstream ${what} on ${name}` } }
  return { venue, nativeMarket: typeof nativeMarket === 'string' ? nativeMarket : null,
    market: relabel(market ? officialLink(market, venue) : null, 'market'), event: relabel(event ? officialLink(event, venue) : null, 'event') }
}

/** The venue's own home page, for data with no backend link at all (the bundled sample's events). It comes from the
 *  venue's fixed host, never from a title or id, and is labelled as the home page, like the backend's fallback. */
export function venueHomeLink(venue: string, why = 'No verified direct link to this item yet.'): OfficialLinkState {
  const host = OFFICIAL_HOSTS[venue]?.[0]
  if (!host) return { status: 'missing', reason: `No official page is known for ${VENUE_NAME[venue] ?? venue}.` }
  return { status: 'available', link: { kind: 'venue', url: `https://${host}/`, venue, label: `Open ${VENUE_NAME[venue] ?? venue}`, note: why } }
}
