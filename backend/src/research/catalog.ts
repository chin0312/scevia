// Individually reviewed links to native catalog identifiers. Never match titles or propagate across venues.
export const evidenceCheckedAt = '2026-12-11T07:26:14Z'

export interface PublishedFact {
  id: string
  label: string
  value: string
  sourceUrl: string
  observedOn: string
  availableBy: string
  publicationPrecision: 'exact' | 'conservative_day_bound'
}

interface ReviewedContext {
  event: string
  market: string
  slug: string
  conditions: string
  terms?: { threshold: number; unit: 'USDT' | 'bps'; comparison: 'above' | 'equal'; reference: string; observationAt?: string }
  context: (
    | { category: 'crypto'; entity: 'bitcoin'; through: string }
    | { category: 'economics' | 'sports'; entity: string; facts: readonly PublishedFact[] }
  )
}

const catalog: readonly ReviewedContext[] = [
  {
    event: '121564',
    market: '0x74223f22b1c97212e21f0cbe8fa71ce2b8ad4a69f51de22242240390f5b04ca7',
    slug: 'bitcoin-above-on-december-31/bitcoin-above-82k-on-december-31',
    conditions: 'The Binance BTC/USDT one-minute candle at noon New York time on 31 December 2025 must close strictly above 82,000 USDT.',
    terms: { threshold: 82_000, unit: 'USDT', comparison: 'above', reference: 'Binance BTC/USDT one-minute close',
      observationAt: '2025-12-31T17:00:00Z' },
    context: { category: 'crypto', entity: 'bitcoin', through: '2025-12-31T17:00:00Z' },
  },
  {
    event: '15665',
    market: '0xef5604329fee713a68f4faa9d3014614c7486525864a11f2ebb054179a0c362e',
    slug: 'fed-decision-in-march/no-change-in-fed-interest-rates-after-march-2025-meeting',
    conditions: 'The upper bound of the federal funds target range must remain unchanged following the March 18–19 meeting. The contract also specifies a no-statement fallback.',
    terms: { threshold: 0, unit: 'bps', comparison: 'equal', reference: 'FOMC target range upper bound change' },
    context: {
      category: 'economics',
      entity: 'Federal Reserve FOMC target range',
      facts: [
        { id: 'fomc-2025-01-29', label: 'January FOMC target range', value: '4.25–4.50%', observedOn: '2025-01-29',
          availableBy: '2025-01-29T19:00:00Z', publicationPrecision: 'exact', sourceUrl: 'https://www.federalreserve.gov/newsevents/pressreleases/monetary20250129a.htm' },
        { id: 'fomc-2025-03-19', label: 'March FOMC target range', value: '4.25–4.50%', observedOn: '2025-03-19',
          availableBy: '2025-03-19T18:00:00Z', publicationPrecision: 'exact', sourceUrl: 'https://www.federalreserve.gov/newsevents/pressreleases/monetary20250319a.htm' },
      ],
    },
  },
  {
    event: '17330',
    market: '0x0d2b2dbef0efeeb942f4de41dabe268552a07426b8fc19a8b85d602f6af5653d',
    slug: 'nfl-kc-phi-2025-02-09',
    conditions: 'The contract follows the winner of Super Bowl LIX between Kansas City and Philadelphia. A cancellation without a make-up game settles 50–50.',
    context: {
      category: 'sports',
      entity: 'NFL game 882c1e9c-dc59-11ef-8d24-59614ea9df0f',
      facts: [
        { id: 'nfl-super-bowl-lix-final', label: 'Super Bowl LIX final score', value: 'Philadelphia Eagles 40 · Kansas City Chiefs 22',
          observedOn: '2025-02-09', availableBy: '2025-02-11T00:00:00Z', publicationPrecision: 'conservative_day_bound',
          sourceUrl: 'https://www.nfl.com/news/eagles-smother-chiefs-with-masterful-defensive-effort-to-dominate-super-bowl-lix-end-three-peat-bid' },
      ],
    },
  },
]

export function reviewedContext(market: { venue: string; nativeMarket: string; nativeEvent: string; identityKind: string }) {
  if (market.venue !== 'polymarket' || market.identityKind !== 'provider_native') return undefined
  return catalog.find((entry) => entry.market === market.nativeMarket && 'polymarket:event:id:' + entry.event === market.nativeEvent)
}

/** Each revision retains the same fact id and its own first defensible public time. */
export function publishedFactsAt(facts: readonly PublishedFact[], cutoff: number) {
  const eligible = new Map<string, PublishedFact>()
  for (const fact of facts) {
    const available = Date.parse(fact.availableBy)
    if (!Number.isFinite(available) || available > cutoff) continue
    const previous = eligible.get(fact.id)
    if (!previous || Date.parse(previous.availableBy) < available) eligible.set(fact.id, fact)
  }
  return [...eligible.values()].sort((a, b) => a.observedOn.localeCompare(b.observedOn) || a.id.localeCompare(b.id))
}
