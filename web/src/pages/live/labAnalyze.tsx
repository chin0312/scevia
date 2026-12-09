/* Scenario Lab › Analyze for backend scenarios, on the Fixture's layout (pages/lab/Analyze.tsx): portfolio impact
   (summary, value bridge), exposure impact (allocation, event exposure, resolution timeline), settlement impact
   (settlement range, outcome matrix, payoff by event) and positions in detail. One backend evaluation holds both sides:
   the start (initial quantities, values, basis and the `before` settlement view) and the scenario. Event payoffs,
   feasibility and excluded joint outcomes are the backend's (`settlement.*.payoffs`); this file only selects, groups
   and adds those amounts for display. A missing amount is unavailable, never zero. */
import { useMemo, useState, type ReactNode } from 'react'
import { useWidth } from '../../components/charts'
import { InfoTip } from '../../components/overlays'
import { Button, Callout, Card, CardHeader, Chip, PlatformBadge, Seg, SideChip, cx } from '../../components/ui'
import { kfmt } from '../../lib/format'
import { count } from '../../lib/text'
import { venueColor } from '../../data/venues'
import type { Evaluation, Payoffs, Winner } from '../../data/live/scenarios'
import { PairBars, RangeRows, StackBars, Waterfall, type StackSeg } from '../lab/charts'
import { day, native, nativeOr, num, venueName } from './common'
import type { RailSection } from '../../components/shell'
import { analyzeCaps, marketIndex, metrics, type Metrics } from './labModel'
import type { Info } from './labViews'

const DATA = ['var(--color-data-1)', 'var(--color-data-2)', 'var(--color-data-3)', 'var(--color-data-4)', 'var(--color-data-5)', 'var(--color-data-6)']
const CASH_COLOR = 'var(--color-border-strong)'
const n0 = (d: string | null | undefined) => num(d ?? null) ?? 0
const qty = (d: string | null | undefined) => { const n = num(d ?? null); return n == null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: 2 }) }
/** Whether a market or event absent from these payoffs is known to be absent (so exactly zero), not just unreported. */
const absenceKnown = (p: Payoffs | null) => !!p && p.status !== 'unavailable' && !p.gaps.includes('inventory_incomplete')
const KIND: Record<string, { label: string; text: string }> = {
  exclusive: { label: 'Mutually exclusive', text: 'Both can’t resolve YES, so that combination is excluded.' },
  equivalent: { label: 'Same result', text: 'They settle the same way, so mixed combinations are excluded.' },
  implies: { label: 'Implies', text: 'If the first resolves YES, the second does too, so that one combination is excluded.' },
}

export type Focus = { by: 'Category' | 'Venue' | 'Event'; key: string; label: string } | null
interface Ctx { r: Evaluation; M: Metrics; asset: string; info: (id: string) => Info | undefined; venueOf: (b: string) => string; eventOf: (instrument: string) => string; eventTitle: (event: string) => string }

/** How Analyze names an instrument's event: its reviewed market's canonical event, else the market detail's event. */
export function useEventOf(r: Evaluation | null, info: (id: string) => Info | undefined) {
  return useMemo(() => {
    const idx = marketIndex(r?.settlement.before.payoffs ?? null, r?.settlement.verified.payoffs ?? null)
    const eventOf = (instrument: string) => idx.get(instrument)?.event ?? info(instrument)?.eventId ?? instrument
    const titles = new Map<string, string>()
    for (const p of r?.positions ?? []) { const i = info(p.instrument), e = eventOf(p.instrument); if (i && !titles.has(e)) titles.set(e, i.eventName ?? i.title) }
    for (const [instrument, x] of idx) { const i = info(instrument); if (i && !titles.has(x.event)) titles.set(x.event, i.eventName ?? i.title) }
    return { eventOf, eventTitle: (e: string) => titles.get(e) ?? 'Unnamed event', idx }
  }, [r, info])
}

/** Everything Analyze shows is derived once: event identity, metrics, and which components are fully supported. */
export function useAnalysis(r: Evaluation | null, info: (id: string) => Info | undefined) {
  const { eventOf, eventTitle } = useEventOf(r, info)
  return useMemo(() => {
    if (!r) return null
    const M = metrics(r, eventOf)
    const caps = analyzeCaps(r, M, { category: (i) => info(i)?.category, resolvesAt: (i) => info(i)?.resolvesAt })
    // A settlement range is a portfolio conclusion only when every position is covered by reviewed rules.
    const covered = r.settlement.verified.coverage === 'complete_selected_model' && (r.settlement.before.coverage === 'complete_selected_model' || !r.positions.some((p) => n0(p.initialQuantity) !== 0))
    return { M, eventOf, eventTitle, caps: { ...caps, range: caps.range && covered } }
  }, [r, eventOf, eventTitle, info])
}

/** The section rail for exactly the Analyze components that render. */
export function analyzeRail(a: NonNullable<ReturnType<typeof useAnalysis>> | null): RailSection[] {
  if (!a) return []
  const { caps } = a
  if (needsInput(a)) return []
  const portfolio = [...(caps.value || caps.range ? [{ id: 'a-summary', label: 'Summary' }] : []), ...(caps.bridge ? [{ id: 'a-bridge', label: 'Value bridge' }] : [])]
  const exposure = [...(caps.allocation.length ? [{ id: 'a-alloc', label: 'Allocation' }] : []), ...(caps.committed || caps.worst ? [{ id: 'a-exposure', label: 'Event exposure' }] : []), ...(caps.timeline ? [{ id: 'a-timeline', label: 'Resolution timeline' }] : [])]
  const settle = [...(caps.range ? [{ id: 'a-range', label: 'Settlement range' }] : []), ...(caps.matrixMarkets.length >= 2 ? [{ id: 'matrix', label: 'Outcome matrix' }] : []), ...(caps.payoffMarkets.length ? [{ id: 'payoff', label: 'Payoff by event' }] : [])]
  return [
    ...(portfolio.length ? [{ id: 'a-portfolio', label: 'Portfolio impact', icon: 'spark' as const, children: portfolio }] : []),
    ...(exposure.length ? [{ id: 'a-exposure-area', label: 'Exposure impact', icon: 'pie' as const, children: exposure }] : []),
    ...(settle.length ? [{ id: 'a-settle', label: 'Settlement impact', icon: 'grid' as const, children: settle }] : []),
    { id: 'a-positions', label: 'Positions', icon: 'table' },
  ]
}
/** Fees on some trades aren't published, so nothing after fees can be calculated until a fee assumption is chosen. */
const needsInput = (a: NonNullable<ReturnType<typeof useAnalysis>>) => a.caps.unknownFees > 0 && !a.caps.value

