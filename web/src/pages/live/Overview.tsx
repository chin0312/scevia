/* Overview for a backend portfolio (Sample, Actual or Paper) in the Fixture's composition: hero value and chart with
   periods, summary, the five tiles, allocation donut (Category or Platform, ranked legend, drill-down), clickable
   upcoming resolutions and the holdings workspace (open, recently closed, activity) with filters and sorting.
   The default scope is the whole portfolio: aggregate figures are the backend's reporting-currency results
   (valuation, consolidated performance, allocation history, resolved positions); rows stay in their own settlement
   asset and are never summed here. One settlement asset can be chosen with the shared scope control. */
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { LivePositionDetail } from './PositionDetail'
import { BackendRecordDetail, DataSourcesCard, TransactionHistory, useBackendRecords } from '../../components/PortfolioSidebar'
import { LiveHoldingActions } from '../../components/HoldingActions'
import { listAccounts } from '../../data/live/records'
import { describeInstruments, type InstrumentInfo } from '../../data/live/instruments'
import { readAllocation } from '../../data/live/allocationHistory'
import { readReportingPerformance, readResolved } from '../../data/live/research'
import type { InstrumentRow, ValuedHolding } from '../../data/live/contracts'
import type { LiveScope } from '../../data/liveWorkspace'
import { Donut } from '../../components/charts'
import { TimeChart } from '../../components/TimeChart'
import { SectionRail, scrollToSection, useHashScroll, type RailSection } from '../../components/shell'
import { Card, CardHeader, Chip, HeroFigure, PageHead, Pills, PlatformBadge, Seg, Tabs, Tile, cx } from '../../components/ui'
import { PERIODS, type Period } from '../../lib/finance'
import { periodCovered, periodStart } from './Consolidated'
import { fmtRatio } from '../../lib/format'
import { assetLabel } from '../../lib/fx'
import { count, joinList } from '../../lib/text'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { BUCKET_LABEL, LiveNotices, QUALITY, Unavailable, axis, contract, day, instant, native, num, pricePlaces, reasonText, reporting, useLive, useRead, useReportingValuation, useScope, venueName } from './common'

const RAIL: RailSection[] = [
  { id: 'summary', label: 'Summary', icon: 'home' },
  { id: 'breakdown', label: 'Allocation & schedule', icon: 'pie', children: [{ id: 'allocation', label: 'Allocation' }, { id: 'upcoming', label: 'Upcoming resolutions' }] },
  { id: 'holdings', label: 'Holdings', icon: 'list' },
  { id: 'balances', label: 'Balances & conversion', icon: 'table' },
]
const COLORS = ['var(--color-data-1)', 'var(--color-data-2)', 'var(--color-data-3)', 'var(--color-data-4)', 'var(--color-data-5)', 'var(--color-data-6)']
const DAY = 86_400_000
type AllocBy = 'Category' | 'Platform'
type Selection = { by: AllocBy; key: string } | null
type SortKey = 'market' | 'value' | 'upl' | 'resolves'
/** An open holding with its exposure description (from its own settlement asset's exposure). */
interface Held { h: ValuedHolding; d: InstrumentRow | null; scope: LiveScope }

