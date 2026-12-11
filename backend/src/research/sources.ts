import { createHash } from 'node:crypto'
import { z } from 'zod'
import { Lru } from '../benchmarks/coingecko.js'
import { instant, type Association, type PublishedFact } from './catalog.js'

const fedOrigin = 'https://www.federalreserve.gov/newsevents/pressreleases/'
const nflOrigin = 'https://www.nfl.com/games/'
const sportsTeam = z.object({
  abbreviation: z.string(), fullName: z.string().min(1).max(80),
  recordOrScoreText: z.string(), isGameWinner: z.boolean().optional(),
})
const matchup = z.object({
  gameTime: instant, gamePhaseOrYear: z.string().optional(), variant: z.number(),
  awayTeam: sportsTeam, homeTeam: sportsTeam,
})
type SportsAssociation = Extract<Association['context'], { category: 'sports' }>

export function fedStatement(html: string, date: string, retrievedAt: string): PublishedFact {
  const sourceUrl = fedOrigin + 'monetary' + date.replaceAll('-', '') + 'a.htm'
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric',
  })
  const documentDate = format.format(new Date(date + 'T00:00:00Z'))
  const clock = html.match(/class="releaseTime">\s*For release at (\d{1,2}):(\d{2}) ([ap])\.m\. (EST|EDT)/i)
  const range = html.match(/target range for the federal funds rate\b[^.<]{0,125}?\b(?:at|to) (\d+(?:-\d+\/\d+|\.\d+)?) to (\d+(?:-\d+\/\d+|\.\d+)?) percent/i)
  if (!html.includes('Federal Reserve issues FOMC statement') || !html.includes(documentDate) || !clock || !range) {
    throw new Error('fed_statement_shape')
  }
  const rate = (raw: string) => {
    const [whole, fraction] = raw.split('-')
    const [numerator, denominator] = (fraction ?? '0/1').split('/').map(Number)
    return Number(whole) + numerator! / denominator!
  }
  const lower = rate(range[1]!), upper = rate(range[2]!)
  if (!Number.isFinite(lower) || !Number.isFinite(upper) || lower > upper || upper > 30) throw new Error('fed_statement_range')
  const hour = Number(clock[1]) % 12 + (clock[3]!.toLowerCase() === 'p' ? 12 : 0)
  const iso = date + 'T' + String(hour).padStart(2, '0') + ':' + clock[2] + ':00' + (clock[4] === 'EDT' ? '-04:00' : '-05:00')
  const updatedText = html.match(/Last Update:\s*([A-Za-z]+ \d{1,2}, \d{4})/i)?.[1]
  const updated = updatedText ? Date.parse(updatedText + ' UTC') : NaN
  const updatedOn = Number.isFinite(updated) ? new Date(updated).toISOString().slice(0, 10) : null
  const laterPage = updatedOn !== null && updatedOn > date
  const archiveBound = laterPage ? new Date(updated + 29 * 3_600_000).toISOString() : null
  return { id: 'fomc-' + date, label: 'Federal funds target range', value: lower.toFixed(2) + '–' + upper.toFixed(2) + '%',
    sourceUrl, observedOn: date, availableBy: archiveBound ?? new Date(iso).toISOString(), retrievedAt,
    rateRange: { lower, upper, unit: 'percent', frequency: 'meeting' },
    publicationPrecision: laterPage ? 'conservative_day_bound' : 'exact',
    vintage: { releasedOn: date, updatedOn, digest: createHash('sha256').update(lower + ':' + upper + ':' + iso + ':' + updatedOn).digest('hex') } }
}

