import { and, eq, sql } from 'drizzle-orm'
import type { Database } from '../db/client.js'
import { events, markets } from '../db/schema.js'
import { parseKalshiLink } from '../providers/kalshi/market-data.js'
import { parseCatalogLink } from './market-link.js'

type LinkWrite = Pick<Database, 'update'>

/** Callers establish the Gamma slug-to-identity mapping from an exact provider response. */
export async function bindCatalogLink(db: LinkWrite, input: {
  provider: 'polymarket' | 'kalshi'; kind: 'event' | 'market'; nativeId: string; url: string; verifiedAt?: string
}) {
  const parsed = parseCatalogLink(input.url)
  if (parsed.status !== 'supported' || parsed.provider !== input.provider || parsed.kind !== input.kind) return
  if (input.provider === 'kalshi' && parseKalshiLink(parsed.url).ticker !== input.nativeId) return
  const officialLink = { url: parsed.url, source: input.provider === 'polymarket' ? 'polymarket_gamma' as const : 'kalshi_public_api' as const,
    verifiedAt: input.verifiedAt ?? new Date().toISOString() }
  const table = input.kind === 'event' ? events : markets
  await db.update(table).set({ officialLink }).where(and(eq(table.providerCode, input.provider), eq(table.externalId, input.nativeId),
    sql`(${table.officialLink} is null or ${table.officialLink}->>'verifiedAt' <= ${officialLink.verifiedAt})`))
}

export function boundNavigation(link: typeof markets.$inferSelect.officialLink | undefined, kind: 'event' | 'market') {
  return link ? { kind, ...link } : null
}
