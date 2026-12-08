/* Overlap Explorer for a backend portfolio, on the shared Overlap shell.
   - Within portfolio: repeated exposure from the backend's own allocation weights (one dimension, one denominator, the
     known marked value). The frontend only selects which backend groups repeat (an instrument in several accounts, an
     event or category with several positions) and adds their weights; unmapped holdings stay outside every group.
   - Compare events and markets: the backend's instrument metadata; a missing value is unknown and never shared.
   - Compare portfolios: POST /analytics/overlap, the backend's Σ min(wL, wR) on one basis and cutoff.
   - Relationships: the backend's reviewed relationships between held events (event detail).
   - Correlation: the backend's aligned reference history and pairwise coefficients. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Chip, Seg } from '../../components/ui'
import { DonutLegend, PairedBars, stableColors, type LegendSlice } from '../../components/research/charts'
import { AttributeTable, CompareItems, ExposureMatrix, MultiPicker, OverlapDonuts, OverlapExplorer, OverlapLevels, RelationshipsView, RepeatedView, type MatrixMeasure, type OverlapLevel, type RelRow, type RepeatedModel } from '../risk/overlap'
import { Heatmap } from '../../components/research/charts'
import { readAllocation, type HistoryDimension } from '../../data/live/allocationHistory'
import { readPositionClassification } from '../../data/live/positionDetail'
import { readLiveEvent, readLiveMarket, type EventDetail } from '../../data/live/marketDetail'
import { gridFloor, readLiveAligned, type AlignedResult, type AlignedTransformation } from '../../data/live/aligned'
import type { RelClass } from '../../data/types'
import { UNDERLYING_LABEL, comparableKey, horizonOf } from '../../lib/classification'
import { pct } from '../../lib/format'
import { count } from '../../lib/text'
import type { Exposure, InstrumentRow } from '../../data/live/contracts'
import { readLiveOverlap, type LiveOverlapBasis, type LiveOverlapDimension, type OverlapResult, type OverlapSelection } from '../../data/live/overlap'
import { LiveDetail, positionKey, positionTitle, type LiveOpen } from './PositionDetail'
import { marketTitle, native, num, useRead, venueName } from './common'

const LEVELS = ['instrument', 'event', 'underlying', 'category'] as const
type Level = (typeof LEVELS)[number]
const LEVEL_LABEL: Record<Level, string> = { instrument: 'Instrument', event: 'Event', underlying: 'Underlying', category: 'Category' }
const LEVEL_DIM: Record<Level, HistoryDimension> = { instrument: 'byInstrument', event: 'byEvent', underlying: 'byUnderlying', category: 'byCategory' }
const p1 = (w: number | null) => (w == null ? 'Unavailable' : pct(w * 100))

/** A position of this portfolio that it held earlier (quantity now zero), with its catalog market. */
export interface ClosedRef { instrument: string; market: string; venue: string }
/** One open position with the settlement asset and exposure result it came from. */
interface Held { i: InstrumentRow; asset: string; exp: Exposure }

/** Overlap of the whole portfolio (or one platform, `venue`), every settlement asset together. Amounts and weights are
 *  the backend's allocation at the cutoff in the reporting currency (its own FX references); nothing is converted here. */
export function LiveOverlap({ scopes, portfolioId, asOf, currency, venue, portfolios, closed = [] }: { scopes: { asset: string; exp: Exposure }[]; portfolioId: string; asOf: string; currency: string; venue?: string | null; portfolios?: ComparablePortfolio[]; closed?: ClosedRef[] }) {
  const [deep, setDeep] = useState<LiveOpen | null>(null)
  const held = useMemo(() => scopes.flatMap(({ asset, exp }) => exp.instruments.filter((i) => i.lifecycle === 'open' && (!venue || i.venue === venue)).map((i) => ({ i, asset, exp }))), [scopes, venue])
  // Event groups are named by their event (the backend's event detail), not by one of their markets.
  const eventIds = [...new Set(held.flatMap((h) => (h.i.event ? [h.i.event] : [])))].sort()
  const details = useRead(eventIds.length ? JSON.stringify(['evdetails', eventIds]) : null, () => Promise.all(eventIds.map((id) => readLiveEvent(id).then((e) => e, () => null))))
  // A catalog code (the venue's own id where it publishes no title) isn't a name: the group falls back to its market's title.
  // Keyed by the held event and by the catalog event it stands for (reviewed-event comparisons group by the latter).
  const eventNames = useMemo(() => new Map((details.value ?? []).flatMap((e, k) => {
    const own = e?.name && e.name !== e.identity.nativeId ? marketTitle(e.name) ?? e.name : null
    const label = own ?? marketTitle(held.find((h) => h.i.event === eventIds[k])?.i.title ?? null)
    return e && label ? [[e.id, label] as const, ...(e.canonicalEventId ? [[e.canonicalEventId, label] as const] : [])] : []
  })), [details.value]) // eslint-disable-line react-hooks/exhaustive-deps
  // Reviewed relationships are recorded between catalog (canonical) events; a Sample capture stands for one.
  const rels = useMemo(() => heldRelationships(eventIds, details.value ?? null), [details.value]) // eslint-disable-line react-hooks/exhaustive-deps
  const relatedEvents = useMemo(() => new Set((rels?.rels ?? []).flatMap((r) => [r.a, r.b])), [rels])
  // The same real-world event on several platforms: events a maintainer confirmed equivalent form one group.
  const eventGroups = useMemo(() => {
    const parent = new Map(eventIds.map((id) => [id, id]))
    const root = (x: string): string => { const p = parent.get(x) ?? x; return p === x ? x : root(p) }
    for (const r of rels?.rels ?? []) if (r.cls === 'equivalent') { const a = root(r.a), b = root(r.b); if (a !== b) parent.set(b < a ? a : b, b < a ? b : a) }
    return new Map(eventIds.map((id) => [id, root(id)]))
  }, [rels]) // eslint-disable-line react-hooks/exhaustive-deps
  const sub = `Open positions${venue ? `, ${venueName(venue)}` : ''}, every settlement asset in ${currency}, by the backend’s known marked value`
  if (!scopes.length) return <OverlapExplorer sub={sub} render={() => <p className="unavailable">No open positions.</p>} />
  const onPosition = (id: string) => setDeep({ kind: 'position', id })
  const ctx = { held, portfolioId, asOf, currency, venue: venue ?? null, events: eventNames, eventGroups }
  return <>
    <OverlapExplorer sub={sub} render={(v) =>
      v === 'Within portfolio' ? <Within {...ctx} onOpen={setDeep} />
      : v === 'Compare events and markets' ? <CompareLive {...ctx} />
      : v === 'Compare portfolios' ? <ComparePortfolios {...ctx} revision={scopes.map((x) => x.exp.evidenceRevision).join('|')} portfolios={portfolios ?? []} />
      : v === 'Relationships' ? <LiveRelationships held={held} names={eventNames} state={rels} unsupported={scopes.reduce((a, x) => a + (x.exp.settlement.status === 'exact' ? 0 : x.exp.settlement.unsupported), 0)} onPosition={onPosition} />
      : <LiveCorrelation held={held} asOf={asOf} closed={closed} related={relatedEvents} />} />
    {deep && <LiveDetail open={deep} exp={scopes[0].exp} asset={scopes[0].asset} scopes={scopes} onClose={() => setDeep(null)} />}
  </>
}

