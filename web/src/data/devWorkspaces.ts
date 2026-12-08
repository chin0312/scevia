/* Development-only workspace service for integration tests and local review of workspace isolation. Enabled only in
   a development build when this tab sets `scevia-dev-workspaces` (or opens any page with `?devWorkspaces=1`).
   It offers distinct fixture portfolios with different accounts, holdings, cash, records and valuations, one that is
   slow to load (to prove a late response can't overwrite a newer selection), one that fails, and one whose refresh
   fails. Production builds never include it. Nothing here is real data. */
import { bundledService, staticSnapshot, type WorkspaceService, type WorkspaceSummary } from './workspace'
import { SAMPLE_PORTFOLIO } from './sample'
import type { PortfolioData } from './types'
import { fixtureCatalog, type CatalogEvent, type MarketCatalog } from '../lib/markets'
import { SAMPLE_MARKET_EVENTS } from './sampleMarkets'
import { fixtureFx, type FxService } from '../lib/fx'
import { registerVenues, type VenueInfo } from './venues'
import { HYPERLIQUID_UNDERLYING_FIXTURE, IDS, JUPITER_UNDERLYING_FIXTURE, REFERENCES_FIXTURE } from './contractFixtures'
import type { MarketEvidence } from '../lib/evidenceContext'
import { referenceView, type ReferenceView } from '../lib/references'
import { underlyingFromHyperliquid } from '../lib/underlying'

export const DEV_FLAG = 'scevia-dev-workspaces'
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** Fixture B: one Polymarket wallet in PUSD with three of the sample's markets, its own cash and short history. */
export const FIXTURE_B: PortfolioData = (() => {
  const picked = SAMPLE_PORTFOLIO.openPositions.filter((p) => p.platform === 'pm').slice(0, 3)
  return {
    asOf: SAMPLE_PORTFOLIO.asOf, historyStart: '2026-06-01', lastVisit: '2026-11-17', isSample: true,
    accounts: [{ id: 'pm-b', venue: 'pm', label: 'Fixture B wallet', kind: 'imported', sources: ['csv'], denomination: 'PUSD' }],
    cashFlows: [{ date: '2026-06-01', platform: 'pm', amount: 8000 }],
    openPositions: picked.map((p) => ({ ...p, id: `b-${p.id}`, accountId: 'pm-b', fills: p.fills.map((f) => ({ ...f, date: f.date < '2026-06-02' ? '2026-06-02' : f.date, shares: Math.round(f.shares / 4) })) })),
    closedTrades: [],
    events: SAMPLE_PORTFOLIO.events.filter((e) => picked.some((p) => p.eventId === e.id)),
    relations: [],
    sources: { pm: { label: 'Polymarket', asOf: SAMPLE_PORTFOLIO.asOf, stale: false } },
  }
})()

/** Fixture E: a third, fictional venue on another network, two accounts on it, a new category, an uncategorized
 *  market, a long title and a pUSD Polymarket account. It checks that presentation follows the data (no venue,
 *  category or asset list is assumed). Every name in it is labelled as a fixture; none is a real service. */