export function AnalyzeView({ r, asset, info, venueOf, outcomes, onEdit, onAssumptions }: {
  r: Evaluation; asset: string; info: (id: string) => Info | undefined; venueOf: (b: string) => string; outcomes: number
  onEdit: (changeKey?: string) => void; onAssumptions: () => void
}) {
  const a = useAnalysis(r, info)!
  const { M, caps, eventOf, eventTitle } = a
  const [focus, setFocus] = useState<Focus>(null)
  const c: Ctx = { r, M, asset, info, venueOf, eventOf, eventTitle }
  if (needsInput(a)) return (
    <Card><div className="card-b"><Callout icon="info">{count(caps.unknownFees, 'trade')} {caps.unknownFees === 1 ? 'is' : 'are'} on a market whose venue publishes no fee schedule, so values after fees can’t be calculated. Choose a fee assumption to see the analysis.{' '}
      <Button size="sm" onClick={onAssumptions}>Set a fee assumption</Button> <Button size="sm" variant="ghost" onClick={() => onEdit()}>Back to Build</Button></Callout></div></Card>
  )
  const b = r.bridge, money = (x: number | null) => (x == null ? '—' : native(String(x), asset))
  const dv = M.A.total != null && M.B.total != null ? M.A.total - M.B.total : null
  const steps = [num(b.startingValue), num(b.addedCapital), num(b.executionEffect), num(b.fees), num(b.remarkEffect), num(b.endingValue)]
  const touched = [...new Set(r.operations.filter((o) => n0(o.delta) !== 0).map((o) => o.instrument))]
  // Accounts whose cash isn't reported: funding can't be confirmed until the scenario states the cash it assumes.
  const cashUnknown = r.funding.filter((f) => f.shortfall == null && f.endingCash == null).map((f) => venueName(venueOf(f.bucket)))
  const allExcluded = r.operations.some((o) => n0(o.delta) !== 0) && r.operations.every((o) => n0(o.delta) === 0 || o.feeStatus === 'excluded')
  const portfolio = caps.value || caps.range || caps.bridge
  const exposure = caps.allocation.length > 0 || caps.committed || caps.worst || caps.timeline
  const settle = caps.range || caps.matrixMarkets.length >= 2 || caps.payoffMarkets.length > 0
  return (<>
    {M.funding === 'short' && <Callout tone="warn" icon="alert">Not enough cash on a venue for these trades: {M.shortfall != null ? money(M.shortfall) : `at least ${money(M.knownShortfall)}`} more is needed. Add virtual capital in Build to fund them. <button type="button" className="link" onClick={() => onEdit()}>Back to Build</button></Callout>}
    {M.funding === 'unknown' && <Callout icon="info">Cash on {[...new Set(cashUnknown)].join(', ') || 'an account'} isn’t reported, so these trades can’t be confirmed as funded. Set the cash this scenario assumes in Build. <button type="button" className="link" onClick={() => onEdit()}>Back to Build</button></Callout>}
    {caps.unpriced > 0 && !caps.value && <p className="t3 chart-note">{count(caps.unpriced, 'position')} {caps.unpriced === 1 ? 'has' : 'have'} no recent reference price, so values at reference prices aren’t shown. Settlement outcomes don’t depend on prices.</p>}
    {portfolio && <section className="an-area section-stack anchor" id="a-portfolio" aria-labelledby="a-portfolio-h">
      <h2 className="an-area-h" id="a-portfolio-h">Portfolio impact</h2>
      {(caps.value || caps.range) && <section className="an-summary anchor" id="a-summary" aria-label="Scenario summary">
        <div className="an-primary">
          {caps.value && <div className="an-big">
            <div className="l">Value at reference marks <InfoTip text="Cash plus positions at the frozen reference prices. Trades at your assumed price move value between cash and contracts; only the gap to the mark and fees change it. Added capital is part of the start, never a gain." /></div>
            <div className="v">{money(M.A.total)}</div>
            <div className="f">Start {money(M.B.total)}, <span className={cx(dv == null || Math.abs(dv) < 0.5 ? 't3' : dv > 0 ? 'gain' : 'loss')}>{dv == null || Math.abs(dv) < 0.5 ? 'no change' : `${dv > 0 ? '+' : '−'}${money(Math.abs(dv))} from start`}</span></div>
          </div>}
          {caps.range && <div className="an-big">
            <div className="l">Feasible settlement range <InfoTip text="Cash plus each winning contract’s payout, in the worst and best joint outcome that the reviewed settlement rules and relationships allow. Not a forecast: no outcome is weighted by likelihood." /></div>
            <div className="v">{money(M.A.worst)} <span className="t3">to</span> {money(M.A.best)}</div>
            <div className="f">Start {money(M.B.worst)} to {money(M.B.best)}</div>
          </div>}
        </div>
        <div className="an-secondary">
          {M.A.cash != null && M.B.cash != null && <Mini l="Cash after trades" v={money(M.A.cash)} f={`start ${money(M.B.cash)}`} tone={M.A.cash < -0.005 ? 'loss' : undefined} />}
          {caps.committed && <Mini l="Capital committed" v={money(M.A.committed)} f={`start ${money(M.B.committed)}`} info="Cost basis of open positions, including acquisition fees." />}
          {allExcluded ? <Mini l="Fees on trades" v="Excluded" f="simulation assumption" info="This scenario calculates its trades before fees. Real venues may charge fees; change the assumption to include them." />
            : M.fees != null && <Mini l="Est. fees on trades" v={money(M.fees)} f="hypothetical trades only" />}
          {M.funding !== 'unknown' && <Mini l="Funding required" v={M.funding === 'short' ? (M.shortfall != null ? money(M.shortfall) : `≥ ${money(M.knownShortfall)}`) : 'None'} f={M.funding === 'short' ? 'beyond cash on its venue' : 'fits available cash'} tone={M.funding === 'short' ? 'warn' : undefined} />}
        </div>
      </section>}
      {caps.bridge && <Card id="a-bridge">
        <CardHeader title="Value bridge" sub="From start to scenario value at reference prices" info="Start, plus capital added for this scenario, plus the gap between your assumed prices and the reference marks, minus estimated fees. Added capital is contributed, not earned." />
        <div className="card-b">
          <Waterfall label="Value bridge" steps={[
            { label: 'Start', value: steps[0]!, kind: 'total' },
            { label: 'Added capital', value: steps[1]!, kind: 'step', note: 'contributed', muted: !steps[1] },
            { label: 'Price vs. mark', value: steps[2]!, kind: 'step', note: 'your prices', muted: Math.abs(steps[2]!) < 0.005 },
            { label: allExcluded ? 'Fees (excluded)' : 'Est. fees', value: -Math.abs(steps[3]!), kind: 'step', muted: !steps[3] },
            ...(steps[4] ? [{ label: 'Mark changes', value: steps[4], kind: 'step' as const, note: 'assumed' }] : []),
            { label: 'Scenario', value: steps[5]!, kind: 'total' },
          ]} />
        </div>
      </Card>}
    </section>}

    {exposure && <section className="an-area section-stack anchor" id="a-exposure-area" aria-labelledby="a-exposure-h">
      <h2 className="an-area-h" id="a-exposure-h">Exposure impact</h2>
      {caps.allocation.length > 0 && <Allocation c={c} options={caps.allocation} withCash={caps.allocationWithCash} focus={focus} onFocus={setFocus} />}
      {(caps.committed || caps.worst || caps.timeline) && <div className="joined stack" id="a-events">
        {(caps.committed || caps.worst) && <Exposure c={c} committedOk={caps.committed} worstOk={caps.worst} onFocus={(key) => setFocus(key ? { by: 'Event', key, label: eventTitle(key) } : null)} />}
        {caps.timeline && <Timeline c={c} />}
      </div>}
    </section>}

    {settle && <section className="an-area section-stack anchor" id="a-settle" aria-labelledby="a-settle-h">
      <h2 className="an-area-h" id="a-settle-h">Settlement impact</h2>
      {(caps.range || caps.matrixMarkets.length >= 2) && <div className="joined stack">
        {caps.range && <SettlementRange c={c} outcomes={outcomes} />}
        {caps.matrixMarkets.length >= 2 && <Card id="matrix">
          <CardHeader title="Outcome matrix" sub="Settlement P&L of two markets’ positions in each joint outcome" info="P&L is the payout minus cost basis of every position on each market. Excluded combinations come from reviewed settlement relationships; markets without one aren’t assumed to be independent." />
          <div className="card-b"><OutcomeMatrix c={c} ids={caps.matrixMarkets} touched={touched} outcomesAssumed={outcomes > 0} /></div>
        </Card>}
      </div>}
      {caps.payoffMarkets.length > 0 && <Card id="payoff">
        <CardHeader title="Payoff by event" sub="Settlement P&L by outcome for each market this scenario changes" info="Each market’s settlement P&L if YES or NO wins: ○ at the start, ● in the scenario. This is one market’s outcome, not the whole portfolio’s worst case." />
        <div className="card-b"><Payoffs c={c} ids={caps.payoffMarkets} touched={touched} /></div>
      </Card>}
    </section>}

    <section className="an-area section-stack anchor" id="a-positions-area" aria-labelledby="a-positions-h">
      <h2 className="an-area-h" id="a-positions-h">Positions</h2>
      <PositionDetail c={c} focus={focus} onClear={() => setFocus(null)} onEdit={onEdit} />
    </section>
  </>)
}

