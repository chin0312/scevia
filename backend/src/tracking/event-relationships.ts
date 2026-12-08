import { and, asc, desc, inArray, lte, or } from 'drizzle-orm'
import type { Database } from '../db/client.js'
import { eventRelationshipRevisions as revisions, eventRelationships } from '../db/schema.js'

/** Canonical provider links are the base. An eligible maintained revision overrides its exact event pair. */
export async function readEventRelationships(db: Pick<Database, 'select' | 'selectDistinctOn'>, ids: string[],
  cutoff: Date, withinSelection: boolean, limit: number) {
  if (!ids.length) return []
  const locks = withinSelection ? and : or
  const base = await db.select().from(eventRelationships).where(and(
    locks(inArray(eventRelationships.eventAId, ids), inArray(eventRelationships.eventBId, ids)),
    lte(eventRelationships.createdAt, cutoff),
  )).orderBy(asc(eventRelationships.eventAId), asc(eventRelationships.eventBId)).limit(limit)
  const updated = await db.selectDistinctOn([revisions.eventAId, revisions.eventBId]).from(revisions).where(and(
    locks(inArray(revisions.eventAId, ids), inArray(revisions.eventBId, ids)), lte(revisions.recordedAt, cutoff),
  )).orderBy(asc(revisions.eventAId), asc(revisions.eventBId), desc(revisions.revision)).limit(limit)
  const pairKey = (row: { eventAId: string; eventBId: string }) => row.eventAId + ':' + row.eventBId
  const items = new Map(base.map((row) => [pairKey(row), { ...row, revision: null as number | null }]))
  for (const row of updated) {
    const key = pairKey(row)
    items.set(key, { id: items.get(key)?.id ?? key, eventAId: row.eventAId, eventBId: row.eventBId,
      review: row.review, relationshipClass: row.relationshipClass, note: row.evidence,
      createdAt: row.recordedAt, revision: row.revision })
  }
  return [...items.values()]
}
