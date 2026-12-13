/* Risk for a backend portfolio, reproducing the Fixture's Risk page: the exposure summary sentence and tiles, event
   concentration with its profile, overlap and relationships, settlement outcomes, the downside ladder, outcome
   payoffs and the resolution calendar. Committed capital and market value in the whole portfolio are the backend's
   allocation in the reporting currency (fee-inclusive basis and marked value per instrument, event, category, platform
   or account, with its concentration statistics). Settlement outcomes are the backend's verified settlement result for
   one settlement asset at a time (payouts in different assets are never added); positions without a verified
   settlement rule are counted, never given a payout. Only verified relationships remove outcomes. */
import { LiveDetail, LivePositionDetail, type LiveOpen } from './PositionDetail'
import { readEventNames } from '../../data/live/marketDetail'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useWidth } from '../../components/charts'
import { InfoTip, Modal, useToast } from '../../components/overlays'
import { SectionRail, useHashScroll, type RailSection } from '../../components/shell'
import { Button, Callout, Card, CardHeader, Chip, Legend, PageHead, Pills, PlatformBadge, Seg, Tabs, Tile, cx } from '../../components/ui'
import { ConcentrationCurve, ScheduledCurve, SettlementRange } from '../risk/visuals'
import { HELP } from '../../lib/help'
import { useSettings } from '../../lib/settings'
import { count, sentences } from '../../lib/text'
import { useReporting } from '../../lib/reporting'
import type { Exposure, InstrumentRow } from '../../data/live/contracts'
import { allocationPositionKey, readAllocation } from '../../data/live/allocationHistory'
import { LiveOverlap, type ClosedRef, type ComparablePortfolio } from './Overlap'
import { readJointSettlement } from '../../data/live/settlement'
import { marketsFromScopes } from '../../data/live/instruments'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { LiveNotices, Unavailable, contract, day, heldTitle, instant, marketTitle, native, num, pricePlaces, reporting, useBareEventNames, useLive, useRead, useReportingValuation, useScope, venueName } from './common'

const RAIL: RailSection[] = [
  { id: 'summary', label: 'Exposure summary', icon: 'home' },
  { id: 'exposure', label: 'Concentration', icon: 'bars', children: [{ id: 'conc', label: 'Breakdown' }, { id: 'curve', label: 'Concentration profile' }] },
  { id: 'overlap', label: 'Overlap and relationships', icon: 'compare', children: [{ id: 'rel', label: 'Relationships' }] },
  { id: 'calendar', label: 'Resolution calendar', icon: 'cal' },
  { id: 'settlement-area', label: 'Settlement analysis', icon: 'table' },
]
/** Observed order books of held instruments (the backend's liquidity block). Shown only where books were observed:
 *  top-of-book coverage is indicative, never liquidation proceeds. */
function LiquidityCard({ exps }: { exps: Exposure[] }) {
  const rows = exps.flatMap((x) => (x.liquidity?.rows ?? []).map((b) => ({ b, x, i: x.instruments.find((i) => i.instrument === b.instrument) })))
  const timed = rows.every(({ b }) => b.observedAt) // the observation time is shown only where every book has one
  const measured = exps.reduce((a, x) => a + (x.liquidity?.measured ?? 0), 0), open = exps.reduce<number | null>((a, x) => (a == null || x.liquidity?.open == null ? null : a + x.liquidity.open), 0)
  return (
    <Card id="liquidity" flush>
      <CardHeader title="Liquidity" sub={`Observed order books for ${count(measured, 'held instrument')}${open != null ? ` of ${open} open` : ''}`} info="Best bid and ask from the venue's observed order book, and how much of each position the visible top bid would cover. Indicative only: it isn't a quote or liquidation proceeds." />
      <div className="dt-wrap"><table className="dt">
        <thead><tr><th scope="col">Position</th><th scope="col" className="r">Best bid</th><th scope="col" className="r">Best ask</th><th scope="col" className="r">Spread</th><th scope="col" className="r">Covered at top bid</th>{timed && <th scope="col" className="r">Observed</th>}</tr></thead>
        <tbody>{rows.map(({ b, x, i }) => { const places = pricePlaces(b.bestBid, b.bestAsk, b.absoluteSpread), rel = b.relativeSpread?.value ?? null
          return <tr key={`${x.asset}:${b.instrument}`}>
            <td className="mkt">{i && <PlatformBadge p={i.venue} size={16} />} {marketTitle(i?.title) ?? 'Unnamed market'}{i?.outcome ? ` ${i.outcome.toUpperCase()}` : ''}</td>
            <td className="r">{contract(b.bestBid, places, x.asset)}</td><td className="r">{b.bestAsk ? contract(b.bestAsk, places, x.asset) : <span className="t3">No ask</span>}</td>
            <td className="r">{rel == null ? <span className="t3" aria-label="No spread without both sides">—</span> : `${(rel * 100).toFixed(1)}%`}</td>
            <td className="r">{b.visibleBidQuantity} of {b.quantity}</td>{timed && <td className="r t3">{instant(b.observedAt!)}</td>}
          </tr> })}</tbody>
      </table></div>
    </Card>
  )
}
const DAY = 86_400_000
const GROUP_BY = ['By event', 'By category', 'By platform', 'By account'] as const
type GroupBy = (typeof GROUP_BY)[number]
const DIM = { 'By event': 'byEvent', 'By category': 'byCategory', 'By platform': 'byVenue', 'By account': 'byAccount' } as const
const CAT = ['var(--color-data-1)', 'var(--color-data-2)', 'var(--color-data-3)', 'var(--color-data-4)', 'var(--color-data-5)', 'var(--color-data-6)']
/** One open holding, in its own settlement asset, with its committed capital in the page's unit. */
interface Held { i: InstrumentRow; asset: string; exp: Exposure; cost: number | null }
/** Held positions of one event (a settlement market), in one settlement asset. */
/** One canonical catalog event (every market and outcome of it, across accounts and settlement assets), or one
 *  market whose instrument has no verified event identity (`mapped: false`, never counted as an event). */
interface Ev { id: string; mapped: boolean; name: string; assets: string[]; hs: Held[]; markets: number; cost: number | null; resolves: string | null; days: number | null; venues: string[]; side: string }

