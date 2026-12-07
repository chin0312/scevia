import { useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Icon } from '../components/Icon'
import { useWidth } from '../components/charts'
import { useDetails } from '../components/details'
import { handoffPath } from '../lib/handoff'
import { InfoTip, Modal, useToast } from '../components/overlays'
import { SectionRail, useHashScroll, type RailSection } from '../components/shell'
import { Button, Callout, Card, CardHeader, Chip, Legend, PageHead, PlatformBadge, Seg, Tabs, Tile, cx } from '../components/ui'
import { CAT_COLOR, PLATFORM_NAME } from '../data/labels'
import { PROVENANCE_TEXT, REL_TEXT, type RelClass } from '../data/relations'
import { MAX_JOINT_EVENTS, addDays, fmtDate, outcomeLabel, rangeIssue, settlementRange, type EventExposure } from '../lib/finance'
import { count, sentences } from '../lib/text'
import { fmt, kfmt, pct, sfmt } from '../lib/format'
import { useSettings } from '../lib/settings'
import { useFinance } from '../lib/financeContext'
import { DataIssues } from '../components/Workspace'
import { concentration, knownSubtotal, pathContributions, pathSummary, resolutionBuckets } from '../lib/analytics'
import { accountName } from '../lib/useWorkspace'
import { HELP } from '../lib/help'
import { ConcentrationCurve, ScheduledCurve, SettlementRange } from './risk/visuals'
import { OverlapCard } from './risk/overlap'
import { categoryLabel, orderCategories, venueName, venuesOf } from '../data/venues'

const RAIL: RailSection[] = [
  { id: 'summary', label: 'Exposure summary', icon: 'home' },
  { id: 'exposure', label: 'Exposure', icon: 'bars', children: [{ id: 'conc', label: 'Concentration' }, { id: 'curve', label: 'Concentration profile' }] },
  { id: 'settlement-area', label: 'Settlement analysis', icon: 'table', children: [{ id: 'settlement', label: 'Settlement outcomes' }, { id: 'ladder', label: 'Downside ladder' }, { id: 'rel', label: 'Event relationships' }, { id: 'payoffs', label: 'Outcome payoffs' }] },
  { id: 'overlap', label: 'Overlap and relationships', icon: 'compare' },
  { id: 'calendar', label: 'Resolution and capital timing', icon: 'cal' },
]

/** Largest capital resolving inside any 7-day window within `days`. */
function busiestWeek(exps: EventExposure[], days = 90) {
  const near = exps.filter((e) => e.days <= days)
  let best = { cost: 0, loss: 0, from: '', to: '', n: 0 }
  for (const e of near) {
    const inWin = near.filter((x) => x.resolves >= e.resolves && x.resolves <= addDays(e.resolves, 6))
    const cost = inWin.reduce((a, x) => a + x.cost, 0)
    if (cost > best.cost) best = { cost, loss: inWin.reduce((a, x) => a + x.maxLoss, 0), from: e.resolves, to: inWin.reduce((m, x) => (x.resolves > m ? x.resolves : m), e.resolves), n: inWin.length }
  }
  return best
}