export const DEV_VENUE: VenueInfo = {
  id: 'dev-x', name: 'Example venue (fixture)', network: 'Example network', settlementAssets: ['USDC'], linkHosts: [], fixture: true,
  accountMethods: [{ kind: 'public-wallet', label: 'Track an Example venue wallet (fixture)', status: 'not-available', note: 'Read-only, by public address.' }],
  capabilities: { marketDiscovery: false, currentReference: true, historicalReference: false, positions: true, accountHistory: true, settlement: ['binary'] },
}
const LONG_CATEGORY = 'Weather, climate and natural science'
const LONG_TITLE = 'Will the average global surface temperature anomaly for the full calendar year exceed the previous record by at least 0.05°C?'
export const FIXTURE_E: PortfolioData = (() => {
  const src = SAMPLE_PORTFOLIO.openPositions.slice(0, 6)
  const remap = (p: (typeof src)[number], i: number) =>
    i < 2 ? { ...p, id: `e-${p.id}`, platform: 'dev-x', accountId: i === 0 ? 'x-a' : 'x-b', category: LONG_CATEGORY, market: i === 0 ? LONG_TITLE : p.market, instrumentId: `00000000-0000-4000-8000-0000000e000${i}` }
      : i === 2 ? { ...p, id: `e-${p.id}`, platform: 'pm', accountId: 'pm-e', category: '', instrumentId: '00000000-0000-4000-8000-0000000e0002' }
        : { ...p, id: `e-${p.id}`, platform: 'pm', accountId: 'pm-e' }
  const trades = SAMPLE_PORTFOLIO.closedTrades.slice(0, 24).map((t, i) => ({ ...t, id: `e-${t.id}`, ...(i % 3 === 0 ? { platform: 'dev-x', accountId: i % 2 ? 'x-a' : 'x-b', denomination: 'USDC' as const, category: LONG_CATEGORY } : { platform: 'pm', accountId: 'pm-e', denomination: 'PUSD' as const }) }))
  return {
    asOf: SAMPLE_PORTFOLIO.asOf, historyStart: SAMPLE_PORTFOLIO.historyStart, lastVisit: SAMPLE_PORTFOLIO.lastVisit, isSample: true,
    accounts: [
      { id: 'x-a', venue: 'dev-x', label: 'Example wallet A', kind: 'imported', sources: ['csv'], denomination: 'USDC' },
      { id: 'x-b', venue: 'dev-x', label: 'Example wallet B', kind: 'imported', sources: ['csv'], denomination: 'USDC' },
      { id: 'pm-e', venue: 'pm', label: 'Fixture E wallet', kind: 'imported', sources: ['csv'], denomination: 'PUSD' },
    ],
    cashFlows: [{ date: SAMPLE_PORTFOLIO.historyStart, platform: 'dev-x', amount: 9000 }, { date: SAMPLE_PORTFOLIO.historyStart, platform: 'pm', amount: 12000 }],
    openPositions: src.map(remap), closedTrades: trades,
    events: SAMPLE_PORTFOLIO.events.filter((e) => src.some((p) => p.eventId === e.id)),
    relations: [],
    sources: {
      pm: { label: 'Polymarket', asOf: SAMPLE_PORTFOLIO.asOf, stale: false },
      'dev-x': { label: 'Example venue', asOf: SAMPLE_PORTFOLIO.asOf, stale: true, provider: 'Example RPC (fixture)' },
    },
  }
})()

/** Paper fixture: an isolated development presentation of a paper portfolio (no backend paper mode exists yet). Virtual
 *  capital per native bucket, positions opened at inception with the inception price, no history before inception and
 *  no closed trades. It validates the paper presentation only; it is not a paper ledger and nothing is persisted. */
export const PAPER_INCEPTION = '2026-11-10'
export const FIXTURE_PAPER: PortfolioData = (() => {
  const pick = [...SAMPLE_PORTFOLIO.openPositions.filter((p) => p.platform === 'pm').slice(0, 2), ...SAMPLE_PORTFOLIO.openPositions.filter((p) => p.platform === 'ks').slice(0, 2)]
  return {
    asOf: SAMPLE_PORTFOLIO.asOf, historyStart: PAPER_INCEPTION, lastVisit: PAPER_INCEPTION, isSample: true,
    accounts: [
      { id: 'paper-pm', venue: 'pm', label: 'Virtual USDC', kind: 'manual', sources: ['manual'], denomination: 'USDC' },
      { id: 'paper-ks', venue: 'ks', label: 'Virtual USD', kind: 'manual', sources: ['manual'], denomination: 'USD' },
    ],
    cashFlows: [{ date: PAPER_INCEPTION, platform: 'pm', amount: 5000 }, { date: PAPER_INCEPTION, platform: 'ks', amount: 5000 }],
    openPositions: pick.map((p) => ({ ...p, id: `paper-${p.id}`, accountId: p.platform === 'pm' ? 'paper-pm' : 'paper-ks', markAtLastVisit: p.markAtLastVisit,
      fills: [{ date: PAPER_INCEPTION, shares: Math.max(100, Math.round(p.fills.reduce((a, f) => a + f.shares, 0) / 8 / 10) * 10), price: p.markAtLastVisit, fee: 0 }] })),
    closedTrades: [],
    events: SAMPLE_PORTFOLIO.events.filter((e) => pick.some((p) => p.eventId === e.id)),
    relations: [],
    sources: { pm: { label: 'Polymarket', asOf: SAMPLE_PORTFOLIO.asOf, stale: false }, ks: { label: 'Kalshi', asOf: SAMPLE_PORTFOLIO.asOf, stale: false } },
  }
})()
export const PAPER_SUMMARY: WorkspaceSummary = { id: 'dev-paper', name: 'Thesis tracker (fixture)', mode: 'paper', blurb: 'Development fixture, virtual capital', accountCount: 2,
  paper: { inceptionAt: `${PAPER_INCEPTION}T00:00:00Z`, funding: [{ venue: 'pm', asset: 'USDC', amount: '5000' }, { venue: 'ks', asset: 'USD', amount: '5000' }], sourceScenario: null } }
