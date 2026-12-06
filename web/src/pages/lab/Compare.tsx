/* Scenario Lab › Compare: the scenarios the user picks, side by side. Each scenario is measured against its own
   starting point, so a $10,000 scratch portfolio isn't "worse" than an inherited $50,000 one because it is smaller.
   Normalized views are shown only where the denominator (the scenario's own starting value) is positive. */
import { useState } from 'react'
import { Callout, Card, Seg, cx } from '../../components/ui'
import { InfoTip } from '../../components/overlays'
import { CAT_COLOR, PLATFORM_NAME } from '../../data/labels'
import type { Category } from '../../data/types'
import { fmtDate, holdingsAllocation } from '../../lib/finance'
import { HELP } from '../../lib/help'
import { orderVenues } from '../../data/venues'
import { count } from '../../lib/text'
import { feeLabel } from '../../lib/fees'
import { fmt, pct, sfmt } from '../../lib/format'
import * as SC from '../../lib/scenarios'
import type { Scenario } from '../../lib/scenarios'
import { RangeRows, StackBars, type StackSeg } from './charts'
import { ROWS, judge, rowValue, type Evaluation, type Row } from './model'

type Basis = 'Absolute' | 'Change from start' | '% of own start'
const MAX_PICK = 5

const fundingText = (s: Scenario) => orderVenues(Object.keys(s.funding)).filter((p) => (s.funding[p] ?? 0) > 0).map((p) => `${PLATFORM_NAME[p]} ${fmt(s.funding[p]!)}`).join(', ') || 'None'
/** Everything that makes two scenarios' starting assumptions different (not just total capital). */
export const assumptionKey = (s: Scenario, e: Evaluation) => JSON.stringify([s.baseline, Object.entries(s.funding).filter(([, v]) => (v ?? 0) !== 0).sort(), e.fees, e.constraints.map((c) => `${c.a}|${c.b}|${c.cls}`).sort(), s.baseline === 'portfolio' ? s.baseAsOf ?? null : null])