function Mini({ l, v, f, tone, info }: { l: string; v: string; f: string; tone?: 'loss' | 'warn'; info?: string }) {
  return <div className="an-mini"><div className="l">{l}{info && <InfoTip text={info} />}</div><div className={cx('v', tone === 'loss' && 'loss', tone === 'warn' && 'warn-fg')}>{v}</div><div className="f">{f}</div></div>
}

/* ── Allocation before / after ───────────────────────────── */
interface Pos { key: string; instrument: string; venue: string; value: number | null; basis: number | null }
function sides(c: Ctx): { B: Pos[]; A: Pos[] } {
  const ps = c.r.positions
  return {
    B: ps.filter((p) => n0(p.initialQuantity) !== 0).map((p) => ({ key: p.bucket + '|' + p.instrument, instrument: p.instrument, venue: c.venueOf(p.bucket), value: num(p.initialValue ?? null), basis: num(p.initialBasis ?? null) })),
    A: ps.filter((p) => n0(p.quantity) !== 0).map((p) => ({ key: p.bucket + '|' + p.instrument, instrument: p.instrument, venue: c.venueOf(p.bucket), value: num(p.value), basis: num(p.basis) })),
  }
}
const keyOf = (c: Ctx, p: Pos, by: NonNullable<Focus>['by']): [string, string] => {
  const i = c.info(p.instrument)
  // Category is offered only when every position's category is established (analyzeCaps), so it's never guessed here.
  return by === 'Venue' ? [p.venue, venueName(p.venue)] : by === 'Event' ? [c.eventOf(p.instrument), c.eventTitle(c.eventOf(p.instrument))] : [i?.category ?? '', i?.category ?? '']
}
function groups(c: Ctx, ps: Pos[], by: NonNullable<Focus>['by']) {
  const out = new Map<string, { label: string; value: number }>()
  for (const p of ps) {
    if (p.value == null) return null
    const [k, l] = keyOf(c, p, by)
    const g = out.get(k) ?? { label: l, value: 0 }; g.value += p.value; out.set(k, g)
  }
  return out
}
function Allocation({ c, options, withCash: cashOk, focus, onFocus }: { c: Ctx; options: NonNullable<Focus>['by'][]; withCash: boolean; focus: Focus; onFocus: (f: Focus) => void }) {
  const [by0, setBy] = useState<NonNullable<Focus>['by']>(options[0]!)
  const by = options.includes(by0) ? by0 : options[0]!
  const [basis0, setBasis] = useState<'Open positions' | 'Incl. cash'>('Open positions')
  const basis = cashOk ? basis0 : 'Open positions'
  const withCash = basis === 'Incl. cash', { B, A } = sides(c)
  const cashB = c.M.B.cash, cashA = c.M.A.cash
  const gb = groups(c, B, by), ga = groups(c, A, by)
  // Largest groups first, so the palette's distinct colors go to the groups that matter most.
  const keys = [...new Set([...(gb?.keys() ?? []), ...(ga?.keys() ?? [])])].sort((p, q) => ((ga?.get(q)?.value ?? 0) + (gb?.get(q)?.value ?? 0)) - ((ga?.get(p)?.value ?? 0) + (gb?.get(p)?.value ?? 0)))
  const color = (k: string, i: number) => (by === 'Venue' ? venueColor(k) : DATA[i % DATA.length])
  const segs = (g: ReturnType<typeof groups>, cash: number | null): { segs: StackSeg[] | null; total: number | null } => {
    if (!g || (withCash && cash == null)) return { segs: null, total: null }
    const s: StackSeg[] = keys.flatMap((k, i) => (g.get(k)?.value ? [{ key: k, label: g.get(k)!.label, value: g.get(k)!.value, color: color(k, i) }] : []))
    if (withCash) s.push({ key: 'cash', label: 'Cash', value: cash!, color: CASH_COLOR })
    return { segs: s, total: s.reduce((t, x) => t + x.value, 0) }
  }
  const b = segs(gb, cashB), a = segs(ga, cashA)
  const rows = [...keys, ...(withCash ? ['cash'] : [])].map((k, i) => {
    const bv = k === 'cash' ? cashB! : gb?.get(k)?.value ?? 0, av = k === 'cash' ? cashA! : ga?.get(k)?.value ?? 0
    return { key: k, label: k === 'cash' ? 'Cash' : (ga?.get(k) ?? gb?.get(k))?.label ?? k, color: k === 'cash' ? CASH_COLOR : color(k, i), bv, av, bs: b.total ? bv / b.total : null, as: a.total ? av / a.total : null }
  }).sort((p, q) => q.av - p.av || q.bv - p.bv)
  const largest = (s: 'as' | 'bs') => rows.filter((x) => x.key !== 'cash').reduce((m, x) => Math.max(m, x[s] ?? 0), 0)
  const money = (v: number) => native(String(v), c.asset, 0)
  const pick = (k: string | null) => onFocus(k && k !== 'cash' ? { by, key: k, label: rows.find((r) => r.key === k)?.label ?? k } : null)
  return (
    <Card id="a-alloc">
      <CardHeader title="Allocation" sub={withCash ? '% of total value at reference marks (cash + positions)' : '% of open-position value at reference marks (cash excluded)'}
        info="Market-value allocation at the frozen reference marks. It differs from capital committed (cost) and from settlement exposure, and a more even allocation isn’t necessarily less risk."
        right={<div className="row" style={{ flexWrap: 'wrap' }}>{cashOk && <Seg label="Allocation basis" options={['Open positions', 'Incl. cash'] as const} value={basis} onChange={setBasis} />}{options.length > 1 && <Seg label="Allocation by" options={options} value={by} onChange={(x) => { setBy(x); onFocus(null) }} />}</div>} />
      <div className="card-b">
        {b.segs == null || a.segs == null || rows.length === 0 ? <div className="empty"><p>No open positions at the start or in the scenario.</p></div> : <>
          <StackBars label="Allocation before and after" selected={focus?.by === by ? focus.key : null} onSelect={pick}
            rows={[{ key: 'b', label: 'Start', segs: b.segs, total: b.total, note: b.total != null ? money(b.total) : undefined }, { key: 'a', label: 'Scenario', segs: a.segs, total: a.total, note: a.total != null ? money(a.total) : undefined }]} />
          <div className="dt-wrap"><table className="dt alloc-impact">
            <thead><tr><th scope="col">{by}</th><th scope="col" className="r">Start</th><th scope="col" className="r">%</th><th scope="col" className="r">Scenario</th><th scope="col" className="r">%</th><th scope="col" className="r">Change</th></tr></thead>
            <tbody>{rows.map((r) => { const d = r.as != null && r.bs != null ? r.as - r.bs : null, on = focus?.by === by && focus.key === r.key
              return <tr key={r.key} className={cx(on && 'sel')}><td>{r.key === 'cash' ? <span className="row"><i className="sw" style={{ background: r.color }} />Cash</span>
                : <button type="button" className="al-btn row" aria-pressed={on} onClick={() => pick(on ? null : r.key)}><i className="sw" style={{ background: r.color }} />{r.label}{!r.bv && r.av ? <Chip tone="accent">New</Chip> : r.bv && !r.av ? <Chip>Exited</Chip> : null}</button>}</td>
                <td className="r t2">{r.bv ? money(r.bv) : '—'}</td><td className="r t3">{r.bs == null ? '—' : `${Math.round(r.bs * 100)}%`}</td>
                <td className="r">{r.av ? money(r.av) : '—'}</td><td className="r">{r.as == null ? '—' : `${Math.round(r.as * 100)}%`}</td>
                <td className={cx('r', d == null || Math.abs(d) < 0.0005 ? 't3' : 't2')}>{d == null ? '—' : Math.abs(d) < 0.0005 ? '0 pts' : `${d > 0 ? '+' : '−'}${Math.abs(d * 100).toFixed(1)} pts`}</td></tr> })}</tbody>
          </table></div>
          <p className="t3 chart-note">Largest {by.toLowerCase()}{withCash ? ' (excluding cash)' : ''}: {b.total ? `${Math.round(largest('bs') * 100)}%` : 'nothing held'} at the start → {a.total ? `${Math.round(largest('as') * 100)}%` : 'nothing held'} in the scenario. Select a row to list its positions.</p>
        </>}
      </div>
    </Card>
  )
}

