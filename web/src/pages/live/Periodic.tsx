/* Backend periodic returns and drawdown episode. Every return is the backend's (`periodicReturns.*[].twr`, quality and
   reason); this file only lays them out. A month the backend marks partial is labelled so; an unavailable return is
   shown with its reason, never as 0%. Trailing windows and the period comparison are the backend's too. */
import { useEffect, useState } from 'react'
import { backendRequest } from '../../data/liveWorkspace'
import { Card, CardHeader, Chip, Seg, cx } from '../../components/ui'
import { Heatmap } from '../../components/research/charts'
import { PERIODICITIES, readPerformance, type PeriodComparison, type Performance, type PeriodicReturn, type Periodicity } from '../../data/live/contracts'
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

/** Trailing windows ending at the cutoff and a comparison with the preceding period of equal length, both computed by
 *  the backend (`trailingReturns`, `periodComparison` with compareFrom/compareThrough). Rolling statistics aren't in
 *  the backend contract, so they aren't shown. */
const COVERAGE: Record<string, string> = {
  eligible_exact_daily_window_unavailable: 'No eligible daily valuation at the window start',
  eligible_exact_daily_window: 'Exact daily window',
}
export function ReturnWindowsCard({ perf, asset, portfolioId }: { perf: Performance | null; asset: string; portfolioId: string }) {
  const [cmp, setCmp] = useState<{ key: string; v: PeriodComparison | null; error: string | null } | null>(null)
  const key = perf ? `${portfolioId}|${asset}|${perf.from}|${perf.asOf}` : ''
  const [on, setOn] = useState(false)
  useEffect(() => {
    if (!perf || !on) return
    let live = true
    const span = Date.parse(perf.asOf) - Date.parse(perf.from)
    const compareFrom = new Date(Date.parse(perf.from) - span).toISOString()
    backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/analytics/performance?${new URLSearchParams({ asset, asOf: perf.asOf, from: perf.from, compareFrom, compareThrough: perf.from, ...(perf.accounts.length ? { accounts: perf.accounts.join(',') } : {}) })}`)
      .then((r) => live && setCmp({ key, v: readPerformance(r).comparison, error: null }), (e: unknown) => live && setCmp({ key, v: null, error: e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : 'failed' }))
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, on])
  const c = cmp?.key === key ? cmp : null
  const period = (p: PeriodComparison['current'], l: string) => <div><dt>{l}<small className="t3" style={{ display: 'block' }}>{day(p.from)} to {day(p.through)}</small></dt>
    <dd>{p.twr == null ? <span className="t3">Unavailable{p.twrReason ? `: ${reasonText(p.twrReason).toLowerCase()}` : ''}</span> : spct(p.twr)}
      <small className="t3" style={{ display: 'block' }}>{p.gain == null ? 'Gain unavailable' : `Gain ${native(p.gain, asset)}`}</small></dd></div>
  return (
    <Card id="windows">
      <CardHeader title="Return windows" sub={perf ? `${asset}, time-weighted, from the backend` : undefined} info="Trailing windows end at the cutoff and need an eligible daily valuation at their start. The comparison uses the preceding period of the same length and is shown only when the backend finds both comparable." />
      <div className="card-b">
        {!perf ? <p className="unavailable">Performance for this scope is unavailable.</p> : <>
          <div className="dt-wrap"><table className="dt compact" aria-label="Trailing returns"><thead><tr><th scope="col">Window</th><th scope="col">From</th><th scope="col" className="r">Return</th></tr></thead>
            <tbody>{perf.trailing.map((t) => <tr key={t.days}><td>{t.days} days</td><td className="tnum">{t.from ? day(t.from) : <span className="t3">—</span>}</td>
              <td className="r tnum">{t.value == null ? <span className="t3">{COVERAGE[t.coverage] ?? reasonText(t.coverage)}</span> : spct(t.value)}</td></tr>)}</tbody></table></div>
          {perf.trailing.length === 0 && <p className="t3">The backend returned no trailing windows for this scope.</p>}
          <h4 className="comp-h">Compared with the previous period</h4>
          {!on ? <button type="button" className="btn btn-sm" onClick={() => setOn(true)}>Compare with the preceding {Math.round((Date.parse(perf.asOf) - Date.parse(perf.from)) / 86_400_000)} days</button>
            : !c ? <p className="t3" aria-busy="true">Comparing periods…</p>
            : c.error || !c.v ? <p className="unavailable">The comparison couldn’t be loaded ({(c.error ?? 'not returned').replaceAll('_', ' ')}).</p>
            : <><dl className="conc-stats">{period(c.v.current, 'This period')}{period(c.v.comparison, 'Previous period')}
                <div><dt>Difference</dt><dd>{c.v.comparable && c.v.difference != null ? spct(c.v.difference) : <span className="t3">Not comparable{c.v.reason ? `: ${reasonText(c.v.reason).toLowerCase()}` : ''}</span>}</dd></div></dl></>}
        </>}
      </div>
    </Card>
  )
}
