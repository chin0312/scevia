/**
 * Scevia sample ledger — the single fictional data source for every page.
 *
 * Everything shown in the app is derived from these records by `lib/finance.ts`:
 * cash flows (deposits/withdrawals), fills of open positions, closed trades, current marks
 * and event groupings. Nothing here is real account data. It is deterministic so tests and
 * screenshots are stable.
 */
import { sampleFeeSchedule } from './sampleFees'
import { rng } from '../lib/format'
import type { CashFlow, Category, ClosedOutcome, ClosedTrade, Denomination, Fill, OpenPosition, Platform, PortfolioData, RiskEvent, Side } from './types'

/** "Today" for the sample portfolio. All periods are measured back from here. */
const TODAY = '2026-11-24'
/** Start of the sample history. */
const HISTORY_START = '2025-01-06'
/** The user's previous visit, used by "What changed". */
const LAST_VISIT = '2026-11-17'

/** Fees recorded on the sample's historical fills (fictional history). Not used for hypothetical trades. */
const FEE_RATE: Record<Platform, number> = { pm: 0, ks: 0.007, jupiter: 0.002, hyperliquid: 0.001 }
/** The sample has one account per venue; its trades carry that account and its settlement asset. */
const SAMPLE_ACCOUNT: Record<string, { accountId: string; denomination: Denomination }> = { pm: { accountId: 'pm-main', denomination: 'USDC' }, ks: { accountId: 'ks-main', denomination: 'USD' },
  jupiter: { accountId: 'jupiter-main', denomination: 'JUPUSD' }, hyperliquid: { accountId: 'hyperliquid-main', denomination: 'USDC' } }

/* ── Cash flows (deposits > 0, withdrawals < 0). Never counted as performance. ── */
const CASH_FLOWS: CashFlow[] = [
  { date: '2025-01-06', platform: 'pm', amount: 9000 },
  { date: '2025-01-06', platform: 'ks', amount: 6000 },
  { date: '2025-06-02', platform: 'pm', amount: 3000 },
  { date: '2025-10-06', platform: 'ks', amount: 4000 },
  { date: '2026-03-02', platform: 'pm', amount: 2500 },
  { date: '2026-05-11', platform: 'ks', amount: -1500 },
  { date: '2026-07-13', platform: 'pm', amount: 2000 },
  { date: '2026-08-10', platform: 'ks', amount: 5000 },
  // Jupiter (JUPUSD) and Hyperliquid (USDC) accounts, opened later (fictional).
  { date: '2025-03-03', platform: 'jupiter', amount: 3500 },
  { date: '2025-05-05', platform: 'hyperliquid', amount: 4000 },
  { date: '2026-04-06', platform: 'jupiter', amount: 1500 },
  { date: '2026-06-08', platform: 'hyperliquid', amount: 1000 },
]

/* ── Open positions: fills are the source of truth for average cost and fees ── */

const fee = (p: Platform, notional: number) => Math.round(notional * FEE_RATE[p] * 100) / 100
/** Three buys whose weighted average is exactly `avg`. */
function fills(p: Platform, shares: number, avg: number, dates: [string, string, string]): Fill[] {
  const s1 = Math.round((shares * 0.5) / 100) * 100, s2 = Math.round((shares * 0.3) / 100) * 100, s3 = shares - s1 - s2
  const p1 = +(avg - 0.02).toFixed(3), p2 = +(avg + 0.01).toFixed(3)
  const p3 = +((avg * shares - p1 * s1 - p2 * s2) / s3).toFixed(6)
  return [[dates[0], s1, p1], [dates[1], s2, p2], [dates[2], s3, p3]].map(([date, sh, px]) => ({ date: date as string, shares: sh as number, price: px as number, fee: fee(p, (sh as number) * (px as number)) }))
}