export default function LiveOverview() {
  useHashScroll()
  const live = useLive()
  const { snapshot } = useActiveWorkspace()
  const paper = snapshot.summary.mode === 'paper'
  const { all, scope, scopes, control, label } = useScope(live)
  const rep = useReportingValuation(live)
  const v = live.valuation
  const asset = scope?.asset ?? null
  const inScope = useMemo(() => (all ? scopes : scope ? [scope] : []), [all, scopes, scope])
  const start = snapshot.historyStart

  // Period: requested from the backend for the whole portfolio; a single asset's own history is windowed.
  const [chosen, setPeriod] = useState<Period>('All')
  const covers = (p: Period) => periodCovered(p, v.asOf, start)
  const period: Period = covers(chosen) ? chosen : 'All'
  const from = periodStart(period, v.asOf, start)
  const consolidated = useRead(from ? JSON.stringify(['rp', live.portfolioId, v.asOf, from, rep.currency]) : null,
    () => readReportingPerformance(live.portfolioId, { from: from!, asOf: v.asOf, currency: rep.currency }))
  const rp = consolidated.value
  const perf = scope?.performance.ok ? scope.performance.value : null
  const nativeRp = asset && rp ? rp.native.find((n) => n.asset === asset) ?? null : null

  // Totals the backend computes for this scope.
  const total = rep.valuation?.reporting.completeValue ?? null
  const known = rep.valuation?.reporting.knownSubtotal ?? null
  const group = asset && live.denominations.ok ? live.denominations.value.groups.find((g) => g.asset === asset) ?? null : null
  const cash = v.cash.filter((c) => !asset || c.asset === asset)
  const nativeTotal = group ? (group.complete ? group.value : null) : asset && cash.length === 1 ? cash[0].portfolioValue : null
  const component = asset ? rep.valuation?.reporting.components.find((c) => c.asset === asset) : undefined
  const missingRefs = (rep.valuation?.reporting.components ?? []).filter((c) => c.availability !== 'identity' && c.availability !== 'available').map((c) => c.asset).filter((a, i, l) => l.indexOf(a) === i)

  // Holdings across the scope, each in its own asset, described by its asset's exposure.
  const held: Held[] = useMemo(() => inScope.flatMap((sc) => {
    const exp = sc.exposure.ok ? sc.exposure.value : null
    const described = new Map((exp?.instruments ?? []).map((i) => [i.account + '|' + i.instrument, i]))
    return v.holdings.filter((h) => h.asset === sc.asset && (num(h.quantity) ?? 0) > 0).map((h) => ({ h, d: described.get(h.account + '|' + h.instrument) ?? null, scope: sc }))
  }), [inScope, v.holdings])
  const closed = useMemo(() => v.holdings.filter((h) => (!asset || h.asset === asset) && num(h.quantity) === 0 && h.tracked?.netRealized != null), [v.holdings, asset])
  const exposures = inScope.flatMap((sc) => (sc.exposure.ok ? [{ sc, e: sc.exposure.value }] : []))
  const exposureFailures = inScope.filter((sc) => !sc.exposure.ok)
  const open = exposures.flatMap(({ sc, e }) => e.instruments.filter((i) => i.lifecycle === 'open').map((i) => ({ i, sc })))
  const marks = { observed: open.filter(({ i }) => i.markStatus === 'estimated').length, stale: open.filter(({ i }) => i.markStatus === 'stale').length, none: open.filter(({ i }) => i.mark == null).length }
  const dated = open.filter(({ i }) => i.resolvesAt).sort((a, b) => a.i.resolvesAt!.localeCompare(b.i.resolvesAt!))
  const bucketOf = new Map(exposures.flatMap(({ e }) => (e.timeline?.buckets ?? []).flatMap((b) => b.instrumentIds.map((id) => [id, b.bucket] as const))))
  const undated = exposures.reduce((n, { e }) => n + (e.timeline?.undated ?? 0), 0)

  // Allocation (backend allocation history at the valuation's cutoff): Category or Platform, marked value.
  const [allocBy, setAllocBy] = useState<AllocBy>('Category')
  const [sel, setSel] = useState<Selection>(null)
  const [hot, setHot] = useState<string | null>(null)
  const recent = new Date(Date.parse(v.asOf) - 6 * DAY).toISOString()
  const allocQ = { ...(asset ? { asset } : { asset: '', currency: rep.currency }), asOf: v.asOf, from: recent, basis: 'marked_value' as const, sampling: 'daily' as const, limit: 31 }
  const alloc = useRead(JSON.stringify(['alloc', live.portfolioId, allocQ, allocBy]), () => readAllocation(live.portfolioId, { ...allocQ, dimension: allocBy === 'Category' ? 'byCategory' : 'byVenue' }))
  const committed = useRead(JSON.stringify(['basis', live.portfolioId, allocQ]), () => readAllocation(live.portfolioId, { ...allocQ, basis: 'fee_inclusive_basis', dimension: 'byVenue' }))
  const point = alloc.value?.items.at(-1) ?? null
  const unit = asset ?? rep.currency
  const money = (d: string | null | undefined) => (asset ? native(d, asset) : reporting(num(d), rep.currency))
  const slices = (point?.rows ?? []).filter((r) => r.id !== 'unmapped').sort((a, b) => (num(b.knownValue) ?? 0) - (num(a.knownValue) ?? 0))
    .map((r, i) => ({ key: r.id, label: allocBy === 'Platform' ? venueName(r.id) : r.id, value: num(r.knownValue) ?? 0, raw: r.knownValue, weight: r.weight, color: COLORS[i % COLORS.length] }))
  const unmappedRow = point?.rows.find((r) => r.id === 'unmapped')
  const basisPoint = committed.value?.items.at(-1) ?? null

  // Win rate: the backend's verified settlements in scope (a small sample is labelled).
  const resolved = useRead(start ? JSON.stringify(['resolved', live.portfolioId, asset, v.asOf, start]) : null, () => readResolved(live.portfolioId, { asset, asOf: v.asOf, from: start! }))

  // Holdings workspace.
  const [tab, setTab] = useState<'Open positions' | 'Recently closed' | 'Activity'>('Open positions')
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'value', dir: -1 })
  const [venue, setVenue] = useState('All venues')
  const [deep, setDeep] = useState<{ id: string; scope: LiveScope } | null>(null)
  const venues = [...new Set(held.map((x) => x.h.venue))].sort()
  const matches = (x: Held) => (venue === 'All venues' || venueName(x.h.venue) === venue)
    && (!sel || (sel.by === 'Platform' ? x.h.venue === sel.key : (x.d?.category ?? '').toLowerCase() === sel.key.toLowerCase()))
  const rows = held.filter(matches).sort((a, b) => {
    const k = sort.key, dir = sort.dir
    if (k === 'market') return dir * (a.d?.title ?? '').localeCompare(b.d?.title ?? '')
    if (k === 'resolves') return dir * (a.d?.resolvesAt ?? '9').localeCompare(b.d?.resolvesAt ?? '9')
    const val = (x: Held) => num(k === 'value' ? x.h.marketValue : x.h.tracked?.netUnrealized ?? x.h.tracked?.grossUnrealized) ?? -Infinity
    return dir * (val(a) - val(b))
  })
  const manualAccounts = useManualAccounts(live.portfolioId)
  const records = useBackendRecords(tab === 'Activity' ? live.portfolioId : null, 30, scopes)
  const [record, setRecord] = useState<string | null>(null)
  const closedTitles = useClosedTitles(live.portfolioId, closed)
  const select = (by: AllocBy, key: string) => { setSel((cur) => (cur?.by === by && cur.key === key ? null : { by, key })); setTab('Open positions'); scrollToSection('holdings') }
  const th = (key: SortKey, text: string, right = true) => (
    <th scope="col" className={cx(right && 'r')} aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="sort" onClick={() => setSort((s) => ({ key, dir: s.key === key ? (-s.dir as 1 | -1) : -1 }))}>{text}{sort.key === key && <span className="arr" aria-hidden="true">{sort.dir === 1 ? '↑' : '↓'}</span>}</button>
    </th>
  )

  // Chart: the whole portfolio in the reporting currency, or the asset's own history.
  const history = all || !perf
    ? (rp?.history ?? []).map((p) => ({ t: p.asOf, v: num(p.completeValue ?? p.knownSubtotal), q: p.completeValue == null ? 'known subtotal' : !p.eligible ? 'qualified' : null }))
    : perf.history.filter((p) => !from || p.asOf >= from).map((p) => ({ t: p.asOf, v: num(p.value), q: p.quality === 'reconstructed_selected_value' ? null : QUALITY[p.quality] }))
  const chartUnit = all || !perf ? rep.currency : asset!
  const first = history.find((p) => p.v != null), last = [...history].reverse().find((p) => p.v != null)
  const change = first && last ? last.v! - first.v! : null // display of the chart's own end points, labelled as such
  // The hero is the portfolio's value in the reporting currency (backend conversion). Only an asset chosen from several
  // is shown natively, labelled with its own code; a single-asset portfolio shows its native amount beneath (and keeps
  // it when the reporting currency has no reference).
  const single = live.scopes.length === 1
  const heroIsNative = !all && !single && nativeTotal != null
  const heroValue = all ? (total ?? known) : heroIsNative ? nativeTotal : total
  const realized = all ? rp?.tracked?.netRealized ?? null : nativeRp?.netRealized ?? null
  const unrealized = all ? rp?.tracked?.netUnrealized ?? null : nativeRp?.netUnrealized ?? null
  const pnl = (d: string | null | undefined) => (all ? signed(d, rep.currency) : num(d) == null ? 'Unavailable' : `${num(d)! > 0 ? '+' : ''}${native(d, asset!)}`)

  return (
    <div className="shell">
      <SectionRail title="Overview" sections={RAIL}>
        <DataSourcesCard>
          {[...new Set(v.cash.map((c) => c.venue))].map((vn) => <div className="row" key={vn}><PlatformBadge p={vn} />{venueName(vn)}<span>{day(v.asOf, { month: 'short', day: 'numeric' })}</span></div>)}
        </DataSourcesCard>
        <TransactionHistory />
      </SectionRail>
      <main>
        <PageHead anchor={false} title="Portfolio overview" caption={[paper && snapshot.summary.paper ? `Paper portfolio, tracked since ${day(snapshot.summary.paper.inceptionAt)}` : null, all ? `All assets, reported in ${rep.currency}` : `${label} only`].filter(Boolean).join(' · ')} actions={control} />
        <LiveNotices live={live} scope={scope} />

        <div className="grid g-21 ov-hero anchor" id="summary">
          <div className="card hero-card">
            <div className="card-h">
              <h3>{all ? 'Portfolio value' : `Value in ${asset}`}</h3>
              <Seg label="Period" options={PERIODS} value={period} onChange={setPeriod} disabled={(o) => (covers(o) ? null : 'The portfolio’s history doesn’t cover this period')} />
            </div>
            <div className="card-b">
              <div className="hero-top">
                <div>
                  <div className="caps">{heroIsNative ? `In ${asset}` : `In ${rep.currency}`}{all && total == null && known != null ? ', known subtotal' : ''}</div>
                  <div style={{ marginTop: 'var(--space-2)' }}>
                    {heroValue != null ? <HeroFigure value={num(heroValue)!} currency={heroIsNative ? asset! : rep.currency} exact />
                      : <div className="hero-fig t3" role="status">{rep.loading ? '…' : 'Unavailable'}</div>}
                  </div>
                  <div className="hero-sub">
                    {change != null && history.length > 1 && <span className={change < 0 ? 'loss' : 'gain'}>{change < 0 ? '▼' : '▲'} {change > 0 ? '+' : ''}{axis(change)} {chartUnit}</span>}
                    <span>{change != null && history.length > 1 ? `Change over the chart (${period === 'All' ? 'since ' + day(history[0].t) : period}). ` : ''}Valued {instant(v.asOf)}. Not transferable at this value.</span>
                  </div>
                  {single && nativeTotal != null && <p className="t3 hero-ref">{native(nativeTotal, asset!)} in {asset}{component?.rate ? `, at 1 ${asset} = ${component.rate} ${rep.currency}` : ''}</p>}
                  {heroIsNative && component?.reportingValue != null && <p className="t3 hero-ref">{reporting(num(component.reportingValue), rep.currency)} at 1 {asset} = {component.rate} {rep.currency}</p>}
                  {!all && total == null && missingRefs.length > 0 && <p className="stale" role="status">No {rep.currency} reference for {joinList(missingRefs)}, so the value of all assets in {rep.currency} is unavailable.</p>}
                  {all && total == null && known != null && <p className="stale" role="status">Known subtotal: {missingRefs.length ? `no ${rep.currency} reference for ${joinList(missingRefs)}, so those amounts aren’t included` : 'some amounts couldn’t be valued'}. Native amounts are in Balances.</p>}
                  {all && total == null && known == null && !rep.loading && <p className="stale" role="status">{rep.failed ? `The ${rep.currency} valuation couldn’t be read.` : `No ${rep.currency} value for the whole portfolio. Each asset’s native amount is in Balances.`}</p>}
                  {rep.moved && <p className="stale" role="status">The backend’s figures changed since this page loaded. Refresh to read them together.</p>}
                </div>
              </div>
              <div className="hero-chart">
                {history.filter((p) => p.v != null).length > 1
                  ? <TimeChart label={`Portfolio value in ${chartUnit}, ${day(history[0].t)} to ${day(history[history.length - 1].t)}`} h={200} includeZero={false}
                      series={[{ id: 'value', label: 'Value', color: 'var(--color-gain-fg)', points: history.map((p) => ({ t: p.t, v: p.v })), area: 0.12 }]} yFmt={axis}
                      readout={(t) => { const p = history.find((x) => x.t === t); return p && <><div className="t3">{instant(t)}</div><b>{p.v == null ? 'Unavailable' : `${axis(p.v)} ${chartUnit}`}</b>{p.q && <div className="t3">{p.q}</div>}</> }} />
                  : consolidated.loading && (all || !perf) ? <div className="skeleton" style={{ height: 'var(--space-12)' }} aria-busy="true" aria-label="Loading value history" />
                  : !all && scope && !scope.performance.ok ? <Unavailable r={scope.performance} what="Value history" />
                  : consolidated.error && (all || !perf) ? <p className="unavailable" role="status">Value history unavailable. {consolidated.error} <button type="button" className="link" onClick={consolidated.retry}>Try again</button></p>
                  : scope && !scope.performance.ok ? <Unavailable r={scope.performance} what="Value history" /> : <p className="unavailable">Value history needs at least two valuations.</p>}
                {(all || !perf) && rp && !rp.endingEligible && rp.endingReason && <p className="t3">The latest point is qualified: {reasonText(rp.endingReason)}</p>}
              </div>
            </div>
          </div>
          <div className="card ov-summary">
            <CardHeader title="Summary" sub={`As of ${instant(v.asOf)}`} />
            <div className="card-b" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
              <p className="summary" style={{ fontSize: 'var(--font-size-md)' }}>
                {count(held.length, 'open position')} across {count(new Set(held.map((x) => x.h.venue)).size, 'venue')}{all ? ` in ${count(new Set(held.map((x) => x.h.asset)).size, 'settlement asset')}` : ` in ${asset}`}, and {count(cash.length, 'cash balance')}.
                {dated.length > 0 && <> The next scheduled resolution is <button type="button" className="link" onClick={() => setDeep({ id: `${dated[0].i.venue}|${dated[0].i.account}|${dated[0].i.instrument}`, scope: dated[0].sc })}>{dated[0].i.title ?? 'an unmapped market'}</button> on {day(dated[0].i.resolvesAt)}.</>}
              </p>
              <ul className="changes">
                <li><span className="ic" style={{ background: marks.stale || marks.none ? 'var(--color-warn-bg)' : 'var(--color-bg-raised)', color: marks.stale || marks.none ? 'var(--color-warn-fg)' : 'var(--color-text-secondary)' }}>{marks.stale || marks.none ? '!' : '✓'}</span>
                  <div><b>{marks.observed} of {count(open.length, 'mark')}</b> current at the cutoff (indicative references){marks.stale ? `, ${marks.stale} stale` : ''}{marks.none ? `, ${marks.none} without a mark` : ''}{exposureFailures.length ? `; exposure for ${joinList(exposureFailures.map((s) => s.asset))} couldn’t be read` : ''}.<br /><Link to="/risk#liquidity">See order books in Risk →</Link></div></li>
                {(realized?.knownSubtotal != null || unrealized?.knownSubtotal != null) && <li><span className="ic" style={{ background: 'var(--color-bg-raised)', color: 'var(--color-text-secondary)' }}>Σ</span>
                  <div>Tracked holdings: realized <b className={(num(realized?.knownSubtotal) ?? 0) < 0 ? 'loss' : 'gain'}>{pnl(realized?.knownSubtotal)}</b>, unrealized <b className={(num(unrealized?.knownSubtotal) ?? 0) < 0 ? 'loss' : 'gain'}>{pnl(unrealized?.knownSubtotal)}</b>, after fees.<br /><Link to="/analytics#performance">Analyze in Analytics →</Link></div></li>}
                <li><span className="ic" style={{ background: 'var(--color-bg-raised)', color: 'var(--color-text-secondary)' }}>⇄</span>
                  <div>{all ? <>Reported in {rep.currency} with the backend’s references for {joinList([...new Set((rep.valuation?.reporting.components ?? []).map((c) => c.asset))])}.</> : total != null ? <>Reported in {rep.currency} with the backend’s {asset} reference.</> : <>No {rep.currency} reference for {asset}, so amounts stay in {asset}.</>}<br /><button type="button" className="link" onClick={() => scrollToSection('balances')}>See balances and conversion</button></div></li>
              </ul>
            </div>
          </div>
        </div>

        <div className="tiles">
          <Tile label="Realized P&L" info="Closed and resolved positions of the tracked holdings, after fees, from the backend (converted with its references in the whole-portfolio view)."
            value={consolidated.loading ? '…' : pnl(realized?.knownSubtotal)} tone={tone(realized?.knownSubtotal)}
            foot={realized?.unavailablePositions ? `${count(realized.unavailablePositions, 'position')} not included` : `${count(closed.length, 'closed position')}${asset ? ` in ${asset}` : ''}`} />
          <Tile label="Unrealized P&L" info="Open positions at their mark minus their fee-inclusive basis, from the backend. Positions without a mark are counted, not valued."
            value={consolidated.loading ? '…' : pnl(unrealized?.knownSubtotal)} tone={tone(unrealized?.knownSubtotal)}
            foot={unrealized?.unavailablePositions ? `${count(unrealized.unavailablePositions, 'position')} without a mark` : `${count(held.length, 'open position')}${asset ? ` in ${asset}` : ''}, after fees`} />
          <Tile label="Capital committed" info="Fee-inclusive basis of open positions: what would be lost if every open contract resolved against the portfolio. From the backend’s allocation at the valuation cutoff."
            value={basisPoint?.denominator != null ? money(basisPoint.denominator) : committed.loading ? '…' : 'Unavailable'}
            foot={basisPoint ? (basisPoint.unavailablePositions || basisPoint.missingConversions ? `${count((basisPoint.unavailablePositions ?? 0) + (basisPoint.missingConversions ?? 0), 'position')} not included` : `${count(held.length, 'open position')}`) : committed.error ?? undefined} />
          <Tile label={paper ? 'Virtual cash' : 'Cash'} info="Cash per account from the backend’s accounting replay, in its own asset. Without an opening balance it stays unknown, never 0."
            value={cash.length === 1 ? (cash[0].balance == null ? 'Unknown' : native(cash[0].balance, cash[0].asset)) : count(cash.length, 'balance')}
            foot={cash.length > 1 ? cash.map((c) => `${venueName(c.venue)} ${c.balance == null ? 'unknown' : native(c.balance, c.asset)}`).join(', ') : cash[0] ? venueName(cash[0].venue) : 'No account'} />
          <Tile label="Win rate" info="Positions held to a verified settlement that paid out, ÷ all such positions, from the backend. Early exits are in Trading Research. Small samples are noisy."
            value={resolved.value ? (resolved.value.winRate == null ? 'No data' : fmtRatio({ unit: 'ratio', value: resolved.value.winRate }, 0)) : resolved.loading ? '…' : 'Unavailable'}
            foot={resolved.value ? `${resolved.value.wins} of ${count(resolved.value.eligibleCount, 'verified settlement')}${resolved.value.eligibleCount < 10 ? ', small sample' : ''}` : resolved.error ?? undefined} />
        </div>

        <div className="grid g-21 ov-break anchor" id="breakdown">
          <Card id="allocation" className="fill">
            <CardHeader title="Allocation" sub={`Open positions by marked value, ${all ? `all assets in ${rep.currency}` : asset}`} info="The backend’s marked value per group at the valuation cutoff, divided by the known marked total. Unmarked, unmapped and unconverted positions are excluded and counted."
              right={<Seg label="Group by" options={['Category', 'Platform'] as const} value={allocBy} onChange={(b) => { setAllocBy(b); setSel(null) }} />} />
            <div className="card-b alloc">
              {alloc.loading ? <div className="skeleton" style={{ gridColumn: '1 / -1', height: 'var(--space-12)' }} aria-busy="true" aria-label="Loading allocation" />
                : alloc.error ? <p className="unavailable" style={{ gridColumn: '1 / -1' }} role="status">Allocation unavailable. {alloc.error} <button type="button" className="link" onClick={alloc.retry}>Try again</button></p>
                : !slices.length ? <div className="empty" style={{ gridColumn: '1 / -1' }}><p>{!open.length ? `No open positions${asset ? ` in ${asset}` : ''} to allocate.` : point?.availability === 'unavailable' ? (point.reason ? `Allocation unavailable: ${reasonText(point.reason)}` : 'Allocation unavailable.') : `No marked open positions${asset ? ` in ${asset}` : ''}.`}</p></div> : <>
                <Donut size={208} thickness={20} parts={slices.map((s) => ({ key: s.key, value: s.value, color: s.color }))} active={hot ?? (sel?.by === allocBy ? sel.key : null)} onHover={setHot} onSelect={(k) => select(allocBy, k)}
                  center={(() => { const c = slices.find((s) => s.key === (hot ?? sel?.key)); return <div><b>{c ? money(c.raw) : money(point?.denominator)}</b><span className="t3" style={{ fontSize: 'var(--font-size-xs)' }}>{c ? `${c.label}, ${fmtRatio(c.weight == null ? null : { unit: 'ratio', value: c.weight }, 0)}` : count(slices.length, allocBy === 'Category' ? 'category' : 'venue', allocBy === 'Category' ? 'categories' : 'venues')}</span></div> })()} />
                <div role="list" aria-label={`Allocation by ${allocBy.toLowerCase()}, ${unit}`}>
                  {slices.map((s) => (
                    <button type="button" role="listitem" key={s.key} className={cx('al-row al-btn', sel?.by === allocBy && sel.key === s.key && 'on')} style={{ opacity: hot && hot !== s.key ? 0.5 : 1 }} onPointerEnter={() => setHot(s.key)} onPointerLeave={() => setHot(null)} onClick={() => select(allocBy, s.key)} aria-label={`${s.label}: ${money(s.raw)}, show its positions`}>
                      <i style={{ background: s.color }} /><span>{s.label}</span><span className="al-bar" aria-hidden="true"><b style={{ width: `${(s.weight ?? 0) * 100}%`, background: s.color }} /></span><span>{money(s.raw)}</span><span className="t3 r">{fmtRatio(s.weight == null ? null : { unit: 'ratio', value: s.weight }, 0)}</span>
                    </button>
                  ))}
                  {(point?.unmappedPositions ?? 0) > 0 && <p className="stale">{count(point!.unmappedPositions!, 'position')} without a {allocBy === 'Category' ? 'category' : 'venue'}{unmappedRow ? ` (${money(unmappedRow.knownValue)})` : ''} excluded.</p>}
                  {(point?.missingConversions ?? 0) > 0 && <p className="stale">{count(point!.missingConversions!, 'position')} without a {rep.currency} reference excluded.</p>}
                </div>
              </>}
            </div>
          </Card>
          <Card id="upcoming" className="fill">
            <CardHeader title="Upcoming resolutions" info="Scheduled dates from the event catalog. They’re schedule hints, not verified resolution times." right={<Link className="btn btn-sm btn-ghost" to="/risk#calendar">Full schedule →</Link>} />
            <div className="card-b">
              {!exposures.length && exposureFailures[0] ? <Unavailable r={exposureFailures[0].exposure} what="Schedule" />
                : !dated.length ? <div className="empty"><p>No open positions with a scheduled date.</p></div>
                : dated.slice(0, 4).map(({ i, sc }) => (
                  <button type="button" className="tl-row tl-btn" key={i.account + i.instrument} onClick={() => setDeep({ id: `${i.venue}|${i.account}|${i.instrument}`, scope: sc })} aria-label={`${i.title ?? 'Unmapped market'}: open details`}>
                    <div className="date"><b>{day(i.resolvesAt, { day: 'numeric' })}</b><span>{day(i.resolvesAt, { month: 'short' })}</span></div>
                    <div className="t">{i.title ?? 'Unmapped instrument'}<small>{i.outcome ?? 'Outcome unavailable'} on {venueName(i.venue)}, {BUCKET_LABEL[bucketOf.get(i.instrument) ?? 'unknown'].toLowerCase()}</small></div>
                    <span>{native(i.knownMarketValue, sc.asset)}</span>
                  </button>
                ))}
              {dated.length > 4 && <p className="t3">{count(dated.length - 4, 'more position')} in the full schedule.</p>}
              {undated > 0 && <p className="t3">{count(undated, 'position')} without a scheduled date.</p>}
            </div>
          </Card>
        </div>

        <Card id="holdings" flush>
          <div className="card-h">
            <Tabs label="Holdings view" options={['Open positions', 'Recently closed', 'Activity'] as const} value={tab} onChange={setTab}
              render={(o) => (o === 'Open positions' ? `Open positions (${held.length})` : o === 'Recently closed' ? `Recently closed (${closed.length})` : o)} />
            {tab === 'Open positions' && venues.length > 1 && <Pills label="Venue" options={['All venues', ...venues.map(venueName)]} value={venue} onChange={setVenue} />}
          </div>
          {tab === 'Open positions' && <>
            {sel && <div className="filter-bar" role="status">Showing <b>{sel.by === 'Platform' ? venueName(sel.key) : sel.key}</b>: {rows.length} of {count(held.length, 'position')}. <button type="button" className="link" onClick={() => setSel(null)}>Clear filter</button></div>}
            {held.length === 0 ? <div className="card-b"><div className="empty"><p>No open positions{asset ? ` in ${asset}` : ''}.</p></div></div> : (
              <div className="dt-wrap"><table className="dt">
                <thead><tr>{th('market', 'Market', false)}<th scope="col">Outcome</th><th scope="col" className="r">Quantity</th><th scope="col" className="r">Cost basis</th><th scope="col" className="r" title="The latest reference price of one contract. It’s the market’s price, not a forecast by Scevia.">Mark</th>{th('value', 'Value')}{th('upl', 'Unrealized')}<th scope="col" className="r" title="Share of the marked value of open positions in the same settlement asset">Weight</th>{th('resolves', 'Resolves', false)}<th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {rows.length === 0 && <tr><td colSpan={10}><div className="empty"><p>No open positions match this filter.</p><button type="button" className="link" onClick={() => { setSel(null); setVenue('All venues') }}>Clear filters</button></div></td></tr>}
                  {rows.map(({ h, d, scope: sc }) => {
                    const exp = sc.exposure.ok ? sc.exposure.value : null
                    const w = d && exp ? exp.byEvent.rows.find((r) => r.id === d.event) : null
                    const t = h.tracked, net = t?.netUnrealized != null, pnl = net ? t!.netUnrealized : t?.grossUnrealized ?? null, ret = net ? t!.netReturn : t?.grossReturn ?? null
                    const basis = t?.feeInclusiveBasis ?? h.basis ?? t?.acquisitionNotional ?? null
                    const id = `${h.venue}|${h.account}|${h.instrument}`
                    const openIt = () => exp && setDeep({ id, scope: sc })
                    return (
                      <tr key={h.account + h.instrument} className={cx(exp && 'clickable')} tabIndex={exp ? 0 : undefined} aria-label={exp ? `${d?.title ?? 'Unmapped instrument'}: open details` : undefined} onClick={openIt} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); openIt() } }}>
                        <td className="mkt"><div className="mk"><PlatformBadge p={h.venue} /><div><b className="mk-title">{d?.title ?? 'Unmapped instrument'}</b><small>{venueName(h.venue)}{d?.category ? `, ${d.category}` : ''}{all ? `, ${assetLabel(h.asset)}` : ''}</small></div></div></td>
                        <td>{d?.outcome ? <Chip>{d.outcome}</Chip> : <span className="t3">Unavailable</span>}</td>
                        <td className="r">{h.quantity}</td>
                        <td className="r t2">{basis == null ? <span className="t3">Unknown</span> : native(basis, h.asset)}{basis != null && t?.feeInclusiveBasis == null && <small className="t3" style={{ display: 'block' }}>before fees</small>}</td>
                        <td className="r">{h.mark == null ? <span className="t3">No mark</span> : contract(h.mark, pricePlaces(h.mark), h.asset)}{h.markStatus !== 'estimated' && h.mark != null && <small className="stale" style={{ display: 'block' }}>{h.markStatus === 'stale' ? `Stale, ${instant(h.markAt)}` : h.valuationQualification.replaceAll('_', ' ')}</small>}</td>
                        <td className="r">{h.marketValue == null ? <span className="t3">Unavailable</span> : native(h.marketValue, h.asset)}</td>
                        <td className={cx('r', (num(pnl) ?? 0) < 0 ? 'loss' : (num(pnl) ?? 0) > 0 ? 'gain' : undefined)}>{pnl == null ? <span className="t3">{h.mark == null ? 'No mark' : 'Unknown basis'}</span> : <>{(num(pnl) ?? 0) > 0 ? '+' : ''}{native(pnl, h.asset)}{ret && <small style={{ display: 'block' }}>{fmtRatio(ret)}{net ? '' : ' before fees'}</small>}</>}</td>
                        <td className="r t2">{w?.weight ? fmtRatio(w.weight) : '—'}</td>
                        <td className="t2">{d?.resolvesAt ? day(d.resolvesAt) : 'No date'}</td>
                        <td className="r"><span className="row-act" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}><LiveHoldingActions manual={manualAccounts.has(h.account)} h={{ account: h.account, instrument: h.instrument, venue: h.venue, asset: h.asset, title: d?.title ?? null, market: d?.market ?? null, event: d?.event ?? null, outcome: d?.outcome ?? null, resolvesAt: d?.resolvesAt ?? null }} /></span></td>
                      </tr>
                    )
                  })}
                </tbody>
              </table></div>
            )}
            <div className="foot"><span>{all ? 'Each amount is in its own settlement asset.' : `Amounts in ${asset}.`}</span><span>Sorted by {sort.key === 'upl' ? 'unrealized' : sort.key} {sort.dir === 1 ? '↑' : '↓'}</span></div>
          </>}
          {tab === 'Recently closed' && (closed.length === 0 ? <div className="card-b"><div className="empty"><p>No closed or resolved positions{asset ? ` in ${asset}` : ''}.</p></div></div> : (
            <div className="dt-wrap"><table className="dt">
              <thead><tr><th scope="col">Market</th><th scope="col">Outcome</th><th scope="col">Status</th><th scope="col" className="r">Basis</th><th scope="col" className="r">Realized</th></tr></thead>
              <tbody>{closed.map((h) => {
                const info = closedTitles.get(h.instrument)
                const r = h.tracked?.netRealized ?? null
                return (
                  <tr key={h.account + h.instrument}>
                    <td className="mkt"><div className="mk"><PlatformBadge p={h.venue} /><div><b>{info?.title ?? 'Unnamed instrument'}</b><small>{venueName(h.venue)}, {assetLabel(h.asset)}</small></div></div></td>
                    <td>{info?.outcome ? <Chip>{info.outcome}</Chip> : <span className="t3">Unavailable</span>}</td>
                    <td className="t2">{info?.lifecycle === 'resolved' ? 'Resolved' : info?.lifecycle === 'closed' ? 'Market closed' : 'Exited'}</td>
                    <td className="r t2">{h.tracked?.feeInclusiveBasis == null ? <span className="t3">Unknown</span> : native(h.tracked.feeInclusiveBasis, h.asset)}</td>
                    <td className={cx('r', (num(r) ?? 0) < 0 ? 'loss' : (num(r) ?? 0) > 0 ? 'gain' : undefined)}>{(num(r) ?? 0) > 0 ? '+' : ''}{native(r, h.asset)}</td>
                  </tr>
                )
              })}</tbody>
            </table></div>
          ))}
          {tab === 'Activity' && (
            <div className="card-b" style={{ paddingTop: 0 }}>
              {records.state === 'ready' ? (records.items.length === 0 ? <div className="empty"><p>No transactions yet.</p></div> : records.items.map((r) => (
                <button type="button" className="list-row list-btn" key={r.key} onClick={() => setRecord(r.key)}>
                  <PlatformBadge p={r.values.venue} /><span>{r.values.type === 'buy' ? 'Bought' : r.values.type === 'sell' ? 'Sold' : r.values.type.replaceAll('_', ' ')} {r.values.quantity != null ? `${r.values.quantity} ` : ''}{records.titles.get(r.values.instrument ?? '')?.title ?? (r.values.instrument ? 'Unnamed instrument' : venueName(r.values.venue))}{r.values.amount != null ? `, ${native(String(r.values.amount), r.values.asset)}` : ''}</span><span className="r t3">{day(r.values.timestamp)}</span>
                </button>
              ))) : records.state === 'error' ? <p className="unavailable" role="status">Activity unavailable. {records.error} <button type="button" className="link" onClick={records.reload}>Try again</button></p>
                : <div aria-busy="true" aria-label="Loading activity">{[0, 1, 2].map((i) => <div key={i} className="skeleton tx-skel" />)}</div>}
              {records.state === 'ready' && <Link className="link" to="/portfolio/transactions">All transactions →</Link>}
              {record && records.state === 'ready' && (() => { const r = records.items.find((x) => x.key === record); return r ? <BackendRecordDetail r={r} title={records.titles.get(r.values.instrument ?? '')?.title ?? null} onClose={() => setRecord(null)} /> : null })()}
            </div>
          )}
          {deep && deep.scope.exposure.ok && <LivePositionDetail id={deep.id} exp={deep.scope.exposure.value} asset={deep.scope.asset} onClose={() => setDeep(null)} />}
        </Card>

        <Card id="balances" flush>
          <CardHeader title="Balances and conversion" sub="Native amounts per account, and how the reporting value was converted" info="Native amounts are the backend’s accounting replay. Conversion uses the backend’s reference rate for the reporting currency; an asset without a reference stays unconverted." />
          <div className="dt-wrap"><table className="dt">
            <thead><tr><th scope="col">Account</th><th scope="col">Asset</th><th scope="col" className="r">Cash</th><th scope="col" className="r">Portfolio value</th><th scope="col" className="r">In {rep.currency}</th><th scope="col">Reference</th><th scope="col">Opening</th></tr></thead>
            <tbody>{cash.map((c) => {
              const comp = rep.valuation?.reporting.components.find((x) => x.asset === c.asset)
              return (
                <tr key={c.venue + c.account + c.asset}>
                  <td className="mkt"><div className="mk"><PlatformBadge p={c.venue} /><div><b>{venueName(c.venue)}</b><small className="mono">{c.account}</small></div></div></td>
                  <td>{c.asset}</td><td className="r">{native(c.balance, c.asset)}</td><td className="r">{native(c.portfolioValue, c.asset)}</td>
                  <td className="r">{comp ? (v.cash.filter((x) => x.asset === c.asset).length === 1 ? reporting(num(comp.reportingValue), rep.currency) : <span className="t3" title={`${c.asset} is held in more than one account; its ${rep.currency} value is for the asset as a whole`}>{reporting(num(comp.reportingValue), rep.currency)} for all {c.asset}</span>) : rep.loading ? '…' : 'Unavailable'}</td>
                  <td className={cx('t2', comp && !comp.rate && 'stale')}>{comp ? (comp.rate ? `${comp.rate}${comp.fallback ? ', fallback' : ''}` : comp.availability) : '—'}</td>
                  <td className="t2">{c.openingInventoryAt ? day(c.openingInventoryAt) : 'Unknown'}</td>
                </tr>
              )
            })}</tbody>
          </table></div>
          <div className="foot"><span>{live.denominations.ok ? `${count(live.denominations.value.groups.length, 'native asset')}${live.denominations.value.groups.some((g) => !g.complete) ? ', some partially covered' : ''}` : 'Native asset coverage unavailable'}</span><span>Coverage: {rep.valuation?.reporting.coverage.replaceAll('_', ' ') ?? '—'}</span></div>
        </Card>
        <TransactionHistory className="tx-narrow" />
      </main>
    </div>
  )
}

