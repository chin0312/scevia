/* Backend periodic returns and drawdown episode. Every return is the backend's (`periodicReturns.*[].twr`, quality and
   reason); this file only lays them out. A month the backend marks partial is labelled so; an unavailable return is
   shown with its reason, never as 0%. Trailing and rolling windows aren't derived here: they need backend windows. */
import { useState } from 'react'
import { Card, CardHeader, Chip, Seg, cx } from '../../components/ui'
import { Heatmap } from '../../components/research/charts'
import { PERIODICITIES, type Performance, type PeriodicReturn, type Periodicity } from '../../data/live/contracts'
import { day, native, reasonText } from './common'
import { count } from '../../lib/text'

const LABEL: Record<Periodicity, string> = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const spct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v * 100).toFixed(2)}%`

export function PeriodicReturnsCard({ perf, asset }: { perf: Performance | null; asset: string }) {
  const [p, setP] = useState<Periodicity>('monthly')
  const rows = perf?.periodicReturns?.[p] ?? []
  return (
    <Card id="periodic">
      <CardHeader title="Periodic returns" sub={perf ? `${asset}, time-weighted, from the backend` : undefined} info="Each period’s time-weighted return as the backend computes it, with its quality. A partial period covers less than its full span. An unavailable return keeps its reason; it’s never shown as zero." right={<Seg label="Periodicity" options={PERIODICITIES.map((x) => LABEL[x])} value={LABEL[p]} onChange={(l) => setP(PERIODICITIES.find((x) => LABEL[x] === l)!)} />} />
      <div className="card-b">
        {!perf ? <p className="unavailable">Needs the backend’s performance result.</p>
          : !perf.periodicReturns ? <p className="unavailable">The backend didn’t return periodic returns.</p>
          : rows.length === 0 ? <p className="unavailable">No {LABEL[p].toLowerCase()} periods in this range yet.</p>
          : <>
            {p === 'monthly' ? <MonthGrid rows={rows} /> : <ReturnBars rows={rows} />}
            <PeriodTable rows={rows} asset={asset} />
          </>}
        {perf?.drawdownEpisode && <div className="dd-ep">
          <h4 className="perf-h">Maximum drawdown episode</h4>
          <dl className="conc-stats">
            <div><dt>Peak</dt><dd>{day(perf.drawdownEpisode.peak)}</dd></div>
            <div><dt>Trough</dt><dd>{day(perf.drawdownEpisode.trough)}</dd></div>
            <div><dt>Recovered</dt><dd>{perf.drawdownEpisode.recovery ? day(perf.drawdownEpisode.recovery) : 'Not yet'}</dd></div>
            <div><dt>Depth</dt><dd className="loss">{perf.maximumDrawdown.value ? spct(perf.maximumDrawdown.value.value) : 'Unavailable'}</dd></div>
          </dl>
          <p className="t3">The backend reports its largest episode on its own sampled index. Other episodes aren’t returned yet.</p>
        </div>}
      </div>
    </Card>
  )
}

/** Year × month heatmap of monthly returns. Each cell is one backend month; colour is relative to the largest |return|. */
function MonthGrid({ rows }: { rows: PeriodicReturn[] }) {
  const byKey = new Map(rows.map((r) => [r.from.slice(0, 7), r]))
  const years = [...new Set(rows.map((r) => r.from.slice(0, 4)))].sort()
  return <Heatmap label="Monthly returns" rowHead="Year" valueLabel="return" scale="diverging" minN={1} empty="" unit="month"
    rows={years.map((y) => ({ key: y, label: y }))} cols={MONTHS.map((m, i) => ({ key: String(i + 1).padStart(2, '0'), label: m }))}
    cell={(y, m) => { const r = byKey.get(`${y}-${m}`); if (!r) return null
      const v = r.twr.value?.value ?? null
      return { value: v, n: 1, nText: r.partial ? 'partial month' : 'full month', display: v == null ? 'n/a' : spct(v), sub: r.partial ? 'partial' : v == null ? reasonText(r.twr.reason).slice(0, 24) : '' } }} />
}

function ReturnBars({ rows }: { rows: PeriodicReturn[] }) {
  const vals = rows.map((r) => r.twr.value?.value ?? null)
  const max = Math.max(1e-9, ...vals.map((v) => Math.abs(v ?? 0)))
  return (
    <div className="pr-bars" role="list" aria-label="Returns per period">
      {rows.map((r, i) => { const v = vals[i]
        return <div role="listitem" key={r.from} className="pr-c" title={`${day(r.from)} to ${day(r.through)}`}>
          <span className="pr-up">{v != null && v > 0 && <i className="pos" style={{ height: `${(v / max) * 100}%` }} />}</span>
          <span className="pr-dn">{v != null && v < 0 && <i className="neg" style={{ height: `${(-v / max) * 100}%` }} />}</span>
          <span className="sr-only">{day(r.from)}: {v == null ? `unavailable, ${reasonText(r.twr.reason).toLowerCase()}` : spct(v)}{r.partial ? ', partial' : ''}</span>
          {v == null && <span className="pr-na" aria-hidden="true">·</span>}
        </div> })}
    </div>
  )
}

function PeriodTable({ rows, asset }: { rows: PeriodicReturn[]; asset: string }) {
  return (
    <div className="dt-wrap"><table className="dt" aria-label="Periodic returns">
      <thead><tr><th scope="col">Period</th><th scope="col" className="r">Opening</th><th scope="col" className="r">Ending</th><th scope="col" className="r">Net external flows</th><th scope="col" className="r">Time-weighted return</th><th scope="col" className="r">Fills</th><th scope="col" className="r">Fees</th></tr></thead>
      <tbody>{[...rows].reverse().map((r) => { const v = r.twr.value?.value ?? null
        return <tr key={r.from}><td className="pr-period">{r.from.slice(0, 10) === r.through.slice(0, 10) ? day(r.from) : `${day(r.from)} to ${day(r.through)}`}{r.partial && <> <Chip>partial</Chip></>}</td>
          <td className="r">{native(r.openingValue, asset)}</td><td className="r">{native(r.endingValue, asset)}</td><td className="r">{native(r.knownNetExternalFlows, asset)}</td>
          <td className={cx('r', v != null && (v > 0 ? 'gain' : v < 0 ? 'loss' : undefined))}>{v == null ? <span className="t3" title={reasonText(r.twr.reason)}>Unavailable</span> : spct(v)}{r.twr.quality === 'carry_forward_reference_estimate' && <small className="t3" style={{ display: 'block' }}>estimate</small>}</td>
          <td className="r tnum">{r.fills ?? '—'}</td><td className="r">{native(r.netExecutionFees, asset)}</td></tr> })}</tbody>
    </table><p className="t3 comp-denom">{count(rows.length, 'period')}{rows.some((r) => r.partial) ? ', partial periods marked' : ''}.</p></div>
  )
}