/* ── Event exposure ──────────────────────────────────────── */
function Exposure({ c, committedOk, worstOk, onFocus }: { c: Ctx; committedOk: boolean; worstOk: boolean; onFocus: (key: string | null) => void }) {
  const before = c.r.settlement.before.payoffs, after = c.r.settlement.verified.payoffs
  // Only metrics whose inputs are complete are offered: every event's cost basis, or every event's reviewed payoffs.
  const options = [...(worstOk ? ['Worst settlement' as const] : []), ...(committedOk ? ['Committed' as const] : [])]
  const [metric0, setMetric] = useState<'Worst settlement' | 'Committed'>(options[0]!)
  const metric = options.includes(metric0) ? metric0 : options[0]!
  const { B, A } = sides(c)
  const committed = (ps: Pos[]) => { const m = new Map<string, number | null>(); for (const p of ps) { const k = c.eventOf(p.instrument), x = m.has(k) ? m.get(k)! : 0; m.set(k, x == null || p.basis == null ? null : x + p.basis) } return m }
  const cb = committed(B), ca = committed(A)
  // Worst settlement per event: the backend's feasible worst P&L of the event's positions together. An event held
  // without a reviewed rule has no worst settlement (n/a); an event not held on a side is exactly zero there.
  const worst = (p: Payoffs | null, held: Map<string, number | null>, k: string) => {
    if (!held.has(k)) return absenceKnown(p) ? 0 : null
    const e = p?.events.find((x) => x.id === k)
    return e ? num(e.worstPnl) : null
  }
  const ids = [...new Set([...ca.keys(), ...cb.keys()])]
  const val = (side: 'b' | 'a', k: string) => metric === 'Committed' ? ((side === 'a' ? ca : cb).has(k) ? (side === 'a' ? ca : cb).get(k)! : 0) : worst(side === 'a' ? after : before, side === 'a' ? ca : cb, k)
  const changed = (k: string) => val('a', k) !== val('b', k) || ca.has(k) !== cb.has(k)
  const rows = ids.map((k) => ({ k, b: cb.has(k) ? val('b', k) : null, a: ca.has(k) ? val('a', k) : 0, isNew: !cb.has(k), exited: !ca.has(k) }))
    .sort((p, q) => (metric === 'Committed' ? (q.a ?? 0) - (p.a ?? 0) : (p.a ?? Infinity) - (q.a ?? Infinity))).filter((r, i) => i < 10 || changed(r.k))
  // Shares of committed capital need every event's basis (a partial total would overstate concentration).
  const total = committedOk ? [...ca.values()].reduce<number>((s, x) => s + x!, 0) : null
  const largest = committedOk ? [...ca].sort((p, q) => q[1]! - p[1]!)[0] : undefined
  const worstOne = worstOk && after ? [...after.events].sort((p, q) => num(p.worstPnl)! - num(q.worstPnl)!)[0] : undefined
  const money = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${native(String(Math.abs(v)), c.asset, 0)}`
  return (
    <Card id="a-exposure">
      <CardHeader title="Event exposure" sub={metric === 'Committed' ? 'Capital committed per event (cost basis incl. fees)' : 'Settlement P&L if the event resolves against these positions'}
        info="Per event, every position on it together: positions on opposite outcomes offset at settlement. Committed capital is cost. Worst settlement is the feasible outcome that pays least under reviewed settlement rules, compared with cost."
        right={options.length > 1 ? <Seg label="Exposure metric" options={options} value={metric} onChange={setMetric} /> : undefined} />
      <div className="card-b">
        {rows.length === 0 ? <div className="empty"><p>No open positions.</p></div> : <>
          <PairBars label="Event exposure before and after" fmtV={(v) => (metric === 'Committed' ? native(String(v), c.asset, 0) : money(v))}
            rows={rows.map((r) => ({ key: r.k, label: c.eventTitle(r.k), before: r.b, after: r.exited ? 0 : r.a, tag: r.isNew ? <Chip tone="accent">New</Chip> : r.exited ? <Chip>Exited</Chip> : null, onClick: () => onFocus(r.k) }))} />
          <p className="t3 chart-note">{largest && total ? `Largest event: ${c.eventTitle(largest[0])}, ${Math.round((largest[1]! / total) * 100)}% of committed capital. ` : ''}{metric === 'Worst settlement' && worstOne ? `Worst single event: ${c.eventTitle(worstOne.id)} at ${money(num(worstOne.worstPnl)!)}. ` : ''}Select an event to list its positions.</p>
        </>}
      </div>
    </Card>
  )
}

/* ── Resolution timeline ─────────────────────────────────── */
function Timeline({ c }: { c: Ctx }) {
  const { B, A } = sides(c)
  const when = (p: Pos) => c.info(p.instrument)?.resolvesAt ?? c.r.positions.find((x) => x.instrument === p.instrument)?.resolvesAt ?? null
  const by = (ps: Pos[]) => { const m = new Map<string, { v: number | null; when: string | null }>(); for (const p of ps) { const k = c.eventOf(p.instrument), g = m.get(k) ?? { v: 0, when: when(p) }; g.v = g.v == null || p.basis == null ? null : g.v + p.basis; if (!g.when) g.when = when(p); m.set(k, g) } return m }
  const eb = by(B), ea = by(A)
  const rows = [...new Set([...ea.keys(), ...eb.keys()])].map((id) => ({ id, a: ea.get(id), b: eb.get(id) }))
    .map((r) => ({ ...r, when: (r.a ?? r.b)!.when, title: c.eventTitle(r.id) })).sort((p, q) => (p.when ?? '9999').localeCompare(q.when ?? '9999'))
  const dated = rows.filter((r) => r.when), months = [...new Set(dated.map((r) => r.when!.slice(0, 7)))]
  const tot = (s: 'a' | 'b') => dated.reduce((t, r) => t + (r[s]?.v ?? 0), 0), totalA = tot('a'), totalB = tot('b')
  const after = (m: string, s: 'a' | 'b') => dated.filter((r) => r.when!.slice(0, 7) > m).reduce((t, r) => t + (r[s]?.v ?? 0), 0)
  const now = Date.now(), money = (v: number | null | undefined) => (v == null ? '—' : native(String(v), c.asset, 0))
  return (
    <Card id="a-timeline">
      <CardHeader title="Resolution timeline" sub="Committed capital by scheduled resolution date" info="Dates are scheduled resolution dates from market data. Markets can resolve later than scheduled, and redemption into cash can come later still: exposure isn’t guaranteed to end on these dates." />
      <div className="card-b">
        {rows.length === 0 ? <div className="empty"><p>No open positions.</p></div> : <>
          <div className="tl-months" role="list" aria-label="Committed capital scheduled to resolve after each month">
            {months.map((m) => { const left = after(m, 'a'), leftB = after(m, 'b'), max = Math.max(totalA, totalB) || 1
              return <div role="listitem" key={m} className="tl-m"><span className="t3">{new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' })}</span>
                <div className="tl-track"><i className="b" style={{ width: `${(leftB / max) * 100}%` }} /><i className="a" style={{ width: `${(left / max) * 100}%` }} /></div>
                <span className="r">{money(left)}<small className="t3"> scheduled after</small></span></div> })}
          </div>
          <div className="tl-list">
            {rows.map((r) => <div key={r.id} className="tl-li"><span className="t3 tnum">{day(r.when!)}</span><span className="tl-t">{r.title}</span>
              <span className="r tnum"><span className="t3">{r.b ? money(r.b.v) : '—'}</span> → {r.a ? money(r.a.v) : '—'}</span>
              <small className="t3 r">{r.when ? `${Math.max(0, Math.round((Date.parse(r.when) - now) / 86_400_000))}d` : ''}</small></div>)}
          </div>
          <div className="legend chart-note"><span><i style={{ background: 'var(--color-border-strong)' }} />start</span><span><i style={{ background: 'var(--color-accent-solid)' }} />scenario</span></div>
        </>}
      </div>
    </Card>
  )
}

/* ── Settlement range ────────────────────────────────────── */
function SettlementRange({ c, outcomes }: { c: Ctx; outcomes: number }) {
  const { M, r, asset } = c
  const cond = r.settlement.conditional, b = r.bridge
  const money = (x: number | null | undefined) => (x == null ? '—' : native(String(x), asset))
  const text = (l: string, lo: number | null, hi: number | null) => `${l}: ${money(lo)} to ${money(hi)}`
  const cw = num(cond.worst), cb = num(cond.best)
  const rows: { key: string; label: string; lo: number | null; hi: number | null; ref: number | null; color: string }[] = [
    { key: 'b', label: 'Start', lo: M.B.worst, hi: M.B.best, ref: M.B.total, color: 'var(--color-text-tertiary)' },
    { key: 'a', label: 'Scenario', lo: M.A.worst, hi: M.A.best, ref: M.A.total, color: 'var(--color-accent-solid)' },
    ...(outcomes && cw != null && cb != null ? [{ key: 'c', label: 'With assumptions', lo: cw, hi: cb, ref: num(b.endingValue), color: 'var(--color-data-3)' }] : []),
  ]
  return (
    <Card id="a-range">
      <CardHeader title="Settlement range" sub="Worst and best value at settlement, before and after" info="Cash plus each winning contract’s payout in the worst and best joint outcome the reviewed rules and relationships allow. The start includes capital added for this scenario. With assumptions applies your outcome assumptions; the verified view never does." />
      <div className="card-b">
        <div className="range-pair">
          <RangeRows label="Settlement range" rows={rows.map((x) => ({ ...x, text: text(x.label, x.lo, x.hi) }))} />
          <div className="dt-wrap range-tbl"><table className="dt">
            <thead><tr><th scope="col" /><th scope="col" className="r">Worst feasible</th><th scope="col" className="r">At reference marks</th><th scope="col" className="r">Best feasible</th></tr></thead>
            <tbody>{rows.map((x) => <tr key={x.key}><th scope="row">{x.label}</th><td className="r">{money(x.lo)}</td><td className="r">{money(x.ref)}</td><td className="r">{money(x.hi)}</td></tr>)}</tbody>
          </table></div>
        </div>
        <div className="legend chart-note"><span><i style={{ background: 'var(--color-accent-solid)' }} />worst ○ to ● best</span><span><i className="ln" style={{ background: 'var(--color-text-primary)' }} />value at reference marks</span></div>
      </div>
    </Card>
  )
}

/* ── Outcome matrix ──────────────────────────────────────── */
type Market = Payoffs['markets'][number]
const pnlOf = (m: Market | undefined, w: Winner) => (m ? num(m.outcomes.find((o) => o.winner === w)?.pnl ?? null) : null)
function marketsOf(c: Ctx) {
  const after = c.r.settlement.verified.payoffs, before = c.r.settlement.before.payoffs
  const ids = [...new Set([...(after?.markets ?? []), ...(before?.markets ?? [])].map((m) => m.id))]
  return ids.map((id) => {
    const a = after?.markets.find((m) => m.id === id), b = before?.markets.find((m) => m.id === id), m = (a ?? b)!
    const title = c.info(m.yes)?.title ?? c.info(m.no)?.title ?? c.eventTitle(m.event)
    // A market absent from one side's payoffs holds nothing there (exactly zero) when that side's payoffs exist.
    const side = (x: Market | undefined, p: Payoffs | null, w: Winner) => (x ? pnlOf(x, w) : absenceKnown(p) ? 0 : null)
    return { id, m, title, held: [m.yes, m.no].filter((i) => c.r.positions.some((p) => p.instrument === i && (n0(p.quantity) !== 0 || n0(p.initialQuantity) !== 0))),
      before: (w: Winner) => side(b, before, w), after: (w: Winner) => side(a, after, w), feasible: (w: Winner) => a?.outcomes.find((o) => o.winner === w)?.feasible ?? null,
      assumed: (w: Winner) => c.r.settlement.conditional.payoffs?.markets.find((x) => x.id === id)?.outcomes.find((o) => o.winner === w)?.feasible ?? null }
  })
}
function OutcomeMatrix({ c, ids, touched, outcomesAssumed }: { c: Ctx; ids: string[]; touched: string[]; outcomesAssumed: boolean }) {
  const after = c.r.settlement.verified.payoffs!
  // Held markets whose payoffs and feasibility the backend established completely (analyzeCaps).
  const all = marketsOf(c).filter((x) => x.held.length > 0 && ids.includes(x.id))
  const changed = (x: (typeof all)[number]) => touched.includes(x.m.yes) || touched.includes(x.m.no)
  const ordered = [...all.filter(changed), ...all.filter((x) => !changed(x))]
  // Open on the most informative pair: two markets with a reviewed relationship, else two of one event, else the first two.
  const linked = after.constraints.map((e) => [ordered.find((x) => x.id === e.left), ordered.find((x) => x.id === e.right)]).find(([l, r]) => l && r)
  const sameEvent = ordered.flatMap((x, i) => ordered.slice(i + 1).filter((y) => y.m.event === x.m.event).map((y) => [x, y]))[0]
  const lead = (linked ?? sameEvent) as (typeof all)[number][] | undefined
  const pick = lead ? [...lead, ...ordered.filter((x) => !lead.includes(x))] : ordered
  const [sel, setSel] = useState<[string | null, string | null]>([null, null])
  const aId = sel[0] && all.some((x) => x.id === sel[0]) ? sel[0] : pick[0]?.id ?? null
  const bId = sel[1] && all.some((x) => x.id === sel[1]) && sel[1] !== aId ? sel[1] : pick.find((x) => x.id !== aId)?.id ?? null
  if (!aId || !bId) return null
  const A = all.find((x) => x.id === aId)!, B = all.find((x) => x.id === bId)!
  const pairExcluded = (p: Payoffs | null, wa: Winner, wb: Winner) => !!p && p.exclusions.some((x) => (x.left === aId && x.right === bId && x.combinations.some(([u, v]) => u === wa && v === wb)) || (x.left === bId && x.right === aId && x.combinations.some(([u, v]) => u === wb && v === wa)))
  // Each cell is verified possible, impossible under reviewed rules, excluded only by this scenario's own assumptions,
  // or unknown (feasibility couldn't be established). Only verified-possible cells are ranked.
  const state = (wa: Winner, wb: Winner): 'possible' | 'impossible' | 'assumed' => {
    if (A.feasible(wa) === false || B.feasible(wb) === false || pairExcluded(after, wa, wb)) return 'impossible'
    if (outcomesAssumed && (A.assumed(wa) === false || B.assumed(wb) === false || pairExcluded(c.r.settlement.conditional.payoffs, wa, wb))) return 'assumed'
    return 'possible'
  }
  const edge = after.constraints.find((x) => (x.left === aId && x.right === bId) || (x.left === bId && x.right === aId))
  const sum = (x: number | null, y: number | null) => (x == null || y == null ? null : x + y)
  const cells = (['yes', 'no'] as Winner[]).flatMap((wa) => (['yes', 'no'] as Winner[]).map((wb) => ({ wa, wb, before: sum(A.before(wa), B.before(wb)), after: sum(A.after(wa), B.after(wb)), state: state(wa, wb) })))
  const feasible = cells.filter((x) => x.state === 'possible' && x.after != null && x.before != null)
  const delta = (x: (typeof cells)[number]) => x.after! - x.before!
  const best = [...feasible].sort((x, y) => delta(y) - delta(x))[0], worst = [...feasible].sort((x, y) => delta(x) - delta(y))[0]
  const money = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${native(String(Math.abs(v)), c.asset, 0)}`
  const side = (x: typeof A, w: Winner) => { const held = x.held.map((i) => c.info(i)?.outcome?.toLowerCase()); return held.length === 1 ? (held[0] === w ? 'for you' : 'against you') : held.length > 1 ? 'both sides held' : 'not held' }
  const W = (w: Winner) => w.toUpperCase()
  return (<>
    <div className="row" style={{ marginBottom: 'var(--space-2)', flexWrap: 'wrap' }}>
      <select className="select" value={aId} onChange={(e) => setSel([e.target.value, bId])} aria-label="First market">{all.filter((x) => x.id !== bId).map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select>
      <span className="t3">×</span>
      <select className="select" value={bId} onChange={(e) => setSel([aId, e.target.value])} aria-label="Second market">{all.filter((x) => x.id !== aId).map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select>
      <span className="spacer" />
      {edge ? <Chip tone="accent">{KIND[edge.kind]?.label ?? edge.kind}</Chip> : <Chip>No direct relationship</Chip>}
    </div>
    <p className="t3" style={{ fontSize: 'var(--font-size-xs)', marginBottom: 'var(--space-3)' }}>{edge ? `${KIND[edge.kind]?.text ?? ''} That changes the settlement range, not any probability.`
      : cells.some((x) => x.state === 'impossible') ? 'No direct relationship, but reviewed relationships through other markets in this scenario exclude some combinations.'
      : 'No reviewed relationship applies: all four combinations are possible. That isn’t an assumption that they’re independent.'}</p>
    <div className="matrix">
      <div />
      {(['yes', 'no'] as Winner[]).map((wb) => <div className="mh" key={wb}><span><b>{B.title}</b> resolves {W(wb)}<br /><small>{side(B, wb)}</small></span></div>)}
      {(['yes', 'no'] as Winner[]).map((wa) => (<FragmentRow key={wa} label={<><b>{A.title}</b> resolves {W(wa)}<br /><small>{side(A, wa)}</small></>} cells={cells.filter((x) => x.wa === wa)} money={money} />))}
    </div>
    <div style={{ marginTop: 'var(--space-4)' }}>
      <Callout icon="spark">{!best ? <>Every combination of these two markets is excluded by your assumptions.</> : (Math.abs(delta(best)) < 1 && Math.abs(delta(worst!)) < 1) ? <>This scenario doesn’t change these two markets. Pick markets you adjusted.</>
        : <>Biggest improvement: <b>{A.title} {W(best.wa)}, {B.title} {W(best.wb)}</b> <b className={delta(best) >= 0 ? 'gain' : 'loss'}>{money(delta(best))}</b>. Biggest deterioration: <b>{A.title} {W(worst!.wa)}, {B.title} {W(worst!.wb)}</b> <b className={delta(worst!) < 0 ? 'loss' : 'gain'}>{money(delta(worst!))}</b>, ending at <b className={worst!.after! < 0 ? 'loss' : 'gain'}>{money(worst!.after!)}</b>.</>}</Callout>
    </div>
  </>)
}
type Cell = { before: number | null; after: number | null; state: 'possible' | 'impossible' | 'assumed' }
function FragmentRow({ label, cells, money }: { label: ReactNode; cells: Cell[]; money: (v: number) => string }) {
  return (<>
    <div className="mh row"><span>{label}</span></div>
    {cells.map((v, i) => v.state === 'impossible' ? <div key={i} className="cell impossible"><div className="caps">Not possible</div><div className="was">Excluded by a reviewed settlement relationship</div></div>
      : v.state === 'assumed' ? <div key={i} className="cell impossible"><div className="caps">Excluded by your assumption</div><div className="was">Possible under reviewed rules</div></div>
      : <div key={i} className={cx('cell', v.after! >= 0 ? 'pos' : 'neg')}>
        {v.before == null || Math.abs(v.after! - v.before) < 0.5 ? <span className="delta flat">—</span> : <span className={cx('delta', v.after! > v.before ? 'good' : 'bad')}>{money(v.after! - v.before)}</span>}
        <div className="caps">Scenario</div><div className={cx('v', v.after! >= 0 ? 'gain' : 'loss')}>{money(v.after!)}</div><div className="was">{v.before == null ? 'not held at the start' : `was ${money(v.before)}`}</div></div>)}
  </>)
}

/* ── Payoff by event ─────────────────────────────────────── */
function Payoffs({ c, ids, touched }: { c: Ctx; ids: string[]; touched: string[] }) {
  const list = marketsOf(c).filter((x) => ids.includes(x.id))
  const [wrap, W] = useWidth<HTMLDivElement>(600)
  const untracked = touched.filter((i) => !list.some((x) => x.m.yes === i || x.m.no === i)).length
  const rowsOf = (x: (typeof list)[number]): [Winner, string][] => {
    const held = x.held.map((i) => c.info(i)?.outcome?.toLowerCase()).filter((s): s is Winner => s === 'yes' || s === 'no')
    return held.length === 1 ? [[held[0], 'if for you'], [held[0] === 'yes' ? 'no' : 'yes', 'if against']] : [['yes', 'if YES'], ['no', 'if NO']]
  }
  const vals = list.flatMap((x) => (['yes', 'no'] as Winner[]).flatMap((w) => [x.before(w), x.after(w)])).filter((v): v is number => v != null)
  const lim = Math.max(1, ...vals.map(Math.abs)) * 1.1
  const compact = W < 480, left = compact ? 84 : 240, top = compact ? 24 : 0
  const rowH = 76 + top, H = list.length * rowH + 30, X = (v: number) => left + ((v + lim) / (2 * lim)) * (W - left - 20)
  const maxName = compact ? Math.floor(W / 8) : 30
  const money = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${native(String(Math.abs(v)), c.asset, 0)}`
  const label = (v: number | null) => (v == null ? 'not held' : money(v))
  return (<>
    <div className="chart" ref={wrap}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ overflow: 'visible' }} role="img" aria-label={list.map((x) => `${x.title}: ${rowsOf(x).map(([w, l]) => `${l} ${label(x.before(w))} → ${label(x.after(w))}${x.feasible(w) === false ? ' (not possible)' : ''}`).join('; ')}`).join('. ')}>
        <g className="axis">{[-lim, -lim / 2, 0, lim / 2, lim].map((t) => <g key={t}><line className={t ? 'grid-l' : 'zero'} x1={X(t)} x2={X(t)} y1={4} y2={H - 26} strokeDasharray={t ? '2 4' : undefined} /><text x={X(t)} y={H - 8} textAnchor="middle">{t ? `${t > 0 ? '+' : '−'}${kfmt(Math.abs(t))}` : '0'}</text></g>)}</g>
        {list.map((x, i) => {
          const y0 = 20 + i * rowH + top
          return (
            <g key={x.id}>
              <text className="name" x={0} y={compact ? y0 - 14 : y0 + 18}>{x.title.length > maxName ? `${x.title.slice(0, maxName - 1)}…` : x.title}</text>
              {rowsOf(x).map(([w, l], k) => {
                const yy = y0 + k * 28, b = x.before(w), a = x.after(w), off = x.feasible(w) === false
                return (
                  <g key={l} opacity={off ? 0.45 : 1}>
                    <text className="ax" x={X(-lim) - 14} y={yy + 4} textAnchor="end">{l}{off ? ' (not possible)' : ''}</text>
                    {a == null ? null : <>
                      {b != null && <line x1={X(b)} x2={X(a)} y1={yy} y2={yy} style={{ stroke: 'var(--color-accent-solid)' }} strokeWidth={3} opacity={0.55} />}
                      {b != null && <circle cx={X(b)} cy={yy} r={5} style={{ fill: 'var(--color-bg-surface)', stroke: 'var(--color-text-secondary)' }} strokeWidth={1.6} />}
                      <circle cx={X(a)} cy={yy} r={6} style={{ fill: 'var(--color-accent-fg)' }} />
                      {(() => { const r = Math.max(X(a), X(b ?? a)) + 11, flip = r > W - 56; return <text className="lbl" x={flip ? Math.min(X(a), X(b ?? a)) - 11 : r} textAnchor={flip ? 'end' : 'start'} y={yy + 4} style={{ fill: a >= 0 ? 'var(--color-gain-fg)' : 'var(--color-loss-fg)' }}>{money(a)}</text> })()}
                    </>}
                  </g>
                )
              })}
            </g>
          )
        })}
      </svg>
    </div>
    {untracked > 0 && <p className="t3 chart-note">Shows markets with a reviewed settlement rule; {count(untracked, 'other changed position')} {untracked === 1 ? 'isn’t' : 'aren’t'} included.</p>}
  </>)
}

/* ── Positions in detail ─────────────────────────────────── */
function PositionDetail({ c, focus, onClear, onEdit }: { c: Ctx; focus: Focus; onClear: () => void; onEdit: (changeKey?: string) => void }) {
  const { r, asset } = c
  const rows = r.positions.filter((p) => n0(p.quantity) !== 0 || n0(p.initialQuantity) !== 0)
    .filter((p) => { if (!focus) return true; const [k] = keyOf(c, { key: '', instrument: p.instrument, venue: c.venueOf(p.bucket), value: null, basis: null }, focus.by); return k === focus.key })
    .map((p) => ({ p, op: r.operations.find((o) => o.bucket === p.bucket && o.instrument === p.instrument) }))
    .sort((x, y) => Number(!!y.op && n0(y.op.delta) !== 0) - Number(!!x.op && n0(x.op.delta) !== 0) || n0(y.p.value) - n0(x.p.value))
  const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${native(String(Math.abs(v)), asset)}`
  return (
    <Card id="a-positions" flush>
      <CardHeader title="Positions in detail" sub="Every position before and after the scenario’s trades, at the frozen reference marks" right={<Button size="sm" variant="ghost" icon="edit" onClick={() => onEdit()}>Edit in Build</Button>} />
      {focus && <div className="filter-bar"><span>Showing <b>{focus.label}</b></span><button type="button" className="link" onClick={onClear}>Show all</button></div>}
      <div className="dt-wrap"><table className="dt">
        <thead><tr><th scope="col">Position</th><th scope="col" className="r">Start</th><th scope="col" className="r">Scenario</th><th scope="col">Trade</th><th scope="col" className="r">Notional</th><th scope="col" className="r">Est. fee</th><th scope="col" className="r">Value at mark</th><th scope="col" className="r">Cost basis</th><th scope="col" className="r">Unrealized</th><th scope="col"><span className="sr-only">Edit</span></th></tr></thead>
        <tbody>{rows.map(({ p, op }) => { const i = c.info(p.instrument), d = num(op?.delta ?? null), side = i?.outcome?.toUpperCase(), changed = d != null && Math.abs(d) > 1e-9, isNew = n0(p.initialQuantity) === 0
          return <tr key={p.bucket + p.instrument}><td className="mkt"><span className="row"><PlatformBadge p={c.venueOf(p.bucket)} size={18} /><span>{i?.title ?? 'Unnamed market'}</span>{side === 'YES' || side === 'NO' ? <SideChip side={side} /> : null}{isNew && <Chip tone="accent">New</Chip>}</span><small className="t3 cell-sub">{c.eventTitle(c.eventOf(p.instrument))}</small></td>
            <td className="r tnum t2">{qty(p.initialQuantity)}</td><td className="r tnum">{qty(p.quantity)}</td>
            <td>{!changed ? <span className="t3">—</span> : <span className={cx('act', d! > 0 ? 'buy' : 'sell')}>{d! > 0 ? 'Buy' : 'Sell'} {qty(String(Math.abs(d!)))}</span>}</td>
            <td className="r">{!changed || op?.notional == null ? '—' : native(op.notional, asset)}</td><td className="r">{!changed ? '—' : op?.feeStatus === 'excluded' ? <span className="t3">Excluded</span> : nativeOr(op?.feeAmount, asset)}</td>
            <td className="r">{n0(p.quantity) === 0 ? native('0', asset) : nativeOr(p.value, asset)}</td><td className="r t2">{nativeOr(p.basis, asset)}</td>
            <td className={cx('r', n0(p.unrealized) > 0 ? 'gain' : n0(p.unrealized) < 0 ? 'loss' : '')}>{num(p.unrealized) == null ? '—' : signed(num(p.unrealized)!)}</td>
            <td className="r">{changed ? <Button size="sm" variant="ghost" onClick={() => onEdit(p.bucket + '|' + p.instrument)}>Edit</Button> : <span className="t3">unchanged</span>}</td></tr> })}</tbody>
      </table></div>
      <div className="foot"><span /><span>{count(rows.length, 'position')}</span></div>
    </Card>
  )
}