export default function LiveRisk() {
  useHashScroll()
  const live = useLive()
  const { list } = useActiveWorkspace()
  const { currency } = useReporting()
  const { settings, update } = useSettings()
  const toast = useToast()
  const rep = useReportingValuation(live)
  const portfolios = useMemo((): ComparablePortfolio[] => list.flatMap((w) => {
    if (w.archivedAt || w.mode === 'fixture') return []
    const id = w.mode === 'demo' ? w.backendId : w.id
    return id ? [{ id, label: w.name, mode: w.mode }] : []
  }), [list])
  const { all, whole, venue, sel, scope, scopes, control } = useScope(live, false)
  const asset = whole ? null : scope!.asset
  const asOf = live.valuation.asOf
  const shown = all ? scopes : scope ? [scope] : []
  const money = (n: number | null | undefined) => (n == null ? 'Unavailable' : whole ? reporting(n, currency) : native(String(n), asset!))
  const smoney = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${money(Math.abs(n))}`
  const kmoney = (n: number) => { const a = Math.abs(n); return `${n < 0 ? '−' : ''}${whole ? '$' : ''}${a >= 1000 ? `${(a / 1000).toFixed(a >= 10000 ? 0 : 1)}k` : a.toFixed(a < 10 ? 2 : 0)}` }

  // Allocation at the cutoff: fee-inclusive basis and marked value,
  // and per group on the chosen basis with the backend's concentration statistics.
  const scopeQ = whole ? { asset: '', currency, ...sel } : { asset: asset!, ...sel }
  const recent = new Date(Date.parse(asOf) - 6 * DAY).toISOString()
  const q = (dimension: 'byInstrument' | (typeof DIM)[GroupBy], basis: 'fee_inclusive_basis' | 'marked_value') => ({ ...scopeQ, asOf, from: recent, dimension, basis, sampling: 'daily' as const, limit: 31 })
  const basisQ = q('byInstrument', 'fee_inclusive_basis'), markedQ = q('byInstrument', 'marked_value')
  const basisR = useRead(JSON.stringify(['alloc', live.portfolioId, basisQ]), () => readAllocation(live.portfolioId, basisQ))
  const markedR = useRead(JSON.stringify(['alloc', live.portfolioId, markedQ]), () => readAllocation(live.portfolioId, markedQ))
  const [groupBy, setGroupBy] = useState<GroupBy>('By event')
  const [basis, setBasis] = useState<'Cost basis' | 'Market value'>('Cost basis')
  const groupQ = q(DIM[groupBy], basis === 'Cost basis' ? 'fee_inclusive_basis' : 'marked_value')
  const groupR = useRead(JSON.stringify(['alloc', live.portfolioId, groupQ]), () => readAllocation(live.portfolioId, groupQ))
  // The summary and tiles always use the backend's event concentration on committed capital.
  const eventQ = q('byEvent', 'fee_inclusive_basis')
  const eventR = useRead(JSON.stringify(['alloc', live.portfolioId, eventQ]), () => readAllocation(live.portfolioId, eventQ))
  const basisAt = basisR.value?.items.at(-1) ?? null, markedAt = markedR.value?.items.at(-1) ?? null, groupAt = groupR.value?.items.at(-1) ?? null
  const basisGaps = (basisAt?.unavailablePositions ?? 0) + (basisAt?.missingConversions ?? 0)
  const committed = num(basisAt?.denominator), marketValue = num(markedAt?.denominator)
  const posBasisQ = { asset: '', currency, asOf, from: asOf, dimension: 'byPosition' as const, basis: 'fee_inclusive_basis' as const, sampling: 'daily' as const, limit: 1, ...sel }
  const posBasis = useRead(JSON.stringify(['alloc', live.portfolioId, posBasisQ]), () => readAllocation(live.portfolioId, posBasisQ))
  const positionCosts = new Map(posBasis.value?.items.at(-1)?.rows.map((row) => [row.id, row.knownValue]))
  const basisOfPos = (row: { venue: string; account: string; instrument: string }, asset: string) =>
    num(positionCosts.get(allocationPositionKey(row, asset)))

  // Holdings and events.
  const held: Held[] = useMemo(() => shown.flatMap((sc) => (sc.exposure.ok ? sc.exposure.value.instruments.map((i) => ({ i, asset: sc.asset, exp: (sc.exposure as { value: Exposure }).value, cost: null })) : [])), [shown])
  const names = useBareEventNames(held.map((h) => ({ title: h.i.title, event: h.i.event, venue: h.i.venue })))
  const title = (i: InstrumentRow) => heldTitle(i.title, i.event ? names.get(i.event) : null) ?? 'Unnamed market'
  const withCost = held.map((h) => ({ ...h, cost: whole ? basisOfPos(h.i, h.asset) : h.i.quantityStatus === 'partial' ? null : num(h.i.tracked ? h.i.tracked.feeInclusiveBasis : h.i.basis) }))
  const daysTo = (t: string | null) => (t ? Math.max(0, Math.ceil((Date.parse(t) - Date.parse(asOf)) / DAY)) : null)
  // Canonical event names for every held event (the catalog's event, not one of its markets).
  const eventIds = [...new Set(held.flatMap((h) => (h.i.event ? [h.i.event] : [])))].sort()
  const eventNames = useRead(eventIds.length ? JSON.stringify(['event-names', eventIds]) : null, () => readEventNames(eventIds))
  const events: Ev[] = useMemo(() => [...withCost.reduce((m, h) => {
    // Grouping is by canonical event identity only; an instrument without one stays its own market-level row.
    const k = h.i.event ? h.i.event : `market:${h.i.venue}|${h.i.market ?? h.i.instrument}`
    return m.set(k, [...(m.get(k) ?? []), h])
  }, new Map<string, Held[]>()).entries()].map(([id, hs]) => {
    const mapped = !id.startsWith('market:')
    const sides = [...new Set(hs.map((h) => h.i.outcome ?? '—'))]
    const resolves = hs.map((h) => h.i.resolvesAt).filter(Boolean).sort()[0] ?? null
    const markets = new Set(hs.map((h) => h.i.market ?? h.i.instrument)).size
    const assets = [...new Set(hs.map((h) => h.asset))].sort()
    // A venue ticker (e.g. `KXGTEMP-26`) is not a readable event name; the market title is used instead.
    const rawName = mapped ? eventNames.value?.get(id)?.name ?? null : null
    const eventName = rawName && !/^[A-Z0-9_.:-]+$/.test(rawName) ? rawName : null
    const name = eventName ? marketTitle(eventName) ?? eventName : markets === 1 ? title(hs[0].i) : `${title(hs[0].i)} and ${count(markets - 1, 'other market')}`
    // Amounts in different settlement assets are combined only in the reporting currency (whole portfolio).
    const combinable = whole || assets.length === 1
    return { id, mapped, name, assets, hs, markets, cost: !combinable || hs.some((h) => h.cost == null) ? null : hs.reduce((a, h) => a + h.cost!, 0), resolves, days: daysTo(resolves),
      venues: [...new Set(hs.map((h) => h.i.venue))], side: sides.length > 1 ? 'Mixed' : sides[0] }
  }).sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1)), [withCost.map((h) => h.cost).join(), held, names, eventNames.value]) // eslint-disable-line react-hooks/exhaustive-deps
  const limit = settings.guardrail
  const [editLimit, setEditLimit] = useState<number | null>(null)
  const shareOf = (c: number | null) => (c != null && committed && !basisGaps ? (c / committed) * 100 : null)
  const totalValue = whole ? num(rep.valuation?.reporting.completeValue) : num(live.denominations.ok ? live.denominations.value.groups.find((g) => g.asset === asset)?.value : null)
  // Header and summary count verified events only; markets without a catalog event are named separately.
  const mappedEvents = events.filter((e) => e.mapped).length, standalone = events.length - mappedEvents
  const across = (n: number) => `${count(n, 'event')}${standalone ? ` and ${count(standalone, 'standalone market')}` : ''}`
  const soon = events.filter((e) => e.days != null && e.days <= 30).sort((a, b) => a.days! - b.days!)
  const soonCost = soon.reduce<number | null>((a, e) => (a == null || e.cost == null ? null : a + e.cost), 0)
  const [deep, setDeep] = useState<{ key: string; asset: string } | null>(null)
  const [group, setGroup] = useState<LiveOpen | null>(null)
  const openHeld = (h: Held) => setDeep({ key: `${h.i.venue}|${h.i.account}|${h.i.instrument}`, asset: h.asset })
  // An event with several holdings opens as a group of its positions (every market, outcome and account).
  const openEvent = (e: Ev) => (e.hs.length === 1 ? openHeld(e.hs[0])
    : setGroup({ kind: 'group', title: e.name, sub: `${count(e.markets, 'market')}, ${count(e.hs.length, 'position')}${e.assets.length > 1 ? `, in ${e.assets.join(', ')}` : ''}`, ids: e.hs.map((h) => allocationPositionKey(h.i, h.asset)) }))
  const deepExp = deep ? shown.find((s) => s.asset === deep.asset)?.exposure : undefined
  const groupScopes = shown.flatMap((s) => (s.exposure.ok ? [{ asset: s.asset, exp: s.exposure.value }] : []))

  // Concentration groups (the backend's allocation rows on the chosen basis).
  const [concSort, setConcSort] = useState<'Largest first' | 'A to Z'>('Largest first')
  const accounts = new Map(live.valuation.cash.map((c, _, l) => [c.account, `${venueName(c.venue)}${l.filter((x) => x.venue === c.venue).length > 1 ? ` ${l.filter((x) => x.venue === c.venue).indexOf(c) + 1}` : ''}`]))
  const evName = (id: string) => events.find((e) => e.id === id)?.name ?? eventNames.value?.get(id)?.name ?? 'Unnamed event'
  const groupName = (id: string) => (groupBy === 'By event' ? evName(id) : groupBy === 'By platform' ? venueName(id) : groupBy === 'By account' ? accounts.get(id) ?? 'Account' : id)
  const groups = (groupAt?.rows ?? []).filter((r) => r.id !== 'unmapped').map((r) => {
    const hs = withCost.filter((h) => (groupBy === 'By event' ? h.i.event === r.id : groupBy === 'By platform' ? h.i.venue === r.id : groupBy === 'By account' ? JSON.stringify([h.i.venue, h.i.account]) === r.id : (h.i.category ?? '') === r.id))
    return { key: r.id, name: groupName(r.id), amt: num(r.knownValue), share: r.weight == null ? null : r.weight * 100, ids: hs.map((h) => h.i.instrument), hs, venues: [...new Set(hs.map((h) => h.i.venue))] }
  }).sort((a, b) => (concSort === 'A to Z' ? a.name.localeCompare(b.name) : (b.amt ?? -1) - (a.amt ?? -1)))
  const concentrationCovered = !!groupAt && groupAt.unavailablePositions === 0 && groupAt.missingConversions === 0
  const conc = concentrationCovered ? groupAt.concentration : null
  const eventAt = eventR.value?.items.at(-1) ?? null
  const evShare = (n: number) => { const w = eventAt?.concentration?.topShares.find((t) => t.count === n)?.weight; return w == null || basisGaps ? null : w.value * 100 }
  const evRows = (eventAt?.rows ?? []).filter((r) => r.id !== 'unmapped').map((r) => ({ id: r.id, name: evName(r.id), amt: num(r.knownValue), share: r.weight == null ? null : r.weight * 100 })).sort((a, b) => (b.amt ?? -1) - (a.amt ?? -1))
  const above = (basisGaps ? [] : evRows).filter((e) => (e.share ?? 0) > limit)
  const top3 = evRows.length < 3 ? null : evRows.slice(0, 3).reduce<number | null>((a, e) => (a == null || e.amt == null ? null : a + e.amt), 0)
  const topShare = (n: number) => conc?.topShares.find((t) => t.count === n)?.weight ?? null
  const groupLimit = basis === 'Market value' ? 101 : groupBy === 'By event' ? limit : groupBy === 'By category' ? 40 : 100
  const scale = Math.max(32, Math.ceil(Math.max(0, ...groups.map((g) => g.share ?? 0)) / 10) * 10 + 4)
  const unitNoun = groupBy === 'By event' ? 'event' : groupBy === 'By category' ? 'category' : groupBy === 'By platform' ? 'platform' : 'account'
  const pctx = (v: number | null, d = 1) => (v == null ? '—' : `${v.toFixed(d)}%`)
  const openGroup = (g: (typeof groups)[number]) => (g.hs.length === 1 ? openHeld(g.hs[0]) : g.hs.length > 1 && setGroup({ kind: 'group', title: g.name, sub: count(g.hs.length, 'position'), ids: g.hs.map((h) => allocationPositionKey(h.i, h.asset)) }))

  // Settlement outcomes: the backend's joint settlement of every settlement asset together, in the reporting currency
  // (reviewed constraints across venues and assets included). Basis per position is the backend's, converted at the cutoff.
  const jointKey = JSON.stringify(['joint', live.portfolioId, currency, asOf, venue])
  const joint = useRead(jointKey, () => readJointSettlement(live.portfolioId, { currency, asOf, venue }))
  const jx = joint.value
  const [pathView, setPathView] = useState<'Worst case' | 'Best case'>('Worst case')
  const nfmt = (v: number) => reporting(v, currency)
  const rateTo = (asset: string) => num(jx?.fx.find((f) => f.asset === asset)?.rate ?? null)
  const cashOf = num(jx?.cash ?? null)
  const jointCovered = whole && jx?.status === 'exact' && jx.positions.length > 0 && jx.positions.every((p) => p.supported)
  const path = jointCovered ? (pathView === 'Worst case' ? jx.worst : jx.best) : null
  const heldOf = (c: { venue: string; account: string; asset: string; instrument: string }) => held.find((h) => allocationPositionKey(h.i, h.asset) === allocationPositionKey(c, c.asset)) ?? null
  const payoutOf = (p: typeof path) => (p ? p.reduce((a, c) => a + num(c.payout)!, 0) : null)
  const sumOrNull = (xs: (number | null)[]) => (xs.some((x) => x == null) ? null : xs.reduce<number>((a, x) => a + x!, 0))
  const supportedBasis = path ? sumOrNull(path.map((c) => basisOfPos(c, c.asset))) : null
  const supportedValue = path ? sumOrNull(path.map((c) => (c.change == null ? null : num(c.payout)! - num(c.change)!))) : null
  const pathParts = (path ?? []).flatMap((c) => { const h = heldOf(c); if (!h) return []; const b = basisOfPos(c, c.asset); const pay = num(c.payout)!
    return [{ c, i: h.i, asset: h.asset, pnl: b == null ? null : pay - b, outcome: pay > 0 ? h.i.outcome ?? 'Held outcome' : h.i.outcome === 'YES' ? 'NO' : h.i.outcome === 'NO' ? 'YES' : 'Other outcome' }] }).sort((a, b) => (a.pnl ?? 0) - (b.pnl ?? 0))
  const pMax = Math.max(1e-9, ...pathParts.map((x) => Math.abs(x.pnl ?? 0)))
  const wholePnl = (p: typeof path) => { const pay = payoutOf(p), b = p ? sumOrNull(p.map((c) => basisOfPos(c, c.asset))) : null; return pay == null || b == null ? null : pay - b }

  // Downside ladder: capital at risk per event (what's lost if it resolves against the portfolio), largest first.
  const byLoss = events.filter((e) => e.cost != null && e.cost > 0)
  const ladder = byLoss.reduce<number[]>((acc, e) => [...acc, (acc.at(-1) ?? 0) + e.cost!], [])
  const [hotStep, setHotStep] = useState<number | null>(null)
  const [ladderRef, LW] = useWidth<HTMLDivElement>(560)
  const ladderMax = Math.max(1e-9, ladder.at(-1) ?? 0)
  const ladderTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * ladderMax)

  // Outcome payoffs per event, in the reporting currency at the backend's reference rate for the cutoff (the native
  // asset is shown only when no rate is available).
  const [filter, setFilter] = useState<'All events' | 'Next 30 days' | 'Above limit'>('All events')
  const rows = events.filter((e) => (filter === 'All events' ? true : filter === 'Next 30 days' ? e.days != null && e.days <= 30 : (shareOf(e.cost) ?? 0) > limit))
  const payoffOf = (e: Ev) => {
    const markets = new Map<string, { asset: string; bounds: Exposure['marketPayouts'][string] }>()
    for (const h of e.hs) {
      const market = h.i.market
      const bounds = market ? h.exp.marketPayouts[market] : null
      if (!market || !bounds || h.cost == null || !bounds.positions.some((row) =>
        allocationPositionKey(row, h.asset) === allocationPositionKey(h.i, h.asset))) return null
      markets.set(JSON.stringify([h.i.venue, h.asset, market]), { asset: h.asset, bounds })
    }
    const amounts = [...markets.values()]
    const reportingRates = amounts.map((row) => whole ? rateTo(row.asset) : 1)
    if (e.cost == null || reportingRates.some((rate) => rate == null)) return null
    return {
      best: amounts.reduce((sum, row, idx) => sum + num(row.bounds.best)! * reportingRates[idx]!, 0) - e.cost,
      worst: amounts.reduce((sum, row, idx) => sum + num(row.bounds.worst)! * reportingRates[idx]!, 0) - e.cost,
      converted: whole,
    }
  }
  const poScale = Math.max(1e-9, ...rows.flatMap((e) => { const p = payoffOf(e); return p ? [Math.abs(p.best), Math.abs(p.worst)] : [] }))

  // Resolution calendar (scheduled dates are catalog hints, not verified resolution times).
  const [range, setRange] = useState<'90 days' | '12 months'>('90 days')
  const [hotCal, setHotCal] = useState<string | null>(null)
  const today = asOf.slice(0, 10)
  const BUCKETS: [string, (d: number | null) => boolean][] = [['Within 30 days', (d) => d != null && d <= 30], ['31 to 90 days', (d) => d != null && d > 30 && d <= 90], ['91 to 365 days', (d) => d != null && d > 90 && d <= 365], ['Later', (d) => d != null && d > 365], ['No date', (d) => d == null]]
  const buckets = BUCKETS.map(([label, f]) => { const es = events.filter((e) => f(e.days)); return { label, es, cost: es.reduce((a, e) => a + (e.cost ?? 0), 0), incomplete: es.some((e) => e.cost === null), n: es.length } })
  const bTotal = buckets.reduce((a, b) => a + b.cost, 0)
  const closed = useMemo((): ClosedRef[] => { const m = marketsFromScopes(live.scopes)
    return live.valuation.holdings.flatMap((h) => ((!venue || h.venue === venue) && num(h.quantity) === 0 && m.get(h.instrument) ? [{ instrument: h.instrument, market: m.get(h.instrument)!, venue: h.venue }] : [])) }, [live, venue])
  // Overlap spans every settlement asset of the selection, in the reporting currency.
  const overlapScopes = useMemo(() => live.scopes.flatMap((s) => (s.exposure.ok ? [{ asset: s.asset, exp: s.exposure.value }] : [])), [live])
  const failed = shown.filter((s) => !s.exposure.ok)
  const liquid = shown.flatMap((s) => (s.exposure.ok && s.exposure.value.liquidity?.rows.length ? [s.exposure.value] : []))
  const payoffRows = rows.flatMap((event) => {
    const payoff = payoffOf(event)
    return payoff ? [{ event, payoff }] : []
  })
  const rail = RAIL.map((section) => section.id === 'settlement-area' ? { ...section, children: [
    ...(path ? [{ id: 'settlement', label: 'Settlement outcomes' }] : []),
    ...(byLoss.length ? [{ id: 'ladder', label: 'Downside ladder' }] : []),
    ...(payoffRows.length || filter !== 'All events' ? [{ id: 'payoffs', label: 'Outcome payoffs' }] : []),
  ] } : section)
  if (liquid.length) rail.push({ id: 'liquidity', label: 'Liquidity', icon: 'table' })

  return (
    <div className="shell">
      <SectionRail title="Risk" sections={rail} />
      <main>
        <PageHead anchor={false} caption={`${count(held.length, 'position')} across ${across(mappedEvents)}${venue ? `, ${venueName(venue)}` : ''}`} title="Portfolio risk"
          actions={<Link className="btn btn-primary" to="/scenario-lab">Stress-test in Lab</Link>} />
        <div className="row exp-tools">{control}<Pills label="Group exposure" options={GROUP_BY} value={groupBy} onChange={setGroupBy} /></div>
        <LiveNotices live={live} scope={whole ? undefined : scope} />
        {failed.map((s) => <Unavailable key={s.asset} r={s.exposure} what={`Exposure in ${s.asset}`} />)}
        {whole && posBasis.error && <p className="t3" role="status">Couldn’t load cost by position. <button type="button" className="link" onClick={posBasis.retry}>Try again</button></p>}
        <p className="summary anchor" id="summary">
          {committed !== null ? <>You have <b>{money(committed)}</b>{basisGaps > 0 ? ' in recorded costs' : ' committed'} across {across(evRows.length || mappedEvents)}.{above.length > 0 && <> <b>{count(above.length, 'event')}</b> ({above.slice(0, 2).map((e) => e.name).join(', ')}{above.length > 2 ? ', …' : ''}) {above.length > 1 ? 'are' : 'is'} above your {limit}% limit.</>}
          {top3 != null && !basisGaps && <> Your three largest cost allocations total <b>{money(top3)}</b>{totalValue ? ` (${((top3 / totalValue) * 100).toFixed(top3 / totalValue < 0.01 ? 1 : 0)}% of portfolio value)` : ''}.</>}
          </> : basisR.loading ? 'Loading position costs…' : held.length ? 'Review position costs or choose a platform to see committed capital.' : 'No open positions in this scope.'}
        </p>

        <div className="tiles">
          {committed != null && <Tile label={basisGaps ? 'Recorded position costs' : 'Capital committed'} info="Cost basis of open positions, including purchase fees." value={basisR.loading ? '…' : money(committed)} foot={basisGaps ? count(basisGaps, 'position') + ' without cost or currency coverage' : marketValue != null ? `Worth ${money(marketValue)} at current prices` : undefined} />}
          {committed != null && !basisGaps && <Tile label="Loss at zero payout" info="Committed cost in the displayed scope if every payout were zero. Feasible outcomes are shown in Settlement outcomes." value={committed == null ? '—' : smoney(-committed)} tone="loss"
            foot={committed != null && marketValue != null ? `${smoney(-marketValue)} from today’s value` : undefined} />}
          {evShare(1) != null && <Tile label="Largest single event" info="Share of committed capital in the largest event." value={eventR.loading ? '…' : pctx(evShare(1))} tone={(evShare(1) ?? 0) > limit ? 'warn' : undefined} foot={evRows[0] ? `${evRows[0].name}${(evShare(1) ?? 0) > limit ? `, above your ${limit}% limit` : ''}` : 'No open positions'} />}
          {evShare(3) != null && <Tile label="Top-3 concentration" info="Share of committed capital in the three largest events." value={eventR.loading ? '…' : pctx(evShare(3))} foot={top3 != null ? `${money(top3)} of capital committed` : undefined} />}
          {soonCost != null && <Tile label="Resolving within 30 days" info="Committed capital in events scheduled to resolve within 30 days (catalog schedule, not verified resolution times)." value={soonCost == null ? 'Unavailable' : money(soonCost)} foot={soon.length ? `${count(soon.length, 'event')}, first on ${day(soon[0].resolves, { month: 'short', day: 'numeric' })}` : 'Nothing scheduled'} />}
        </div>

        <div className="anchor" id="exposure">
          <Card id="conc" flush>
            <CardHeader title={`${groupBy === 'By event' ? 'Event' : groupBy === 'By category' ? 'Category' : groupBy === 'By platform' ? 'Platform' : 'Account'} concentration`} info={HELP.concentrationCurve}
              right={<div className="row exp-tools"><Seg label="Sort" options={['Largest first', 'A to Z'] as const} value={concSort} onChange={setConcSort} /><Seg label="Basis" options={['Cost basis', 'Market value'] as const} value={basis} onChange={setBasis} /></div>} />
            <div className="card-b">
              {groupR.loading ? <div className="skeleton" style={{ height: 'var(--space-12)' }} aria-busy="true" aria-label="Loading concentration" />
                : groupR.error ? <p className="unavailable" role="status">Concentration unavailable. {groupR.error} <button type="button" className="link" onClick={groupR.retry}>Try again</button></p>
                : !concentrationCovered && held.length ? <p className="t3">Choose a platform with recorded costs and prices to see concentration for that scope.</p>
                : !groups.length ? <div className="empty"><p>No open positions.</p></div> : <>
                <dl className="conc-stats">
                  <div><dt>Largest {unitNoun}</dt><dd>{pctx(topShare(1) == null ? null : topShare(1)!.value * 100)}</dd></div>
                  <div><dt>Top 3</dt><dd>{pctx(topShare(3) == null ? null : topShare(3)!.value * 100)}</dd></div>
                  <div><dt>Top 5</dt><dd>{pctx(topShare(5) == null ? null : topShare(5)!.value * 100)}</dd></div>
                  <div><dt>HHI</dt><dd>{conc ? conc.hhi.value.toFixed(3) : '—'}</dd></div>
                  <div><dt>Effective {unitNoun === 'category' ? 'categories' : `${unitNoun}s`}</dt><dd>{conc ? num(conc.effectiveExposures)!.toFixed(1) : '—'}</dd></div>
                </dl>
                <div className="exp-body">
                  <div className="exp-list">
                    {basis === 'Cost basis' && <div className="conc-legend"><Legend items={[{ label: 'Within limit', color: 'var(--color-data-1)' }, { label: `Over ${groupLimit}%`, color: 'var(--color-warn-fg)' }]} /></div>}
                    {groups.map((g) => (
                      <button type="button" key={g.key} className="conc conc-btn hoverable" aria-label={`${g.name}: ${pctx(g.share)} of ${basis === 'Cost basis' ? 'committed capital' : 'market value'}, view details`} onClick={() => openGroup(g)}>
                        <span className="nm">{g.venues.map((v) => <PlatformBadge key={v} p={v} />)}<span>{g.name}</span></span>
                        <div className="cbar"><i className={cx((g.share ?? 0) > groupLimit && 'over')} style={{ width: `${((g.share ?? 0) / scale) * 100}%` }} />{groupLimit < scale && <span className="lim" style={{ left: `${(groupLimit / scale) * 100}%` }} />}</div>
                        <span className="r">{money(g.amt)}</span><span className="r t3">{pctx(g.share)}</span>
                      </button>
                    ))}
                    {(groupAt?.unmappedPositions ?? 0) > 0 && <p className="t3">{count(groupAt!.unmappedPositions!, 'position')} without a {unitNoun} not shown.</p>}
                    {groupBy === 'By event' && basis === 'Cost basis' && <div style={{ marginTop: 'var(--space-3)' }}><Button size="sm" variant="ghost" onClick={() => setEditLimit(limit)}>Edit {limit}% limit</Button></div>}
                  </div>
                  <div className="exp-profile anchor" id="curve" tabIndex={-1}>
                    <h4 className="perf-h">Concentration profile <InfoTip text={HELP.concentrationCurve} /></h4>
                    <p className="t3 exp-sub">Cumulative share of {basis === 'Cost basis' ? 'capital committed' : 'market value'}, largest first</p>
                    <ConcentrationCurve groups={groups} noun={unitNoun} fmt={(v) => money(v)} onPick={(g) => { const x = groups.find((y) => y.key === g.key); if (x) openGroup(x) }} />
                  </div>
                </div>
              </>}
            </div>
          </Card>
        </div>

        <div className="anchor">
          <LiveOverlap scopes={overlapScopes} portfolioId={live.portfolioId} asOf={asOf} currency={currency} venue={venue} portfolios={portfolios} closed={closed} />
        </div>

        <Card id="calendar">
          <CardHeader title="Resolution calendar" sub="Capital by scheduled resolution date" info={HELP.calendar} right={<Seg label="Range" options={['90 days', '12 months'] as const} value={range} onChange={setRange} />} />
          <div className="card-b">
            <ScheduledCurve exps={events.flatMap((e) => (e.resolves && e.cost != null ? [{ resolves: e.resolves.slice(0, 10), cost: e.cost }] : []))} today={today} fmt={(v) => money(v)} axis={kmoney} />
            {bTotal > 0 && <div className="timing-stack" aria-hidden="true">{buckets.filter((b) => b.cost > 0).map((b, i) => <i key={b.label} className={`ts-${i % 5}`} style={{ flexGrow: b.cost / bTotal }} title={`${b.label}: ${money(b.cost)}`} />)}</div>}
            <div className="timing" role="list" aria-label="Capital committed by resolution window">{buckets.filter((b) => b.n > 0 || b.label === 'Within 30 days').map((b) => (
              <button type="button" role="listitem" key={b.label} className={cx('timing-b', b.label === 'No date' && 'warn')} disabled={!b.n} onClick={() => b.es[0] && openEvent(b.es[0])}>
                <span className="t3 row">{b.cost > 0 && <i className={`ts-dot ts-${buckets.filter((x) => x.cost > 0).findIndex((x) => x.label === b.label) % 5}`} />}{b.label}</span><b>{b.incomplete ? (b.cost ? money(b.cost) + ' known' : 'See positions') : money(b.cost)}</b><small className="t3">{count(b.n, 'resolution group')}</small></button>))}</div>
            <Calendar evs={events} range={range} hot={hotCal} setHot={setHotCal} onPick={openEvent} today={today} kmoney={kmoney} />
            <div className="tl-list cal-list" role="list" aria-label="Next resolutions">
              {events.filter((e) => e.resolves).sort((a, b) => a.days! - b.days!).slice(0, 5).map((e) => (
                <button type="button" role="listitem" key={e.id} className="tl-li cal-li" onClick={() => openEvent(e)}>
                  <span className="t3 tnum">{day(e.resolves, { month: 'short', day: 'numeric' })}</span><span className="tl-t">{e.name}</span>
                  <span className="r tnum">{money(e.cost)}<small className="t3"> at stake</small></span><small className="t3 r">{e.days}d</small>
                </button>
              ))}
            </div>
            {buckets[4].n > 0 && <p className="t3">{count(buckets[4].n, 'event')} without a scheduled date {buckets[4].n === 1 ? 'isn’t' : 'aren’t'} placed on the calendar.</p>}
          </div>
        </Card>

        <section className="anchor section-stack" id="settlement-area" aria-label="Settlement analysis">
          {joint.error && <p className="t3" role="status">Couldn’t load settlement results. <button className="link" type="button" onClick={joint.retry}>Try again</button></p>}
          {jx && !jointCovered && whole && held.length > 0 && <p className="t3">Portfolio settlement needs outcome rules and currency coverage for every position. Inspect a position or event for its own settlement information.</p>}
          {path && jx && <Card id="settlement" flush>
            <CardHeader title="Settlement outcomes" info={HELP.settlementPaths} sub={cashOf == null ? `Position payouts in ${currency}` : `Portfolio value at settlement in ${currency}`}
              right={<div className="row exp-tools"><Tabs label="Settlement path" options={['Worst case', 'Best case'] as const} value={pathView} onChange={setPathView} /></div>} />
              <div className="card-b">
                <SettlementRange worst={(cashOf ?? 0) + payoutOf(jx.worst)!} best={(cashOf ?? 0) + payoutOf(jx.best)!} current={supportedValue == null || cashOf == null ? null : cashOf + supportedValue} path={pathView} partial={false} includesCash={cashOf != null} fmt={nfmt} axis={(v) => v.toLocaleString('en-US', { maximumFractionDigits: 0 })} />
                <dl className="conc-stats settle-stats" aria-label="Settlement values">
                  <div><dt>Gross payout</dt><dd>{nfmt(payoutOf(path)!)}</dd></div>
                  {supportedBasis != null && <div><dt>Settlement P&amp;L</dt><dd className={payoutOf(path)! - supportedBasis >= 0 ? 'gain' : 'loss'}>{`${payoutOf(path)! - supportedBasis >= 0 ? '+' : '−'}${nfmt(Math.abs(payoutOf(path)! - supportedBasis))}`}</dd></div>}
                  {supportedValue != null && <div><dt>Change from current value</dt><dd className={payoutOf(path)! - supportedValue >= 0 ? 'gain' : 'loss'}>{`${payoutOf(path)! - supportedValue >= 0 ? '+' : '−'}${nfmt(Math.abs(payoutOf(path)! - supportedValue))}`}</dd></div>}
                  {cashOf != null && <div><dt>With cash</dt><dd>{nfmt(cashOf + payoutOf(path)!)}</dd></div>}
                </dl>
              </div>
              <div className="dt-wrap"><table className="dt">
                <thead><tr><th scope="col">Event</th><th scope="col">Outcome</th>{supportedBasis != null && <><th scope="col" aria-label="Contribution" /><th scope="col" className="r">Settlement P&amp;L</th></>}</tr></thead>
                <tbody>{pathParts.map(({ c, i, asset: a, pnl, outcome }) => <tr key={allocationPositionKey(c, c.asset)} className="clickable" tabIndex={0} onClick={() => setDeep({ key: `${i.venue}|${i.account}|${i.instrument}`, asset: a })} onKeyDown={(ev) => { if (ev.key === 'Enter') { ev.preventDefault(); setDeep({ key: `${i.venue}|${i.account}|${i.instrument}`, asset: a }) } }}>
                  <td className="mkt"><PlatformBadge p={i.venue} size={16} /> {title(i)}</td><td className="t2">{outcome}</td>{supportedBasis != null && <><td className="contrib"><span className="pat-track signed"><i className={(pnl ?? 0) >= 0 ? 'pos' : 'neg'} style={{ width: `${(Math.abs(pnl ?? 0) / pMax) * 50}%`, ...((pnl ?? 0) >= 0 ? { left: '50%' } : { right: '50%' }) }} /></span></td>
                  <td className={cx('r', (pnl ?? 0) >= 0 ? 'gain' : 'loss')}>{pnl == null ? '—' : `${pnl >= 0 ? '+' : '−'}${nfmt(Math.abs(pnl))}`}</td></>}</tr>)}</tbody>
              </table></div>
              <div className="foot"><span>{jx.feasibleCount ? `One feasible joint outcome of ${count(Number(jx.feasibleCount), 'possible combination')}, across platforms and settlement assets` : 'Supported positions only'}</span><span /></div>
          </Card>}

          {byLoss.length > 0 && <div className="report">
            <section id="ladder" className="report-sec anchor" aria-labelledby="ladder-h">
              <div className="report-h"><h3 id="ladder-h">Downside ladder <InfoTip text={HELP.downsideLadder} /></h3></div>
              <div className="ladder-body">
                <div ref={ladderRef}>{byLoss.length === 0 ? <p className="t3">{held.length ? 'No event with a complete cost basis in this scope.' : 'No open positions.'}</p> : <svg viewBox={`0 0 ${LW} 220`} width="100%" style={{ overflow: 'visible' }} className="chart" role="group" aria-label={`Downside ladder: largest event ${smoney(-ladder[0])}, all events ${smoney(-(ladder.at(-1) ?? 0))}`} onPointerLeave={() => setHotStep(null)}>
                  <g className="axis">{ladderTicks.map((t) => <g key={t}><line className="grid-l" x1={48} x2={LW - 10} y1={10 + (t / ladderMax) * 182} y2={10 + (t / ladderMax) * 182} strokeDasharray="2 4" /><text x={40} y={14 + (t / ladderMax) * 182} textAnchor="end">{t ? kmoney(-t) : '0'}</text></g>)}
                    {byLoss.map((_, i) => <text key={i} x={48 + (i + 0.5) * ((LW - 58) / byLoss.length)} y={212} textAnchor="middle">{i + 1}</text>)}</g>
                  {byLoss.map((e, i) => {
                    const bw = (LW - 58) / byLoss.length, x0 = 48 + i * bw, y = (v: number) => 10 + (v / ladderMax) * 182, prev = i ? ladder[i - 1] : 0
                    const on = hotStep == null ? i < 3 : i <= hotStep
                    return (
                      <g key={e.id} onPointerEnter={() => setHotStep(i)} onFocus={() => setHotStep(i)} onBlur={() => setHotStep(null)} className="hoverable step" role="button" tabIndex={0}
                        aria-label={`Step ${i + 1}: adds ${e.name}, cumulative ${smoney(-ladder[i])}. View position`} onClick={() => openEvent(e)} onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && (ev.preventDefault(), openEvent(e))}>
                        <rect x={x0} y={10} width={bw} height={182} className="hit" />
                        <rect x={x0 + 3} y={y(0)} width={bw - 6} height={y(prev) - y(0)} rx={3} style={{ fill: 'var(--color-loss-fg)' }} opacity={0.14} />
                        <rect x={x0 + 3} y={y(prev)} width={bw - 6} height={Math.max(y(ladder[i]) - y(prev), 2)} rx={3} style={{ fill: 'var(--color-loss-fg)' }} opacity={on ? 0.9 : 0.4} />
                      </g>
                    )
                  })}
                </svg>}</div>
                {byLoss.length > 0 && <div className="ministat">
                  {hotStep == null ? <>
                    <div><div className="l">Largest event</div><div className="v loss">{smoney(-ladder[0])}</div></div>
                    <div><div className="l">Top 3 events</div><div className="v loss">{smoney(-ladder[Math.min(2, ladder.length - 1)])}</div></div>
                    <div><div className="l">{byLoss.length < events.filter((e) => e.cost !== 0).length ? 'Events with known cost' : 'All events'}</div><div className="v loss">{smoney(-(ladder.at(-1) ?? 0))}</div></div>
                  </> : <>
                    <div className="ms-wide"><div className="l">If your top {hotStep + 1} event{hotStep ? 's' : ''} go against you</div><div className="v loss">{smoney(-ladder[hotStep])}</div></div>
                    <div><div className="l">Adds</div><button type="button" className="link v t2" style={{ fontSize: 'var(--font-size-sm)', whiteSpace: 'normal', textAlign: 'left' }} onClick={() => openEvent(byLoss[hotStep])}>{byLoss[hotStep].name}</button></div>
                  </>}
                </div>}
              </div>
            </section>
          </div>}

          {(payoffRows.length > 0 || filter !== 'All events') && <Card id="payoffs" flush>
            <CardHeader title="Outcome payoffs" info="Cost-adjusted bounds over reviewed market outcomes. Bounds across several markets can combine outcomes that cannot occur together. Whole-portfolio paths apply reviewed constraints jointly." right={<Tabs label="Filter events" options={['All events', 'Next 30 days', 'Above limit'] as const} value={filter} onChange={setFilter} />} />
            <div className="po-row h"><span>Event and side</span><span>Resolves</span><span>Better outcome</span><span>Worse outcome</span><span className="r">Share</span></div>
            {payoffRows.length === 0 && <div className="empty"><p>No events match “{filter}”.</p><button type="button" className="link" onClick={() => setFilter('All events')}>Show all events</button></div>}
            {payoffRows.map(({event: e, payoff: p}) => {
              const f = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${p?.converted ? nfmt(Math.abs(v)) : native(String(Math.abs(v)), e.assets[0])}`
              return (
                <button type="button" key={e.id} className="po-row po-btn hoverable" onClick={() => openEvent(e)} aria-label={`${e.name}: view position`}>
                  <div className="mk">{e.venues.map((v) => <PlatformBadge key={v} p={v} />)}<div><b>{e.name}</b><span className="row" style={{ marginTop: 'var(--space-1)', gap: 'var(--space-1)' }}><Chip tone={e.side === 'YES' ? 'yes' : e.side === 'NO' ? 'no' : 'warn'}>{e.side === 'Mixed' ? 'YES + NO' : e.side}</Chip>{e.markets > 1 && <Chip tone="accent">{count(e.markets, 'market')}</Chip>}{e.hs.length > e.markets && <Chip>{count(e.hs.length, 'position')}</Chip>}{!e.mapped && <Chip>Market</Chip>}</span></div></div>
                  <span>{e.resolves ? <>{day(e.resolves)}<br /><small className="t3">in {count(e.days!, 'day')}</small></> : <span className="t3">No date</span>}</span>
                  {p ? [{ k: 'b', v: p.best, o: 'If it resolves for you' }, { k: 'w', v: p.worst, o: 'If it resolves against you' }].map((x) => (
                    <div className="po" key={x.k} title={x.o}><div className="bar"><i style={{ width: `${(Math.abs(x.v) / poScale) * 100}%`, background: x.v >= 0 ? 'var(--color-gain-fg)' : 'var(--color-loss-fg)' }} /></div>
                      <span className={x.v > 0 ? 'gain' : x.v < 0 ? 'loss' : 't2'}>{f(x.v)}</span></div>
                  )) : <><span className="t3" title="This event needs qualified costs and reviewed settlement outcomes">See position details</span><span className="t3">—</span></>}
                  <span className="r" style={(shareOf(e.cost) ?? 0) > limit ? { color: 'var(--color-warn-fg)' } : undefined}>{pctx(shareOf(e.cost))}</span>
                </button>
              )
            })}
            {filter === 'All events' && jointCovered && jx.status === 'exact' && (() => { const best = wholePnl(jx.best), worst = wholePnl(jx.worst)
              return best != null && worst != null && <div className="po-row t"><span>Whole portfolio</span><span /><span className="gain r">{best >= 0 ? '+' : '−'}{nfmt(Math.abs(best))} <small className="t3">best case</small></span><span className="loss r">{worst >= 0 ? '+' : '−'}{nfmt(Math.abs(worst))} <small className="t3">worst case</small></span><span /></div> })()}
          </Card>}
        </section>
        {liquid.length > 0 && <LiquidityCard exps={liquid} />}

        {deep && deepExp?.ok && <LivePositionDetail id={deep.key} exp={deepExp.value} asset={deep.asset} onClose={() => setDeep(null)} />}
        {group && groupScopes[0] && <LiveDetail open={group} exp={groupScopes[0].exp} asset={groupScopes[0].asset} scopes={groupScopes} onClose={() => setGroup(null)} />}
      </main>

      {editLimit != null && (
        <Modal title="Concentration limit" sub="Flag any event holding more than this share of capital committed" onClose={() => setEditLimit(null)}
          footer={<><Button variant="ghost" onClick={() => setEditLimit(null)}>Cancel</Button><Button variant="primary" onClick={() => { update({ guardrail: editLimit }); setEditLimit(null); toast(`Limit set to ${editLimit}%`) }}>Save limit</Button></>}>
          <div className="row"><span className="hero-fig" style={{ fontSize: 'var(--font-size-display)' }} aria-live="polite">{editLimit}%</span></div>
          <input data-autofocus className="slider" type="range" min={5} max={40} step={1} value={editLimit} onChange={(e) => setEditLimit(Number(e.target.value))} aria-label="Limit percent" />
          <Callout>{sentences(`${count(evRows.filter((e) => (e.share ?? 0) > editLimit).length, 'event')} would be above this limit`, 'The limit only flags events. Scevia never trades')}</Callout>
        </Modal>
      )}
    </div>
  )
}