export default function Risk() {
  const { ACCOUNTS, TODAY, account, baseHoldings, exposures, positionsFor, settlementRangeFor, sourceRelations, overlapOf } = useFinance()
  const ov = useMemo(() => overlapOf('all'), [overlapOf])
  useHashScroll()
  const nav = useNavigate()
  const toast = useToast()
  const [params] = useSearchParams()
  const focus = params.get('event')
  // Factual risk uses source relationships only; hypothetical constraints live in scenarios and never reach here.
  const rels = useMemo(() => sourceRelations(), [])
  const details = useDetails()
  const [groupBy, setGroupBy] = useState<'By event' | 'By category' | 'By platform' | 'By account'>('By event')
  const [basis, setBasis] = useState<'Cost basis' | 'Market value'>('Cost basis')
  const [pathView, setPathView] = useState<'Worst case' | 'Best case'>('Worst case')
  const [concSort, setConcSort] = useState<'Largest first' | 'A to Z'>('Largest first')
  const { settings, update } = useSettings()
  const limit = settings.guardrail, setLimit = (v: number) => update({ guardrail: v })
  const [editLimit, setEditLimit] = useState<number | null>(null)
  const [filter, setFilter] = useState<'All events' | 'Next 30 days' | 'Above limit'>('All events')
  const [hotStep, setHotStep] = useState<number | null>(null)
  const [hotCal, setHotCal] = useState<string | null>(null)
  const [range, setRange] = useState<'90 days' | '12 months'>('90 days')

  const acct = account('all')
  const exps = useMemo(() => exposures('all'), [])
  const committed = acct.committed
  const relationOf = (id: string): RelClass | null => {
    if (exps.find((e) => e.event.id === id)!.positions.length > 1) return 'equivalent'
    for (const r of rels) if (r.a === id || r.b === id) return r.cls
    return null
  }
  // The same groups on either basis: cost (capital committed) or market value (shares × latest mark). A position
  // without a usable value is counted as missing, never as zero.
  const groups = useMemo(() => {
    // Known subtotal on the chosen basis: missing or nonfinite values are counted, never summed or treated as zero.
    // A group with no known value has no amount (null), which is different from a confirmed zero.
    const make = (key: string, name: string, ps: ReturnType<typeof positionsFor>) => {
      const st = knownSubtotal(ps.map((p) => (basis === 'Cost basis' ? p.cost : p.value)))
      return { key, name, cost: ps.reduce((a, p) => a + p.cost, 0), amt: st.missing === ps.length ? null : st.value, missing: st.missing, platforms: [...new Set(ps.map((p) => p.platform))], ids: ps.map((p) => p.id) }
    }
    const all = positionsFor('all')
    const list = groupBy === 'By event' ? exps.map((e) => make(e.event.id, e.event.name, e.positions))
      : groupBy === 'By account' ? [...new Set(all.map((p) => p.accountId))].map((id) => make(id, accountName(id), all.filter((p) => p.accountId === id)))
      : (groupBy === 'By category' ? orderCategories(all.map((p) => p.category)) : venuesOf(ACCOUNTS)).map((k) => make(k, groupBy === 'By category' ? k : PLATFORM_NAME[k], all.filter((p) => (groupBy === 'By category' ? categoryLabel(p.category) === k : p.platform === k))))
    return list.filter((g) => g.ids.length > 0).sort((a, b) => (concSort === 'A to Z' ? a.name.localeCompare(b.name) : (b.amt ?? -1) - (a.amt ?? -1)))
  }, [groupBy, exps, basis, concSort])
  const denom = basis === 'Cost basis' ? committed : groups.reduce((a, g) => a + (g.amt ?? 0), 0)
  const shareOfBasis = (v: number) => (denom > 0 ? (v / denom) * 100 : 0)
  const conc = concentration(groups.map((g) => ({ value: g.amt })))
  const unitNoun = groupBy === 'By event' ? 'event' : groupBy === 'By category' ? 'category' : groupBy === 'By platform' ? 'platform' : 'account'
  const groupLimit = basis === 'Market value' ? 101 : groupBy === 'By event' ? limit : groupBy === 'By category' ? 40 : 100
  // Shares of committed capital; only shown when something is committed (an empty portfolio has no shares, not 0%).
  const shareOf = (c: number) => (committed > 0 ? (c / committed) * 100 : 0)
  const scale = Math.max(32, Math.ceil(Math.max(0, ...groups.map((g) => shareOfBasis(g.amt ?? 0))) / 10) * 10 + 4)
  const top = exps[0]
  const over = exps.filter((e) => shareOf(e.cost) > limit)
  const top3 = exps.slice(0, 3).reduce((a, e) => a + e.cost, 0)
  // Downside uses each event's worst settlement (opposing holdings offset), ordered by that loss.
  const byLoss = [...exps].sort((a, b) => b.maxLoss - a.maxLoss)
  const top3Loss = byLoss.slice(0, 3).reduce((a, e) => a + e.maxLoss, 0)
  const rows = exps.filter((e) => filter === 'All events' || (filter === 'Next 30 days' ? e.days <= 30 : shareOf(e.cost) > limit))
  const ladder = byLoss.reduce<number[]>((a, e) => [...a, (a.at(-1) ?? 0) + e.maxLoss], [])
  const ladderMax = Math.max(10000, Math.ceil((ladder.at(-1) ?? 0) / 10000) * 10000)
  const ladderTicks = Array.from({ length: ladderMax / 10000 + 1 }, (_, i) => i * 10000)
  const [ladderRef, LW] = useWidth<HTMLDivElement>(480)
  const poScale = Math.max(1, ...exps.flatMap((e) => [Math.abs(e.pnl.YES), Math.abs(e.pnl.NO)]))
  const soon = exps.filter((e) => e.days <= 30)
  const week = busiestWeek(exps)

  // Portfolio scope: always every holding. Table scope: only the filtered rows. Both exclude impossible joint outcomes.
  const portfolio = settlementRange(Object.values(baseHoldings()), rels)
  const issue = portfolio ? null : rangeIssue([...new Set(Object.values(baseHoldings()).filter((h) => h.shares > 0).map((h) => h.eventId))], rels)
  const shownIds = new Set(rows.map((e) => e.event.id))
  const table = settlementRangeFor([...shownIds], rels)
  // The headline uses the same worst path and the same holdings as the detailed settlement report: the change from
  // today's value compares only holdings with a settlement rule against their own marks, and says when that is partial.
  const worst = portfolio ? pathSummary(Object.values(baseHoldings()), portfolio.argmin) : null
  // Source relationships between held events, grouped by their note (e.g. one annotation covering several pairs).
  const relGroups = useMemo(() => {
    const groups = new Map<string, { key: string; title: string; cls: RelClass; provenance: (typeof rels)[number]['provenance']; ids: Set<string> }>()
    for (const r of rels) {
      if (!exps.some((e) => e.event.id === r.a) || !exps.some((e) => e.event.id === r.b) || r.cls === 'unknown') continue
      const key = `${r.cls}|${r.provenance}|${r.note ?? `${r.a}-${r.b}`}`
      const g = groups.get(key) ?? { key, title: r.note ?? 'Related events', cls: r.cls, provenance: r.provenance, ids: new Set<string>() }
      g.ids.add(r.a); g.ids.add(r.b); groups.set(key, g)
    }
    return [...groups.values()].map((g) => ({ ...g, events: exps.filter((e) => g.ids.has(e.event.id)) }))
  }, [rels, exps])
  const openEvent = (id: string) => details.open({ kind: 'event', id, scope: 'all' })
  // Explicit hand-off of the holdings behind the rows shown; the Lab confirms the scenario and which of them to add.
  const stressIds = rows.flatMap((e) => e.positions.map((p) => p.id))
  const stressTest = () => nav(handoffPath(stressIds, `Outcome payoffs in Risk (${filter.toLowerCase()})`))
  const na = 'Unavailable'

  return (
    <div className="shell">
      <SectionRail title="Risk" sections={RAIL}>
        <div className="rail-extra"><h6 className="caps" style={{ paddingLeft: 'var(--space-3)', marginBottom: 'var(--space-2)' }}>Limits</h6>
          <ol>
            <li><a href="#conc" onClick={(e) => { e.preventDefault(); setEditLimit(limit) }}><Icon name="shield" />Event ≤ {limit}%<span className="count">edit</span></a></li>
          </ol>
        </div>
      </SectionRail>

      <main>
        <PageHead caption={`${count(acct.openCount, 'position')} across ${count(exps.length, 'event')}`} title="Portfolio risk"
          actions={<><Seg label="Group by" options={['By event', 'By category', 'By platform', 'By account'] as const} value={groupBy} onChange={setGroupBy} /><Button variant="primary" onClick={stressTest} disabled={stressIds.length === 0} title={`Choose a scenario and which of the ${count(stressIds.length, 'position')} behind the payoff table to add`}><Icon name="flask" size={15} />Stress-test in Lab…</Button></>} />
        <DataIssues denominations={ACCOUNTS.map((a) => a.denomination)} />
        {exps.length === 0 && <Callout icon="info">No open positions in the selected sources, so there is no event exposure to analyse. This is an empty portfolio, not missing data.</Callout>}
        <p className="summary">You have <b>{fmt(committed)}</b> committed across {count(exps.length, 'event')}. {over.length > 0
          ? <><b>{over.length === 1 ? 'One event' : `${count(over.length, 'event')}`}</b> ({over.map((e) => e.event.short).join(', ')}) {over.length === 1 ? 'is' : 'are'} above your <button type="button" className="link" onClick={() => setEditLimit(limit)}>{limit}% limit</button>.</>
          : <>No event is above your <button type="button" className="link" onClick={() => setEditLimit(limit)}>{limit}% limit</button>.</>} If your three most exposed events all settled against you, you’d lose <b className="loss">{sfmt(-top3Loss)}</b> {acct.totalValue > 0 && <> ({pct((top3Loss / acct.totalValue) * 100, 0)} of portfolio value)</>}.{week.n > 1 && <> <b>{fmt(week.cost)}</b> resolves within one week ({fmtDate(week.from)}–{fmtDate(week.to)}).</>}</p>

        <div className="tiles">
          <Tile label="Capital committed" info="Acquisition cost at risk: cost basis of open positions, fees included. Their current value is shown below and moves with market prices." value={fmt(committed)} foot={`Worth ${fmt(acct.positionsValue)} at current prices`} />
          <Tile label="Worst-case settlement P&L" info={HELP.worstCase} value={worst ? sfmt(worst.pnl) : na} tone={worst ? 'loss' : undefined}
            foot={worst ? sentences(worst.change == null ? 'Change from today’s value unavailable: a holding has no current price' : `${sfmt(worst.change)} from today’s value`, !worst.complete && `Partial: ${count(worst.unsupported, 'holding')} without a supported settlement rule not included`)
              : issue === 'too-many-events' ? `More than ${MAX_JOINT_EVENTS} events to check every combination` : issue === 'no-feasible-outcome' ? 'Recorded relationships leave no possible outcome' : 'Not available for this portfolio'} />
          <Tile label="Largest single event" info="Capital committed to one event (the same outcome across platforms counts once) ÷ total committed." value={top ? pct(shareOf(top.cost)) : 'None'} tone={top && shareOf(top.cost) > limit ? 'warn' : undefined} foot={top ? `${top.event.short}, ${shareOf(top.cost) > limit ? `above your ${limit}% limit` : `within your ${limit}% limit`}` : 'No open positions'} />
          <Tile label="Top-3 concentration" info="Share of committed capital in your three largest events." value={pct(shareOf(top3), 0)} foot={`${fmt(top3)} of capital committed`} />
          <Tile label="Resolving within 30 days" info="Capital committed to events that resolve within 30 days." value={fmt(soon.reduce((a, e) => a + e.cost, 0))} foot={soon.length ? `${count(soon.length, 'event')}, first on ${fmtDate([...soon].sort((a, b) => a.days - b.days)[0].resolves)}` : 'None'} />
        </div>

        {/* One exposure panel: shared controls and stats, then the breakdown beside its cumulative profile. */}
        <div className="anchor" id="exposure">
          <Card id="conc">
            <CardHeader title={`${groupBy.replace('By ', '').replace(/^./, (c) => c.toUpperCase())} concentration`} info={HELP.exposureBasis}
              right={<div className="row exp-tools"><Seg label="Sort exposures" options={['Largest first', 'A to Z'] as const} value={concSort} onChange={setConcSort} /><Seg label="Concentration basis" options={['Cost basis', 'Market value'] as const} value={basis} onChange={setBasis} /></div>} />
            <div className="card-b">
              {conc && <dl className="conc-stats">
                {conc.top.filter((t) => t.count <= groups.length && (t.count === 1 || t.count < groups.length)).map((t) => <div key={t.count}><dt>{t.count === 1 ? `Largest ${unitNoun}` : `Top ${t.count}`}</dt><dd>{pct(t.weight * 100)}</dd></div>)}
                <div><dt>HHI</dt><dd>{conc.hhi.toFixed(3)}</dd></div>
                <div><dt>Effective {unitNoun === 'category' ? 'categories' : `${unitNoun}s`}</dt><dd>{conc.effective.toFixed(1)}</dd></div>
              </dl>}
              {groups.some((g) => g.missing > 0) && <p className="stale conc-note">Known values only: {count(groups.reduce((a, g) => a + g.missing, 0), 'position')} without a {basis === 'Cost basis' ? 'cost basis' : 'market value'}</p>}
              <div className="exp-body">
              <div className="exp-list">
              {basis === 'Cost basis' && <div className="conc-legend"><Legend items={[{ label: 'Within limit', color: 'var(--color-data-1)' }, { label: `Over ${groupLimit}%`, color: 'var(--color-warn-fg)' }]} /></div>}
              {groups.map((g) => {
                const s = shareOfBasis(g.amt ?? 0)
                const go = () => groupBy === 'By event' ? openEvent(g.key)
                  : details.open({ kind: 'group', title: g.name, sub: g.amt == null ? 'No known value' : `${fmt(g.amt)} ${basis === 'Cost basis' ? 'committed' : 'market value'}${g.missing ? ' (known subtotal)' : ''}, ${s.toFixed(1)}% of the known total`, ids: g.ids })
                return (
                  <button type="button" key={g.key} className="conc conc-btn hoverable" aria-label={`${g.name}: ${g.amt == null ? 'no known value' : `${s.toFixed(1)}% of ${basis === 'Cost basis' ? 'committed capital' : 'market value'}`}, view details`} onClick={go}>
                    <span className="nm">{g.platforms.map((p) => <PlatformBadge key={p} p={p} />)}<span>{g.name}</span></span>
                    <div className="cbar"><i className={cx(s > groupLimit && 'over')} style={{ width: `${(s / scale) * 100}%` }} />{groupLimit < scale && <span className="lim" style={{ left: `${(groupLimit / scale) * 100}%` }} />}</div>
                    <span className="r">{g.amt == null ? <span className="t3">Unavailable</span> : <>{fmt(g.amt)}{g.missing > 0 && <small className="stale"> partial</small>}</>}</span><span className="r t3">{g.amt == null ? '—' : `${s.toFixed(1)}%`}</span>
                  </button>
                )
              })}
              {groupBy === 'By event' && basis === 'Cost basis' && <div style={{ marginTop: 'var(--space-3)' }}><Button size="sm" variant="ghost" onClick={() => setEditLimit(limit)}>Edit {limit}% limit</Button></div>}
              </div>
              <div className="exp-profile anchor" id="curve" tabIndex={-1}>
                <h4 className="perf-h">Concentration profile <InfoTip text={HELP.concentrationCurve} /></h4>
                <p className="t3 exp-sub">Cumulative share of {basis === 'Cost basis' ? 'capital committed' : 'market value'}, largest first</p>
                <ConcentrationCurve groups={groups} noun={unitNoun} onPick={(g) => (groupBy === 'By event' ? openEvent(g.key) : details.open({ kind: 'group', title: g.name, sub: basis === 'Cost basis' ? 'Capital committed' : 'Market value', ids: g.ids }))} />
              </div>
              </div>
            </div>
          </Card>
        </div>

        <OverlapCard sub="Open positions, all platforms, by market value" levels={[
          { id: 'exact', title: 'Same instrument in several accounts', help: 'The same contract and side held in two or more accounts. Identity is account + instrument, so these are separate holdings of one exposure.', empty: 'No instrument is held in more than one account.',
            rows: ov.exact.map((x) => ({ key: x.key, label: x.label, detail: `${count(x.accounts, 'account')}, ${count(x.ids.length, 'position')}`, amount: x.value.complete ? fmt(x.value.value) : 'Unavailable', onOpen: () => details.open({ kind: 'group', title: x.label, sub: 'Same instrument in several accounts', ids: x.ids }) })) },
          { id: 'event', title: 'Several positions on one event', help: 'Two or more positions that settle on the same event: different markets, venues or opposing sides.', empty: 'Every event has a single position.',
            rows: ov.event.map((x) => ({ key: x.key, label: x.label, detail: <>{count(x.markets, 'market')} on {count(x.venues, 'venue')}{x.opposing && <>, <Chip tone="warn">opposing sides</Chip></>}</>, amount: x.value.complete ? fmt(x.value.value) : 'Unavailable', onOpen: () => openEvent(x.key) })) },
          { id: 'verified', title: 'Verified relationships', help: 'Two held events linked by a source fact (settlement rules). Annotations and scenario assumptions aren’t included.', empty: 'No verified relationship between held events.',
            rows: ov.verified.map((x) => ({ key: `${x.a}|${x.b}`, label: <>{x.aLabel} and {x.bLabel}</>, detail: `${x.cls === 'mutex' ? 'Mutually exclusive' : x.cls === 'equivalent' ? 'Equivalent' : 'Related'}${x.note ? `: ${x.note}` : ''}`, onOpen: () => details.open({ kind: 'group', title: `${x.aLabel} and ${x.bLabel}`, sub: 'Verified relationship', ids: x.ids }) })) },
          { id: 'thematic', title: 'Thematic (category)', help: 'Share of market value by category. A shared theme isn’t a settlement link.', empty: 'No open positions.',
            rows: ov.thematic.rows.map((r) => ({ key: r.key, label: r.label, detail: count(r.ids.length, 'position'), amount: r.weight == null ? 'Unavailable' : pct(r.weight * 100), onOpen: () => details.open({ kind: 'group', title: r.label, sub: 'Thematic group', ids: r.ids }) })) },
          { id: 'venues', title: 'Venue comparison', help: 'Overlap of two venues’ event compositions by market value: Σ min(weight on A, weight on B). 0% means no event in common; 100% means identical weights.', empty: 'Needs open positions on two venues.',
            rows: ov.pairs.map((x) => ({ key: `${x.a}|${x.b}`, label: <>{venueName(x.a)} and {venueName(x.b)}</>, detail: x.overlap ? `${count(x.overlap.shared.length, 'shared event')}${x.overlap.shared[0] ? `, largest ${x.overlap.shared[0].label}` : ''}` : 'Unavailable: a position on one venue has no value', amount: x.overlap ? pct(x.overlap.value * 100) : 'Unavailable' })) },
        ]} />

        <section className="anchor section-stack" id="settlement-area" aria-label="Settlement analysis">
        <Card id="settlement" flush>
          <CardHeader title="Settlement outcomes" info={HELP.settlementPaths} right={<Tabs label="Settlement path" options={['Worst case', 'Best case'] as const} value={pathView} onChange={setPathView} />} />
          {!portfolio ? <div className="card-b"><p className="unavailable">{issue === 'too-many-events' ? `More than ${MAX_JOINT_EVENTS} events to check every combination in this build.` : issue === 'no-feasible-outcome' ? 'Recorded relationships leave no possible outcome.' : 'Not available for this portfolio.'}</p></div> : (() => {
            const path = pathView === 'Worst case' ? portfolio.argmin : portfolio.argmax
            const sum = pathSummary(Object.values(baseHoldings()), path)
            const parts = pathContributions(exps, path), pMax = Math.max(1, ...parts.map((x) => Math.abs(x.pnl)))
            return (<>
              <div className="card-b"><SettlementRange worst={acct.cash + pathSummary(Object.values(baseHoldings()), portfolio.argmin).payout} best={acct.cash + pathSummary(Object.values(baseHoldings()), portfolio.argmax).payout}
                current={sum.value == null ? null : acct.cash + sum.value} path={pathView} partial={!sum.complete} />
                <dl className="conc-stats settle-stats" aria-label={sum.complete ? 'Settlement values' : 'Settlement values, supported holdings only'}>
                <div><dt>Gross payout</dt><dd>{fmt(sum.payout)}</dd></div>
                <div><dt>Settlement P&amp;L</dt><dd className={sum.pnl >= 0 ? 'gain' : 'loss'}>{sfmt(sum.pnl)}</dd></div>
                <div><dt>Change from current value</dt><dd className={sum.change == null ? 't3' : sum.change >= 0 ? 'gain' : 'loss'}>{sum.change == null ? 'Unavailable' : sfmt(sum.change)}</dd></div>
                <div><dt>{sum.complete ? 'With cash' : 'With cash, known subtotal'}</dt><dd>{fmt(acct.cash + sum.payout)}</dd></div>
              </dl>
              {!sum.complete && <p className="stale conc-note">Partial: {count(sum.unsupported, 'holding')} without a supported settlement rule {sum.unsupported === 1 ? 'is' : 'are'} not included in these values</p>}</div>
              <div className="dt-wrap"><table className="dt">
                <thead><tr><th scope="col">Event</th><th scope="col">Outcome</th><th scope="col" aria-label="Contribution" /><th scope="col" className="r">Settlement P&amp;L</th></tr></thead>
                <tbody>{parts.map(({ e, outcome, pnl }) => <tr key={e.event.id} className="clickable" tabIndex={0} onClick={() => openEvent(e.event.id)} onKeyDown={(ev) => { if (ev.key === 'Enter') { ev.preventDefault(); openEvent(e.event.id) } }}>
                  <td className="mkt">{e.event.name}</td><td className="t2">{outcome}</td><td className="contrib"><span className="pat-track signed"><i className={pnl >= 0 ? 'pos' : 'neg'} style={{ width: `${(Math.abs(pnl) / pMax) * 50}%`, ...(pnl >= 0 ? { left: '50%' } : { right: '50%' }) }} /></span></td><td className={cx('r', pnl >= 0 ? 'gain' : 'loss')}>{sfmt(pnl)}</td></tr>)}</tbody>
              </table></div>
              <div className="foot"><span>{sentences(`One feasible joint outcome of ${count(portfolio.feasible, 'possible combination')}`, portfolio.excluded > 0 && `${count(portfolio.excluded, 'combination')} excluded by verified constraints`)}</span><span /></div>
            </>)
          })()}
        </Card>

        {/* Downside ladder and relationships: one container, two full-width sections (their heights differ by data,
            so side by side would leave a band under the shorter one). */}
        <div className="report">
          <section id="ladder" className="report-sec anchor" aria-labelledby="ladder-h">
            <div className="report-h"><h3 id="ladder-h">Downside ladder <InfoTip text={HELP.downsideLadder} /></h3></div>
            <div className="ladder-body">
              <div ref={ladderRef}><svg viewBox={`0 0 ${LW} 220`} width="100%" style={{ overflow: 'visible' }} className="chart" role="group" aria-label={`Downside ladder: largest event ${sfmt(-(byLoss[0]?.maxLoss ?? 0))}, top three ${sfmt(-top3Loss)}, all events ${sfmt(-(ladder.at(-1) ?? 0))}`} onPointerLeave={() => setHotStep(null)}>
                <g className="axis">{ladderTicks.map((t) => <g key={t}><line className="grid-l" x1={48} x2={LW - 10} y1={10 + (t / ladderMax) * 182} y2={10 + (t / ladderMax) * 182} strokeDasharray="2 4" /><text x={40} y={14 + (t / ladderMax) * 182} textAnchor="end">{t ? `−${kfmt(t)}` : '$0'}</text></g>)}
                  {byLoss.map((_, i) => <text key={i} x={48 + (i + 0.5) * ((LW - 58) / byLoss.length)} y={212} textAnchor="middle">{i + 1}</text>)}</g>
                {byLoss.map((e, i) => {
                  const bw = (LW - 58) / byLoss.length, x0 = 48 + i * bw, y = (v: number) => 10 + (v / ladderMax) * 182, prev = i ? ladder[i - 1] : 0
                  const on = hotStep == null ? i < 3 : i <= hotStep
                  return (
                    <g key={e.event.id} onPointerEnter={() => setHotStep(i)} onFocus={() => setHotStep(i)} onBlur={() => setHotStep(null)} className="hoverable step" role="button" tabIndex={0}
                      aria-label={`Step ${i + 1}: adds ${e.event.name}, cumulative ${sfmt(-ladder[i])}. View event exposure`} onClick={() => openEvent(e.event.id)} onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && (ev.preventDefault(), openEvent(e.event.id))}>
                      <rect x={x0} y={10} width={bw} height={182} className="hit" />
                      <rect x={x0 + 3} y={y(0)} width={bw - 6} height={y(prev) - y(0)} rx={3} style={{ fill: 'var(--color-loss-fg)' }} opacity={0.14} />
                      <rect x={x0 + 3} y={y(prev)} width={bw - 6} height={Math.max(y(ladder[i]) - y(prev), 2)} rx={3} style={{ fill: 'var(--color-loss-fg)' }} opacity={on ? 0.9 : 0.4} />
                    </g>
                  )
                })}
              </svg></div>
              <div className="ministat">
                {hotStep == null ? <>
                  <div><div className="l">Largest event</div><div className="v loss">{sfmt(-(byLoss[0]?.maxLoss ?? 0))}</div></div>
                  <div><div className="l">Top 3 events</div><div className="v loss">{sfmt(-top3Loss)}</div></div>
                  <div><div className="l">All events</div><div className="v loss">{sfmt(-(ladder.at(-1) ?? 0))}</div></div>
                </> : <>
                  <div className="ms-wide"><div className="l">If your top {hotStep + 1} event{hotStep ? 's' : ''} go against you</div><div className="v loss">{sfmt(-ladder[hotStep])}</div></div>
                  <div><div className="l">Adds</div><button type="button" className="link v t2" style={{ fontSize: 'var(--font-size-sm)', whiteSpace: 'normal', textAlign: 'left' }} onClick={() => openEvent(byLoss[hotStep].event.id)}>{byLoss[hotStep].event.name}</button></div>
                </>}
              </div>
            </div>
          </section>
          <section id="rel" className="report-sec anchor" aria-labelledby="rel-h">
            <div className="report-h"><h3 id="rel-h">Event relationships <InfoTip text={HELP.relationships} /></h3></div>
            <div className="rel-body">
              {(() => { const held = exps.map((e) => e.event.id), pairs = (held.length * (held.length - 1)) / 2
                const classified = rels.filter((r) => held.includes(r.a) && held.includes(r.b) && r.cls !== 'unknown')
                const by = (c: RelClass) => classified.filter((r) => r.cls === c).length
                const merged = exps.filter((e) => e.positions.length > 1).length
                return <div className="rel-sum">{merged > 0 && <Chip tone="yes">{count(merged, 'combined event')}</Chip>}{(['equivalent', 'mutex', 'related'] as RelClass[]).filter((c) => by(c)).map((c) => <Chip key={c} tone={REL_TEXT[c].tone}>{by(c)} {REL_TEXT[c].short.toLowerCase()}</Chip>)}<Chip>{count(Math.max(0, pairs - classified.length), 'unclassified pair')}</Chip></div> })()}
              {exps.filter((e) => e.positions.length > 1).map((e) => (
                <details className="rel" key={e.event.id}><summary className="h"><b>{e.event.name}</b><Chip tone="yes">Confirmed equivalent</Chip>
                  <span className="rel-k">If it resolves {e.worst.outcome}: <span className={e.worst.pnl < 0 ? 'loss' : 'gain'}>{sfmt(e.worst.pnl)}</span> combined</span></summary>
                  {e.positions.map((p) => <div className="leg" key={p.id}><PlatformBadge p={p.platform} />{p.market} {p.side}</div>)}
                  <p>Same source and date, combined as one event. <button type="button" className="link" onClick={() => openEvent(e.event.id)}>View event exposure</button></p></details>
              ))}
              {relGroups.map((g) => (
                <details className="rel" key={g.key}><summary className="h"><b>{g.title}</b><Chip tone={REL_TEXT[g.cls].tone}>{REL_TEXT[g.cls].label}</Chip><small className="t3">{PROVENANCE_TEXT[g.provenance]}</small>
                  <span className="rel-k">{g.events.map((e) => `${e.event.short} (${e.side === 'Mixed' ? 'YES and NO' : e.side})`).join(', ')}</span></summary>
                  <p>{g.cls === 'related' ? 'They may share drivers, but every combination of outcomes stays possible and nothing is netted.' : g.cls === 'mutex' ? 'Verified: they can’t both resolve YES, so that combination is excluded.' : g.cls === 'equivalent' ? 'Verified: they settle the same way.' : 'No constraint.'}{' '}
                    <button type="button" className="link" onClick={() => nav(handoffPath(g.events.flatMap((e) => e.positions.map((p) => p.id)), `${g.title} in Risk`))} title="Choose a scenario and which of these holdings to add">Model them together in Scenario Lab…</button></p></details>
              ))}
            </div>
          </section>
        </div>
        <Card id="payoffs" flush>
          <CardHeader title="Outcome payoffs" info={HELP.payoffs} right={<Tabs label="Filter events" options={['All events', 'Next 30 days', 'Above limit'] as const} value={filter} onChange={setFilter} />} />
          <div className="po-row h"><span>Event and side</span><span>Resolves</span><span>Better outcome</span><span>Worse outcome</span><span className="r">Share</span></div>
          {rows.length === 0 && <div className="empty"><p>No events match “{filter}”. This filter only changes the table: the portfolio’s worst feasible outcome is still <b className="loss">{portfolio ? sfmt(portfolio.min) : na}</b>.</p><button type="button" className="link" onClick={() => setFilter('All events')}>Show all events</button></div>}
          {rows.map((e) => {
            const rel = relationOf(e.event.id)
            const chip = rel === 'equivalent' ? { tone: 'accent' as const, text: `${e.positions.length} equivalent contracts` } : rel ? { tone: REL_TEXT[rel].tone, text: REL_TEXT[rel].short } : null
            return (
              <button type="button" key={e.event.id} className={cx('po-row', 'po-btn', 'hoverable', focus === e.event.id && 'sel')} style={focus === e.event.id ? { background: 'var(--color-accent-bg)' } : undefined}
                onClick={() => openEvent(e.event.id)} aria-label={`${e.event.name}, ${e.positions.length} contract${e.positions.length > 1 ? 's' : ''}: view event exposure`}>
                <div className="mk">{e.platforms.map((p) => <PlatformBadge key={p} p={p} />)}<div><b>{e.event.name}</b><span className="row" style={{ marginTop: 'var(--space-1)', gap: 'var(--space-1)' }}><Chip tone={e.side === 'YES' ? 'yes' : e.side === 'NO' ? 'no' : 'warn'}>{e.side === 'Mixed' ? 'YES + NO' : e.side}</Chip>{chip && <Chip tone={chip.tone}>{chip.text}</Chip>}</span></div></div>
                <span>{fmtDate(e.resolves)}<br /><small className="t3">in {count(e.days, 'day')}</small></span>
                {[e.best, e.worst].map((x) => (
                  <div className="po" key={x.outcome} title={outcomeLabel(e, x.outcome)}><div className="bar"><i style={{ width: `${(Math.abs(x.pnl) / poScale) * 100}%`, background: x.pnl >= 0 ? 'var(--color-gain-fg)' : 'var(--color-loss-fg)' }} /></div>
                    <span className={x.pnl > 0 ? 'gain' : x.pnl < 0 ? 'loss' : 't2'}>{sfmt(x.pnl)}<small className="t3 po-o">{x.outcome}</small></span></div>
                ))}
                <span className="r" style={shareOf(e.cost) > limit ? { color: 'var(--color-warn-fg)' } : undefined}>{shareOf(e.cost).toFixed(1)}%</span>
              </button>
            )
          })}
          {table && <div className="po-row t"><span>{filter === 'All events' ? 'Whole portfolio' : `Subtotal for ${count(rows.length, 'event')}`}</span><span /><span className="gain r">{sfmt(table.max)} <small className="t3">best case</small></span><span className="loss r">{sfmt(table.min)} <small className="t3">worst case</small></span><span className="r">{pct(rows.reduce((a, e) => a + shareOf(e.cost), 0), 0)}</span></div>}
          {(!!table?.excluded || filter !== 'All events') && <div className="foot"><span>{sentences(
            table?.excluded ? `${count(table.excluded, 'combination')} excluded by verified constraints` : null,
            filter !== 'All events' && `Portfolio-wide: ${portfolio ? `${sfmt(portfolio.min)} to ${sfmt(portfolio.max)}` : na}`)}</span></div>}
        </Card>
        </section>

          <Card id="calendar">
            <CardHeader title="Resolution calendar" sub="Capital committed by scheduled resolution date" info={HELP.calendar} right={<Seg label="Range" options={['90 days', '12 months'] as const} value={range} onChange={setRange} />} />
            <div className="card-b">
              <ScheduledCurve exps={exps} today={TODAY} />
              {(() => { const bs = resolutionBuckets(exps, TODAY).filter((b) => b.cost > 0), tot = bs.reduce((a, b) => a + b.cost, 0)
                return tot > 0 && <div className="timing-stack" aria-hidden="true">{bs.map((b, i) => <i key={b.label} className={`ts-${i % 5}`} style={{ flexGrow: b.cost / tot }} title={`${b.label}: ${fmt(b.cost)}`} />)}</div> })()}
              <div className="timing" role="list" aria-label="Capital committed by resolution window">{resolutionBuckets(exps, TODAY).filter((b) => b.n > 0 || b.label === 'Within 30 days').map((b) => (
                <button type="button" role="listitem" key={b.label} className={cx('timing-b', (b.label === 'Overdue' || b.label === 'No date') && 'warn')} disabled={!b.n}
                  onClick={() => details.open({ kind: 'group', title: `Resolving: ${b.label.toLowerCase()}`, sub: `${fmt(b.cost)} committed`, ids: b.exps.flatMap((e) => e.positions.map((p) => p.id)) })}>
                  <span className="t3 row">{b.cost > 0 && <i className={`ts-dot ts-${resolutionBuckets(exps, TODAY).filter((x) => x.cost > 0).findIndex((x) => x.label === b.label) % 5}`} />}{b.label}</span><b>{fmt(b.cost)}</b><small className="t3">{count(b.n, 'event')}</small></button>))}</div>
              <Calendar exps={exps} range={range} hot={hotCal} setHot={setHotCal} onPick={openEvent} />
              <div className="tl-list cal-list" role="list" aria-label="Next resolutions">
                {[...exps].sort((a, b) => a.days - b.days).slice(0, 5).map((e) => (
                  <button type="button" role="listitem" key={e.event.id} className="tl-li cal-li" onClick={() => openEvent(e.event.id)}>
                    <span className="t3 tnum">{fmtDate(e.resolves)}</span><span className="tl-t">{e.event.name}</span>
                    <span className="r tnum">{fmt(e.cost)}<small className="t3"> at stake</small></span><small className="t3 r">{e.days}d</small>
                  </button>
                ))}
              </div>
              {week.n > 1 && <div style={{ marginTop: 'var(--space-3)' }}><Callout tone="warn"><b>{fmt(week.cost)}</b> resolves between {fmtDate(week.from)} and {fmtDate(week.to)}. If those {count(week.n, 'event')} all settled against you, you’d lose {fmt(week.loss)} ({pct((week.loss / acct.totalValue) * 100, 0)} of portfolio value).</Callout></div>}
            </div>
          </Card>
      </main>

      {editLimit != null && (
        <Modal title="Concentration limit" sub="Flag any event holding more than this share of capital committed" onClose={() => setEditLimit(null)}
          footer={<><Button variant="ghost" onClick={() => setEditLimit(null)}>Cancel</Button><Button variant="primary" onClick={() => { setLimit(editLimit); setEditLimit(null); toast(`Limit set to ${editLimit}%`) }}>Save limit</Button></>}>
          <div className="row"><span className="hero-fig" style={{ fontSize: 'var(--font-size-display)' }} aria-live="polite">{editLimit}%</span></div>
          <input data-autofocus className="slider" type="range" min={5} max={40} step={1} value={editLimit} onChange={(e) => setEditLimit(Number(e.target.value))} aria-label="Limit percent" />
          <Callout>{sentences(`${count(exps.filter((e) => shareOf(e.cost) > editLimit).length, 'event')} would be above this limit`, 'The limit only flags events. Scevia never trades')}</Callout>
        </Modal>
      )}
    </div>
  )
}

