import { and, count, desc, eq, gte, isNull, lte, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { createHash } from 'node:crypto'
import type { Database } from '../db/client.js'
import { automaticMarketWatches, events, markets, operationalNotifications as inbox, portfolios,
  providerAccounts, syncCheckpoints, syncRuns } from '../db/schema.js'

/** A stable UUID-shaped identifier for a notification derived from its event key (never persisted). */
const derivedId = (key: string) => {
  const hex = createHash('sha256').update('scevia-notification:' + key).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/**
 * `readOnly` (the public demo): visitor requests never write. Notifications derived at request time are returned with
 * stored ones but are not persisted, so they can't be marked read (writes are refused there anyway).
 */
export function registerNotifications(app: FastifyInstance, database: Database, readOnly = false) {
  app.get('/notifications', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    const query = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50),
      offset: z.coerce.number().int().min(0).max(10_000).default(0), portfolioId: z.uuid().optional() }).strict().safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_notification_page' } })
    const ownerId = request.principalId!
    const now = new Date()
    const week = 7 * 86_400_000
    return database.transaction(async (tx) => {
      const { limit, offset, portfolioId } = query.data
      const selectedPortfolio = portfolioId ? eq(portfolios.id, portfolioId) : undefined
      const scope = and(eq(portfolios.ownerId, ownerId), isNull(portfolios.archivedAt), selectedPortfolio)
      const issues = await tx.select({ id: syncRuns.id, accountId: providerAccounts.id, portfolioId: portfolios.id,
        occurredAt: syncRuns.finishedAt, status: syncRuns.status, unresolved: syncRuns.unresolvedRecords })
        .from(syncCheckpoints).innerJoin(syncRuns, eq(syncRuns.id, syncCheckpoints.lastRunId))
        .innerJoin(providerAccounts, eq(providerAccounts.id, syncCheckpoints.providerAccountId))
        .innerJoin(portfolios, eq(portfolios.id, providerAccounts.portfolioId))
        .where(and(scope, isNull(providerAccounts.disabledAt), gte(syncRuns.finishedAt, new Date(now.getTime() - week)),
          sql`(${syncRuns.status} = 'failed' or ${syncRuns.unresolvedRecords} > 0)`))
        .orderBy(desc(syncRuns.finishedAt), desc(syncRuns.id)).limit(100)
      const upcoming = await tx.select({ marketId: markets.id, portfolioId: portfolios.id, occurs: events.resolvesAt })
        .from(automaticMarketWatches).innerJoin(portfolios, eq(portfolios.id, automaticMarketWatches.portfolioId))
        .innerJoin(markets, eq(markets.id, automaticMarketWatches.marketId)).innerJoin(events, eq(events.id, markets.eventId))
        .where(and(scope, eq(markets.lifecycle, 'open'), gte(events.resolvesAt, now), lte(events.resolvesAt, new Date(now.getTime() + week))))
        .orderBy(events.resolvesAt, markets.id, portfolios.id).limit(100)
      const candidates: Array<typeof inbox.$inferInsert> = [
        ...issues.flatMap((row) => row.occurredAt ? [{ ownerId, portfolioId: row.portfolioId, accountId: row.accountId,
          eventKey: 'sync:' + row.id, kind: row.status === 'failed' ? 'sync_failed' : 'reconciliation_required', occurredAt: row.occurredAt }] : []),
        ...upcoming.flatMap((row) => row.occurs ? [{ ownerId, portfolioId: row.portfolioId, marketId: row.marketId,
          eventKey: 'resolution:' + row.portfolioId + ':' + row.marketId + ':' + row.occurs.toISOString(),
          kind: 'upcoming_resolution_schedule_hint', occurredAt: now }] : []),
      ]
      const owner = and(eq(inbox.ownerId, ownerId), portfolioId ? eq(inbox.portfolioId, portfolioId) : undefined)
      if (readOnly) {
        const stored = await tx.select({ id: inbox.id, portfolioId: inbox.portfolioId, kind: inbox.kind, accountId: inbox.accountId,
          marketId: inbox.marketId, occurredAt: inbox.occurredAt, readAt: inbox.readAt, eventKey: inbox.eventKey }).from(inbox).where(owner).limit(1000)
        const known = new Set(stored.map((row) => row.eventKey))
        const derived = candidates.filter((row) => !known.has(row.eventKey)).map((row) => ({ id: derivedId(row.eventKey), portfolioId: row.portfolioId ?? null,
          kind: row.kind, accountId: row.accountId ?? null, marketId: row.marketId ?? null, occurredAt: row.occurredAt as Date, readAt: null }))
        const all = [...stored.map(({ eventKey: _key, ...row }) => row), ...derived]
          .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || b.id.localeCompare(a.id))
        return { items: all.slice(offset, offset + limit), limit, offset, total: all.length, unread: all.filter((row) => !row.readAt).length }
      }
      if (candidates.length) await tx.insert(inbox).values(candidates).onConflictDoNothing()
      const items = await tx.select({ id: inbox.id, portfolioId: inbox.portfolioId, kind: inbox.kind, accountId: inbox.accountId,
        marketId: inbox.marketId, occurredAt: inbox.occurredAt, readAt: inbox.readAt }).from(inbox)
        .where(owner).orderBy(desc(inbox.occurredAt), desc(inbox.id)).limit(limit).offset(offset)
      const [counts] = await tx.select({ total: count(), unread: sql<number>`count(*) filter (where ${inbox.readAt} is null)::int` })
        .from(inbox).where(owner)
      return { items, limit, offset, total: counts!.total, unread: counts!.unread }
    })
  })
  app.post('/notifications/:notificationId/read', async (request, reply) => {
    const params = z.object({ notificationId: z.uuid() }).safeParse(request.params)
    if (!params.success) return reply.code(422).send({ error: { code: 'invalid_notification_id' } })
    const [updated] = await database.update(inbox).set({ readAt: sql`coalesce(${inbox.readAt}, now())` })
      .where(and(eq(inbox.ownerId, request.principalId!), eq(inbox.id, params.data.notificationId))).returning({ readAt: inbox.readAt })
    return updated ?? reply.code(404).send({ error: { code: 'not_found' } })
  })
  app.post('/notifications/read-all', async (request, reply) => {
    const query = z.object({ portfolioId: z.uuid().optional() }).strict().safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: { code: 'invalid_notification_scope' } })
    const { portfolioId } = query.data
    const result = await database.update(inbox).set({ readAt: new Date() })
      .where(and(eq(inbox.ownerId, request.principalId!), isNull(inbox.readAt),
        portfolioId ? eq(inbox.portfolioId, portfolioId) : undefined))
    return { markedRead: result.rowCount ?? 0 }
  })
}
