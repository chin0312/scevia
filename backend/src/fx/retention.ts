import { sql } from 'drizzle-orm'
import type { Database } from '../db/client.js'
import { fxReferences, sharedMarketObservations } from '../db/schema.js'

/**
 * Layered retention for shared reference evidence.
 *
 * Within the retention window every observation is kept. Beyond it, high-frequency rows are compacted, not deleted:
 * the last original observation of each series per UTC day survives as the durable daily reference, with its own
 * source, method, clocks and revision. Daily references are what historical valuation (daily marks, opening and
 * closing anchors) and historical FX conversion select, so long-term P&L, Return and Allocation stay reproducible
 * after the intraday rows are gone. Nothing is synthesized: a surviving row is an original observation.
 *
 * A row is removed only when a later row of the same series (instrument, asset, source and method, which together
 * decide whether a mark qualifies for valuation) exists on the same UTC day, so the last qualified observation of
 * each day always survives.
 *
 * Archival daily series (`historical_*` market methods, ECB daily fixings, `_daily` FX archives) are already daily and
 * are never removed. Work is bounded per call so a sweep never holds long locks.
 */
const batch = 2000

export async function compactFxReferences(db: Pick<Database, 'execute'>, retentionDays: number, now = new Date()) {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000).toISOString()
  const result = await db.execute(sql`
    with doomed as (
      select ref.revision from ${fxReferences} as ref
      where ref.observed_at < ${cutoff}::timestamptz
        and ref.source <> 'ecb_euro_reference' and ref.source not like '%\_daily' escape '\\'
        and exists (
          select 1 from ${fxReferences} as later
          where later.base = ref.base and later.quote = ref.quote and later.source = ref.source and later.methodology = ref.methodology
            and (later.observed_at at time zone 'UTC')::date = (ref.observed_at at time zone 'UTC')::date
            and (later.observed_at, later.revision) > (ref.observed_at, ref.revision))
      limit ${batch}
    )
    delete from ${fxReferences} where revision in (select revision from doomed)`)
  return result.rowCount ?? 0
}

export async function compactMarketObservations(db: Pick<Database, 'execute'>, retentionDays: number, now = new Date()) {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000).toISOString()
  const result = await db.execute(sql`
    with doomed as (
      select obs.id from ${sharedMarketObservations} as obs
      where obs.retrieved_at < ${cutoff}::timestamptz and obs.method not like 'historical\_%' escape '\\'
        and exists (
          select 1 from ${sharedMarketObservations} as later
          where later.instrument_id = obs.instrument_id and later.asset = obs.asset and later.source = obs.source and later.method = obs.method
            and (later.effective_at at time zone 'UTC')::date = (obs.effective_at at time zone 'UTC')::date
            and (later.effective_at, later.id) > (obs.effective_at, obs.id))
      order by obs.retrieved_at, obs.id
      limit ${batch}
    )
    delete from ${sharedMarketObservations} where id in (select id from doomed)`)
  return result.rowCount ?? 0
}