const OPEN_POSITIONS: OpenPosition[] = [
  { id: 'fedk', market: 'Fed cuts rates at Dec 2026 FOMC', eventId: 'fed', category: 'Economics', platform: 'ks', accountId: 'ks-main', marketId: 'ks-fed-dec-cut', feeSchedule: sampleFeeSchedule('ks', 'Economics'), side: 'YES', mark: 0.64, markAtLastVisit: 0.62, resolves: '2026-12-16', fills: fills('ks', 4200, 0.58, ['2026-09-21', '2026-10-12', '2026-11-02']) },
  { id: 'fedp', market: 'Fed rate cut in December?', eventId: 'fed', category: 'Economics', platform: 'pm', accountId: 'pm-main', marketId: 'pm-fed-dec-cut', feeSchedule: sampleFeeSchedule('pm', 'Economics'), side: 'YES', mark: 0.64, markAtLastVisit: 0.62, resolves: '2026-12-16', fills: fills('pm', 3000, 0.61, ['2026-10-05', '2026-10-26', '2026-11-09']) },
  { id: 'cpi', market: 'Nov CPI YoY above 3.0%', eventId: 'cpi', category: 'Economics', platform: 'ks', accountId: 'ks-main', marketId: 'ks-cpi-nov-3', feeSchedule: sampleFeeSchedule('ks', 'Economics'), side: 'NO', mark: 0.66, markAtLastVisit: 0.69, resolves: '2026-12-10', fills: fills('ks', 3000, 0.71, ['2026-10-19', '2026-10-28', '2026-11-04']) },
  { id: 'rec', market: 'US recession declared in 2027', eventId: 'rec', category: 'Economics', platform: 'pm', accountId: 'pm-main', marketId: 'pm-recession-2027', feeSchedule: sampleFeeSchedule('pm', 'Economics'), side: 'NO', mark: 0.82, markAtLastVisit: 0.81, resolves: '2027-12-31', fills: fills('pm', 5000, 0.79, ['2026-06-08', '2026-08-03', '2026-09-14']) },
  { id: 'hot', market: '2026 hottest year on record', eventId: 'hot', category: 'Climate', platform: 'ks', accountId: 'ks-main', marketId: 'ks-hottest-2026', feeSchedule: sampleFeeSchedule('ks', 'Climate'), side: 'YES', mark: 0.93, markAtLastVisit: 0.92, resolves: '2027-01-14', fills: fills('ks', 9000, 0.88, ['2026-07-06', '2026-08-17', '2026-09-28']) },
  { id: 'shut', market: 'Government shutdown before Feb 1', eventId: 'shut', category: 'Politics', platform: 'pm', accountId: 'pm-main', marketId: 'pm-shutdown-feb1', feeSchedule: sampleFeeSchedule('pm', 'Politics'), side: 'YES', mark: 0.47, markAtLastVisit: 0.41, resolves: '2027-02-01', fills: fills('pm', 7000, 0.38, ['2026-10-05', '2026-11-02', '2026-11-21']) },
  { id: 'btc', market: 'Bitcoin above $150k on Dec 31', eventId: 'btc', category: 'Crypto', platform: 'pm', accountId: 'pm-main', marketId: 'pm-btc-150k', feeSchedule: sampleFeeSchedule('pm', 'Crypto'), side: 'YES', mark: 0.29, markAtLastVisit: 0.31, resolves: '2026-12-31', fills: fills('pm', 8000, 0.34, ['2026-08-24', '2026-09-28', '2026-10-19']) },
  { id: 'eth', market: 'ETH ETFs net inflows > $1B in Nov', eventId: 'eth', category: 'Crypto', platform: 'ks', accountId: 'ks-main', marketId: 'ks-eth-etf-nov', feeSchedule: sampleFeeSchedule('ks', 'Crypto'), side: 'YES', mark: 0.52, markAtLastVisit: 0.5, resolves: '2026-12-02', fills: fills('ks', 3500, 0.45, ['2026-10-26', '2026-11-02', '2026-11-09']) },
  { id: 'cel', market: 'Celtics win 2027 NBA Finals', eventId: 'cel', category: 'Sports', platform: 'pm', accountId: 'pm-main', marketId: 'pm-celtics-2027', feeSchedule: sampleFeeSchedule('pm', 'Sports'), side: 'YES', mark: 0.26, markAtLastVisit: 0.25, resolves: '2027-06-20', fills: fills('pm', 6500, 0.21, ['2026-07-13', '2026-09-07', '2026-10-12']) },
  { id: 'chf', market: 'Chiefs win Super Bowl LXI', eventId: 'chf', category: 'Sports', platform: 'pm', accountId: 'pm-main', marketId: 'pm-chiefs-lxi', feeSchedule: sampleFeeSchedule('pm', 'Sports'), side: 'YES', mark: 0.12, markAtLastVisit: 0.13, resolves: '2027-02-14', fills: fills('pm', 4000, 0.17, ['2026-08-31', '2026-09-21', '2026-10-05']) },
  // Jupiter: prediction markets settled in JUPUSD; no published fee schedule in the fixture (hypothetical fees unavailable).
  { id: 'jcel', market: 'Celtics win the 2027 NBA Finals', eventId: 'cel', category: 'Sports', platform: 'jupiter', accountId: 'jupiter-main', marketId: 'jup-celtics-2027', feeSchedule: null, side: 'NO', mark: 0.75, markAtLastVisit: 0.74, resolves: '2027-06-20', fills: fills('jupiter', 1800, 0.71, ['2026-07-06', '2026-08-17', '2026-10-05']) },
  { id: 'jagi', market: 'OpenAI announces AGI in 2026', eventId: 'agi', category: 'Technology', platform: 'jupiter', accountId: 'jupiter-main', marketId: 'jup-openai-agi-2026', feeSchedule: null, side: 'NO', mark: 0.95, markAtLastVisit: 0.94, resolves: '2026-12-31', fills: fills('jupiter', 2400, 0.9, ['2026-05-11', '2026-07-20', '2026-09-14']) },
  { id: 'jsol', market: 'SOL above $300 on Dec 31', eventId: 'sol', category: 'Crypto', platform: 'jupiter', accountId: 'jupiter-main', marketId: 'jup-sol-300', feeSchedule: null, side: 'YES', mark: 0.18, markAtLastVisit: 0.21, resolves: '2026-12-31', fills: fills('jupiter', 3000, 0.22, ['2026-08-03', '2026-09-21', '2026-10-26']) },
  // Hyperliquid: outcome contracts on perpetual marks, settled in USDC.
  { id: 'hbtc', market: 'BTC mark touches $150k by Dec 31', eventId: 'btctouch', category: 'Crypto', platform: 'hyperliquid', accountId: 'hyperliquid-main', marketId: 'hl-btc-touch-150k', feeSchedule: null, side: 'YES', mark: 0.31, markAtLastVisit: 0.33, resolves: '2026-12-31', fills: fills('hyperliquid', 3500, 0.3, ['2026-09-07', '2026-10-05', '2026-11-02']) },
  { id: 'hdip', market: 'BTC mark touches $55,000 by Dec 31', eventId: 'btcdip', category: 'Crypto', platform: 'hyperliquid', accountId: 'hyperliquid-main', marketId: 'hl-btc-touch-55k', feeSchedule: null, side: 'NO', mark: 0.88, markAtLastVisit: 0.86, resolves: '2026-12-31', fills: fills('hyperliquid', 2600, 0.83, ['2026-08-10', '2026-09-14', '2026-10-12']) },
  { id: 'heth', market: 'ETH mark above $4,000 on Dec 31', eventId: 'eth4k', category: 'Crypto', platform: 'hyperliquid', accountId: 'hyperliquid-main', marketId: 'hl-eth-4000', feeSchedule: null, side: 'YES', mark: 0.42, markAtLastVisit: 0.39, resolves: '2026-12-31', fills: fills('hyperliquid', 2200, 0.37, ['2026-09-28', '2026-10-19', '2026-11-09']) },
  { id: 'hhype', market: 'HYPE mark above $50 on Dec 31', eventId: 'hype', category: 'Crypto', platform: 'hyperliquid', accountId: 'hyperliquid-main', marketId: 'hl-hype-50', feeSchedule: null, side: 'NO', mark: 0.61, markAtLastVisit: 0.64, resolves: '2026-12-31', fills: fills('hyperliquid', 1500, 0.58, ['2026-10-05', '2026-10-26', '2026-11-16']) },
]

