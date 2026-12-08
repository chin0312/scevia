export const allocationDimensions = ['byPosition', 'byInstrument', 'byMarket', 'byEvent', 'byCategory', 'byVenue',
  'byAccount', 'byOutcome', 'bySettlementAsset', 'byUnderlying', 'byRegion', 'byResolutionHorizon', 'bySubcategory', 'byContractType'] as const
export const allocationBases = ['marked_value', 'gross_acquisition_notional', 'fee_inclusive_basis', 'position_count', 'cash_inclusive'] as const

const day = 86_400_000

export const eventRegions = ['Global', 'North America', 'South America', 'Europe', 'Asia',
  'Africa', 'Oceania', 'Multi-region', 'Unclassified'] as const

export function classifyEventRegion(venue: string, eventId: string) {
  // Only recognize an exact venue series. An unknown market title cannot establish geography.
  const nativeEvent = eventId.replace(/^simulation:[a-f0-9]{64}:/, '')
  if (venue === 'kalshi' && /^KXFEDDECISION-[0-9]{2}[A-Z]{3}$/.test(nativeEvent)) {
    return { value: 'North America' as const, provenance: 'kalshi_us_federal_reserve_decision_series' }
  }
  return { value: 'Unclassified' as const, provenance: 'insufficient_geographic_evidence' }
}

export function resolutionHorizon(expectedResolutionAt: Date | string | null | undefined, cutoff: string) {
  if (!expectedResolutionAt) return 'unknown'
  const remaining = (typeof expectedResolutionAt === 'string' ? Date.parse(expectedResolutionAt) : expectedResolutionAt.getTime()) - Date.parse(cutoff)
  if (!Number.isFinite(remaining)) return 'unknown'
  if (remaining <= 0) return 'overdue'
  if (remaining <= 7 * day) return 'within7Days'
  if (remaining <= 30 * day) return 'within30Days'
  if (remaining <= 90 * day) return 'within90Days'
  return 'later'
}

type ReviewedUnderlying = { underlying: string; condition: string }
const globalPriceBenchmarks = new Set(['bitcoin', 'ethereum', 'solana', 'hyperliquid'])

function classifySubject(venue: string, eventId: string, category: string | null, subject: string) {
  const nativeEvent = eventId.replace(/^simulation:[a-f0-9]{64}:/, '')
  const title = subject.trim()
  if (venue === 'kalshi' && /^KXBTCVSGOLD-[0-9]{2}$/.test(nativeEvent)) return {
    region: 'Global' as const, provenance: 'kalshi_bitcoin_gold_benchmark_series', subcategory: 'relative_asset_performance',
    contractType: 'relative_performance', underlying: null,
  }
  const touch = venue === 'hyperliquid' && /^[1-9][0-9]{0,8}$/.test(nativeEvent)
    ? /^(BTC|HYPE)-USDC perpetual mark touches [0-9]+(?:\.[0-9]+)? for 3 seconds by \d{4}-\d{2}-\d{2}T/.exec(title) : null
  if (touch) return { region: 'Global' as const, provenance: 'hyperliquid_verified_outcome_family', subcategory: 'crypto_price',
    contractType: 'price_touch', underlying: touch[1] === 'BTC' ? 'bitcoin' : 'hyperliquid' }
  if (/^(?:crypto|cryptocurrency|digital assets)$/i.test(category ?? '')) {
    const price = /^Will (Bitcoin|Ethereum|Solana) (?:hit|reach|dip to|fall below|trade above|trade below|exceed) \$[0-9][0-9,.]*(?:[kKmM])?(?: by | before | on | at |\?)/i.exec(title)
    if (price) return { region: 'Global' as const, provenance: 'provider_crypto_benchmark_subject', subcategory: 'crypto_price',
      contractType: null, underlying: price[1]!.toLowerCase() }
    if (/^Will Satoshi (?:move|send|transfer) (?:any )?Bitcoin\b/i.test(title)) return {
      region: 'Global' as const, provenance: 'provider_bitcoin_network_subject', subcategory: 'on_chain_activity',
      contractType: null, underlying: 'bitcoin',
    }
  }
  if (category && /^(?:economics|macro|politics|finance)$/i.test(category)) {
    const banks = [
      [/^Will (?:the )?Bank of Japan (?:raise|cut|hold|hike|change|keep)\b/i, 'Asia'],
      [/^Will (?:the )?(?:European Central Bank|Bank of England) (?:raise|cut|hold|hike|change|keep)\b/i, 'Europe'],
      [/^Will (?:the )?(?:Bank of Canada|Bank of Mexico) (?:raise|cut|hold|hike|change|keep)\b/i, 'North America'],
      [/^Will (?:the )?(?:Reserve Bank of Australia|Reserve Bank of New Zealand) (?:raise|cut|hold|hike|change|keep)\b/i, 'Oceania'],
      [/^Will (?:the )?Central Bank of Brazil (?:raise|cut|hold|hike|change|keep)\b/i, 'South America'],
      [/^Will (?:the )?South African Reserve Bank (?:raise|cut|hold|hike|change|keep)\b/i, 'Africa'],
    ] as const
    const bank = banks.find(([pattern]) => pattern.test(title))
    if (bank) return { region: bank[1], provenance: 'provider_named_central_bank_subject', subcategory: 'monetary_policy',
      contractType: null, underlying: null }
  }
  if (/^(?:tech|technology|science and technology)$/i.test(category ?? '') &&
    (/^Will (?:OpenAI|Anthropic|Google DeepMind) (?:announce|release|launch|publish)\b/i.test(title) || venue === 'kalshi' && nativeEvent === 'OAIAGI')) {
    return { region: 'Unclassified' as const, provenance: 'provider_ai_release_subject', subcategory: 'artificial_intelligence',
      contractType: null, underlying: null }
  }
  return null
}

export function classifyMarket(venue: string, eventId: string, category: string | null,
  expectedResolutionAt: Date | null | undefined, cutoff: string, underlying?: ReviewedUnderlying, binary = false, subject = '') {
  const eventRegion = classifyEventRegion(venue, eventId)
  const subjectFacts = classifySubject(venue, eventId, category, subject)
  const globalPrice = underlying && globalPriceBenchmarks.has(underlying.underlying)
  const contractType = underlying?.condition.startsWith('touch_') ? 'price_touch'
    : underlying?.condition === 'close_up' || underlying?.condition === 'close_down' ? 'price_direction'
      : underlying ? 'price_threshold' : subjectFacts?.contractType ?? (binary ? 'standard_binary' : null)
  return {
    category,
    subcategory: eventRegion.provenance === 'kalshi_us_federal_reserve_decision_series' ? 'monetary_policy'
      : globalPrice ? 'crypto_price' : subjectFacts?.subcategory ?? null,
    region: globalPrice && eventRegion.value === 'Unclassified'
      ? { value: 'Global' as const, provenance: 'reviewed_global_crypto_price_condition' }
      : eventRegion.value === 'Unclassified' && subjectFacts && subjectFacts.region !== 'Unclassified'
        ? { value: subjectFacts.region, provenance: subjectFacts.provenance } : eventRegion,
    underlying: underlying?.underlying ?? subjectFacts?.underlying ?? null,
    underlyingProvenance: underlying ? 'reviewed_underlying_mapping' : subjectFacts?.underlying ? subjectFacts.provenance : null,
    contractType,
    contractTypeProvenance: underlying ? 'reviewed_underlying_mapping' : subjectFacts?.contractType ? subjectFacts.provenance : binary ? 'reviewed_binary_payout' : null,
    resolutionHorizon: resolutionHorizon(expectedResolutionAt, cutoff),
  }
}
