import { supportedPolymarketUrl } from '../providers/polymarket/market-data.js'
import { parseKalshiLink } from '../providers/kalshi/market-data.js'

/** Parses only provider routes with documented native identity. Never fetch the input URL. */
export function parseCatalogLink(raw: string) {
  if (raw.length > 2048 || /[\\\s]/.test(raw)) return { status: 'invalid_link' as const }
  let url: URL
  try { url = new URL(raw) } catch { return { status: 'invalid_link' as const } }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return { status: 'invalid_link' as const }
  const host = url.hostname.replace(/^www\./, '')
  if (['jup.ag', 'app.hyperliquid.xyz'].includes(host)) {
    return { status: 'native_identifier_required' as const, provider: host === 'jup.ag' ? 'jupiter' : 'hyperliquid' }
  }
  if (!['kalshi.com', 'polymarket.com'].includes(host)) return { status: 'unsupported_link' as const }
  try {
    if (host === 'polymarket.com') {
      const parsed = supportedPolymarketUrl(raw)
      return { status: 'supported' as const, provider: 'polymarket' as const, kind: parsed.kind, url: parsed.canonicalUrl }
    }
    for (const key of url.searchParams.keys()) {
      if (!/^(utm_[a-z0-9_]+|ref)$/i.test(key)) return { status: 'invalid_link' as const }
    }
    url.search = ''
    const parsed = parseKalshiLink(url.href)
    return { status: 'supported' as const, provider: 'kalshi' as const,
      kind: parsed.kind === 'market' ? 'market' as const : 'event' as const, url: url.href }
  } catch { return { status: 'invalid_link' as const } }
}
