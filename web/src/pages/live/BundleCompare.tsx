import { useState } from 'react'
import { Callout, Seg } from '../../components/ui'
import type { BundleComparison, Evaluation } from '../../data/live/scenarios'
import { add, mul } from '../../lib/decimal'
import { fmtNative } from '../../lib/format'
import { RangeRows, StackBars } from '../lab/charts'
import { native, num } from './common'
import { mergeEvaluation } from './labMulti'

const BASES = ['Absolute', 'Change from start', '% of own start'] as const
const COLORS = ['var(--color-data-1)', 'var(--color-data-2)', 'var(--color-data-3)', 'var(--color-data-4)']
const total = (values: (string | null)[]) => values.reduce<string | null>((acc, value) => acc === null || value === null ? null : add(acc, value), '0')
const openPositions = (e: Evaluation) => e.positions.filter((p) => num(p.quantity) !== 0)

export function BundleCompare({ comparison }: { comparison: BundleComparison }) {
  const [basis, setBasis] = useState<(typeof BASES)[number]>('Absolute')
  const items = comparison.items.map((item, index) => ({ ...item, e: mergeEvaluation(item.result), color: COLORS[index % COLORS.length] }))
  const currencies = new Set(items.map(({ result }) => result.currency))
  const sharedAxis = basis === '% of own start' || currencies.size === 1
  const show = (value: number | null, asset: string) => value === null ? 'Unavailable' : basis === '% of own start'
    ? `${value > 0 ? '+' : ''}${value.toFixed(2)}%` : fmtNative(value, asset)
  const relative = (amount: string | null, start: string | null) => {
    if (basis === 'Absolute') return num(amount)
    if (amount === null || start === null) return null
    const change = num(add(amount, mul(start, '-1')))
    const opening = num(start)
    return basis === 'Change from start' ? change : opening && opening > 0 && change !== null ? 100 * change / opening : null
  }
  const label = (item: typeof items[number]) => <span className="row"><i className="sw" style={{ background: item.color }} />{item.name}</span>
  const legend = (item: typeof items[number]) => <tspan><tspan style={{ fill: item.color }}>● </tspan>{item.name}<title>{item.name}</title></tspan>
  const assets = [...new Set(items.flatMap(({ result }) => result.components.map(({ asset }) => asset)))].sort()
  const details = [
    ['Starting value', (e: Evaluation) => native(e.bridge.startingValue, e.asset)],
    ['Added capital', (e: Evaluation) => native(e.bridge.addedCapital, e.asset)],
    ['Withdrawn capital', (e: Evaluation) => native(e.bridge.withdrawnCapital, e.asset)],
    ['Ending value', (e: Evaluation) => native(e.bridge.endingValue, e.asset)],
    ['Cash after trades', (e: Evaluation) => native(total(e.funding.map((f) => f.endingCash)), e.asset)],
    ['Estimated fees', (e: Evaluation) => native(e.bridge.fees, e.asset)],
    ['Funding required', (e: Evaluation) => native(e.additionalCapitalRequired, e.asset)],
  ] as const
  return <div className="report cmp-report">
    <section className="report-sec" aria-label="Comparison summary">
      <div className="report-h"><div><h3>Scenario comparison</h3><p>Each scenario uses its saved starting value and reference prices.</p></div>
        <Seg label="Comparison basis" options={BASES} value={basis} onChange={setBasis} /></div>
      {(!comparison.compatibleAssets || !comparison.sameReporting) && <Callout icon="info">These scenarios use different assets or reporting assumptions. Review their starting values and currencies.</Callout>}
      <dl className="cmp-keys" aria-label={basis}>{items.map((item) => <div key={item.id}><dt>{label(item)}</dt>
        <dd>{show(relative(item.result.endingValue, item.result.startingValue), item.result.currency)}</dd></div>)}</dl>
    </section>
    <div className="report-split">
      <section className="report-sec" aria-label="Settlement range">
        <div className="report-h"><div><h3>Settlement range</h3><p>Verified outcomes. The tick marks value at reference prices.</p></div></div>
        {sharedAxis ? <RangeRows label="Settlement range by scenario" formatValue={(value) => show(value, items[0].result.currency)} rows={items.map((item) => {
          const r = item.result, range = r.joint?.verified
          const lo = relative(range?.worst ?? null, r.startingValue), hi = relative(range?.best ?? null, r.startingValue)
          return { key: item.id, label: legend(item), text: `${item.name}: ${show(lo, r.currency)} to ${show(hi, r.currency)}`, lo, hi,
            ref: relative(r.endingValue, r.startingValue), color: item.color }
        })} /> : <p className="t3">Select % of own start to compare ranges across reporting currencies.</p>}
      </section>
      <section className="report-sec" aria-label="Capital deployment">
        <div className="report-h"><div><h3>Capital deployment</h3><p>Share of marked positions and cash in each scenario.</p></div></div>
        <StackBars label="Positions and cash by scenario" rows={items.map((item) => {
          const positions = num(total(openPositions(item.e).map((p) => p.value))), cash = num(total(item.e.funding.map((f) => f.endingCash)))
          const valid = positions !== null && positions >= 0 && cash !== null && cash >= 0 && item.e.bridge.endingValue !== null && item.e.status !== 'underfunded'
          return { key: item.id, label: label(item), segs: valid ? [
            { key: 'positions', label: 'Positions', value: positions, color: item.color },
            { key: 'cash', label: 'Cash', value: cash, color: 'var(--color-border-strong)' },
          ] : null, total: valid ? positions + cash : null }
        })} />
      </section>
    </div>
    <section className="report-sec" aria-label="Allocation by settlement asset">
      <div className="report-h"><div><h3>Allocation by settlement asset</h3><p>Share of open-position value converted at saved reporting rates.</p></div></div>
      <StackBars label="Allocation by settlement asset" rows={items.map((item) => {
        const legs = item.result.components.map((e) => {
          const value = total(openPositions(e).map((p) => p.value))
          const rate = item.result.rates.find((r) => r.asset === e.asset)?.rate ?? (e.asset === item.result.currency ? '1' : null)
          return { asset: e.asset, value: num(value === '0' ? value : value === null || rate === null ? null : mul(value, rate)) }
        })
        const available = legs.every((leg) => leg.value !== null && leg.value >= 0)
        return { key: item.id, label: label(item), segs: available ? legs.map((leg) => ({
          key: leg.asset, label: leg.asset, value: leg.value!, color: COLORS[assets.indexOf(leg.asset) % COLORS.length],
        })) : null, total: available ? legs.reduce((acc, leg) => acc + leg.value!, 0) : null }
      })} />
    </section>
    <section className="report-sec flush" aria-label="Detailed comparison">
      <div className="report-h"><div><h3>Detailed comparison</h3><p>Amounts in each scenario’s reporting currency.</p></div></div>
      <div className="dt-wrap"><table className="dt cmp-table">
        <thead><tr><th scope="col" className="sticky">Metric</th>{items.map((item) => <th key={item.id} scope="col" className="r">{label(item)}</th>)}</tr></thead>
        <tbody>{details.map(([title, format]) => <tr key={title}><th scope="row" className="sticky">{title}</th>
          {items.map(({ id, e }) => <td key={id} className="r">{format(e)}</td>)}</tr>)}
          <tr><th scope="row" className="sticky">Investment gain</th>{items.map(({ id, result }) => <td key={id} className="r">{native(result.investmentGain, result.currency)}</td>)}</tr>
        </tbody>
      </table></div>
    </section>
  </div>
}