const seedPaper = () => ({ accounts: FIXTURE_PAPER.accounts.map((a) => ({ id: a.id, venue: a.venue, label: a.label, kind: a.kind, sources: [...a.sources], openingDeclared: true, inAnalytics: true, lastObserved: null })),
  records: [...FIXTURE_PAPER.accounts.map((a) => ({ key: `paper-capital-${a.id}`, accountId: a.id, source: 'manual' as const, batchId: null, sourceRef: `paper-capital-${a.id}`, time: `${PAPER_INCEPTION}T00:00:00Z`, type: 'deposit' as const,
    instrument: null, marketId: null, side: null, quantity: null, price: null, amount: 5000, fee: null, initial: 'included' as const, membership: null, identity: null, duplicateOf: null, duplicateFp: null, correction: null })),
  ...FIXTURE_PAPER.openPositions.map((p, i) => ({ key: `paper-${i}`, accountId: p.accountId, source: 'manual' as const, batchId: null, sourceRef: `paper-${i}`, time: `${PAPER_INCEPTION}T12:00:00Z`, type: 'buy' as const,
    instrument: p.market, marketId: p.marketId, side: p.side, quantity: p.fills[0].shares, price: p.fills[0].price, amount: null, fee: 0, initial: 'included' as const, membership: null, identity: null, duplicateOf: null, duplicateFp: null, correction: null }))],
  batches: [] })

const SUM = (id: string, name: string, blurb: string): WorkspaceSummary => ({ id, name, mode: 'fixture', blurb, accountCount: 1 })
const B = SUM('dev-b', 'Development fixture B', 'Development fixture, slow to load')
const C = SUM('dev-fail', 'Development fixture C', 'Development fixture, fails to load')
const D = SUM('dev-flaky', 'Development fixture D', 'Development fixture, refresh fails')
const E = SUM('dev-multi', 'Development fixture E', 'Development fixture, three accounts on two venues')
const seedE = () => ({ accounts: FIXTURE_E.accounts.map((a) => ({ id: a.id, venue: a.venue, label: a.label, kind: a.kind, sources: [...a.sources], openingDeclared: false, inAnalytics: true, lastObserved: null })), records: [], batches: [] })
const seedB = () => ({ accounts: [{ id: 'pm-b', venue: 'pm' as const, label: 'Fixture B wallet', kind: 'imported' as const, sources: ['csv' as const], openingDeclared: false, inAnalytics: true, lastObserved: null }], records: [], batches: [] })

export function devWorkspaceService(): WorkspaceService {
  const base = bundledService({ latencyMs: 50 })
  const now = () => new Date().toISOString()
  return {
    async list() { return [...await base.list(), B, C, D, E, PAPER_SUMMARY] },
    async load(id) {
      if (id === 'dev-paper') { await wait(50); return staticSnapshot(PAPER_SUMMARY, FIXTURE_PAPER, now(), seedPaper) }
      if (id === 'dev-b') { await wait(1200); return staticSnapshot(B, FIXTURE_B, now(), seedB) }
      if (id === 'dev-fail') { await wait(100); throw new Error('load_failed') }
      if (id === 'dev-flaky') { await wait(50); return staticSnapshot(D, FIXTURE_B, now(), seedB) }
      if (id === 'dev-multi') { await wait(50); return staticSnapshot(E, FIXTURE_E, now(), seedE) }
      return base.load(id)
    },
    async refresh(cur) {
      if (cur.summary.id === 'dev-flaky') { await wait(100); throw new Error('refresh_failed') }
      if (cur.summary.id === 'dev-b') { await wait(100); return { snapshot: staticSnapshot(B, FIXTURE_B, now(), seedB), changed: false } }
      return base.refresh(cur)
    },
  }
}

/** True only when this tab explicitly asked for development workspaces in a development build (`?devWorkspaces=1`,
 *  remembered for the tab). The bundled fixture is otherwise hidden from normal navigation. */