/* ── Events: positions are grouped by the event that decides the payoff. Classification (subcategory, underlying,
   geographic subject, contract) is fictional recorded metadata; the Chiefs event deliberately has no recorded
   geography so the Unclassified state is exercised. ── */
const EVENTS: RiskEvent[] = [
  { id: 'hot', name: '2026 hottest year on record', short: 'Hottest year', category: 'Climate', subcategory: 'Temperature records', underlying: ['Global surface temperature'], geography: { scope: 'global' }, contract: 'Binary' },
  { id: 'fed', name: 'Dec 2026 FOMC decision', short: 'Fed cut', category: 'Economics', subcategory: 'Monetary policy', underlying: ['US federal funds rate'], geography: { scope: 'subjects', regions: ['North America'] }, contract: 'Binary' },
  { id: 'rec', name: 'US recession in 2027', short: 'Recession', category: 'Economics', subcategory: 'Growth', underlying: ['US real GDP'], geography: { scope: 'subjects', regions: ['North America'] }, contract: 'Binary' },
  { id: 'btc', name: 'Bitcoin above $150k, Dec 31', short: 'BTC > $150k', category: 'Crypto', subcategory: 'Price level', underlying: ['Bitcoin'], geography: { scope: 'non_geographic' }, contract: 'Binary' },
  { id: 'shut', name: 'Shutdown before Feb 1', short: 'Shutdown', category: 'Politics', subcategory: 'Federal budget', underlying: [], underlyingSubject: 'US federal budget', geography: { scope: 'subjects', regions: ['North America'] }, contract: 'Binary' },
  { id: 'cpi', name: 'Nov CPI above 3.0%', short: 'CPI > 3%', category: 'Economics', subcategory: 'Inflation', underlying: ['US CPI'], geography: { scope: 'subjects', regions: ['North America'] }, contract: 'Binary' },
  { id: 'eth', name: 'ETH ETF inflows > $1B (Nov)', short: 'ETH flows', category: 'Crypto', subcategory: 'Fund flows', underlying: ['Ether', 'US spot ether ETFs'], geography: { scope: 'subjects', regions: ['North America'] }, contract: 'Binary' },
  { id: 'cel', name: 'Celtics win 2027 Finals', short: 'Celtics', category: 'Sports', subcategory: 'Basketball', underlying: [], underlyingSubject: 'NBA', geography: { scope: 'subjects', regions: ['North America'] }, contract: 'Binary' },
  { id: 'chf', name: 'Chiefs win Super Bowl LXI', short: 'Chiefs', category: 'Sports', subcategory: 'American football', underlying: [], underlyingSubject: 'NFL', contract: 'Binary' },
  { id: 'agi', name: 'OpenAI announces AGI in 2026', short: 'AGI', category: 'Technology', subcategory: 'Artificial intelligence', underlying: [], underlyingSubject: 'OpenAI', geography: { scope: 'non_geographic' }, contract: 'Binary' },
  { id: 'sol', name: 'SOL above $300, Dec 31', short: 'SOL > $300', category: 'Crypto', subcategory: 'Price level', underlying: ['Solana'], geography: { scope: 'global' }, contract: 'Binary' },
  { id: 'btctouch', name: 'BTC touches $150k by Dec 31', short: 'BTC touch $150k', category: 'Crypto', subcategory: 'Price touch', underlying: ['Bitcoin'], geography: { scope: 'global' }, contract: 'Binary' },
  { id: 'btcdip', name: 'BTC touches $55,000 by Dec 31', short: 'BTC < $55k', category: 'Crypto', subcategory: 'Price touch', underlying: ['Bitcoin'], geography: { scope: 'global' }, contract: 'Binary' },
  { id: 'eth4k', name: 'ETH above $4,000, Dec 31', short: 'ETH > $4k', category: 'Crypto', subcategory: 'Price level', underlying: ['Ether'], geography: { scope: 'global' }, contract: 'Binary' },
  { id: 'hype', name: 'HYPE above $50, Dec 31', short: 'HYPE > $50', category: 'Crypto', subcategory: 'Price level', underlying: ['HYPE'], geography: { scope: 'global' }, contract: 'Binary' },
]

