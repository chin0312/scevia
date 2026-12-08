/**
 * Qualified historical last-trade valuation.
 *
 * Some venues (Jupiter) publish no historical price archive; their history is executions. An execution may value
 * a position at a past valuation time only under this methodology:
 * - eligible sources: chain-verified fills matched to the finalized program instruction, and the venue's own
 *   exchange-wide trade feed; legacy unverified fills never qualify;
 * - it stands for at most `maxAgeMs` after its execution time and then expires: the position becomes unavailable,
 *   never forward-filled;
 * - it is a historical valuation only. It is never a current mark (Overview, Risk and Scenario baselines use live
 *   references only) and it never replaces an archived close for the same instrument;
 * - in knowledge mode it is usable only from the time it was retrieved, so a fill learned later never values an
 *   earlier point.
 * The history endpoint, the Replay loader and the replay ledger all read this definition.
 */
export const lastTradeMethodology = {
  method: 'historical_execution',
  qualification: 'qualified_last_trade',
  sources: ['jupiter_chain_verified_fill', 'jupiter_trade_feed'] as readonly string[],
  maxAgeMs: 86_400_000,
  currentMark: false,
} as const

export function isQualifiedLastTrade(reference: { method?: string | null; source?: string | null } | null | undefined) {
  return reference?.method === lastTradeMethodology.method && lastTradeMethodology.sources.includes(reference.source ?? '')
}

/** True once a qualified last trade executed at `executedAt` can no longer value a position at `at`. */
export function lastTradeExpired(executedAt: string | Date, at: string | Date) {
  const executed = typeof executedAt === 'string' ? Date.parse(executedAt) : executedAt.getTime()
  const cutoff = typeof at === 'string' ? Date.parse(at) : at.getTime()
  return cutoff - executed > lastTradeMethodology.maxAgeMs
}

export const lastTradeDescription = {
  methodology: lastTradeMethodology.qualification, sources: lastTradeMethodology.sources,
  maxAgeSeconds: lastTradeMethodology.maxAgeMs / 1000, forwardFill: 'none_after_max_age', currentMark: false,
  knowledgeMode: 'usable_from_retrieval_time',
}
