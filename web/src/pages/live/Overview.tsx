/* Overview for a backend portfolio (Demo or your own): the established Overview composition (hero value and chart,
   summary, tiles, allocation, upcoming resolutions, holdings) bound to the backend's valuation, performance and
   exposure. Amounts stay in their own asset; the reporting currency uses the backend's FX reference only. */
import { LivePositionDetail } from './PositionDetail'
import { DataSourcesCard, TransactionHistory } from '../../components/PortfolioSidebar'
import { useEffect, useState } from 'react'
import { LiveHoldingActions } from '../../components/HoldingActions'
import { listAccounts } from '../../data/live/records'
import { Link } from 'react-router-dom'
import { Donut } from '../../components/charts'
import { TimeChart } from '../../components/TimeChart'
import { SectionRail, scrollToSection, useHashScroll, type RailSection } from '../../components/shell'
import { Card, CardHeader, Chip, HeroFigure, PageHead, PlatformBadge, Tile, cx } from '../../components/ui'
import { fmtRatio } from '../../lib/format'
import { count } from '../../lib/text'

import { BUCKET_LABEL, LiveNotices, QUALITY, Unavailable, contract, instant, native, num, pricePlaces, reasonText, reporting, useAsset, useEventNames, useLive, useReportingValuation, venueName , day, axis } from './common'

const RAIL: RailSection[] = [
  { id: 'summary', label: 'Summary', icon: 'home' },
  { id: 'breakdown', label: 'Allocation & schedule', icon: 'pie', children: [{ id: 'allocation', label: 'Allocation' }, { id: 'upcoming', label: 'Upcoming resolutions' }] },
  { id: 'holdings', label: 'Holdings', icon: 'list' },
  { id: 'balances', label: 'Balances & conversion', icon: 'table' },
]
const COLORS = ['var(--color-data-1)', 'var(--color-data-2)', 'var(--color-data-3)', 'var(--color-data-4)', 'var(--color-data-5)', 'var(--color-data-6)']

