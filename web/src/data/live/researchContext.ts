import { useEffect, useState } from 'react'

const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 8000
const instant = (value: unknown): value is string => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value))
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)
const https = (value: unknown): value is string => {
  if (!text(value)) return false
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password } catch { return false }
}
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const score = (value: unknown): value is number | null => value === null || finite(value) && Number.isInteger(value) && value >= 0

function fact(value: unknown) {
  if (!object(value) || !text(value.id) || !text(value.label) || !text(value.value) || !https(value.sourceUrl)
    || typeof value.observedOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.observedOn)
    || !object(value.rateRange) || !finite(value.rateRange.lower) || !finite(value.rateRange.upper)
    || value.rateRange.lower > value.rateRange.upper || value.rateRange.unit !== 'percent' || value.rateRange.frequency !== 'meeting'
    || !object(value.vintage) || !text(value.vintage.digest) || !/^[a-f0-9]{64}$/.test(value.vintage.digest)
    || !instant(value.availableBy) || !instant(value.retrievedAt) || (value.publicationPrecision !== 'exact' && value.publicationPrecision !== 'conservative_day_bound')) throw new Error('invalid_research_fact')
  return { id: value.id, label: value.label, value: value.value, sourceUrl: value.sourceUrl, observedOn: value.observedOn,
    availableBy: value.availableBy, retrievedAt: value.retrievedAt, publicationPrecision: value.publicationPrecision }
}

function spot(value: unknown) {
  if (!object(value) || !text(value.asset) || !text(value.name) || !https(value.sourceUrl) || value.unit !== 'USD'
    || !instant(value.from) || !instant(value.through) || !Array.isArray(value.retrievedAt) || !value.retrievedAt.every(instant)
    || !Array.isArray(value.points) || value.points.length > 2000) throw new Error('invalid_research_spot')
  const from = value.from, through = value.through
  const points = value.points.map((point: unknown) => {
    if (!object(point) || !instant(point.observedAt) || !finite(point.value) || point.value <= 0
      || Date.parse(point.observedAt) < Date.parse(from) || Date.parse(point.observedAt) > Date.parse(through)) throw new Error('invalid_spot_point')
    return { observedAt: point.observedAt, value: point.value }
  })
  if (points.some((point, i) => i > 0 && Date.parse(point.observedAt) <= Date.parse(points[i - 1]!.observedAt))) throw new Error('invalid_spot_order')
  return { name: value.name, sourceUrl: value.sourceUrl, from, through, points }
}

function team(value: unknown) {
  if (!object(value) || !text(value.name) || !score(value.score)) throw new Error('invalid_research_team')
  return { name: value.name, score: value.score }
}

function game(value: unknown) {
  if (!object(value) || value.competition !== 'NFL' || !text(value.game) || !uuid(value.gameId) || !https(value.sourceUrl)
    || !instant(value.scheduledAt) || !instant(value.retrievedAt) || (value.reviewedKickoff !== null && !instant(value.reviewedKickoff))
    || (value.status !== 'scheduled' && value.status !== 'final' && value.status !== 'schedule_only')) throw new Error('invalid_research_game')
  const home = team(value.home), away = team(value.away)
  if (value.status === 'final' ? home.score === null || away.score === null : home.score !== null || away.score !== null) throw new Error('invalid_game_score')
  return { home, away, status: value.status, sourceUrl: value.sourceUrl, scheduledAt: value.scheduledAt, reviewedKickoff: value.reviewedKickoff }
}

export function parseResearchContext(value: unknown, marketId: string, asOf?: string) {
  if (!object(value) || value.schemaVersion !== 2 || value.marketId !== marketId || !uuid(value.eventId)
    || !text(value.nativeEvent) || !text(value.nativeMarket) || !text(value.venue) || !text(value.marketTitle)
    || !instant(value.asOf) || (asOf ? value.mode !== 'knowledge_time' || Date.parse(asOf) !== Date.parse(value.asOf) : value.mode !== 'retrospective')
    || !object(value.contract) || !https(value.contract.url) || !text(value.contract.conditions)
    || !object(value.association) || !instant(value.association.reviewedAt)
    || (value.association.availableBy !== null && !instant(value.association.availableBy))
    || (value.category !== 'crypto' && value.category !== 'economics' && value.category !== 'sports')
    || !Array.isArray(value.facts) || value.facts.length > 4 || !text(value.coverage)) throw new Error('invalid_research_context')
  const facts = value.facts.map(fact)
  const marketGame = value.game === null ? null : game(value.game)
  const history = value.spot === null ? null : spot(value.spot)
  const cutoff = Date.parse(value.asOf)
  if ((facts.length && value.category !== 'economics') || (marketGame && value.category !== 'sports')
    || (history && value.category !== 'crypto') || facts.some((item) => Date.parse(item.availableBy) > cutoff)
    || (asOf && (history || marketGame || Date.parse(value.association.availableBy ?? value.association.reviewedAt) > cutoff))) {
    throw new Error('invalid_category_evidence')
  }
  return { marketId, category: value.category, marketTitle: value.marketTitle, asOf: value.asOf,
    contract: { url: value.contract.url, conditions: value.contract.conditions,
      threshold: finite(value.contract.threshold) ? value.contract.threshold : null,
      unit: text(value.contract.unit) ? value.contract.unit : null,
      reference: text(value.contract.reference) ? value.contract.reference : null },
    facts, game: marketGame, spot: history, coverage: value.coverage }
}

export type ResearchContextData = ReturnType<typeof parseResearchContext>
type State = { status: 'idle' | 'loading' | 'unsupported' | 'missing' | 'error' } | { status: 'ready'; data: ResearchContextData }

export function useResearchContext(marketId: string | null, scope: { asOf?: string; from?: string; through?: string },
  endpoint = '/v1', transport = fetch) {
  const { asOf, from, through } = scope
  const [retry, setRetry] = useState(0)
  const query = new URLSearchParams()
  if (asOf) query.set('asOf', asOf)
  if (from) query.set('from', from)
  if (through) query.set('through', through)
  const key = marketId && uuid(marketId) ? endpoint + '/markets/' + marketId + '/research-context?' + query : null
  const [read, setRead] = useState<{ key: string; retry: number; state: State } | null>(null)
  useEffect(() => {
    if (!key || !marketId) return
    const request = new AbortController()
    const update = (state: State) => { if (!request.signal.aborted) setRead({ key, retry, state }) }
    void transport(key, { signal: request.signal, cache: 'no-store' }).then(async (response) => {
      if (response.status === 404) return update({ status: 'unsupported' })
      if (!response.ok) return update({ status: 'error' })
      const data = parseResearchContext(await response.json(), marketId, asOf)
      update(data.facts.length || data.game || data.spot?.points.length ? { status: 'ready', data } : { status: 'missing' })
    }).catch(() => update({ status: 'error' }))
    return () => request.abort()
  }, [key, marketId, asOf, retry, transport])
  const state: State = !key ? { status: 'idle' } : read?.key === key && read.retry === retry ? read.state : { status: 'loading' }
  return { state, retry: () => setRetry((attempt) => attempt + 1) }
}
