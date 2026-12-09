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
import { day, native, num, venueName } from './common'
import { marketIndex, metrics, type Metrics } from './labModel'
import type { Info } from './labViews'

const DATA = ['var(--color-data-1)', 'var(--color-data-2)', 'var(--color-data-3)', 'var(--color-data-4)', 'var(--color-data-5)', 'var(--color-data-6)']
const CASH_COLOR = 'var(--color-border-strong)'
const n0 = (d: string | null | undefined) => num(d ?? null) ?? 0
const qty = (d: string | null | undefined) => { const n = num(d ?? null); return n == null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: 2 }) }
const COVERAGE: Record<string, string> = { complete_selected_model: 'Every position is covered by a reviewed settlement rule.', supported_subset: 'Covers positions with reviewed settlement rules only.', unavailable_or_supported_subset: 'Some positions have no reviewed settlement rule, so the range is unavailable.' }
/** Plain reasons for a payoff the backend couldn't establish completely. */
const GAP: Record<string, string> = { unsupported_holding: 'a market without a reviewed settlement rule', unknown_quantity: 'an unknown quantity', unknown_basis: 'an unknown cost basis',
  missing_fx_reference: 'no conversion rate for its settlement asset', connected_rule_unavailable: 'a linked market without a reviewed rule', joint_enumeration_limit: 'too many linked markets to evaluate exactly',
  inventory_incomplete: 'an incomplete account inventory', reviewed_graph_limit: 'too many linked markets to evaluate exactly', no_feasible_outcomes: 'assumptions no outcome satisfies' }
export const gapText = (gaps: string[]) => [...new Set(gaps.map((g) => GAP[g] ?? 'incomplete settlement data'))].join(', ')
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