/* ── Closed trades (resolved or sold early), generated deterministically ── */

const TEMPLATES: Record<Category, string[]> = {
  Economics: ['Fed holds at {m} FOMC', '{m} CPI YoY above 3%', '{m} jobs report above 150k', 'Unemployment above 4.3% in {m}', 'GDP growth above 2% (Q ending {m})'],
  Climate: ['{m} hottest on record (global)', 'Atlantic hurricane makes landfall in {m}', 'Arctic sea ice record low in {m}'],
  Crypto: ['BTC above $120k on last day of {m}', 'ETH above $5k at end of {m}', 'SOL ETF approved by {m}'],
  Politics: ['Stopgap funding passes by end of {m}', 'Senate confirms nominee in {m}', 'Approval rating above 45% in {m}'],
  Sports: ['Lakers win season opener ({m})', 'Underdog wins {m} title fight', 'Chiefs win {m} division game', 'Dodgers sweep series in {m}'],
}
const EDGE: Record<Category, number> = { Economics: 0.07, Climate: 0.04, Politics: 0.01, Crypto: -0.03, Sports: -0.06 }
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const addDays = (iso: string, d: number) => { const t = new Date(`${iso}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10) }

function generateClosedTrades(): ClosedTrade[] {
  const r = rng(20260), out: ClosedTrade[] = []
  const weights: [Category, number][] = [['Economics', 0.32], ['Sports', 0.22], ['Crypto', 0.18], ['Politics', 0.15], ['Climate', 0.13]]
  const pickCat = () => { let x = r(); for (const [c, w] of weights) { if ((x -= w) <= 0) return c } return 'Economics' as Category }
  let opened = '2025-01-13', n = 0
  while (true) {
    opened = addDays(opened, 4 + Math.floor(r() * 6))
    const hold = 5 + Math.floor(r() * 40)
    const closed = addDays(opened, hold)
    if (closed > '2026-11-20') break
    const category = pickCat()
    const platform: Platform = r() < 0.6 ? 'pm' : 'ks'
    const side: Side = r() < 0.75 ? 'YES' : 'NO'
    const bucket = r()
    const entry = +(bucket < 0.33 ? 0.08 + r() * 0.16 : bucket < 0.5 ? 0.25 + r() * 0.15 : bucket < 0.66 ? 0.42 + r() * 0.17 : bucket < 0.88 ? 0.6 + r() * 0.19 : 0.8 + r() * 0.16).toFixed(2)
    const shares = (5 + Math.floor(r() * 20)) * 100
    const tpl = TEMPLATES[category][Math.floor(r() * TEMPLATES[category].length)]
    const month = MONTHS[Number(closed.slice(5, 7)) - 1] + ` ’${closed.slice(2, 4)}`
    const winP = Math.min(0.97, Math.max(0.02, entry + EDGE[category] - (entry < 0.25 ? 0.04 : 0)))
    const early = r() < 0.18
    const wouldWin = r() < winP
    let exit: number, outcome: ClosedOutcome
    if (early) { exit = +Math.min(0.97, Math.max(0.03, entry + (r() - 0.42) * 0.28)).toFixed(2); outcome = 'Closed early' }
    else { exit = wouldWin ? 1 : 0; outcome = wouldWin ? 'Won' : 'Lost' }
    const fees = fee(platform, shares * entry) + (early ? fee(platform, shares * exit) : 0)
    n += 1
    out.push({ id: `t${n}`, market: tpl.replace('{m}', month), category, platform, side, opened, closed, shares, entry, exit, fees, feeKnown: true, outcome, heldWouldWin: early ? wouldWin : undefined, ...SAMPLE_ACCOUNT[platform] })
  }
  // Two recent Kalshi settlements arrive without fee detail (shows the "estimated" state).
  out.filter((t) => t.platform === 'ks' && t.closed >= '2026-08-01' && t.outcome !== 'Closed early').slice(0, 2).forEach((t) => { t.feeKnown = false })
  // Liquidity role of the opening fill, deterministic per trade id; about one in eight isn't reported by the venue.
  out.forEach((t) => { const h = [...t.id].reduce((a, c) => (a * 33 + c.charCodeAt(0)) >>> 0, 5381) % 8; if (h !== 0) t.liquidity = h <= 3 ? 'maker' : 'taker' })
  return out
}
/** Closed trades on Jupiter and Hyperliquid (a separate deterministic stream, so the original history is unchanged). */
function generateNewVenueTrades(start: number): ClosedTrade[] {
  const r = rng(20261), out: ClosedTrade[] = []
  const TPL: Record<string, [Category, string][]> = {
    jupiter: [['Sports', '{m} title fight goes the distance'], ['Politics', 'Stopgap funding passes by end of {m}'], ['Crypto', 'SOL above $250 at end of {m}'], ['Technology', 'New frontier model released in {m}']],
    hyperliquid: [['Crypto', 'BTC mark above $110k at end of {m}'], ['Crypto', 'ETH mark touches $5k in {m}'], ['Crypto', 'HYPE mark above $40 at end of {m}'], ['Crypto', 'SOL mark below $150 at end of {m}']],
  }
  let opened = '2025-05-12', n = start
  while (true) {
    opened = addDays(opened, 6 + Math.floor(r() * 9))
    const closed = addDays(opened, 3 + Math.floor(r() * 30))
    if (closed > '2026-11-20') break
    const platform: Platform = r() < 0.45 ? 'jupiter' : 'hyperliquid'
    const [category, tpl] = TPL[platform][Math.floor(r() * TPL[platform].length)]
    const side: Side = r() < 0.6 ? 'YES' : 'NO'
    const entry = +(0.1 + r() * 0.8).toFixed(2)
    const shares = (4 + Math.floor(r() * 16)) * 100
    const month = MONTHS[Number(closed.slice(5, 7)) - 1] + ` ’${closed.slice(2, 4)}`
    const early = r() < 0.35, wouldWin = r() < Math.min(0.95, Math.max(0.05, entry + (platform === 'hyperliquid' ? -0.02 : 0.03)))
    let exit: number, outcome: ClosedOutcome
    if (early) { exit = +Math.min(0.97, Math.max(0.03, entry + (r() - 0.45) * 0.3)).toFixed(2); outcome = 'Closed early' }
    else { exit = wouldWin ? 1 : 0; outcome = wouldWin ? 'Won' : 'Lost' }
    n += 1
    out.push({ id: `t${n}`, market: tpl.replace('{m}', month), category, platform, side, opened, closed, shares, entry, exit,
      fees: fee(platform, shares * entry) + (early ? fee(platform, shares * exit) : 0), feeKnown: true, outcome, heldWouldWin: early ? wouldWin : undefined, ...SAMPLE_ACCOUNT[platform] })
  }
  // Neither venue reports a fill's liquidity role in the fixture, so these trades carry none.
  return out
}
const BASE_TRADES = generateClosedTrades()
const CLOSED_TRADES: ClosedTrade[] = [...BASE_TRADES, ...generateNewVenueTrades(BASE_TRADES.length)]

/** The bundled sample portfolio: a deterministic fixture for tests and for exploring Scevia without an account. */
export const SAMPLE_PORTFOLIO: PortfolioData = {
  asOf: TODAY, historyStart: HISTORY_START, lastVisit: LAST_VISIT, isSample: true,
  accounts: [
    { id: 'pm-main', venue: 'pm', label: 'Wallet 0x7a…c2', kind: 'connected', sources: ['api'], denomination: 'USDC' },
    { id: 'ks-main', venue: 'ks', label: 'Main account', kind: 'connected', sources: ['api'], denomination: 'USD' },
    { id: 'jupiter-main', venue: 'jupiter', label: 'Manual account', kind: 'manual', sources: ['manual'], denomination: 'JUPUSD' },
    { id: 'hyperliquid-main', venue: 'hyperliquid', label: 'Manual account', kind: 'manual', sources: ['manual'], denomination: 'USDC' },
  ],
  cashFlows: CASH_FLOWS, openPositions: OPEN_POSITIONS, closedTrades: CLOSED_TRADES, events: EVENTS,
  relations: [
    { a: 'fed', b: 'cpi', cls: 'related', provenance: 'annotation', note: 'US macro outlook (sample annotation)' },
    { a: 'fed', b: 'rec', cls: 'related', provenance: 'annotation', note: 'US macro outlook (sample annotation)' },
    { a: 'cpi', b: 'rec', cls: 'related', provenance: 'annotation', note: 'US macro outlook (sample annotation)' },
  ],
  sources: {
    pm: { label: 'Polymarket', asOf: TODAY, stale: false },
    ks: { label: 'Kalshi', asOf: '2026-11-22', stale: true },
    jupiter: { label: 'Jupiter', asOf: TODAY, stale: false },
    hyperliquid: { label: 'Hyperliquid', asOf: TODAY, stale: false },
  },
}