function Calendar({ evs: all, range, hot, setHot, onPick, today, kmoney }: { evs: Ev[]; range: '90 days' | '12 months'; hot: string | null; setHot: (k: string | null) => void; onPick: (e: Ev) => void; today: string; kmoney: (n: number) => string }) {
  const [wrap, W] = useWidth<HTMLDivElement>(560)
  const base = 150, L = 16, R = 16, days = range === '90 days' ? 90 : 420
  const x = (d: number) => L + (d / days) * (W - L - R)
  const allTicks = range === '90 days' ? [0, 14, 28, 42, 56, 70, 84] : [0, 61, 122, 183, 244, 305, 366]
  const ticks = (W - L - R) / allTicks.length < 56 ? allTicks.filter((_, i) => i % 2 === 0) : allTicks
  const evs = all.filter((e) => e.days != null && e.days <= days && e.cost != null).sort((a, b) => a.days! - b.days!)
  const maxCost = Math.max(1e-9, ...evs.map((e) => e.cost!))
  const cats = [...new Set(all.map((e) => e.hs[0].i.category ?? ''))]
  const h = evs.find((e) => e.id === hot)
  const at = (d: number) => new Date(Date.parse(today) + d * DAY).toISOString()
  return (
    <div className="chart" ref={wrap}>
      {!evs.length ? <p className="t3">No event is scheduled to resolve in the next {range}.</p> : <svg viewBox={`0 0 ${W} 200`} width="100%" style={{ overflow: 'visible' }} role="group" aria-label={`Resolution calendar, next ${range}: ${evs.map((e) => `${e.name} ${day(e.resolves, { month: 'short', day: 'numeric' })} ${kmoney(e.cost!)}`).join('; ')}`}>
        <g className="axis">{ticks.map((d) => <g key={d}><line className="grid-l" x1={x(d)} x2={x(d)} y1={24} y2={base} strokeDasharray="2 4" /><text x={x(d)} y={base + 20} textAnchor="middle">{day(at(d), range === '90 days' ? { month: 'short', day: 'numeric' } : { month: 'short' })}</text></g>)}</g>
        <line x1={L} x2={W - R} y1={base} y2={base} style={{ stroke: 'var(--color-border-strong)' }} />
        {evs.map((e) => {
          const r = 6 + 30 * Math.sqrt(e.cost! / maxCost), cy = base - r - 3
          return <circle key={e.id} className="hoverable cal-dot" cx={x(e.days!)} cy={cy} r={r} style={{ fill: CAT[Math.max(0, cats.indexOf(e.hs[0].i.category ?? '')) % CAT.length], stroke: 'var(--color-bg-surface)' }} strokeWidth={2} opacity={hot && hot !== e.id ? 0.35 : 0.9}
            role="button" tabIndex={0} aria-label={`${e.name}, resolves ${day(e.resolves)}, ${kmoney(e.cost!)} at stake. View position`}
            onMouseEnter={() => setHot(e.id)} onMouseLeave={() => setHot(null)} onFocus={() => setHot(e.id)} onBlur={() => setHot(null)}
            onClick={() => onPick(e)} onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && (ev.preventDefault(), onPick(e))} />
        })}
        <line x1={x(0)} x2={x(0)} y1={14} y2={base} style={{ stroke: 'var(--color-accent-fg)' }} strokeWidth={1.5} />
        <text className="lbl" x={x(0) + 5} y={16} style={{ fill: 'var(--color-accent-fg)' }}>TODAY</text>
      </svg>}
      {h && <div className="tip" style={{ left: `${(x(h.days!) / W) * 100}%`, top: 0, transform: 'translateX(-50%)' }}><div className="t3">{day(h.resolves)}, in {count(h.days!, 'day')}</div><b>{h.name}</b><div>{kmoney(h.cost!)} at stake</div></div>}
    </div>
  )
}
