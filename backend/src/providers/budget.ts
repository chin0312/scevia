import { and, eq, sql } from 'drizzle-orm'
import type { Database } from '../db/client.js'
import { providerRequestBudgets } from '../db/schema.js'

export type BudgetWindow = 'minute' | 'day' | 'month'
export type BudgetLimits = Partial<Record<BudgetWindow, number>>

export class ProviderBudgetExceeded extends Error {
  constructor(readonly provider: string, readonly window: BudgetWindow, readonly retryAt: Date) {
    super('provider_budget_exceeded')
  }
}

export function windowStart(window: BudgetWindow, at: Date) {
  if (window === 'minute') return new Date(Math.floor(at.getTime() / 60_000) * 60_000)
  if (window === 'day') return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()))
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1))
}

function windowEnd(window: BudgetWindow, start: Date) {
  if (window === 'minute') return new Date(start.getTime() + 60_000)
  if (window === 'day') return new Date(start.getTime() + 86_400_000)
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1))
}

/**
 * Durable provider request accounting. Each reservation increments every configured window atomically and
 * fails without spending when any window would exceed its limit. Counters live in PostgreSQL so restarts,
 * multiple processes and the CLI share one budget.
 */
export class ProviderBudget {
  constructor(private readonly db: Database, private readonly limits: Readonly<Record<string, BudgetLimits>>,
    private readonly now: () => Date = () => new Date()) {}

  configured(provider: string) { return Boolean(this.limits[provider]) }

  async reserve(provider: string, units = 1) {
    const limits = this.limits[provider]
    if (!limits) return
    if (!Number.isInteger(units) || units < 1 || units > 1000) throw new Error('provider_budget_units')
    const at = this.now()
    await this.db.transaction(async (tx) => {
      for (const [window, limit] of Object.entries(limits) as Array<[BudgetWindow, number]>) {
        const start = windowStart(window, at)
        const [row] = await tx.insert(providerRequestBudgets).values({ provider, window, windowStart: start, used: units, updatedAt: at })
          .onConflictDoUpdate({ target: [providerRequestBudgets.provider, providerRequestBudgets.window, providerRequestBudgets.windowStart],
            set: { used: sql`${providerRequestBudgets.used} + ${units}`, updatedAt: at },
            setWhere: sql`${providerRequestBudgets.used} + ${units} <= ${limit}` })
          .returning({ used: providerRequestBudgets.used })
        if (!row || row.used > limit) throw new ProviderBudgetExceeded(provider, window, windowEnd(window, start))
      }
    })
  }

  async usage(at = this.now()) {
    return Promise.all(Object.entries(this.limits).map(async ([provider, limits]) => ({
      provider,
      windows: await Promise.all((Object.entries(limits) as Array<[BudgetWindow, number]>).map(async ([window, limit]) => {
        const start = windowStart(window, at)
        const [row] = await this.db.select({ used: providerRequestBudgets.used }).from(providerRequestBudgets)
          .where(and(eq(providerRequestBudgets.provider, provider), eq(providerRequestBudgets.window, window),
            eq(providerRequestBudgets.windowStart, start))).limit(1)
        return { window, limit, used: row?.used ?? 0, resetsAt: windowEnd(window, start).toISOString() }
      })),
    })))
  }
}

/**
 * Conservative defaults below each provider's published or observed entitlement. Premium sources are held well
 * below their monthly allowance so native sources stay preferred for data they already supply.
 */
export const defaultProviderLimits: Record<string, BudgetLimits> = {
  prediction: { minute: 50, month: 900 },
  predexon: { minute: 50, day: 2000 },
  jupiter: { minute: 57 },
  helius: { minute: 600, day: 60_000 },
  coingecko: { minute: 250, month: 300_000 },
  // Benchmarks have their own budget so search and history traffic can't exhaust the FX and underlying references.
  coingecko_benchmarks: { minute: 60, day: 3000, month: 60_000 },
}