interface Ctx { held: Held[]; portfolioId: string; asOf: string; currency: string; venue: string | null; events: Map<string, string>; eventGroups: Map<string, string> }
/** One allocation snapshot at the cutoff in the reporting currency (marked value). */
function useSnapshot({ portfolioId, asOf, currency, venue }: Ctx, dimension: HistoryDimension | null) {
  const q = dimension ? { asset: '', currency, asOf, from: asOf, dimension, basis: 'marked_value' as const, sampling: 'daily' as const, limit: 1, ...(venue ? { venue } : {}) } : null
  const r = useRead(q && JSON.stringify(['ov', portfolioId, q]), () => readAllocation(portfolioId, q!))
  return { item: r.value?.items.at(-1) ?? null, loading: r.loading, error: r.error }
}
/** Each position's reviewed underlying (backend position classification at the cutoff), read only when needed. */
function useUnderlyings(held: Held[], portfolioId: string, asOf: string, on: boolean) {
  const key = on ? JSON.stringify([portfolioId, asOf, held.map((h) => positionKey(h.i))]) : null
  const r = useRead(key, () => Promise.all(held.map((h) => readPositionClassification(portfolioId, h.i.instrument, h.i.account, asOf)
    .then((c) => [positionKey(h.i), c?.underlying ?? null] as const, () => [positionKey(h.i), null] as const))).then((xs) => new Map(xs)))
  return r.value
}
const groupLabel = (held: Held[], level: Level | 'market', id: string, events?: Map<string, string>) => {
  if (level === 'category') return id
  if (level === 'event' && events?.get(id)) return events.get(id)!
  if (level === 'underlying') return UNDERLYING_LABEL[id] ?? id.replaceAll('_', ' ')
  const h = held.find((x) => (level === 'event' ? x.i.event : level === 'market' ? x.i.market : x.i.instrument) === id)
  return h ? (level === 'instrument' ? positionTitle(h.i) : marketTitle(h.i.title) ?? 'Unnamed') : 'Unmapped'
}

