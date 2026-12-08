import { liveMarketCatalog, providerCode } from './marketCatalog'
import { backendRequest } from '../liveWorkspace'
import type { HistoryPageDto } from '../../lib/references'

export async function researchExample(history: boolean) {
  const catalog = liveMarketCatalog()
  const through = new Date().toISOString()
  const from = new Date(Date.parse(through) - 30 * 86_400_000).toISOString()
  const events = (await catalog.searchCoverage!('', { provider: 'ks', status: 'active' })).events
  const candidates = events.flatMap((event) => event.markets).filter((m) => m.status === 'open').slice(0, 4)
  for (const candidate of candidates) {
    const resolved = await catalog.resolveLink(candidate.marketId, { provider: candidate.provider })
    if (resolved.status !== 'resolved') continue
    const market = resolved.event.markets[0]
    if (market?.denomination !== 'USD') continue
    const outcome = market.outcomes.find((o) => o.canonicalOutcomeId && (history || (o.refPrice != null && o.refPrice > 0)))
    if (!outcome?.canonicalOutcomeId) continue
    const example = { instrumentId: outcome.canonicalOutcomeId, title: market.marketTitle, outcome: outcome.outcome, venue: providerCode(market.provider), asset: market.denomination }
    if (!history) return { ...example, entry: null }
    const page = await backendRequest('market-references/history', { instrumentId: example.instrumentId, from, through }).catch(() => null) as HistoryPageDto | null
    const reference = page?.observations?.find((o) => o.instrumentId === example.instrumentId && Number(o.price) > 0
      && /^\d{4}-\d{2}-\d{2}T/.test(o.effectiveAt) && Date.parse(o.effectiveAt) < Date.parse(through.slice(0, 10)))
    if (reference) {
      const cutoff = new Date(reference.effectiveAt)
      const entry = new Date(Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth(), cutoff.getUTCDate() + 1)).toISOString().slice(0, 10)
      return { ...example, entry }
    }
  }
  return null
}