export function nflGame(html: string, identity: SportsAssociation, retrievedAt: string) {
  // Read only the NFL page's server-rendered matchup payload. Match season and both club IDs.
  const decoded = html.replaceAll('\\"', '"')
  const hasGamebook = decoded.includes('/gamecenter/' + identity.gamebookId + '.pdf')
  if (!hasGamebook && !decoded.includes('"gameId":"' + identity.gamebookId + '"')) throw new Error('nfl_game_id_mismatch')
  const payloads = decoded.matchAll(/"bannerProps":\{"content":(\{"awayTeam":.{1,12000}?"variant":\d+\})\}/g)
  for (const match of payloads) {
    const parsed = matchup.safeParse(JSON.parse(match[1]!))
    if (!parsed.success) continue
    const game = parsed.data
    if ((game.gamePhaseOrYear ?? identity.game.split('-').find((part) => /^20\d{2}$/.test(part))) !== String(identity.season) || game.homeTeam.abbreviation !== identity.home
      || game.awayTeam.abbreviation !== identity.away) continue
    const sourceUrl = nflOrigin + identity.game
    const changed = Date.parse(game.gameTime) !== Date.parse(identity.kickoff)
    const final = Boolean(game.variant === 3 && hasGamebook && /^\d{1,3}$/.test(game.homeTeam.recordOrScoreText)
      && /^\d{1,3}$/.test(game.awayTeam.recordOrScoreText) && game.homeTeam.isGameWinner !== game.awayTeam.isGameWinner
      && game.homeTeam.isGameWinner === (Number(game.homeTeam.recordOrScoreText) > Number(game.awayTeam.recordOrScoreText)))
    return { competition: 'NFL', game: identity.game, gameId: identity.gamebookId, sourceUrl, scheduledAt: game.gameTime,
      reviewedKickoff: changed ? identity.kickoff : null, retrievedAt,
      status: final ? 'final' as const : game.variant === 4 && Date.parse(game.gameTime) > Date.parse(retrievedAt)
        ? 'scheduled' as const : 'schedule_only' as const,
      home: { name: game.homeTeam.fullName, score: final ? Number(game.homeTeam.recordOrScoreText) : null },
      away: { name: game.awayTeam.fullName, score: final ? Number(game.awayTeam.recordOrScoreText) : null } }
  }
  throw new Error('nfl_identity_mismatch')
}

export class ContextSources {
  private readonly cache = new Lru<{ body: string; retrievedAt: string }>(64, Date.now, 12_000_000)
  private readonly pending = new Map<string, Promise<{ body: string; retrievedAt: string }>>()
  private requests: number[] = []

  constructor(private readonly transport = fetch) {}

  private read(url: string, limit: number, ttl: number) {
    const cached = this.cache.get(url)
    if (cached) return Promise.resolve(cached)
    const pending = this.pending.get(url)
    if (pending) return pending
    this.requests = this.requests.filter((time) => time > Date.now() - 60_000)
    if (this.pending.size >= 4 || this.requests.length >= 16) throw new Error('research_budget')
    this.requests.push(Date.now())
    const work = this.fetchPage(url, limit).then((result) => {
      this.cache.set(url, result, ttl, Buffer.byteLength(result.body))
      return result
    }).finally(() => this.pending.delete(url))
    this.pending.set(url, work)
    return work
  }

  private async fetchPage(url: string, limit: number) {
    const response = await this.transport(url, { redirect: 'error', signal: AbortSignal.timeout(8000) })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new Error('research_source_http_' + response.status)
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let bytes = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > limit) throw new Error('research_source_size')
        chunks.push(value)
      }
    } finally { void reader.cancel().catch(() => undefined) }
    return { body: Buffer.concat(chunks).toString('utf8'), retrievedAt: new Date().toISOString() }
  }

  async fed(date: string) {
    const target = fedOrigin + 'monetary' + z.iso.date().parse(date).replaceAll('-', '') + 'a.htm'
    const result = await this.read(target, 200_000, 86_400_000)
    return fedStatement(result.body, date, result.retrievedAt)
  }

  async nfl(identity: SportsAssociation) {
    const slug = z.string().regex(/^[a-z0-9-]{8,100}$/).parse(identity.game)
    const result = await this.read(nflOrigin + slug, 3_000_000, 300_000)
    return nflGame(result.body, identity, result.retrievedAt)
  }
}