export function AnalyzeView({ r, asset, info, venueOf, outcomes, onEdit, extra }: {
  r: Evaluation; asset: string; info: (id: string) => Info | undefined; venueOf: (b: string) => string; outcomes: number
  onEdit: (changeKey?: string) => void; extra?: ReactNode
}) {
  const { eventOf, eventTitle } = useEventOf(r, info)
  const M = useMemo(() => metrics(r, eventOf), [r, eventOf])
  const [focus, setFocus] = useState<Focus>(null)
  const c: Ctx = { r, M, asset, info, venueOf, eventOf, eventTitle }
  const b = r.bridge, money = (x: number | null) => (x == null ? 'Unavailable' : native(String(x), asset))
  const dv = M.A.total != null && M.B.total != null ? M.A.total - M.B.total : null
  const v = r.settlement.verified
  const steps = [num(b.startingValue), num(b.addedCapital), num(b.executionEffect), num(b.fees), num(b.remarkEffect), num(b.endingValue)]
  const touched = [...new Set(r.operations.filter((o) => n0(o.delta) !== 0).map((o) => o.instrument))]
  return (<>
    {r.status === 'underfunded' && <Callout tone="warn" icon="alert">Not enough cash on a venue for these trades{M.shortfall ? `: at least ${money(M.shortfall)} more is needed` : ''}. Add virtual capital in Build to fund them. <button type="button" className="link" onClick={() => onEdit()}>Back to Build</button></Callout>}
    <section className="an-area section-stack anchor" id="a-portfolio" aria-labelledby="a-portfolio-h">
      <h2 className="an-area-h" id="a-portfolio-h">Portfolio impact</h2>
      <section className="an-summary anchor" id="a-summary" aria-label="Scenario summary">
        <div className="an-primary">
          <div className="an-big">
            <div className="l">Value at reference marks <InfoTip text="Cash plus positions at the frozen reference prices. Trades at your assumed price move value between cash and contracts; only the gap to the mark and fees change it. Added capital is part of the start, never a gain." /></div>
            <div className="v">{money(M.A.total)}</div>
            <div className="f">{M.B.total == null ? 'Start unavailable' : `Start ${money(M.B.total)}`}, <span className={cx(dv == null || Math.abs(dv) < 0.5 ? 't3' : dv > 0 ? 'gain' : 'loss')}>{dv == null ? 'change unavailable' : Math.abs(dv) < 0.5 ? 'no change' : `${dv > 0 ? '+' : '−'}${money(Math.abs(dv))} from start`}</span></div>
          </div>
          <div className="an-big">
            <div className="l">Feasible settlement range <InfoTip text="Cash plus each winning contract’s payout, in the worst and best joint outcome that the reviewed settlement rules and relationships allow. Not a forecast: no outcome is weighted by likelihood." /></div>
            <div className="v">{M.A.worst == null || M.A.best == null ? 'Unavailable' : <>{money(M.A.worst)} <span className="t3">to</span> {money(M.A.best)}</>}</div>
            <div className="f">{M.B.worst == null || M.B.best == null ? 'Start unavailable' : `Start ${money(M.B.worst)} to ${money(M.B.best)}`}{v.coverage === 'unavailable_or_supported_subset' && v.worst == null ? '. Some positions have no reviewed settlement rule' : ''}</div>
          </div>
        </div>
        <div className="an-secondary">
          <Mini l="Cash after trades" v={money(M.A.cash)} f={M.B.cash == null ? 'start unavailable' : `start ${money(M.B.cash)}`} tone={M.A.cash != null && M.A.cash < -0.005 ? 'loss' : undefined} />
          <Mini l="Capital committed" v={money(M.A.committed)} f={`start ${money(M.B.committed)}`} info="Cost basis of open positions, including acquisition fees." />
          <Mini l="Est. fees on trades" v={M.fees == null ? 'Unknown' : money(M.fees)} f={b.fees == null ? 'set a fee in the assumptions' : 'hypothetical trades only'} tone={b.fees == null ? 'warn' : undefined} />
          <Mini l="Funding required" v={M.shortfall ? money(M.shortfall) : 'None'} f={M.shortfall ? 'beyond cash on its venue' : 'fits available cash'} tone={M.shortfall ? 'warn' : undefined} />
        </div>
      </section>
      <Card id="a-bridge">
        <CardHeader title="Value bridge" sub="From start to scenario value at reference prices" info="Start, plus capital added for this scenario, plus the gap between your assumed prices and the reference marks, minus estimated fees. Added capital is contributed, not earned." />
        <div className="card-b">{steps[0] == null || steps[5] == null ? <p className="t3">Unavailable: a position has no reference price, so value at mark can’t be calculated.</p> : <>
          <Waterfall label="Value bridge" steps={[
            { label: 'Start', value: steps[0], kind: 'total' },
            { label: 'Added capital', value: steps[1] ?? 0, kind: 'step', note: 'contributed', muted: !steps[1] },
            { label: 'Price vs. mark', value: steps[2] ?? 0, kind: 'step', note: 'your prices', muted: !steps[2] || Math.abs(steps[2]) < 0.005 },
            { label: 'Est. fees', value: -Math.abs(steps[3] ?? 0), kind: 'step', note: steps[3] == null ? 'unknown' : undefined, muted: !steps[3] },
            ...(steps[4] ? [{ label: 'Mark changes', value: steps[4], kind: 'step' as const, note: 'assumed' }] : []),
            { label: 'Scenario', value: steps[5], kind: 'total' },
          ]} />
          {steps[3] == null && <p className="t3 chart-note stale">Fees are unknown and not included. Set a fee in the assumptions to include them.</p>}
        </>}</div>
      </Card>
    </section>

    <section className="an-area section-stack anchor" id="a-exposure-area" aria-labelledby="a-exposure-h">
      <h2 className="an-area-h" id="a-exposure-h">Exposure impact</h2>
      <Allocation c={c} focus={focus} onFocus={setFocus} />
      <div className="joined stack" id="a-events">
        <Exposure c={c} onFocus={(key) => setFocus(key ? { by: 'Event', key, label: eventTitle(key) } : null)} />
        <Timeline c={c} />
      </div>
    </section>

    <section className="an-area section-stack anchor" id="a-settle" aria-labelledby="a-settle-h">
      <h2 className="an-area-h" id="a-settle-h">Settlement impact</h2>
      <div className="joined stack">
        <SettlementRange c={c} outcomes={outcomes} />
        <Card id="matrix">
          <CardHeader title="Outcome matrix" sub="Settlement P&L of two markets’ positions in each joint outcome" info="P&L is the payout minus cost basis of every position on each market. Excluded combinations come from reviewed settlement relationships; markets without one aren’t assumed to be independent." />
          <div className="card-b"><OutcomeMatrix c={c} touched={touched} outcomesAssumed={outcomes > 0} /></div>
        </Card>
      </div>
      <Card id="payoff">
        <CardHeader title="Payoff by event" sub="Settlement P&L by outcome for each market this scenario changes" info="Each market’s settlement P&L if YES or NO wins: ○ at the start, ● in the scenario. This is one market’s outcome, not the whole portfolio’s worst case." />
        <div className="card-b"><Payoffs c={c} touched={touched} /></div>
      </Card>
      {extra}
    </section>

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
  return by === 'Venue' ? [p.venue, venueName(p.venue)] : by === 'Event' ? [c.eventOf(p.instrument), c.eventTitle(c.eventOf(p.instrument))] : [i?.category ?? 'Unclassified', i?.category ?? 'Unclassified']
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
function Allocation({ c, focus, onFocus }: { c: Ctx; focus: Focus; onFocus: (f: Focus) => void }) {
  const [by, setBy] = useState<NonNullable<Focus>['by']>('Category')
  const [basis, setBasis] = useState<'Open positions' | 'Incl. cash'>('Open positions')
  const withCash = basis === 'Incl. cash', { B, A } = sides(c)
  const cashB = c.M.B.cash, cashA = c.M.A.cash, negCash = withCash && ((cashA ?? 0) < -0.005 || (cashB ?? 0) < -0.005)
  const gb = groups(c, B, by), ga = groups(c, A, by)
  // Largest groups first, so the palette's distinct colors go to the groups that matter most.
  const keys = [...new Set([...(gb?.keys() ?? []), ...(ga?.keys() ?? [])])].sort((p, q) => ((ga?.get(q)?.value ?? 0) + (gb?.get(q)?.value ?? 0)) - ((ga?.get(p)?.value ?? 0) + (gb?.get(p)?.value ?? 0)))
  const color = (k: string, i: number) => (by === 'Venue' ? venueColor(k) : DATA[i % DATA.length])
  const segs = (g: ReturnType<typeof groups>, cash: number | null): { segs: StackSeg[] | null; total: number | null } => {
    if (!g || (withCash && cash == null)) return { segs: null, total: null }
    const s: StackSeg[] = keys.flatMap((k, i) => (g.get(k)?.value ? [{ key: k, label: g.get(k)!.label, value: g.get(k)!.value, color: color(k, i) }] : []))
    if (withCash) s.push({ key: 'cash', label: 'Cash', value: Math.max(0, cash!), color: CASH_COLOR })
    return { segs: s, total: s.reduce((t, x) => t + x.value, 0) }
  }
  const b = segs(gb, cashB), a = segs(ga, cashA)
  const rows = [...keys, ...(withCash ? ['cash'] : [])].map((k, i) => {
    const bv = k === 'cash' ? Math.max(0, cashB ?? 0) : gb?.get(k)?.value ?? 0, av = k === 'cash' ? Math.max(0, cashA ?? 0) : ga?.get(k)?.value ?? 0
    return { key: k, label: k === 'cash' ? 'Cash' : (ga?.get(k) ?? gb?.get(k))?.label ?? k, color: k === 'cash' ? CASH_COLOR : color(k, i), bv, av, bs: b.total ? bv / b.total : null, as: a.total ? av / a.total : null }
  }).sort((p, q) => q.av - p.av || q.bv - p.bv)
  const largest = (s: 'as' | 'bs') => rows.filter((x) => x.key !== 'cash').reduce((m, x) => Math.max(m, x[s] ?? 0), 0)
  const money = (v: number) => native(String(v), c.asset, 0)
  const pick = (k: string | null) => onFocus(k && k !== 'cash' ? { by, key: k, label: rows.find((r) => r.key === k)?.label ?? k } : null)
  return (
    <Card id="a-alloc">
      <CardHeader title="Allocation" sub={withCash ? '% of total value at reference marks (cash + positions)' : '% of open-position value at reference marks (cash excluded)'}
        info="Market-value allocation at the frozen reference marks. It differs from capital committed (cost) and from settlement exposure, and a more even allocation isn’t necessarily less risk."
        right={<div className="row" style={{ flexWrap: 'wrap' }}><Seg label="Allocation basis" options={['Open positions', 'Incl. cash'] as const} value={basis} onChange={setBasis} /><Seg label="Allocation by" options={['Category', 'Venue', 'Event'] as const} value={by} onChange={(x) => { setBy(x); onFocus(null) }} /></div>} />
      <div className="card-b">
        {negCash ? <p className="t3">Cash-inclusive allocation is unavailable: purchases exceed cash (a funding requirement), so there is no positive cash share. Use “Open positions”.</p>
          : b.segs == null || a.segs == null ? <p className="t3">Allocation is unavailable: a position has no reference price, so its market value is unknown.</p>
          : rows.length === 0 ? <div className="empty"><p>No open positions.</p></div> : <>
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
function Exposure({ c, onFocus }: { c: Ctx; onFocus: (key: string | null) => void }) {
  const before = c.r.settlement.before.payoffs, after = c.r.settlement.verified.payoffs
  const worstAvailable = !!after && after.status !== 'unavailable'
  const [metric, setMetric] = useState<'Worst settlement' | 'Committed'>(worstAvailable ? 'Worst settlement' : 'Committed')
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
  const total = [...ca.values()].reduce<number>((s, x) => s + (x ?? 0), 0)
  const largest = [...ca].filter(([, x]) => x != null).sort((p, q) => q[1]! - p[1]!)[0]
  const worstOne = after?.status === 'available' ? [...after.events].filter((e) => num(e.worstPnl) != null).sort((p, q) => num(p.worstPnl)! - num(q.worstPnl)!)[0] : undefined
  const missingRows = rows.filter((r) => metric === 'Worst settlement' && !r.exited && r.a == null)
  const missing = missingRows.length
  const missingWhy = gapText(missingRows.flatMap((r) => after?.events.find((e) => e.id === r.k)?.gaps ?? ['unsupported_holding']))
  const money = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${native(String(Math.abs(v)), c.asset, 0)}`
  return (
    <Card id="a-exposure">
      <CardHeader title="Event exposure" sub={metric === 'Committed' ? 'Capital committed per event (cost basis incl. fees)' : 'Settlement P&L if the event resolves against these positions'}
        info="Per event, every position on it together: positions on opposite outcomes offset at settlement. Committed capital is cost. Worst settlement is the feasible outcome that pays least under reviewed settlement rules, compared with cost."
        right={<Seg label="Exposure metric" options={['Worst settlement', 'Committed'] as const} value={metric} onChange={setMetric} />} />
      <div className="card-b">
        {rows.length === 0 ? <div className="empty"><p>No open positions.</p></div> : <>
          <PairBars label="Event exposure before and after" fmtV={(v) => (metric === 'Committed' ? native(String(v), c.asset, 0) : money(v))}
            rows={rows.map((r) => ({ key: r.k, label: c.eventTitle(r.k), before: r.b, after: r.exited ? 0 : r.a, tag: r.isNew ? <Chip tone="accent">New</Chip> : r.exited ? <Chip>Exited</Chip> : null, onClick: () => onFocus(r.k) }))} />
          <p className="t3 chart-note">{largest && total > 0 ? `Largest event: ${c.eventTitle(largest[0])}, ${Math.round((largest[1]! / total) * 100)}% of committed capital. ` : ''}{metric === 'Worst settlement' && worstOne ? `Worst single event: ${c.eventTitle(worstOne.id)} at ${money(num(worstOne.worstPnl)!)}. ` : ''}{missing ? `${count(missing, 'event')} show n/a: ${missingWhy}. ` : ''}{metric === 'Worst settlement' && after?.status === 'partial' && !worstOne ? 'Worst single event is unavailable until every event is fully covered. ' : ''}Select an event to list its positions.</p>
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
            {rows.map((r) => <div key={r.id} className="tl-li"><span className="t3 tnum">{r.when ? day(r.when) : 'Undated'}</span><span className="tl-t">{r.title}</span>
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
  const money = (x: number | null | undefined) => (x == null ? 'Unavailable' : native(String(x), asset))
  const text = (l: string, lo: number | null, hi: number | null) => `${l}: ${lo == null || hi == null ? 'unavailable' : `${money(lo)} to ${money(hi)}`}`
  const rows: { key: string; label: string; lo: number | null; hi: number | null; ref: number | null; color: string }[] = [
    { key: 'b', label: 'Start', lo: M.B.worst, hi: M.B.best, ref: M.B.total, color: 'var(--color-text-tertiary)' },
    { key: 'a', label: 'Scenario', lo: M.A.worst, hi: M.A.best, ref: M.A.total, color: 'var(--color-accent-solid)' },
    ...(outcomes ? [{ key: 'c', label: 'With assumptions', lo: num(cond.worst), hi: num(cond.best), ref: num(b.endingValue), color: 'var(--color-data-3)' }] : []),
  ]
  const coverage = r.settlement.verified.coverage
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
        {coverage && COVERAGE[coverage] && coverage !== 'complete_selected_model' && <p className="t3 chart-note">{COVERAGE[coverage]}</p>}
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
      assumed: (w: Winner) => c.r.settlement.conditional.payoffs?.markets.find((x) => x.id === id)?.outcomes.find((o) => o.winner === w)?.feasible ?? null,
      gaps: [...(a?.coverage === 'partial' ? (after?.events.find((e) => e.id === m.event)?.gaps ?? []) : [])] }
  })
}
function OutcomeMatrix({ c, touched, outcomesAssumed }: { c: Ctx; touched: string[]; outcomesAssumed: boolean }) {
  const after = c.r.settlement.verified.payoffs
  // Markets this scenario holds on either side (connected but unheld markets add nothing to a cell).
  const all = marketsOf(c).filter((x) => x.held.length > 0)
  const changed = (x: (typeof all)[number]) => touched.includes(x.m.yes) || touched.includes(x.m.no)
  const ordered = [...all.filter(changed), ...all.filter((x) => !changed(x))]
  // Open on the most informative pair: two markets with a reviewed relationship, else two of one event, else the first two.
  const linked = after?.constraints.map((e) => [ordered.find((x) => x.id === e.left), ordered.find((x) => x.id === e.right)]).find(([l, r]) => l && r)
  const sameEvent = ordered.flatMap((x, i) => ordered.slice(i + 1).filter((y) => y.m.event === x.m.event).map((y) => [x, y]))[0]
  const lead = (linked ?? sameEvent) as (typeof all)[number][] | undefined
  const pick = lead ? [...lead, ...ordered.filter((x) => !lead.includes(x))] : ordered
  const [sel, setSel] = useState<[string | null, string | null]>([null, null])
  if (!after || after.status === 'unavailable') return <div className="empty"><p>Unavailable: the reviewed settlement rules for these positions couldn’t be evaluated together.</p></div>
  const aId = sel[0] && all.some((x) => x.id === sel[0]) ? sel[0] : pick[0]?.id ?? null
  const bId = sel[1] && all.some((x) => x.id === sel[1]) && sel[1] !== aId ? sel[1] : pick.find((x) => x.id !== aId)?.id ?? null
  if (!aId || !bId) return <div className="empty"><p>The outcome matrix needs two markets with reviewed settlement rules. {all.length === 1 ? 'This scenario holds one; its payoffs are shown below.' : 'Add positions to see joint outcomes.'}</p></div>
  const A = all.find((x) => x.id === aId)!, B = all.find((x) => x.id === bId)!
  const pairExcluded = (p: Payoffs | null, wa: Winner, wb: Winner) => !!p && p.exclusions.some((x) => (x.left === aId && x.right === bId && x.combinations.some(([u, v]) => u === wa && v === wb)) || (x.left === bId && x.right === aId && x.combinations.some(([u, v]) => u === wb && v === wa)))
  // Each cell is verified possible, impossible under reviewed rules, excluded only by this scenario's own assumptions,
  // or unknown (feasibility couldn't be established). Only verified-possible cells are ranked.
  const state = (wa: Winner, wb: Winner): 'possible' | 'impossible' | 'assumed' | 'unknown' => {
    if (A.feasible(wa) === false || B.feasible(wb) === false || pairExcluded(after, wa, wb)) return 'impossible'
    if (A.feasible(wa) == null || B.feasible(wb) == null) return 'unknown'
    if (outcomesAssumed && (A.assumed(wa) === false || B.assumed(wb) === false || pairExcluded(c.r.settlement.conditional.payoffs, wa, wb))) return 'assumed'
    return 'possible'
  }
  const unknown = (['yes', 'no'] as Winner[]).some((w) => A.feasible(w) == null || B.feasible(w) == null)
  const edge = after.constraints.find((x) => (x.left === aId && x.right === bId) || (x.left === bId && x.right === aId))
  const sum = (x: number | null, y: number | null) => (x == null || y == null ? null : x + y)
  const gaps = [...A.gaps, ...B.gaps]
  const cells = (['yes', 'no'] as Winner[]).flatMap((wa) => (['yes', 'no'] as Winner[]).map((wb) => ({ wa, wb, before: sum(A.before(wa), B.before(wb)), after: sum(A.after(wa), B.after(wb)), state: state(wa, wb), why: gaps.length ? gapText(gaps) : 'cost basis unknown' })))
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
    <p className="t3" style={{ fontSize: 'var(--font-size-xs)', marginBottom: 'var(--space-3)' }}>{unknown ? 'Feasibility is unknown for some combinations: these markets link to a market without a reviewed settlement rule. Unknown combinations aren’t ranked.'
      : edge ? `${KIND[edge.kind]?.text ?? ''} That changes the settlement range, not any probability.`
      : cells.some((x) => x.state === 'impossible') ? 'No direct relationship, but reviewed relationships through other markets in this scenario exclude some combinations.'
      : 'No reviewed relationship applies: all four combinations are possible. That isn’t an assumption that they’re independent.'}</p>
    <div className="matrix">
      <div />
      {(['yes', 'no'] as Winner[]).map((wb) => <div className="mh" key={wb}><span><b>{B.title}</b> resolves {W(wb)}<br /><small>{side(B, wb)}</small></span></div>)}
      {(['yes', 'no'] as Winner[]).map((wa) => (<FragmentRow key={wa} label={<><b>{A.title}</b> resolves {W(wa)}<br /><small>{side(A, wa)}</small></>} cells={cells.filter((x) => x.wa === wa)} money={money} />))}
    </div>
    <div style={{ marginTop: 'var(--space-4)' }}>
      <Callout icon="spark">{!best ? <>No combination can be ranked: {unknown ? 'feasibility is unknown' : 'payoffs are unavailable'} for these markets.</> : (Math.abs(delta(best)) < 1 && Math.abs(delta(worst!)) < 1) ? <>This scenario doesn’t change these two markets. Pick markets you adjusted.</>
        : <>Biggest improvement: <b>{A.title} {W(best.wa)}, {B.title} {W(best.wb)}</b> <b className={delta(best) >= 0 ? 'gain' : 'loss'}>{money(delta(best))}</b>. Biggest deterioration: <b>{A.title} {W(worst!.wa)}, {B.title} {W(worst!.wb)}</b> <b className={delta(worst!) < 0 ? 'loss' : 'gain'}>{money(delta(worst!))}</b>, ending at <b className={worst!.after! < 0 ? 'loss' : 'gain'}>{money(worst!.after!)}</b>.</>}</Callout>
    </div>
  </>)
}
type Cell = { before: number | null; after: number | null; state: 'possible' | 'impossible' | 'assumed' | 'unknown'; why: string }
function FragmentRow({ label, cells, money }: { label: ReactNode; cells: Cell[]; money: (v: number) => string }) {
  return (<>
    <div className="mh row"><span>{label}</span></div>
    {cells.map((v, i) => v.state === 'impossible' ? <div key={i} className="cell impossible"><div className="caps">Not possible</div><div className="was">Excluded by a reviewed settlement relationship</div></div>
      : v.state === 'assumed' ? <div key={i} className="cell impossible"><div className="caps">Excluded by your assumption</div><div className="was">Possible under reviewed rules</div></div>
      : v.after == null ? <div key={i} className="cell"><div className="caps">{v.state === 'unknown' ? 'Feasibility unknown' : 'Scenario'}</div><div className="v t3">Unavailable</div><div className="was">{v.why}</div></div>
      : <div key={i} className={cx('cell', v.state === 'unknown' ? 'unknown' : v.after >= 0 ? 'pos' : 'neg')}>
        {v.before == null || Math.abs(v.after - v.before) < 0.5 ? <span className="delta flat">—</span> : <span className={cx('delta', v.after > v.before ? 'good' : 'bad')}>{money(v.after - v.before)}</span>}
        <div className="caps">{v.state === 'unknown' ? 'Feasibility unknown' : 'Scenario'}</div><div className={cx('v', v.after >= 0 ? 'gain' : 'loss')}>{money(v.after)}</div><div className="was">{v.before == null ? 'start unavailable' : `was ${money(v.before)}`}</div></div>)}
  </>)
}

/* ── Payoff by event ─────────────────────────────────────── */
function Payoffs({ c, touched }: { c: Ctx; touched: string[] }) {
  const after = c.r.settlement.verified.payoffs
  const list = marketsOf(c).filter((x) => touched.includes(x.m.yes) || touched.includes(x.m.no))
  const [wrap, W] = useWidth<HTMLDivElement>(600)
  const untracked = touched.filter((i) => !list.some((x) => x.m.yes === i || x.m.no === i)).length
  if (!after || after.status === 'unavailable') return <div className="empty"><p>Unavailable: the reviewed settlement rules for these positions couldn’t be evaluated.</p></div>
  if (!list.length) return <div className="empty"><p>{untracked ? 'The markets this scenario changes have no reviewed settlement rule, so their payoffs are unavailable.' : 'Add or change a position to see its settlement payoffs.'}</p></div>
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
  const label = (v: number | null) => (v == null ? 'unavailable' : money(v))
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
                    {a == null ? <text className="ax" x={X(0) + 6} y={yy + 4}>Unavailable</text> : <>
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
    {untracked > 0 && <p className="t3 chart-note">{count(untracked, 'changed position')} without a reviewed settlement rule {untracked === 1 ? 'isn’t' : 'aren’t'} shown.</p>}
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
            <td className="r">{!changed || op?.notional == null ? '—' : native(op.notional, asset)}</td><td className="r">{!changed ? '—' : op?.feeStatus === 'excluded' ? <span className="t3">Excluded</span> : op?.feeAmount == null ? <span className="stale">Unknown</span> : native(op.feeAmount, asset)}</td>
            <td className="r">{n0(p.quantity) === 0 ? native('0', asset) : native(p.value, asset)}</td><td className="r t2">{native(p.basis, asset)}</td>
            <td className={cx('r', n0(p.unrealized) > 0 ? 'gain' : n0(p.unrealized) < 0 ? 'loss' : '')}>{num(p.unrealized) == null ? 'Unavailable' : signed(num(p.unrealized)!)}</td>
            <td className="r">{changed ? <Button size="sm" variant="ghost" onClick={() => onEdit(p.bucket + '|' + p.instrument)}>Edit</Button> : <span className="t3">unchanged</span>}</td></tr> })}</tbody>
      </table></div>
      <div className="foot"><span /><span>{count(rows.length, 'position')}</span></div>
    </Card>
  )
}

