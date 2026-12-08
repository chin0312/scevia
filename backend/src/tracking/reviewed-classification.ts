import { and, eq, inArray, lte } from 'drizzle-orm'
import type { Database } from '../db/client.js'
import { markets, reviewedEventClassifications } from '../db/schema.js'
import type { ReviewedEvent } from './classification.js'

type Read = Pick<Database, 'select'>
/** The reviewed underlying, only once its own review time has passed. */
const known = (row: { underlying: string | null; underlyingAt: Date | null }, at: string | Date) =>
  row.underlying !== null && row.underlyingAt !== null && row.underlyingAt.getTime() <= new Date(at).getTime() ? row.underlying : null

/** Reviewed event classifications known at `at`, keyed by the canonical market whose event was reviewed. */
export async function reviewedEventsByMarket(db: Read, marketIds: string[], at: string | Date): Promise<Map<string, ReviewedEvent>> {
  const ids = [...new Set(marketIds.filter(Boolean))]
  if (!ids.length) return new Map()
  const rows = await db.select({ market: markets.id, region: reviewedEventClassifications.region, subcategory: reviewedEventClassifications.subcategory, underlying: reviewedEventClassifications.underlying, underlyingAt: reviewedEventClassifications.underlyingReviewedAt })
    .from(markets).innerJoin(reviewedEventClassifications, eq(reviewedEventClassifications.eventId, markets.eventId))
    .where(and(inArray(markets.id, ids), lte(reviewedEventClassifications.reviewedAt, new Date(at))))
  return new Map(rows.map((row) => [row.market, { region: row.region, subcategory: row.subcategory, underlying: known(row, at) }]))
}

/** The reviewed classification of one canonical event known at `at`. */
export async function reviewedEvent(db: Read, eventId: string | null | undefined, at: string | Date): Promise<ReviewedEvent | null> {
  if (!eventId) return null
  const [row] = await db.select({ region: reviewedEventClassifications.region, subcategory: reviewedEventClassifications.subcategory, underlying: reviewedEventClassifications.underlying, underlyingAt: reviewedEventClassifications.underlyingReviewedAt })
    .from(reviewedEventClassifications).where(and(eq(reviewedEventClassifications.eventId, eventId), lte(reviewedEventClassifications.reviewedAt, new Date(at))))
  return row ? { region: row.region, subcategory: row.subcategory, underlying: known(row, at) } : null
}