function Within({ onOpen, ...ctx }: Ctx & { onOpen: (o: LiveOpen) => void }) {
  const { held, currency } = ctx
  const [level, setLevel] = useState<Level>('event')
  const [across, setAcross] = useState<'Platform' | 'Account'>('Platform')
  const [measure, setMeasure] = useState<MatrixMeasure>('column')
  const alloc = useSnapshot(ctx, LEVEL_DIM[level])
  const positions = useSnapshot(ctx, 'byPosition')
  const cols = useSnapshot(ctx, across === 'Platform' ? 'byVenue' : 'byAccount')
  const und = useUnderlyings(held, ctx.portfolioId, ctx.asOf, level === 'underlying')
  const money = (v: string | number | null | undefined) => (v == null ? 'Unavailable' : native(String(v), currency))
  const valueOf = (i: InstrumentRow) => num(positions.item?.rows.find((r) => r.id === JSON.stringify([i.venue, i.account, i.instrument]))?.knownValue ?? null)
  // A group key: unmapped, unclassified, "multiple" or "none" values are opaque and never form a repeated group.
  const keyOf = (i: InstrumentRow) => { const k = level === 'event' ? (i.event ? ctx.eventGroups.get(i.event) ?? i.event : null) : level === 'category' ? i.category : level === 'underlying' ? und?.get(positionKey(i)) ?? null : i.instrument; return k && comparableKey(k) ? k : null }
  const groups = new Map<string, Held[]>()
  for (const h of held) { const k = keyOf(h.i); if (k) groups.set(k, [...(groups.get(k) ?? []), h]) }
  const repeats = (g: Held[]) => (level === 'instrument' ? new Set(g.map((h) => `${h.i.venue}|${h.i.account}`)).size > 1 : g.length > 1)
  const it = alloc.item
  const rows = it?.rows ?? []
  // An event group's rows are its member events' (confirmed equivalents); their weights share one denominator.
  const membersOfKey = (id: string) => (level === 'event' ? [...ctx.eventGroups.entries()].filter(([, g]) => g === id).map(([e]) => e) : [id])
  const rowsOf = (id: string) => rows.filter((r) => membersOfKey(id).includes(r.id))
  const weightOf = (id: string) => { const xs = rowsOf(id); return xs.length && xs.every((r) => r.weight != null) ? xs.reduce((a, r) => a + r.weight!, 0) : null }
  const valueOfKey = (id: string) => { const xs = rowsOf(id); return xs.length ? xs.reduce((a, r) => a + (num(r.knownValue) ?? 0), 0) : null }
  const rep = [...groups.entries()].filter(([, g]) => repeats(g)).map(([id, g]) => ({ id, g, w: weightOf(id) }))
  const complete = !!it && it.availability !== 'unavailable' && rows.every((r) => r.weight != null)
  const repShare = complete ? rep.reduce((s, r) => s + (r.w ?? 0), 0) : null
  const mapped = complete ? rows.filter((r) => comparableKey(r.id)).reduce((s, r) => s + (r.weight ?? 0), 0) : null
  const affected = rep.flatMap((r) => r.g)
  const unmarked = it?.unmarkedPositions ?? 0, unmapped = it?.unmappedPositions ?? 0
  const openGroup = (id: string, g: Held[], sub: string) => (g.length === 1 ? onOpen({ kind: 'position', id: positionKey(g[0].i) })
    : onOpen({ kind: 'group', title: groupLabel(held, level, id, ctx.events), sub, ids: g.map((h) => positionKey(h.i)) }))
  const m: RepeatedModel = {
    share: repShare, groups: rep.length, affected: affected.length, positions: held.length,
    accounts: new Set(affected.map((h) => `${h.i.venue}|${h.i.account}`)).size, venues: new Set(affected.map((h) => h.i.venue)).size,
    split: { repeated: repShare, single: mapped == null || repShare == null ? null : Math.max(0, mapped - repShare), unclassified: mapped == null ? null : Math.max(0, 1 - mapped) < 5e-4 ? 0 : 1 - mapped },
    counts: { repeated: affected.length, unclassified: held.filter((h) => !keyOf(h.i)).length, single: held.filter((h) => keyOf(h.i) && !affected.includes(h)).length },
    rows: rep.sort((a, b) => (b.w ?? 0) - (a.w ?? 0)).map((r) => ({ key: r.id, label: groupLabel(held, level, r.id, ctx.events), amount: money(valueOfKey(r.id)), weight: r.w, count: r.g.length,
      sub: `${count(r.g.length, 'position')}, ${count(new Set(r.g.map((h) => h.i.venue)).size, 'platform')}${new Set(r.g.map((h) => h.i.outcome)).size > 1 ? ', opposing outcomes' : ''}` })),
    // Positions outside every group, named by what they are: at the underlying level a reviewed "none" is a classification.
    otherLabel: (() => { const raw = held.filter((h) => !keyOf(h.i)).map((h) => (level === 'underlying' ? und?.get(positionKey(h.i)) ?? null : null))
      return level === 'underlying' && raw.length && raw.every((k) => k === 'none') ? 'No financial underlying' : level === 'underlying' && raw.every((k) => k === 'none' || k === 'multiple') ? 'No financial or several underlyings' : undefined })(),
    onOpen: (k) => { const g = groups.get(k); if (g) openGroup(k, g, `Repeated ${LEVEL_LABEL[level].toLowerCase()} exposure`) },
  }
  // Matrix: by default each column is its own denominator, the backend's known marked value of that platform or
  // account in the reporting currency. "Of portfolio" uses the allocation's portfolio denominator instead.
  const colKey = (i: InstrumentRow) => (across === 'Platform' ? i.venue : JSON.stringify([i.venue, i.account]))
  const colDenom = (c: string) => (measure === 'portfolio' ? num(it?.denominator ?? null) : num(cols.item?.rows.find((r) => r.id === c)?.knownValue ?? null))
  const colList = [...new Map(held.map((h) => [colKey(h.i), { key: colKey(h.i), label: across === 'Platform' ? venueName(h.i.venue) : `${venueName(h.i.venue)} ${h.i.account.slice(0, 6)}` }])).values()]
    .map((c) => ({ ...c, denominator: (() => { const d = colDenom(c.key); return d == null ? null : money(d) })() }))
  const multiAccount = new Set(held.map((h) => `${h.i.venue}|${h.i.account}`)).size > new Set(held.map((h) => h.i.venue)).size
  const cell = (r: string, c: string) => {
    const xs = (groups.get(r) ?? []).filter((h) => colKey(h.i) === c)
    if (!xs.length) return null
    const vals = xs.map((h) => valueOf(h.i))
    const amount = vals.some((v) => v == null) ? null : vals.reduce<number>((s, v) => s + v!, 0)
    const d = colDenom(c)
    return { weight: amount == null || !d ? null : amount / d, amount: amount == null ? null : money(amount), n: xs.length }
  }
  return <>
    <div className="comp-bar"><Seg label="Overlap level" options={LEVELS} value={level} onChange={setLevel} render={(o) => LEVEL_LABEL[o]} /></div>
    {alloc.loading || (level === 'underlying' && !und) ? <div className="skeleton" style={{ height: 160 }} aria-busy="true" aria-label="Loading overlap" />
      : !it || it.availability === 'unavailable' ? <p className="unavailable">The {LEVEL_LABEL[level].toLowerCase()} allocation couldn’t be loaded.{alloc.error ? ` ${alloc.error}` : ''}</p>
      : <RepeatedView level={level} m={m} basis={`known marked value in ${currency}`} noun="this portfolio" />}
    {it && (unmapped > 0 || unmarked > 0) && <p className="t3 comp-denom">{[unmarked ? `${count(unmarked, 'position')} without a current mark` : '', unmapped ? `${count(unmapped, 'position')} without a ${LEVEL_LABEL[level].toLowerCase()}` : ''].filter(Boolean).join(' and ')} {unmarked + unmapped === 1 ? 'is' : 'are'} outside every group, so shares are of the known marked value.</p>}
    <ExposureMatrix rowHead={LEVEL_LABEL[level]} basis={`known marked value in ${currency}`} across={across} onAcross={setAcross} accountsAvailable={multiAccount}
      measure={measure} onMeasure={setMeasure} coverage={unmarked ? 'Positions without a current mark aren’t in any cell.' : null}
      rows={[...groups.keys()].map((k) => ({ key: k, label: groupLabel(held, level, k, ctx.events) }))} cols={colList} cell={cell}
      onCell={(r, c) => { const xs = (groups.get(r) ?? []).filter((h) => colKey(h.i) === c); if (xs.length) openGroup(r, xs, colList.find((x) => x.key === c)?.label ?? '') }} />
    <OverlapLevels levels={liveLevels(held, ctx.events, (i) => money(valueOf(i)), (id) => onOpen({ kind: 'position', id }))} />
  </>
}