export function devRequested(): boolean {
  if (!import.meta.env.DEV || typeof window === 'undefined') return false
  try {
    if (new URLSearchParams(window.location.search).get('devWorkspaces') === '1') window.sessionStorage.setItem(DEV_FLAG, '1')
    return window.sessionStorage.getItem(DEV_FLAG) === '1'
  } catch { return false }
}

/** The development service when this tab asked for it in a development build; otherwise undefined (bundled service). */
export function devService(): WorkspaceService | undefined {
  if (!devRequested()) return undefined
  try {
    registerVenues([DEV_VENUE])
    return (cached ??= devWorkspaceService())
  } catch { return undefined }
}
let cached: WorkspaceService | undefined

/* Development discovery service: the sample catalog plus markets that are NOT in it (as a backend search would
   return), with deterministic behaviours for testing the discovery states. Labelled; never shown as real data.
   - "ECB rate decision (Jan 2027)": a multi-market Kalshi event, one market with partial evidence (no price yet).
   - Query containing "slow": answers after 1.5 s; "outage": the service is temporarily unavailable.
   - Links: kalshi.com/markets/kxscalar → unsupported market type; kalshi.com/markets/kxdown → temporarily unavailable. */
const EXTRA: CatalogEvent[] = [
  { provider: 'ks', eventId: 'ks-ev-ecb-jan', eventTitle: 'ECB rate decision (Jan 2027)', url: 'https://kalshi.com/markets/kxecb-27jan', available: true, markets: [
    { provider: 'ks', marketId: 'KXECB-27JAN-CUT', marketTitle: 'ECB cuts rates in Jan 2027', settlementGroup: 'ks-ecb-cut', category: 'Economics', status: 'open', resolves: '2027-01-29', rules: 'Development fixture.', outcomes: [{ outcome: 'YES', refPrice: 0.38 }, { outcome: 'NO', refPrice: 0.63 }], refAsOf: '2026-11-24', fee: null, listedAt: '2026-10-01', closesAt: null, resolution: null, denomination: 'USD', identity: 'fixture',
      evidence: { price: 'available', history: 'unavailable', fee: 'unavailable', resolution: 'not-resolved' } },
    { provider: 'ks', marketId: 'KXECB-27JAN-HOLD', marketTitle: 'ECB holds rates in Jan 2027', settlementGroup: 'ks-ecb-hold', category: 'Economics', status: 'open', resolves: '2027-01-29', rules: 'Development fixture.', outcomes: [{ outcome: 'YES', refPrice: null }, { outcome: 'NO', refPrice: null }], refAsOf: null, fee: null, listedAt: '2026-10-01', closesAt: null, resolution: null, denomination: 'USD', identity: 'fixture',
      evidence: { price: 'unavailable', history: 'unavailable', fee: 'unavailable', resolution: 'not-resolved' } },
  ] },
  { provider: 'pm', eventId: 'pm-ev-pusd', eventTitle: 'Brent above $90 on Mar 31 (PUSD)', url: 'https://polymarket.com/event/brent-above-90-mar-31', available: true, markets: [
    { provider: 'pm', marketId: 'pm-brent-90-mar', marketTitle: 'Brent above $90 on Mar 31', settlementGroup: 'pm-brent-90', category: 'Economics', status: 'open', resolves: '2027-03-31', rules: 'Development fixture.', outcomes: [{ outcome: 'YES', refPrice: 0.22 }, { outcome: 'NO', refPrice: 0.79 }], refAsOf: '2026-11-24', fee: null, listedAt: '2026-06-01', closesAt: null, resolution: null, denomination: 'PUSD', identity: 'fixture',
      evidence: { price: 'available', history: 'unavailable', fee: 'unavailable', resolution: 'not-resolved' } },
  ] },
  { provider: 'pm', eventId: 'pm-ev-unknown', eventTitle: 'Copper above $5 on Dec 31 (asset unknown)', url: 'https://polymarket.com/event/copper-above-5', available: true, markets: [
    { provider: 'pm', marketId: 'pm-copper-5', marketTitle: 'Copper above $5 on Dec 31', settlementGroup: 'pm-copper-5', category: 'Economics', status: 'open', resolves: '2026-12-31', rules: 'Development fixture.', outcomes: [{ outcome: 'YES', refPrice: 0.4 }, { outcome: 'NO', refPrice: 0.61 }], refAsOf: '2026-11-24', fee: null, listedAt: '2026-04-01', closesAt: null, resolution: null, denomination: null, identity: 'fixture',
      evidence: { price: 'available', history: 'unavailable', fee: 'unavailable', resolution: 'not-resolved' } },
  ] },
]
export function devDiscovery(): MarketCatalog {
  const base = fixtureCatalog([...SAMPLE_MARKET_EVENTS, ...EXTRA], 'Development discovery fixture', 150)
  return {
    label: base.label, live: false,
    async search(q, opts) {
      if (/outage/i.test(q)) { await wait(150); throw new Error('temporarily_unavailable') }
      if (/slow/i.test(q)) { await wait(1500); return base.search(q.replace(/slow/ig, '').trim(), opts) }
      return base.search(q, opts)
    },
    async resolveLink(raw) {
      if (/kalshi\.com\/markets\/kxscalar/i.test(raw)) { await wait(150); return { status: 'unsupported-market', provider: 'ks', reason: 'Scalar (range) markets pay out on a scale, not $1 or $0.' } }
      if (/kalshi\.com\/markets\/kxdown/i.test(raw)) { await wait(150); return { status: 'temporarily-unavailable', provider: 'ks' } }
      return base.resolveLink(raw)
    },
  }
}
export function devCatalog(): MarketCatalog | undefined {
  return devService() ? (catalogCached ??= devDiscovery()) : undefined
}
let catalogCached: MarketCatalog | undefined

