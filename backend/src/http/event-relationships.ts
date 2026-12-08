import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Database } from '../db/client.js'
import { eventRelationshipRevisions as revisions, events, users } from '../db/schema.js'

const pair = z.object({ eventAId: z.uuid(), eventBId: z.uuid() }).strict()
const submission = pair.extend({
  expectedRevision: z.number().int().min(0).max(100000),
  relationshipClass: z.enum(['related', 'equivalent', 'mutually_exclusive', 'unknown']),
  review: z.enum(['unverified', 'confirmed', 'rejected']),
  evidence: z.string().trim().min(10).max(2000),
}).strict()

export function registerEventRelationships(app: FastifyInstance, db: Database, reviewer?: string) {
  app.get('/event-relationships/revisions', async (request, reply) => {
    const parsed = pair.safeParse(request.query)
    if (!parsed.success || parsed.data.eventAId === parsed.data.eventBId) {
      return reply.code(422).send({ error: { code: 'invalid_event_relationship_pair' } })
    }
    const [eventAId, eventBId] = [parsed.data.eventAId, parsed.data.eventBId].sort() as [string, string]
    const items = await db.select({
      revision: revisions.revision, relationshipClass: revisions.relationshipClass,
      review: revisions.review, evidence: revisions.evidence, recordedAt: revisions.recordedAt,
    }).from(revisions).where(and(eq(revisions.eventAId, eventAId), eq(revisions.eventBId, eventBId)))
      .orderBy(desc(revisions.revision)).limit(100)
    return { eventAId, eventBId, items }
  })

  app.post('/event-relationships/revisions', { bodyLimit: 4096 }, async (request, reply) => {
    if (!reviewer || request.principalId !== reviewer) return reply.code(403).send({ error: { code: 'event_relationship_review_forbidden' } })
    const parsed = submission.safeParse(request.body)
    if (!parsed.success || parsed.data.eventAId === parsed.data.eventBId
      || parsed.data.review === 'confirmed' && parsed.data.relationshipClass === 'unknown') {
      return reply.code(422).send({ error: { code: 'invalid_event_relationship_review' } })
    }
    const { expectedRevision, relationshipClass, review, evidence } = parsed.data
    const [eventAId, eventBId] = [parsed.data.eventAId, parsed.data.eventBId].sort() as [string, string]
    const outcome = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'scevia:event-review:' + eventAId + ':' + eventBId}, 0))`)
      const canonical = await tx.select({ externalId: events.externalId }).from(events)
        .where(inArray(events.id, [eventAId, eventBId]))
      if (canonical.length !== 2 || canonical.some((event) => event.externalId.startsWith('simulation:'))) {
        return { status: 422, body: { error: { code: 'canonical_event_pair_required' } } }
      }
      const [prior] = await tx.select().from(revisions).where(and(eq(revisions.eventAId, eventAId), eq(revisions.eventBId, eventBId)))
        .orderBy(desc(revisions.revision)).limit(1)
      if ((prior?.revision ?? 0) !== expectedRevision) {
        return { status: 409, body: { error: { code: 'event_relationship_revision_conflict' } } }
      }
      await tx.insert(users).values({ id: reviewer, authSubject: 'development:' + reviewer }).onConflictDoNothing()
      const recordedAt = new Date()
      const revision = expectedRevision + 1
      await tx.insert(revisions).values({ eventAId, eventBId, revision, relationshipClass, review, evidence, reviewer, recordedAt })
      return { status: 201, body: { eventAId, eventBId, revision, supersedes: prior?.revision ?? null,
        relationshipClass, review, evidence, recordedAt } }
    })
    return reply.code(outcome.status).send(outcome.body)
  })
}