function liveLevels(held: Held[], names: Map<string, string>, value: (i: InstrumentRow) => string, onPosition: (id: string) => void): OverlapLevel[] {
  const vals = (g: Held[]) => g.map((h) => value(h.i)).join(', ')
  const byInst = new Map<string, Held[]>(), byEvent = new Map<string, Held[]>()
  for (const h of held) {
    byInst.set(h.i.instrument, [...(byInst.get(h.i.instrument) ?? []), h])
    if (h.i.event) byEvent.set(h.i.event, [...(byEvent.get(h.i.event) ?? []), h])
  }
  const exact = [...byInst.values()].filter((g) => new Set(g.map((h) => `${h.i.venue}|${h.i.account}`)).size > 1)
  const events = [...byEvent.entries()].filter(([, g]) => new Set(g.map((h) => h.i.instrument)).size > 1)
  return [
    { id: 'exact', title: 'Same instrument in several accounts', help: 'The same canonical instrument held in two or more accounts. Identity is account + instrument.', empty: 'No instrument is held in more than one account.',
      rows: exact.map((g) => ({ key: g[0].i.instrument, label: positionTitle(g[0].i), detail: `${count(g.length, 'account')}: ${vals(g)}` })) },
    { id: 'event', title: 'Several positions on one event', help: 'Two or more instruments that settle on the same event.', empty: 'Every event has a single position.',
      rows: events.map(([id, g]) => ({ key: id, label: names.get(id) ?? marketTitle(g[0].i.title) ?? 'Event', detail: <>{count(new Set(g.map((h) => h.i.instrument)).size, 'instrument')}{new Set(g.map((h) => h.i.outcome)).size > 1 && <>, <Chip tone="warn">opposing outcomes</Chip></>}: {vals(g)}</> })) },
    { id: 'verified', title: 'Verified relationships', help: 'Settlement rules reviewed independently by the backend.', empty: '', rows: [],
      unavailable: 'Reviewed relationships between held events, across platforms, are listed in the Relationships view.' },
    { id: 'positions', title: 'Positions', help: 'Every open position, to open its detail.', empty: 'No open positions.',
      rows: held.map((h) => ({ key: positionKey(h.i), label: positionTitle(h.i), detail: venueName(h.i.venue), amount: value(h.i), onOpen: () => onPosition(positionKey(h.i)) })) },
  ]
}

function CompareLive(ctx: Ctx) {
  const { held } = ctx
  const [mode, setMode] = useState<'Events' | 'Markets'>('Events')
  const events = [...new Map(held.filter((h) => h.i.event).map((h) => [h.i.event!, { key: h.i.event!, label: ctx.events.get(h.i.event!) ?? marketTitle(h.i.title) ?? 'Event' }])).values()]
  const markets = [...new Map(held.filter((h) => h.i.market).map((h) => [h.i.market!, { key: h.i.market!, label: marketTitle(h.i.title) ?? 'Market', sub: venueName(h.i.venue) }])).values()]
  const [evs, setEvsState] = useState<string[]>(() => events.slice(0, 2).map((e) => e.key))
  // Until the reader picks, start with one real-world event on two platforms (the most positions among confirmed equivalents).
  const picked = useRef(false)
  const setEvs = (k: string[]) => { picked.current = true; setEvsState(k) }
  useEffect(() => {
    if (picked.current) return
    const members = new Map<string, string[]>()
    for (const [e, g] of ctx.eventGroups) members.set(g, [...(members.get(g) ?? []), e])
    const size = (e: string) => held.filter((h) => h.i.event === e).length
    const best = [...members.values()].filter((m) => m.length > 1).map((m) => m.sort((x, y) => size(y) - size(x)))
      .sort((x, y) => y.reduce((a, e) => a + size(e), 0) - x.reduce((a, e) => a + size(e), 0))[0]
    if (best) setEvsState(best.slice(0, 2))
  }, [ctx.eventGroups]) // eslint-disable-line react-hooks/exhaustive-deps
  const [mks, setMks] = useState<string[]>(() => markets.slice(0, 2).map((m) => m.key))
  const ids = mode === 'Events' ? evs : mks, key = mode === 'Events' ? 'event' : 'market'
  const alloc = useSnapshot(ctx, mode === 'Events' ? 'byEvent' : 'byMarket')
  // Shared only when every item has the same known value; unknown values never match.
  const same = (xs: (string | null)[]) => xs.length > 1 && xs.every((x) => x != null && x === xs[0])
  const a = ids.map((id) => { const g = held.filter((h) => h.i[key] === id).map((h) => h.i)
    return { id, label: (mode === 'Events' ? ctx.events.get(id) : null) ?? marketTitle(g[0]?.title) ?? 'Unnamed', category: g[0]?.category ?? null, resolves: g[0]?.resolvesAt?.slice(0, 10) ?? null, horizon: g[0]?.resolvesAt ? horizonOf(g[0].resolvesAt, ctx.asOf).label : null,
      venues: g.length ? [...new Set(g.map((i) => venueName(i.venue)))].sort().join(', ') : null, outcomes: g.every((i) => i.outcome) && g.length ? [...new Set(g.map((i) => i.outcome!.toUpperCase()))].sort().join(' and ') : null,
      n: g.length, event: g[0]?.event ?? null, row: alloc.item?.rows.find((r) => r.id === id) ?? null } })
  return <CompareItems mode={mode} onMode={setMode} items={mode === 'Events' ? events : markets} chosen={ids} onChoose={mode === 'Events' ? setEvs : setMks}>
    <AttributeTable label={`${mode.slice(0, -1)} comparison`} cols={a.map((r) => ({ key: r.id, label: r.label }))} rows={[
      { label: 'Category', shared: same(a.map((r) => r.category)), values: a.map((r) => r.category ?? 'Unclassified') },
      ...(mode === 'Markets' ? [{ label: 'Event', shared: same(a.map((r) => r.event)), values: a.map((r) => (r.event ? groupLabel(held, 'event', r.event, ctx.events) : 'Unmapped')) }] : []),
      { label: 'Resolves', shared: same(a.map((r) => r.resolves)), values: a.map((r) => r.resolves ?? 'No scheduled date') },
      { label: 'Resolution horizon', shared: same(a.map((r) => r.horizon)), values: a.map((r) => r.horizon ?? 'No scheduled date') },
      { label: 'Platforms', shared: same(a.map((r) => r.venues)), values: a.map((r) => r.venues ?? '—') },
      { label: 'Outcomes held', shared: same(a.map((r) => r.outcomes)), values: a.map((r) => r.outcomes ?? '—') },
      { label: 'Positions', shared: false, values: a.map((r) => r.n) },
      { label: `Value in ${ctx.currency}`, shared: false, values: a.map((r) => (r.row?.knownValue == null ? '—' : native(r.row.knownValue, ctx.currency))) },
      { label: 'Weight', shared: false, values: a.map((r) => (alloc.loading ? '…' : p1(r.row?.weight ?? null))) },
    ]} />
  </CompareItems>
}