const tone = (d: string | null | undefined) => { const n = num(d); return n == null ? undefined : n < 0 ? 'loss' as const : 'gain' as const }
const signed = (d: string | null | undefined, currency: string) => { const n = num(d); return n == null ? 'Unavailable' : `${n > 0 ? '+' : ''}${reporting(n, currency)}` }

/** Titles and lifecycle of closed holdings (not in the exposure, which lists open positions). */
function useClosedTitles(portfolioId: string, closed: ValuedHolding[]): Map<string, InstrumentInfo> {
  const ids = closed.map((h) => h.instrument)
  const key = portfolioId + '|' + ids.join(',')
  const [st, setSt] = useState<{ key: string; v: Map<string, InstrumentInfo> } | null>(null)
  useEffect(() => {
    if (!ids.length) return
    let on = true
    describeInstruments(ids, fetch, { portfolioId, accountOf: (i) => closed.find((h) => h.instrument === i)?.account ?? null })
      .then((v) => on && setSt({ key, v }), () => undefined)
    return () => { on = false }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return st?.key === key ? st.v : EMPTY_TITLES
}
const EMPTY_TITLES = new Map<string, InstrumentInfo>()

/** The portfolio's imported/manual account ids (manual records are allowed there; connected ones are reviewed). */
function useManualAccounts(portfolioId: string): Set<string> {
  const [ids, setIds] = useState<{ id: string; set: Set<string> } | null>(null)
  useEffect(() => {
    let on = true
    listAccounts(portfolioId).then((a) => on && setIds({ id: portfolioId, set: new Set(a.filter((x) => x.manual).map((x) => x.id)) }), () => undefined)
    return () => { on = false }
  }, [portfolioId])
  return ids?.id === portfolioId ? ids.set : EMPTY
}
const EMPTY = new Set<string>()
