import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { benchmarkId } from '../benchmarks/coingecko.js'
import { underlyingAssets } from '../analytics/underlying-stress.js'

export const instant = z.iso.datetime({ offset: true })
const date = z.iso.date()
const text = z.string().trim().min(1).max(2000)
const https = z.url({ protocol: /^https$/ })
const reviewed = z.object({
  venue: z.enum(['polymarket', 'kalshi', 'jupiter', 'hyperliquid']),
  nativeMarket: text, nativeEvent: text, reviewedAt: instant, availableBy: instant.optional(), availabilityEvidence: https.optional(),
  status: z.enum(['reviewed', 'candidate']),
  contract: z.object({
    conditions: text, url: https, threshold: z.number().finite().optional(),
    unit: text.optional(), reference: text.optional(), observationFrom: instant.optional(), observationThrough: instant.optional(),
  }).strict(),
  context: z.discriminatedUnion('category', [
    z.object({ category: z.literal('crypto'), asset: benchmarkId, name: text }).strict(),
    z.object({ category: z.literal('economics'), series: z.literal('fomc_target_range'),
      releaseDates: z.array(date).min(1).max(4) }).strict(),
    z.object({ category: z.literal('sports'), competition: z.literal('NFL'), game: z.string().regex(/^[a-z0-9-]{8,100}$/),
      season: z.number().int().min(2000).max(2100), home: z.string().regex(/^[A-Z]{2,3}$/),
      away: z.string().regex(/^[A-Z]{2,3}$/), kickoff: instant, gamebookId: z.uuid().optional() }).strict(),
  ]),
}).strict().refine((entry) => !entry.availableBy || Boolean(entry.availabilityEvidence)
  && Date.parse(entry.availableBy) <= Date.parse(entry.reviewedAt), { message: 'archived_contract_evidence_required' })
  .refine((entry) => !entry.contract.observationFrom || !entry.contract.observationThrough
  || Date.parse(entry.contract.observationFrom) < Date.parse(entry.contract.observationThrough), { message: 'invalid_observation_window' })

export type Association = z.infer<typeof reviewed>
export type NativeIdentity = Pick<Association, 'nativeMarket' | 'nativeEvent'> & { venue: string; identityKind: string }

export function contextCatalog(input: unknown) {
  const items = z.object({ version: z.literal(1), associations: z.array(reviewed).max(4096) }).strict().parse(input)
  const accepted = new Map<string, Association>()
  for (const item of items.associations) {
    if (item.status === 'candidate') continue
    const key = JSON.stringify([item.venue, item.nativeEvent, item.nativeMarket])
    if (accepted.has(key)) throw new Error('duplicate_reviewed_context')
    accepted.set(key, item)
  }
  return (identity: NativeIdentity) => identity.identityKind === 'provider_native'
    ? accepted.get(JSON.stringify([identity.venue, identity.nativeEvent, identity.nativeMarket])) : undefined
}

export function loadContextCatalog(filename = process.env.SCEVIA_RESEARCH_ASSOCIATIONS) {
  const bytes = readFileSync(filename || new URL('../../research/associations.json', import.meta.url))
  if (bytes.byteLength > 4_000_000) throw new Error('research_catalog_too_large')
  return contextCatalog(JSON.parse(bytes.toString('utf8')))
}

export function mappedAsset(id: string) {
  const supported = underlyingAssets.find((asset) => asset === id)
  if (!supported) return undefined
  return { category: 'crypto' as const, asset: supported,
    name: { bitcoin: 'Bitcoin', ethereum: 'Ethereum', solana: 'Solana', hyperliquid: 'Hyperliquid' }[supported] }
}

export interface PublishedFact {
  id: string
  label: string
  value: string
  sourceUrl: string
  observedOn: string
  availableBy: string
  retrievedAt?: string
  rateRange?: { lower: number; upper: number; unit: 'percent'; frequency: 'meeting' }
  vintage?: { releasedOn: string; updatedOn: string | null; digest: string }
  publicationPrecision: 'exact' | 'conservative_day_bound'
}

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