/* Compare portfolios: the backend's weighted overlap between two selections. A side is this portfolio (whole, one
   platform or one account) or another owned portfolio (Actual, Paper or the Sample). Selections in different native
   assets are compared in a reporting currency with the backend's FX; scenarios aren't a source this endpoint accepts. */
export interface ComparablePortfolio { id: string; label: string; mode: string }
// "Event" compares reviewed events: one real-world event listed on several platforms (confirmed equivalent) is one group.
const DIMS: { id: LiveOverlapDimension; label: string }[] = [{ id: 'byCategory', label: 'Category' }, { id: 'byReviewedEvent', label: 'Event' }, { id: 'byMarket', label: 'Market' }, { id: 'byInstrument', label: 'Instrument' }, { id: 'byVenue', label: 'Platform' }]
const BASES: { id: LiveOverlapBasis; label: string }[] = [{ id: 'marked_value', label: 'Market value' }, { id: 'gross_acquisition_notional', label: 'Gross cost' }, { id: 'fee_inclusive_basis', label: 'Cost with fees' }]
const VIEWS = ['Overlap', 'Composition', 'Exposure difference'] as const
function ComparePortfolios({ held, portfolioId, asOf, currency: reporting, revision, portfolios, events: evNames }: Ctx & { revision: string; portfolios: ComparablePortfolio[] }) {
  const sources = useMemo((): { id: string; label: string; sel: OverlapSelection }[] => {
    const venues = [...new Set(held.map((h) => h.i.venue))].sort()
    const accounts = [...new Map(held.map((h) => [`${h.i.venue}|${h.i.account}`, h.i])).values()]
    return [
      { id: 'all', label: 'This portfolio', sel: {} as OverlapSelection },
      ...venues.map((v) => ({ id: `venue:${v}`, label: `This portfolio, ${venueName(v)}`, sel: { venue: v } })),
      ...(accounts.length > venues.length ? accounts.map((i) => ({ id: `account:${i.venue}|${i.account}`, label: `Account ${i.account.slice(0, 8)} (${venueName(i.venue)})`, sel: { venue: i.venue, accounts: i.account } })) : []),
      ...portfolios.filter((p) => p.id !== portfolioId).map((p) => ({ id: `portfolio:${p.id}`, label: `${p.label} (${p.mode === 'demo' ? 'Sample' : p.mode === 'paper' ? 'Paper' : 'Actual'})`, sel: { portfolioId: p.id } })),
    ]
  }, [held, portfolios, portfolioId])
  // Default pair: the two platforms holding the most positions, so the first comparison has something in common.
  const busiest = [...new Set(held.map((h) => h.i.venue))].sort((x, y) => held.filter((h) => h.i.venue === y).length - held.filter((h) => h.i.venue === x).length)
  const [aId, setA] = useState(busiest.length > 1 ? `venue:${busiest[0]}` : sources[1]?.id ?? 'all')
  const [bId, setB] = useState(busiest.length > 1 ? `venue:${busiest[1]}` : sources[2]?.id ?? 'all')
  const [dim, setDim] = useState<LiveOverlapDimension>('byReviewedEvent')
  const [basis, setBasis] = useState<LiveOverlapBasis>('marked_value')
  const [view, setView] = useState<(typeof VIEWS)[number]>('Overlap')
  const [state, setState] = useState<{ key: string; r?: OverlapResult; error?: string } | null>(null)
  const A = sources.find((s) => s.id === aId) ?? sources[0], B = sources.find((s) => s.id === bId) ?? sources[0]
  const crossPortfolio = !!(A.sel.portfolioId || B.sel.portfolioId)
  const key = `${A.id}|${B.id}|${dim}|${basis}|${reporting}`
  useEffect(() => {
    if (A.id === B.id) return
    let live = true
    const q = { currency: reporting, asOf, dimension: dim, basis, left: A.sel, right: B.sel }
    readLiveOverlap(portfolioId, q, fetch, revision)
      .then((r) => live && setState({ key, r }), (e: unknown) => live && setState({ key, error: e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : 'failed' }))
    return () => { live = false }
  }, [portfolioId, asOf, dim, basis, reporting, A, B, key, revision])
  const level = dim === 'byCategory' ? 'category' : dim === 'byEvent' || dim === 'byReviewedEvent' ? 'event' : dim === 'byMarket' ? 'market' : dim === 'byUnderlying' ? 'underlying' : 'instrument'
  const r = state?.key === key ? state.r : undefined
  const label = (id: string) => (dim === 'byVenue' ? venueName(id) : groupLabel(held, level, id, evNames) === 'Unmapped' && crossPortfolio ? `${DIMS.find((d) => d.id === dim)!.label} ${id.slice(0, 8)}` : groupLabel(held, level, id, evNames))
  const rows = (r?.rows ?? []).map((x) => ({ key: x.id, label: label(x.id), a: x.left, b: x.right, shared: x.shared }))
  // One colour per group across both sides, so the same group never gets two colours.
  const colorOf = stableColors([...rows].sort((p, q) => Math.max(q.a ?? 0, q.b ?? 0) - Math.max(p.a ?? 0, p.b ?? 0)).map((x) => x.key))
  const side = (s: 'a' | 'b'): LegendSlice[] => rows.filter((x) => (x[s] ?? 0) > 0).sort((p, q) => (q[s] ?? 0) - (p[s] ?? 0)).map((x) => ({ key: x.key, label: x.label, value: x[s]!, display: p1(x[s]), share: x[s], color: colorOf.get(x.key) }))
  const common = rows.filter((x) => (x.a ?? 0) > 0 && (x.b ?? 0) > 0).length
  const sideNote = (o: OverlapResult['left'], n: string) => {
    const parts = [o.unmarked ? count(o.unmarked, 'unpriced holding') : '', o.unmapped ? count(o.unmapped, 'unmapped holding') : '', o.missingFx ? count(o.missingFx, 'missing conversion') : ''].filter(Boolean)
    return parts.length ? `${n}: ${parts.join(', ')}` : ''
  }
  return <>
    <div className="comp-bar">
      <label className="ov-src"><span className="t3">A</span><select className="select" aria-label="Source A" value={A.id} onChange={(e) => setA(e.target.value)}>{sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
      <label className="ov-src"><span className="t3">B</span><select className="select" aria-label="Source B" value={B.id} onChange={(e) => setB(e.target.value)}>{sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
      <Seg label="Compare by" options={DIMS.map((d) => d.id)} value={dim} onChange={setDim} render={(o) => DIMS.find((d) => d.id === o)!.label} />
    </div>
    <div className="comp-bar">
      <Seg label="Comparison basis" options={BASES.map((b) => b.id)} value={basis} onChange={setBasis} render={(o) => BASES.find((b) => b.id === o)!.label} />
    </div>
    <p className="t3 comp-denom">Scenarios are compared in Scenario Lab, where the backend checks their funding, valuation and settlement compatibility; this comparison covers portfolios, platforms and accounts.</p>
    {A.id === B.id ? <p className="unavailable">A and B are the same source. Choose two different ones.</p>
      : state?.key === key && state.error ? <p className="unavailable">The backend couldn’t compare these selections ({state.error.replaceAll('_', ' ')}). This comparison is rate limited; try again in a minute.</p>
      : !r ? <p className="t3" aria-busy="true">Comparing A and B…</p> : <>
        <div className="ov-score"><div><span className="t3">Weight overlap O(A, B)</span><b className="ov-big">{p1(r.ratio)}</b>
          <small className="t3">{r.ratio == null ? 'Unavailable: a side has no known amount on this basis.' : `Σ min(weight in A, weight in B), ${BASES.find((b) => b.id === basis)!.label.toLowerCase()} in ${r.currency ?? reporting}, from the backend`}</small>
          {r.coverage === 'comparable_known_subset' && <small className="stale">Known subset. {[sideNote(r.left, 'A'), sideNote(r.right, 'B')].filter(Boolean).join('; ')}. These aren’t in any shared group.</small>}</div>
          <div><span className="t3">Groups held by both</span><b className="ov-big">{common}</b><small className="t3">of {count(rows.length, 'group')}; a count, separate from the weighted overlap</small></div></div>
        <div className="comp-bar"><Seg label="Comparison view" options={VIEWS} value={view} onChange={setView} /></div>
        {r.ratio == null ? <p className="unavailable">The overlap is unavailable for these selections.</p>
          : view === 'Overlap' ? <OverlapDonuts rows={rows} overlap={r.ratio} a={A.label} b={B.label} />
          : view === 'Composition' ? <div className="ov-donuts">{(['a', 'b'] as const).map((s) => <div key={s}><h4 className="comp-h">{s === 'a' ? `A: ${A.label}` : `B: ${B.label}`}</h4>
            <DonutLegend variant="comparison" label={`${s.toUpperCase()} composition`} slices={side(s)} center={<><b>{side(s).length}</b><small className="t3">groups</small></>} /></div>)}</div>
          : <PairedBars mode="diverging" a={`A: ${A.label}`} b={`B: ${B.label}`} rows={rows} />}
      </>}
  </>
}

/* Relationships: the backend's maintainer-reviewed relationships between held events (event detail → relationships,
   confirmed only). Nothing is inferred from titles, and an event pair without a review is unknown, not independent. */
const BACKEND_REL: Record<string, RelClass> = { equivalent: 'equivalent', mutually_exclusive: 'mutex', related: 'related', unknown: 'unknown' }
/** Confirmed reviewed relationships between held events: canonical pairs mapped back to every held event standing for
 *  them. Null while the event details load. */
function heldRelationships(eventIds: string[], details: (EventDetail | null)[] | null) {
  if (!details) return null
  const heldOf = new Map<string, string[]>()
  details.forEach((d, k) => { const id = eventIds[k], c = d?.canonicalEventId ?? id; heldOf.set(c, [...(heldOf.get(c) ?? []), id]) })
  const pairs = new Map<string, { a: string; b: string; cls: string }>()
  for (const d of details) for (const r of d?.relationships ?? []) {
    if (r.review !== 'confirmed') continue
    for (const a of heldOf.get(r.a) ?? []) for (const b of heldOf.get(r.b) ?? []) if (a !== b) pairs.set([a, b].sort().join('|'), { a, b, cls: r.cls })
  }
  // Two held captures of one catalog event are the same event.
  for (const ids of heldOf.values()) for (let x = 0; x < ids.length; x++) for (let y = x + 1; y < ids.length; y++) pairs.set([ids[x], ids[y]].sort().join('|'), { a: ids[x], b: ids[y], cls: 'equivalent' })
  return { rels: [...pairs.values()], failed: details.filter((d) => !d).length }
}
function LiveRelationships({ held, names, state, unsupported, onPosition }: { held: Held[]; names: Map<string, string>; state: ReturnType<typeof heldRelationships>; unsupported: number; onPosition: (id: string) => void }) {
  const events = useMemo(() => [...new Map(held.filter((h) => h.i.event).map((h) => [h.i.event!, { id: h.i.event!, label: names.get(h.i.event!) ?? marketTitle(h.i.title) ?? 'Event' }])).values()], [held, names])
  if (!state) return <div className="skeleton" style={{ height: 160 }} aria-busy="true" />
  const heldEvents = new Set(events.map((e) => e.id))
  const name = (id: string) => events.find((e) => e.id === id)?.label ?? 'Event'
  const rels: RelRow[] = state.rels.filter((r) => heldEvents.has(r.a) && heldEvents.has(r.b) && BACKEND_REL[r.cls]).map((r) => {
    const ids = held.map((h) => h.i).filter((i) => i.event === r.a || i.event === r.b)
    return { a: r.a, b: r.b, aLabel: name(r.a), bLabel: name(r.b), cls: BACKEND_REL[r.cls], provenance: 'verified' as const, note: 'Maintainer-reviewed by the backend.',
      onOpen: ids.length ? () => onPosition(positionKey(ids[0])) : undefined }
  })
  const pairs = (events.length * (events.length - 1)) / 2
  return <>
    {state.failed > 0 && <p className="stale comp-denom">{count(state.failed, 'event')} couldn’t be checked for reviewed relationships, so they’re unknown here.</p>}
    <RelationshipsView rels={rels} events={events} unclassifiedPairs={Math.max(0, pairs - rels.length)} />
    {unsupported > 0 && <p className="t3 comp-denom">No verified settlement rule covers {count(unsupported, 'market')}; Risk treats their combinations as unconstrained.</p>}
  </>
}

/* Correlation: the backend's aligned reference history (POST /market-references/aligned). Each held instrument is
   compared by its canonical market instrument (a Sample capture is an alias of one); missing samples stay missing. */
const CORR_RANGES = [{ id: '30d', days: 30, frequency: 'daily' as const }, { id: '90d', days: 90, frequency: 'daily' as const }, { id: '7d', days: 7, frequency: 'hourly' as const }, { id: 'custom', days: 0, frequency: 'hourly' as const }]
const CORR_MIN = 10
/** A coefficient to two places with a typographic minus, as every other signed figure. */
const coef = (c: number) => c.toFixed(2).replace('-', '−')
const HOUR = 3_600_000
/** A custom window in whole UTC hours: hourly up to 14 days, daily beyond (the backend's grid limits). */
const utcHour = (v: string) => { const t = Date.parse(v.length === 16 ? `${v}:00Z` : v); return Number.isFinite(t) ? new Date(Math.floor(t / HOUR) * HOUR).toISOString() : null }
function LiveCorrelation({ held: open, asOf, closed, related }: { held: Held[]; asOf: string; closed: ClosedRef[]; related: Set<string> }) {
  // Open positions and, explicitly labelled, positions this portfolio held earlier.
  const held = useMemo(() => [
    ...[...new Map(open.filter((h) => h.i.market).map((h) => [h.i.instrument, h.i])).values()].map((i) => ({ instrument: i.instrument, market: i.market!, venue: i.venue, label: positionTitle(i), closed: false, related: !!i.event && related.has(i.event) })),
    ...closed.filter((c) => !open.some((h) => h.i.instrument === c.instrument)).map((c) => ({ ...c, label: null as string | null, closed: true, related: false })),
  ], [open, closed, related])
  const [canon, setCanon] = useState<Map<string, { canonical: string | null; label: string | null }> | null>(null)
  useEffect(() => {
    let live = true
    Promise.allSettled(held.map((i) => readLiveMarket(i.market))).then((rs) => {
      if (!live) return
      setCanon(new Map(held.map((i, k) => {
        const r = rs[k]
        if (r.status !== 'fulfilled') return [i.instrument, { canonical: null, label: null }]
        const d = r.value, o = d.outcomes.find((x) => x.id === i.instrument || x.canonicalInstrumentId === i.instrument)
        const label = d.title ? `${d.title}${o?.type ? ` (${o.type.toUpperCase()})` : ''}` : null
        if (d.identity.kind === 'canonical') return [i.instrument, { canonical: i.instrument, label }]
        return [i.instrument, { canonical: o?.canonicalInstrumentId ?? null, label }]
      })))
    })
    return () => { live = false }
  }, [held])
  const items = held.filter((i) => canon?.get(i.instrument)?.canonical).map((i) => ({ key: i.instrument, label: i.label ?? canon!.get(i.instrument)!.label ?? 'Unnamed instrument', sub: `${venueName(i.venue)}${i.closed ? ', closed position' : ''}`, canonical: canon!.get(i.instrument)!.canonical! }))
  const [chosen, setChosen] = useState<string[] | null>(null)
  // Default: open positions with a venue price archive (Jupiter publishes none), events with a reviewed relationship first.
  const rank = (k: string) => { const h = held.find((x) => x.instrument === k); return h ? (h.venue === 'jupiter' ? 2 : h.related ? 0 : 1) : 3 }
  const picked = (chosen ?? items.filter((x) => !x.sub.endsWith('closed position')).sort((a, b) => rank(a.key) - rank(b.key)).slice(0, 6).map((x) => x.key)).filter((k) => items.some((x) => x.key === k))
  const [range, setRange] = useState(CORR_RANGES[0].id)
  const [transformation, setTransformation] = useState<AlignedTransformation>('price_change')
  const [res, setRes] = useState<{ key: string; r?: AlignedResult; error?: string } | null>(null)
  const end = gridFloor(Math.min(Date.parse(asOf), Date.now()), 'hourly')
  const [custom, setCustom] = useState({ from: new Date(Date.parse(end) - 2 * 86_400_000).toISOString().slice(0, 16), through: end.slice(0, 16) })
  const cFrom = utcHour(custom.from), cThrough = utcHour(custom.through)
  const cSpan = cFrom && cThrough ? Date.parse(cThrough) - Date.parse(cFrom) : null
  const customIssue = range !== 'custom' ? null : cSpan == null ? 'Enter both times.' : cSpan < 2 * HOUR ? 'The window needs at least two hours.' : Date.parse(cThrough!) > Date.parse(end) ? 'The window can’t end after the valuation cutoff.' : null
  const R0 = CORR_RANGES.find((x) => x.id === range)!
  const R = range === 'custom' ? { ...R0, frequency: cSpan != null && cSpan > 14 * 86_400_000 ? 'daily' as const : 'hourly' as const } : R0
  const through = range === 'custom' ? gridFloor(Date.parse(cThrough ?? end), R.frequency) : gridFloor(Math.min(Date.parse(asOf), Date.now()), R.frequency)
  const from = range === 'custom' ? gridFloor(Date.parse(cFrom ?? end), R.frequency) : gridFloor(Date.parse(through) - R.days * 86_400_000, R.frequency)
  const ids = picked.map((k) => items.find((x) => x.key === k)!.canonical)
  const key = JSON.stringify([ids, from, through, R.frequency, transformation])
  const [attempt, setAttempt] = useState(0)
  // The aligned history is rate limited: a request waits until the choice settles, and a failure is retried on request.
  useEffect(() => {
    if (ids.length < 2 || new Set(ids).size !== ids.length || customIssue) return
    let live = true
    const t = setTimeout(() => readLiveAligned({ instruments: ids, from, through, frequency: R.frequency, method: 'historical_archive', transformation })
      .then((r) => live && setRes({ key, r }), (e: unknown) => live && setRes({ key, error: e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : 'failed' })), 700)
    return () => { live = false; clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt])
  const r = res?.key === key ? res.r : undefined
  const byCanon = new Map(picked.map((k) => [items.find((x) => x.key === k)!.canonical, k]))
  const pair = (a: string, b: string) => r?.pairs.find((p) => (byCanon.get(p.left) === a && byCanon.get(p.right) === b) || (byCanon.get(p.left) === b && byCanon.get(p.right) === a)) ?? null
  const axis = picked.map((k, i) => ({ key: k, label: `${i + 1}. ${items.find((x) => x.key === k)!.label}` }))
  const strongest = (r?.pairs ?? []).filter((p) => p.coefficient != null).sort((a, b) => Math.abs(b.coefficient!) - Math.abs(a.coefficient!)).slice(0, 5)
  const unit = R.frequency === 'hourly' ? 'paired hourly changes' : 'paired daily changes'
  if (!canon) return <div className="skeleton" style={{ height: 160 }} aria-busy="true" />
  return <>
    <div className="comp-bar">
      <Seg label="Correlation window" options={CORR_RANGES.map((x) => x.id)} value={range} onChange={setRange} render={(o) => (o === '7d' ? '7 days, hourly' : o === '30d' ? '30 days, daily' : o === '90d' ? '90 days, daily' : 'Custom window')} />
      <Seg label="Series" options={['price_change', 'percentage_return'] as const} value={transformation} onChange={setTransformation} render={(o) => (o === 'price_change' ? 'Price changes' : 'Returns')} />
    </div>
    {range === 'custom' && <div className="comp-bar corr-window">
      <label>From (UTC)<input className="rp-in" type="datetime-local" step={3600} value={custom.from} max={custom.through} aria-invalid={!!customIssue} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} /></label>
      <label>Through (UTC)<input className="rp-in" type="datetime-local" step={3600} value={custom.through} max={end.slice(0, 16)} aria-invalid={!!customIssue} onChange={(e) => setCustom((c) => ({ ...c, through: e.target.value }))} /></label>
      <small className={customIssue ? 'stale' : 't3'} role={customIssue ? 'alert' : undefined}>{customIssue ?? `Whole UTC hours, ${R.frequency} grid.`}</small>
    </div>}
    <MultiPicker items={items} chosen={picked} onChange={setChosen} label="Instruments" max={8} />
    <p className="t3 comp-denom">Correlation of adjacent {transformation === 'price_change' ? 'reference price changes' : 'reference returns'} on a common {R.frequency} grid, from the backend’s recorded history. Each period uses its last actual observation; nothing is carried forward or interpolated. Co-movement isn’t a settlement relationship.{held.length > items.length ? ` ${count(held.length - items.length, 'holding')} without a canonical market instrument can’t be compared.` : ''}</p>
    {picked.length < 2 ? <p className="unavailable">Choose at least two instruments.</p>
      : customIssue ? <p className="unavailable">Correct the custom window to align history.</p>
      : res?.key === key && res.error ? <p className="unavailable">The backend couldn’t align these instruments ({res.error.replaceAll('_', ' ')}). This research is rate limited; try again in a minute. <button type="button" className="link" onClick={() => { setRes(null); setAttempt((n) => n + 1) }}>Try again</button></p>
      : !r ? <p className="t3" aria-busy="true">Aligning reference history…</p> : <div className="ov-corr">
        <Heatmap label="Reference-change correlation" rowHead="Instrument" valueLabel="correlation" scale="diverging" minN={CORR_MIN} empty="" unit={unit} compact
          rows={axis} cols={axis.map((a, i) => ({ key: a.key, label: String(i + 1) }))}
          cell={(a, b) => { if (a === b) return null; const p = pair(a, b); return p ? { value: p.coefficient, n: p.pairedChanges, display: p.coefficient == null ? '·' : coef(p.coefficient), sub: `${p.pairedChanges}`, nText: `${p.pairedChanges} ${unit}${p.reason ? `, ${p.reason.replaceAll('_', ' ')}` : ''}` } : null }} />
        <div><h4 className="comp-h">Strongest co-movement</h4>
          {strongest.length === 0 ? <p className="t3">No pair has a coefficient: the recorded history is too sparse or constant over this window.</p>
            : <div role="list">{strongest.map((p) => <div role="listitem" className="list-row" key={`${p.left}|${p.right}`}>
              <span><b>{items.find((x) => x.key === byCanon.get(p.left))?.label}</b><small className="t3" style={{ display: 'block' }}>with {items.find((x) => x.key === byCanon.get(p.right))?.label}, {p.pairedChanges} {unit}{p.coverage === 'missing_changes' ? ', gaps in the grid' : ''}</small></span><span className="r tnum">{coef(p.coefficient!)}</span></div>)}</div>}
          <p className="t3 comp-denom">{r.samples.length} of {r.total} grid samples shown. Pairs under {CORR_MIN} paired changes are faded.</p>
        </div>
      </div>}
  </>
}