function Calendar({ exps, range, hot, setHot, onPick }: { exps: EventExposure[]; range: '90 days' | '12 months'; hot: string | null; setHot: (k: string | null) => void; onPick: (id: string) => void }) {
  const { TODAY } = useFinance()
  const [wrap, W] = useWidth<HTMLDivElement>(560)
  const base = 150, L = 16, R = 16, days = range === '90 days' ? 90 : 420
  const x = (d: number) => L + (d / days) * (W - L - R)
  const allTicks = range === '90 days' ? [0, 7, 21, 38, 52, 69, 83] : [0, 38, 97, 158, 219, 281, 341, 403]
  const ticks = (W - L - R) / allTicks.length < 56 ? allTicks.filter((_, i) => i % 2 === 0) : allTicks
  const evs = exps.filter((e) => e.days <= days).sort((a, b) => a.days - b.days)
  const h = evs.find((e) => e.event.id === hot)
  return (
    <div className="chart" ref={wrap}>
      <svg viewBox={`0 0 ${W} 200`} width="100%" style={{ overflow: 'visible' }} role="group" aria-label={`Resolution calendar, next ${range}: ${evs.map((e) => `${e.event.short} ${fmtDate(e.resolves)} ${kfmt(e.cost)}`).join('; ')}`}>
        <g className="axis">{ticks.map((d) => <g key={d}><line className="grid-l" x1={x(d)} x2={x(d)} y1={24} y2={base} strokeDasharray="2 4" /><text x={x(d)} y={base + 20} textAnchor="middle">{fmtDate(addDays(TODAY, d), range === '90 days' ? { month: 'short', day: 'numeric' } : { month: 'short' })}</text></g>)}</g>
        <line x1={L} x2={W - R} y1={base} y2={base} style={{ stroke: 'var(--color-border-strong)' }} />
        {evs.map((e) => {
          const r = Math.sqrt(e.cost) / (range === '90 days' ? 3.3 : 4.2), cy = base - r - 3
          return <circle key={e.event.id} className="hoverable cal-dot" cx={x(e.days)} cy={cy} r={r} style={{ fill: CAT_COLOR[e.event.category], stroke: 'var(--color-bg-surface)' }} strokeWidth={2} opacity={hot && hot !== e.event.id ? 0.35 : 0.9}
            role="button" tabIndex={0} aria-label={`${e.event.name}, resolves ${fmtDate(e.resolves)}, ${kfmt(e.cost)} at stake. View event exposure`}
            onMouseEnter={() => setHot(e.event.id)} onMouseLeave={() => setHot(null)} onFocus={() => setHot(e.event.id)} onBlur={() => setHot(null)}
            onClick={() => onPick(e.event.id)} onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && (ev.preventDefault(), onPick(e.event.id))} />
        })}
        <line x1={x(0)} x2={x(0)} y1={14} y2={base} style={{ stroke: 'var(--color-accent-fg)' }} strokeWidth={1.5} />
        <text className="lbl" x={x(0) + 5} y={16} style={{ fill: 'var(--color-accent-fg)' }}>TODAY</text>
      </svg>
      {h && <div className="tip" style={{ left: `${(x(h.days) / W) * 100}%`, top: 0, transform: 'translateX(-50%)' }}><div className="t3">{fmtDate(h.resolves)}, in {count(h.days, 'day')}</div><b>{h.event.name}</b><div>{kfmt(h.cost)} at stake</div></div>}
    </div>
  )
}