export default function LiveOverview() {
  useHashScroll()
  const live = useLive()
  const { scope, control } = useAsset(live)
  const rep = useReportingValuation(live)
  const v = live.valuation
  const asset = scope?.asset ?? v.cash[0]?.asset ?? ''
  const perf = scope?.performance.ok ? scope.performance.value : null
  const exp = scope?.exposure.ok ? scope.exposure.value : null
  const names = useEventNames(exp)
  const [hot, setHot] = useState<string | null>(null)
  const [deep, setDeep] = useState<string | null>(null)
  const cash = v.cash.filter((c) => c.asset === asset)
  const total = rep.valuation?.reporting.completeValue ?? null
  // Without a supported complete value, the eligible marked holdings are still a known value: shown as such, never as
  // the portfolio's value, and cash is never assumed to be zero.
  const tracked = rep.valuation?.reporting.trackedHoldings ?? null
  const trackedValue = total == null ? tracked?.completeValue ?? tracked?.knownSubtotal ?? null : null
  const heroTitle = total != null ? 'Portfolio value' : trackedValue != null ? (tracked?.completeValue != null ? 'Tracked holdings value' : 'Known holdings value') : 'Portfolio value'
  const cashUnknown = v.cash.some((c) => c.balance == null)
  // Holdings: the valuation's reconstructed holdings (they exist even when exposure can't be computed), described by
  // the exposure rows when available. Identity is account + canonical instrument.
  const described = new Map((exp?.instruments ?? []).map((i) => [i.account + '|' + i.instrument, i]))
  const held = v.holdings.filter((h) => h.asset === asset && (num(h.quantity) ?? 0) > 0).map((h) => ({ h, d: described.get(h.account + '|' + h.instrument) ?? null }))
  const manualAccounts = useManualAccounts(live.portfolioId)
  const component = rep.valuation?.reporting.components.find((c) => c.asset === asset)
  // The assets whose reference is missing are what make the all-asset total unavailable; name those, not the selected
  // asset when its own reference is fine (an identity or available reference).
  const missingRefs = (rep.valuation?.reporting.components ?? []).filter((c) => c.availability !== 'identity' && c.availability !== 'available').map((c) => c.asset).filter((a, i, all) => all.indexOf(a) === i)
  // The asset's total across its accounts is the backend's denomination group value (never summed here).
  const group = live.denominations.ok ? live.denominations.value.groups.find((g) => g.asset === asset) ?? null : null
  const nativeTotal = group ? (group.complete ? group.value : null) : cash.length === 1 ? cash[0].portfolioValue : null
  const open = exp?.instruments.filter((i) => i.lifecycle === 'open') ?? []
  const slices = (exp?.byEvent.rows ?? []).map((r, i) => ({ key: r.id, label: names.get(r.id) ?? 'Unmapped event', value: num(r.knownValue) ?? 0, weight: r.weight, raw: r.knownValue, color: COLORS[i % COLORS.length] }))
  const soon = exp?.timeline?.buckets.filter((b) => b.positions > 0 && b.bucket !== 'unknown') ?? []
  const history = (perf?.history ?? []).map((p) => ({ t: p.asOf, v: num(p.value) }))
  // The backend's mark states are `estimated` (a current reference), `stale` and `unavailable`.
  const marks = { observed: open.filter((i) => i.markStatus === 'estimated').length, stale: open.filter((i) => i.markStatus === 'stale').length, none: open.filter((i) => i.mark == null).length }
  // Positions by scheduled date (catalog hints), soonest first; the bucket each falls in comes from the backend.
  const dated = open.filter((i) => i.resolvesAt).sort((a, b) => a.resolvesAt!.localeCompare(b.resolvesAt!))
  const bucketOf = new Map((scope?.exposure.ok ? scope.exposure.value.timeline?.buckets ?? [] : []).flatMap((b) => b.instrumentIds.map((id) => [id, b.bucket] as const)))
  const estimated = perf?.history.some((p) => p.quality === 'carry_forward_reference_estimate')

  return (
    <div className="shell">
      <SectionRail title="Overview" sections={RAIL}>
        <DataSourcesCard>
          {[...new Set(v.cash.map((c) => c.venue))].map((venue) => <div className="row" key={venue}><PlatformBadge p={venue} />{venueName(venue)}<span>{day(v.asOf, { month: 'short', day: 'numeric' })}</span></div>)}
        </DataSourcesCard>
        <TransactionHistory />
      </SectionRail>
      <main>
        <PageHead anchor={false} title="Portfolio overview" caption={control ? `${asset} holdings` : undefined} actions={control} />
        <LiveNotices live={live} scope={scope} />

        <div className="grid g-21 ov-hero anchor" id="summary">
          <div className="card hero-card">
            <div className="card-h"><h3>{heroTitle}</h3></div>
            <div className="card-b">
              <div className="hero-top">
                <div>
                  <div className="caps">In {rep.currency}</div>
                  <div style={{ marginTop: 'var(--space-2)' }}>
                    {total != null ? <HeroFigure value={num(total)!} currency={rep.currency} exact />
                      : trackedValue != null ? <HeroFigure value={num(trackedValue)!} currency={rep.currency} exact />
                      : <div className="hero-fig t3" role="status">{rep.loading ? '…' : 'Unavailable'}</div>}
                  </div>
                  <div className="hero-sub">
                    <span>{nativeTotal ? <>{native(nativeTotal, asset)} in {asset}. </> : null}Valued {instant(v.asOf)}. Not transferable at this value.</span>
                  </div>
                  {total == null && trackedValue != null && <p className="t3" role="status">Holdings with a current reference{tracked?.completeValue == null ? ' (some holdings have none and aren’t included)' : ''}. {cashUnknown ? 'Cash isn’t known yet, so this isn’t the whole account’s value.' : 'Cash isn’t included.'}</p>}
                  {total == null && trackedValue == null && !rep.loading && <p className="stale" role="status">{rep.failed ? `The ${rep.currency} valuation couldn’t be read.` : missingRefs.length ? `No ${rep.currency} reference for ${missingRefs.join(', ')}, so the value of all assets in ${rep.currency} is unavailable. Amounts are shown in ${asset}.` : `No ${rep.currency} reference for ${component?.asset ?? asset} (${component?.availability ?? 'missing'}). Amounts are shown in ${asset}.`}</p>}
                  {component?.rate && <p className="t3 hero-ref">1 {component.asset} = {component.rate} {rep.currency}{component.sources.length ? `, ${component.sources.join(', ').replaceAll('_', ' ')}` : ''}{component.rateAsOf ? `, observed ${instant(component.rateAsOf)}` : ''}{component.fallback ? ' (fallback source)' : ''}</p>}
                  {rep.moved && <p className="stale" role="status">The backend’s figures changed since this page loaded. Refresh to read them together.</p>}
                </div>
              </div>
              <div className="hero-chart">
                {history.length > 1
                  ? <TimeChart label={`Portfolio value in ${asset}, ${day(history[0].t)} to ${day(history[history.length - 1].t)}`} h={200} includeZero={false}
                      series={[{ id: 'value', label: 'Value', color: 'var(--color-gain-fg)', points: history, area: 0.12 }]} yFmt={axis}
                      readout={(t) => { const p = perf!.history.find((h) => h.asOf === t); return p && <><div className="t3">{instant(t)}</div><b>{native(p.value, asset)}</b>{p.quality !== 'reconstructed_selected_value' && <div className="t3">{QUALITY[p.quality]}</div>}</> }} />
                  : scope && !scope.performance.ok ? <Unavailable r={scope.performance} what="Value history" /> : <p className="unavailable">Value history needs at least two valuations.</p>}
                {estimated && <p className="t3">Some points are estimates: marks were carried forward from earlier references.</p>}
              </div>
            </div>
          </div>
          <div className="card ov-summary">
            <CardHeader title="Summary" sub={`As of ${instant(v.asOf)}`} />
            <div className="card-b" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
              <p className="summary" style={{ fontSize: 'var(--font-size-md)' }}>
                {cash.length ? <>{nativeTotal != null ? <>{native(nativeTotal, asset)} in {asset}: </> : null}{cash.map((c, i) => <span key={c.account}>{i ? (i === cash.length - 1 ? ' and ' : ', ') : ''}<b>{native(c.balance, asset)}</b>{cash.length > 1 ? ` (${venueName(c.venue)})` : ''}</span>)} cash{exp ? <> and <b>{native(exp.byEvent.denominator, asset)}</b> marked across {count(open.length, 'open position')}</> : ''}{nativeTotal == null ? `; the total in ${asset} is unavailable` : ''}.</> : <>No {asset} balance in the valuation.</>}
                {soon.length > 0 && (() => { const n = soon.reduce((k, b) => k + b.positions, 0)
                  return <> {count(n, 'position')} {soon.length === 1 ? `${n === 1 ? 'is' : 'are'} scheduled ${BUCKET_LABEL[soon[0].bucket].toLowerCase()}` : `${n === 1 ? 'has a' : 'have'} scheduled date${n === 1 ? '' : 's'}`}.</> })()}
                </p>
              <ul className="changes">
                {exp && <li><span className="ic" style={{ background: marks.stale ? 'var(--color-warn-bg)' : 'var(--color-bg-raised)', color: marks.stale ? 'var(--color-warn-fg)' : 'var(--color-text-secondary)' }}>{marks.stale ? '!' : '✓'}</span>
                  <div><b>{marks.observed} of {count(open.length, 'mark')}</b> current at the cutoff (indicative references){marks.stale ? `, ${marks.stale} stale` : ''}{marks.none ? `, ${marks.none} unavailable` : ''}.<br /><Link to="/risk#liquidity">See order books in Risk →</Link></div></li>}
                {perf && <li><span className="ic" style={{ background: (num(perf.ending.gain) ?? 0) < 0 ? 'var(--color-loss-bg)' : 'var(--color-gain-bg)', color: (num(perf.ending.gain) ?? 0) < 0 ? 'var(--color-loss-fg)' : 'var(--color-gain-fg)' }}>{(num(perf.ending.gain) ?? 0) < 0 ? '▼' : '▲'}</span>
                  <div>Investment gain since {day(perf.from)}: <b className={(num(perf.ending.gain) ?? 0) < 0 ? 'loss' : 'gain'}>{perf.ending.gain == null ? 'unavailable' : `${(num(perf.ending.gain) ?? 0) > 0 ? '+' : ''}${native(perf.ending.gain, asset)}`}</b>{perf.ending.quality === 'carry_forward_reference_estimate' ? ', an estimate' : ''}.<br /><Link to="/analytics#performance">Analyze in Analytics →</Link></div></li>}
                <li><span className="ic" style={{ background: 'var(--color-bg-raised)', color: 'var(--color-text-secondary)' }}>⇄</span>
                  <div>{total != null ? <>Reported in {rep.currency} with the backend’s {asset} reference.</> : <>No {rep.currency} reference for {asset}, so amounts stay in {asset}.</>}<br /><button type="button" className="link" onClick={() => scrollToSection('balances')}>See balances and conversion</button></div></li>
              </ul>
            </div>
          </div>
        </div>

        <div className="tiles">
          <Tile label="Cash" info="Cash per account from the backend’s accounting replay. Without an opening balance it stays unknown, never 0." value={cash.length === 1 ? (cash[0].balance == null ? 'Unknown' : native(cash[0].balance, asset)) : count(cash.length, 'account')} foot={cash.map((c) => `${venueName(c.venue)}`).join(', ') || 'No account'} />
          <Tile label="Marked exposure" info="Open positions at their latest mark (the backend’s known marked value). Unmarked positions are excluded and counted." value={exp ? native(exp.byEvent.denominator, asset) : 'Unavailable'} foot={exp ? (exp.unmarkedPositions == null ? 'Unmarked count unavailable' : exp.unmarkedPositions ? `${count(exp.unmarkedPositions, 'position')} without a mark` : 'Every open position has a mark') : undefined} />
          <Tile label="Open positions" info="Instruments with a non-zero quantity in this asset." value={exp ? String(open.length) : 'Unavailable'} foot={exp == null ? undefined : exp.pendingEntitlements == null ? 'Pending entitlements unavailable' : exp.pendingEntitlements ? count(exp.pendingEntitlements, 'pending entitlement') : 'No pending entitlements'} />
          <Tile label="Maximum drawdown" info="Largest fall from a previous peak of the portfolio value in the period, from the backend." value={perf ? fmtRatio(perf.maximumDrawdown.value) : 'Unavailable'} tone={(perf?.maximumDrawdown.value?.value ?? 0) < 0 ? 'loss' : undefined} foot={perf ? (perf.maximumDrawdown.value ? <>{perf.maximumDrawdown.quality === 'carry_forward_reference_estimate' ? 'Estimate, ' : ''}since {day(perf.from)}</> : reasonText(perf.maximumDrawdown.reason)) : undefined} />
          <Tile label="Time-weighted return" info="Return that removes the effect of deposits and withdrawals, from the backend." value={perf ? fmtRatio(perf.twr.value) : 'Unavailable'} foot={perf ? (perf.twr.value ? `Since ${day(perf.from)}` : reasonText(perf.twr.reason)) : undefined} />
        </div>

        <div className="grid g-21 ov-break anchor" id="breakdown">
          <Card id="allocation" className="fill">
            <CardHeader title="Allocation" sub={`Open positions by marked value, ${asset}`} info="Weights are the backend’s known marked value of each event ÷ the known marked total. Unmapped and unmarked holdings are excluded and counted." />
            <div className="card-b alloc">
              {!exp ? <div style={{ gridColumn: '1 / -1' }}>{scope && <Unavailable r={scope.exposure} what="Allocation" />}</div>
                : !slices.length ? <div className="empty" style={{ gridColumn: '1 / -1' }}><p>No marked open positions in {asset}.</p></div> : <>
                <Donut size={208} thickness={20} parts={slices.map((s) => ({ key: s.key, value: s.value, color: s.color }))} active={hot} onHover={setHot}
                  center={(() => { const c = slices.find((s) => s.key === hot); return <div><b>{c ? native(c.raw, asset) : native(exp.byEvent.denominator, asset)}</b><span className="t3" style={{ fontSize: 'var(--font-size-xs)' }}>{c ? `${c.label}, ${fmtRatio(c.weight, 0)}` : count(slices.length, 'event')}</span></div> })()} />
                <div role="list" aria-label={`Allocation by event, ${asset}`}>
                  {slices.map((s) => (
                    <div role="listitem" key={s.key} className="al-row" style={{ opacity: hot && hot !== s.key ? 0.5 : 1 }} onPointerEnter={() => setHot(s.key)} onPointerLeave={() => setHot(null)}>
                      <i style={{ background: s.color }} /><span>{s.label}</span><span className="al-bar" aria-hidden="true"><b style={{ width: `${(s.weight?.value ?? 0) * 100}%`, background: s.color }} /></span><span>{native(s.raw, asset)}</span><span className="t3 r">{fmtRatio(s.weight, 0)}</span>
                    </div>
                  ))}
                  {exp.byEvent.coverage.unmappedHoldings > 0 && <p className="stale">{count(exp.byEvent.coverage.unmappedHoldings, 'holding')} without event metadata ({native(exp.byEvent.coverage.unmappedKnownValue, asset)}) excluded.</p>}
                </div>
              </>}
            </div>
          </Card>
          <Card id="upcoming" className="fill">
            <CardHeader title="Upcoming resolutions" info="Scheduled dates from the event catalog. They’re schedule hints, not verified resolution times." right={<Link className="btn btn-sm btn-ghost" to="/risk#calendar">Full schedule →</Link>} />
            <div className="card-b">
              {!exp ? scope && <Unavailable r={scope.exposure} what="Schedule" />
                : !dated.length ? <div className="empty"><p>No open positions with a scheduled date.</p></div>
                : dated.slice(0, 4).map((i) => (
                  <div className="tl-row" key={i.account + i.instrument}>
                    <div className="date"><b>{day(i.resolvesAt, { day: 'numeric' })}</b><span>{day(i.resolvesAt, { month: 'short' })}</span></div>
                    <div className="t">{i.title ?? 'Unmapped instrument'}<small>{i.outcome ?? 'Outcome unavailable'} on {venueName(i.venue)}, {BUCKET_LABEL[bucketOf.get(i.instrument) ?? 'unknown'].toLowerCase()}</small></div>
                    <span>{native(i.knownMarketValue, asset)}</span>
                  </div>
                ))}
              {dated.length > 4 && <p className="t3">{count(dated.length - 4, 'more position')} in the full schedule.</p>}
              {exp?.timeline?.undated != null && exp.timeline.undated > 0 && <p className="t3">{count(exp.timeline.undated, 'position')} without a scheduled date.</p>}
            </div>
          </Card>
        </div>

        <Card id="holdings" flush>
          <CardHeader title={`Open positions (${held.length})`} sub={`${asset}, valued ${instant(v.asOf)}`} info="Cost basis includes known buy fees. Unrealized P&L and return compare the marked value with the basis of the tracked holding; they don’t need cash history. Without a known fee they’re shown before fees." />
          {held.length === 0 ? <div className="card-b"><div className="empty"><p>No open positions in {asset}.</p></div></div> : (
            <div className="dt-wrap"><table className="dt">
              <thead><tr><th scope="col">Market</th><th scope="col">Outcome</th><th scope="col" className="r">Quantity</th><th scope="col" className="r">Cost basis</th><th scope="col" className="r" title="The latest reference price of one contract. It’s the market’s price, not a forecast by Scevia.">Mark</th><th scope="col" className="r">Value</th><th scope="col" className="r">Unrealized</th><th scope="col" className="r">Weight</th><th scope="col">Resolves</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {held.map(({ h, d }) => {
                  const w = d && exp ? exp.byEvent.rows.find((r) => r.id === d.event) : null
                  const t = h.tracked, net = t?.netUnrealized != null, pnl = net ? t!.netUnrealized : t?.grossUnrealized ?? null, ret = net ? t!.netReturn : t?.grossReturn ?? null
                  const basis = t?.feeInclusiveBasis ?? h.basis ?? t?.acquisitionNotional ?? null
                  return (
                    <tr key={h.account + h.instrument}>
                      <td className="mkt"><div className="mk"><PlatformBadge p={h.venue} /><div>{exp ? <button type="button" className="link mk-title" onClick={() => setDeep(`${h.venue}|${h.account}|${h.instrument}`)}><b>{d?.title ?? 'Unmapped instrument'}</b></button> : <b>{d?.title ?? 'Unmapped instrument'}</b>}<small>{venueName(h.venue)}{d?.category ? `, ${d.category}` : ''}</small></div></div></td>
                      <td>{d?.outcome ? <Chip>{d.outcome}</Chip> : <span className="t3">Unavailable</span>}</td>
                      <td className="r">{h.quantity}</td>
                      <td className="r t2">{basis == null ? <span className="t3">Unknown</span> : native(basis, asset)}{basis != null && t?.feeInclusiveBasis == null && <small className="t3" style={{ display: 'block' }}>before fees</small>}</td>
                      <td className="r">{contract(h.mark, pricePlaces(h.mark), asset)}{h.markStatus !== 'estimated' && h.mark != null && <small className="stale" style={{ display: 'block' }}>{h.markStatus === 'stale' ? `Stale, ${instant(h.markAt)}` : h.valuationQualification.replaceAll('_', ' ')}</small>}</td>
                      <td className="r">{native(h.marketValue, asset)}</td>
                      <td className={cx('r', (num(pnl) ?? 0) < 0 ? 'loss' : (num(pnl) ?? 0) > 0 ? 'gain' : undefined)}>{pnl == null ? <span className="t3">{h.mark == null ? 'No mark' : 'Unknown basis'}</span> : <>{(num(pnl) ?? 0) > 0 ? '+' : ''}{native(pnl, asset)}{ret && <small style={{ display: 'block' }}>{fmtRatio(ret)}{net ? '' : ' before fees'}</small>}</>}</td>
                      <td className="r t2" title="This position’s event share of known marked value">{w ? fmtRatio(w.weight) : '—'}</td>
                      <td className="t2">{d?.resolvesAt ? day(d.resolvesAt, { month: 'short', day: 'numeric', year: 'numeric' }) : 'No date'}</td>
                      <td className="r"><LiveHoldingActions manual={manualAccounts.has(h.account)} h={{ account: h.account, instrument: h.instrument, venue: h.venue, asset: h.asset, title: d?.title ?? null, market: d?.market ?? null, event: d?.event ?? null, outcome: d?.outcome ?? null, resolvesAt: d?.resolvesAt ?? null }} /></td>
                    </tr>
                  )
                })}
              </tbody>
            </table></div>
          )}
          {deep && exp && <LivePositionDetail id={deep} exp={exp} asset={asset} onClose={() => setDeep(null)} />}
        </Card>

        <Card id="balances" flush>
          <CardHeader title="Balances and conversion" sub="Native amounts per account, and how the reporting value was converted" info="Native amounts are the backend’s accounting replay. Conversion uses the backend’s reference rate for the reporting currency; an asset without a reference stays unconverted." />
          <div className="dt-wrap"><table className="dt">
            <thead><tr><th scope="col">Account</th><th scope="col">Asset</th><th scope="col" className="r">Cash</th><th scope="col" className="r">Portfolio value</th><th scope="col" className="r">In {rep.currency}</th><th scope="col">Reference</th><th scope="col">Opening</th></tr></thead>
            <tbody>{v.cash.map((c) => {
              const comp = rep.valuation?.reporting.components.find((x) => x.asset === c.asset)
              return (
                <tr key={c.venue + c.account + c.asset}>
                  <td className="mkt"><div className="mk"><PlatformBadge p={c.venue} /><div><b>{venueName(c.venue)}</b><small className="mono">{c.account}</small></div></div></td>
                  <td>{c.asset}</td><td className="r">{native(c.balance, c.asset)}</td><td className="r">{native(c.portfolioValue, c.asset)}</td>
                  <td className="r">{comp ? reporting(v.cash.filter((x) => x.asset === c.asset).length === 1 ? num(comp.reportingValue) : null, rep.currency) : rep.loading ? '…' : 'Unavailable'}</td>
                  <td className={cx('t2', comp && !comp.rate && 'stale')}>{comp ? (comp.rate ? `${comp.rate}${comp.fallback ? ', fallback' : ''}` : comp.availability) : '—'}</td>
                  <td className="t2">{c.openingInventoryAt ? day(c.openingInventoryAt, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Unknown'}</td>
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