/** Development-only exchange-rate variants, for checking how rate states are presented with data other than the
 *  default fixture. Set `scevia-dev-fx` in this tab (with the development workspaces enabled) to `stale` (USD to EUR
 *  and GBP observed weeks ago), `missing` (no USD to EUR/GBP and no pUSD to USD rate) or `alt` (the same rates from
 *  differently named providers). Anything else uses the default fixture. */
export const DEV_FX_FLAG = 'scevia-dev-fx'
const fxCache = new Map<string, FxService>()
export function devFx(): FxService | undefined {
  if (!devService()) return undefined
  const mode = window.sessionStorage.getItem(DEV_FX_FLAG) ?? ''
  if (!['stale', 'missing', 'alt'].includes(mode)) return undefined
  if (fxCache.has(mode)) return fxCache.get(mode)
  const old = '2026-10-01'
  const base = mode === 'stale' ? fixtureFx(undefined, undefined, { EUR: { rate: 0.9, observedAt: old }, GBP: { rate: 0.78, observedAt: old } }) : mode === 'missing' ? fixtureFx(undefined, undefined, {}) : fixtureFx()
  const svc: FxService = {
    label: base.label, live: base.live,
    reference(b, q) {
      const r = base.reference(b, q)
      if (mode === 'missing' && b === 'PUSD') return { ...r, rate: null, freshness: 'unavailable' }
      if (mode === 'alt' && r.freshness !== 'identity') return { ...r, sourceName: r.kind === 'stablecoin' ? 'Example Stablecoin Index' : 'Example Fiat Reference' }
      return r
    },
  }
  fxCache.set(mode, svc)
  return svc
}

/* Development-only market evidence: integration-test fixture references and underlying context attached to the first
   positions of fixture E by canonical instrument id, so the reference components can be reviewed. Labelled as fixtures
   wherever shown; the bundled service provides none. Each reference uses its position's own settlement asset. */
export function devEvidence(): MarketEvidence | undefined {
  if (!devService()) return undefined
  if (evidenceCached) return evidenceCached
  const refs = Object.fromEntries(REFERENCES_FIXTURE.references.map((r) => [r.instrumentId, r]))
  const pick = [IDS.current, IDS.stale, IDS.unknown]
  const references: Record<string, ReferenceView> = {}
  FIXTURE_E.openPositions.slice(0, 3).forEach((p, i) => {
    const asset = FIXTURE_E.accounts.find((a) => a.id === p.accountId)?.denomination ?? null
    if (p.instrumentId) references[p.instrumentId] = { ...referenceView(refs[pick[i]]), instrumentId: p.instrumentId, asset }
  })
  const first = FIXTURE_E.openPositions[0].instrumentId!
  return (evidenceCached = { references, underlying: { [first]: underlyingFromHyperliquid({ ...HYPERLIQUID_UNDERLYING_FIXTURE, underlying: JUPITER_UNDERLYING_FIXTURE }) }, fixture: true })
}
let evidenceCached: MarketEvidence | undefined