export function CompareView({ scenarios, evals, actual, activeKey, onOpen }: { scenarios: Scenario[]; evals: Record<string, Evaluation>; actual: Evaluation; activeKey: string; onOpen: (k: string) => void }) {
  const [picked, setPicked] = useState<string[]>(() => [activeKey, ...scenarios.map((s) => s.key).filter((k) => k !== activeKey)].filter((k) => scenarios.some((s) => s.key === k)).slice(0, 4))
  const [withActual, setWithActual] = useState(true)
  const [basis, setBasis] = useState<Basis>('Absolute')
  const list = scenarios.filter((s) => picked.includes(s.key))
  const toggle = (k: string) => setPicked((p) => (p.includes(k) ? p.filter((x) => x !== k) : p.length >= MAX_PICK ? p : [...p, k]))
  const differs = list.length > 1 && new Set(list.map((s) => assumptionKey(s, evals[s.key]))).size > 1
  if (scenarios.length === 0) return <Card id="c-pick"><div className="empty"><p>No scenarios yet. Create one to compare it with your current portfolio.</p></div></Card>

  const norm = (v: number | null, e: Evaluation) => {
    const s0 = e.B.totalValue
    if (v == null) return null
    if (basis === 'Absolute') return v
    if (s0 == null) return null
    if (basis === 'Change from start') return v - s0
    return s0 > 0 ? ((v - s0) / s0) * 100 : null
  }
  const fmtN = (v: number) => (basis === '% of own start' ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}%` : basis === 'Absolute' ? fmt(v) : sfmt(v))
  const entries = [...(withActual ? [{ key: 'actual', name: 'Current portfolio', color: 'var(--color-text-tertiary)', e: actual, s: null as Scenario | null }] : []), ...list.map((s) => ({ key: s.key, name: s.name, color: s.color, e: evals[s.key], s }))]
  const legendName = (x: (typeof entries)[number]) => <tspan><tspan style={{ fill: x.color }}>● </tspan>{x.name.length > 30 ? `${x.name.slice(0, 29)}…` : x.name}<title>{x.name}</title></tspan>
  // One report: what is compared and on which basis, the headline figures, the charts, then every difference.
  return (
    <div className="report cmp-report">
    <section className="report-sec anchor" id="c-pick" aria-labelledby="c-pick-h">
      <div className="report-h"><div><h3 id="c-pick-h">Scenarios to compare</h3><p>Pick up to {MAX_PICK}</p></div>
        <Seg label="Comparison basis" options={['Absolute', 'Change from start', '% of own start'] as const} value={basis} onChange={setBasis} /></div>
      <div className="cmp-pick">
        <label className={cx('pick-chip', withActual && 'on')}><input type="checkbox" checked={withActual} onChange={(e) => setWithActual(e.target.checked)} /><i style={{ background: 'var(--color-text-tertiary)' }} />Current portfolio <small>actual</small></label>
        {scenarios.map((s) => {
          const on = picked.includes(s.key), e = evals[s.key]
          return (
            <label key={s.key} className={cx('pick-chip', on && 'on')} title={!on && picked.length >= MAX_PICK ? `Up to ${MAX_PICK} at a time` : undefined}>
              <input type="checkbox" checked={on} disabled={!on && picked.length >= MAX_PICK} onChange={() => toggle(s.key)} aria-label={`Compare ${s.name}`} />
              <i style={{ background: s.color }} />{s.name}<small>{s.adjs.length} position{s.adjs.length === 1 ? '' : 's'}{Object.keys(e.sim.errors).length ? ', incomplete' : ''}</small>
            </label>
          )
        })}
      </div>
      {differs && <div className="cmp-note"><Callout icon="info">These scenarios start from different portfolios, capital, funding venues or assumptions. Compare their <b>change from start</b> or <b>% of own start</b>; a larger absolute value can simply mean more starting capital.</Callout></div>}
      {entries.length > 0 && <><p className="caps cmp-keys-h">{basis === 'Absolute' ? 'Value at reference marks' : basis === 'Change from start' ? 'Value change from own start' : 'Value change, % of own start'}</p><dl className="cmp-keys" aria-label={`Value at reference marks, ${basis.toLowerCase()}`}>
        {entries.map((x) => { const v = norm(x.e.A.totalValue, x.e)
          return <div key={x.key}><dt><i className="sw" style={{ background: x.color }} /><span title={x.name}>{x.name}</span></dt><dd>{v == null ? <span className="t3">Unavailable</span> : fmtN(v)}</dd></div> })}
      </dl></>}
    </section>

    <div className="report-split anchor" id="c-charts">
      <section className="report-sec" id="c-range" aria-labelledby="c-range-h">
        <div className="report-h"><div><h3 id="c-range-h">Settlement range</h3><p>{basis === 'Absolute' ? 'Range from worst to best value. The tick is the value at reference prices' : basis === 'Change from start' ? 'Worst → best feasible value minus each scenario’s own starting value' : 'Worst → best feasible value as a change in % of each scenario’s own starting value'}</p></div></div>
        <div>
          <RangeRows label="Settlement range by scenario" rows={entries.map((x) => {
            const lo = norm(x.e.A.worstValue, x.e), hi = norm(x.e.A.bestValue, x.e), ref = norm(x.e.A.totalValue, x.e)
            return { key: x.key, label: legendName(x), text: `${x.name}: ${lo == null || hi == null ? 'unavailable' : `${fmtN(lo)} to ${fmtN(hi)}`}`, lo, hi, ref, color: x.color }
          })} />
          {basis === '% of own start' && entries.some((x) => x.e.B.totalValue == null || x.e.B.totalValue <= 0) && <p className="t3 chart-note">% is unavailable for a scenario whose starting value is zero or unknown (an empty portfolio with no added capital).</p>}
        </div>
      </section>
      <section className="report-sec" id="c-deploy" aria-labelledby="c-deploy-h">
        <div className="report-h"><div><h3 id="c-deploy-h">Capital deployment</h3><p>Scenario value at reference marks: positions vs. cash</p></div></div>
        <div>
          <StackBars label="Positions and cash by scenario" rows={entries.map((x) => {
            const pv = x.e.A.positionsValue, cash = x.e.A.cash
            const segs: StackSeg[] | null = pv == null ? null : [{ key: 'pos', label: 'Positions', value: pv, color: x.color }, { key: 'cash', label: 'Cash', value: Math.max(0, cash), color: 'var(--color-border-strong)' }]
            return { key: x.key, label: <span className="row"><i className="sw" style={{ background: x.color }} />{x.name}</span>, segs, total: pv == null ? null : pv + Math.max(0, cash), note: x.e.A.shortfall > 0 ? <span className="stale">needs {fmt(x.e.A.shortfall)} funding</span> : x.e.A.fees ? `fees ${fmt(x.e.A.fees, 2)}${x.e.A.feesUnavailable ? ' + n/a' : ''}` : undefined }
          })} />
        </div>
      </section>
    </div>
    <section className="report-sec" id="c-alloc" aria-labelledby="c-alloc-h">
        <div className="report-h"><div><h3 id="c-alloc-h">Allocation by category</h3><p>% of open-position value at reference marks</p></div></div>
        <div>
          <StackBars label="Category allocation by scenario" rows={entries.map((x) => {
            const a = holdingsAllocation(Object.values(x.e.sim.holdings), 'category')
            return { key: x.key, label: <span className="row"><i className="sw" style={{ background: x.color }} />{x.name}</span>, segs: a.total == null ? null : a.segments.map((s) => ({ key: s.key, label: s.label, value: s.value, color: CAT_COLOR[s.key as Category] })), total: a.total }
          })} />
          <div className="legend chart-note">{(Object.keys(CAT_COLOR) as Category[]).map((c) => <span key={c}><i style={{ background: CAT_COLOR[c] }} />{c}</span>)}</div>
        </div>
    </section>

    <section className="report-sec flush anchor" id="c-table" aria-labelledby="c-table-h">
      <div className="report-h"><div><h3 id="c-table-h">Detailed comparison <InfoTip text={HELP.compareBasis} /></h3><p>Change from each scenario’s own start</p></div></div>
      <div className="dt-wrap">
        <table className="dt cmp-table">
          <thead><tr>
            <th scope="col" className="sticky">Metric</th>
            {withActual && <th scope="col" className="r">Current portfolio<small>actual</small></th>}
            {list.map((s) => (
              <th scope="col" key={s.key} className={cx('r', s.key === activeKey && 'is-active')}>
                <button type="button" className="col-btn" aria-pressed={s.key === activeKey} onClick={() => onOpen(s.key)}><i style={{ background: s.color }} />{s.name}</button>
                <small>{s.adjs.length} position{s.adjs.length === 1 ? '' : 's'}, {SC.statusLabel(s).toLowerCase()}{Object.keys(evals[s.key].sim.errors).length ? ', incomplete' : ''}</small>
              </th>
            ))}
          </tr></thead>
          <tbody>
            <Meta label="Starts from" actual="—" list={list} cell={(s) => (s.baseline === 'scratch' ? 'Empty portfolio' : `Current portfolio${s.baseAsOf ? ` (${fmtDate(s.baseAsOf)})` : ''}`)} withActual={withActual} activeKey={activeKey} />
            <Meta label="Added capital by venue" actual="—" list={list} cell={fundingText} withActual={withActual} activeKey={activeKey} />
            <Meta label="Starting value" actual={actual.B.totalValue == null ? 'Unavailable' : fmt(actual.B.totalValue)} list={list} cell={(s) => (evals[s.key].B.totalValue == null ? 'Unavailable' : fmt(evals[s.key].B.totalValue!))} withActual={withActual} activeKey={activeKey} />
            <Meta label="Fees" actual="—" list={list} cell={(s) => feeLabel(evals[s.key].fees)} withActual={withActual} activeKey={activeKey} />
            <Meta label="Hypothetical constraints" actual="None" list={list} cell={(s) => String(evals[s.key].constraints.length || 'None')} withActual={withActual} activeKey={activeKey} />
            {ROWS.map((r) => (
              <tr key={r.key}>
                <th scope="row" className="sticky" style={{ fontWeight: 'var(--font-weight-regular)' }}>{r.label}</th>
                {withActual && <td className="r t2">{show(r, rowValue(r, actual.A, actual.sim), actual.A.feesUnavailable)}</td>}
                {list.map((s) => {
                  const e = evals[s.key], a = rowValue(r, e.A, e.sim), b = rowValue(r, e.B, e.start), { d, good } = judge(r, a, b)
                  return (
                    <td key={s.key} className={cx('r', s.key === activeKey && 'is-active')}>
                      <span style={s.key === activeKey ? { fontWeight: 'var(--font-weight-semibold)' } : undefined}>{show(r, a, e.A.feesUnavailable)}</span>
                      <small className={cx(d == null || Math.abs(d) < 0.5 || good == null ? 't3' : good ? 'gain' : 'loss')}>{d == null ? 'change unavailable' : Math.abs(d) < 0.5 ? 'no change' : `${r.key === 'events' ? `${d > 0 ? '+' : '−'}${Math.abs(d)}` : sfmt(d)} vs. start`}</small>
                    </td>
                  )
                })}
              </tr>
            ))}
            <tr><th scope="row" className="sticky" style={{ fontWeight: 'var(--font-weight-regular)' }}>Value change, % of own start</th>{withActual && <td className="r t2">—</td>}{list.map((s) => {
              const e = evals[s.key], s0 = e.B.totalValue, a = e.A.totalValue
              return <td key={s.key} className={cx('r', s.key === activeKey && 'is-active')}>{s0 == null || a == null || s0 <= 0 ? <span className="t3">n/a</span> : pct(((a - s0) / s0) * 100, 2)}</td>
            })}</tr>
          </tbody>
        </table>
      </div>
      <div className="foot"><span /><span>{list.length} of {count(scenarios.length, 'scenario')}</span></div>
    </section>
    </div>
  )
}

function Meta({ label, actual, list, cell, withActual, activeKey }: { label: string; actual: string; list: Scenario[]; cell: (s: Scenario) => string; withActual: boolean; activeKey: string }) {
  return <tr className="cmp-setup"><th scope="row" className="sticky">{label}</th>{withActual && <td className="r t2">{actual}</td>}{list.map((s) => <td key={s.key} className={cx('r', s.key === activeKey && 'is-active')}>{cell(s)}</td>)}</tr>
}

export function show(r: Row, v: number | null, feesUnavailable = 0) {
  if (v == null) return 'Unavailable'
  if (r.key === 'events') return String(v)
  if (r.key === 'largestEventLoss') return sfmt(v)
  if (r.key === 'fees') return `${Math.abs(v) < 0.005 ? '$0' : fmt(v, 2)}${feesUnavailable ? ' + unavailable' : ''}`
  if (r.key === 'realized') return Math.abs(v) < 0.005 ? '$0' : sfmt(v, 2)
  if (r.key === 'shortfall') return v < 0.005 ? 'None' : fmt(v, 2)
  return fmt(v)
}
