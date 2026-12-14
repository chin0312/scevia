/* Performance of the whole portfolio in the reporting currency: the backend's consolidated reporting performance
   (every settlement asset converted with its own references at each point). Value, cumulative time-weighted return
   and drawdown come per point from the backend; trailing windows keep the backend's coverage reason. Nothing is
   recomputed here. */
import { MAX_RANGE_DAYS } from '../../data/liveWorkspace'
import { useState } from 'react'
import type { LivePortfolio } from '../../data/liveWorkspace'
import { readReportingPerformance } from '../../data/live/research'
import { TimeChart } from '../../components/TimeChart'
import { InfoTip } from '../../components/overlays'
import { Card, CardHeader, Seg, cx } from '../../components/ui'
import { PERIODS, type Period } from '../../lib/finance'
import { fmtRatio } from '../../lib/format'
import { axis, day, instant, num, reasonText, reporting, useRead } from './common'

const DAY = 86_400_000
const ratio = (d: string | null | undefined) => { const n = num(d); return n == null ? null : { unit: 'ratio' as const, value: n } }
export function periodStart(p: Period, asOf: string, start: string | null): string | null {
  const end = Date.parse(asOf)
  if (!Number.isFinite(end)) return null
  if (p === 'All') return start
  const date = new Date(end)
  if (p === 'YTD') return new Date(Date.UTC(date.getUTCFullYear(), 0, 1)).toISOString()
  // 1D is the trailing 24 hours, not the calendar day.
  if (p === '1D') return new Date(end - DAY).toISOString()
  if (p === '1W') return new Date(end - 7 * DAY).toISOString()
  if (p === '1Y') return new Date(end - 365 * DAY).toISOString()
  const originalDay = date.getUTCDate()
  date.setUTCMonth(date.getUTCMonth() - ({ '1M': 1, '3M': 3, '6M': 6 } as const)[p], 1)
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
  date.setUTCDate(Math.min(originalDay, lastDay))
  return date.toISOString()
}
/** A period the portfolio's history covers and the backend analyses (up to ten years). */
export function periodCovered(p: Period, asOf: string, start: string | null) {
  const f = periodStart(p, asOf, start)
  return !!f && (!start || f >= start || p === 'All') && Date.parse(asOf) - Date.parse(f) <= MAX_RANGE_DAYS * DAY
}

export function ConsolidatedPerformance({ live, start, currency }: { live: LivePortfolio; start: string | null; currency: string }) {
  const asOf = live.valuation.asOf
  const [chosen, setPeriod] = useState<Period>('All')
  const period: Period = periodCovered(chosen, asOf, start) ? chosen : 'All'
  const from = periodStart(period, asOf, start)
  const r = useRead(from ? JSON.stringify(['rp', live.portfolioId, asOf, from, currency]) : null, () => readReportingPerformance(live.portfolioId, { from: from!, asOf, currency }))
  const rp = r.value
  const values = (rp?.history ?? []).map((p) => ({ t: p.asOf, v: num(p.completeValue) }))
  const twr = (rp?.history ?? []).map((p) => ({ t: p.asOf, v: p.eligible && p.twr != null ? num(p.twr)! * 100 : null }))
  const lastEligible = [...(rp?.history ?? [])].reverse().find((p) => p.eligible && p.twr != null)
  // When the cutoff itself isn't eligible the backend withholds the drawdown; it is then the backend's own result through
  // the latest eligible point of the same period, labelled with that date.
  const through = rp && rp.maximumDrawdown == null && lastEligible && lastEligible.asOf !== asOf ? lastEligible.asOf : null
  const r2 = useRead(through && from ? JSON.stringify(['rp', live.portfolioId, through, from, currency]) : null, () => readReportingPerformance(live.portfolioId, { from: from!, asOf: through!, currency }))
  const dd = rp?.maximumDrawdown != null ? rp : through ? r2.value : null
  const dds = (dd?.history ?? []).map((p) => ({ t: p.asOf, v: p.drawdown != null ? num(p.drawdown)! * 100 : null }))
  const readout = (t: string) => { const p = rp!.history.find((h) => h.asOf === t); return p && <><div className="t3">{instant(t)}</div><b>{p.completeValue == null ? 'Unavailable' : reporting(num(p.completeValue), currency)}</b><div className="t3">{p.twr != null && p.eligible ? `Cumulative return ${fmtRatio(ratio(p.twr))}` : reasonText(p.reason)}</div></> }
  const tile = (label: string, help: string, value: string, foot: string, tone?: 'gain' | 'loss') => (
    <div className={cx('hl-tile', tone === 'loss' ? 'bad' : 'neutral')}><div className="l">{label}<InfoTip text={help} label={`About ${label}`} /></div><div className={cx('v', tone, value === 'Unavailable' && 't3')}>{value}</div><div className="f">{foot}</div></div>
  )
  const signedTone = (d: string | null | undefined) => { const n = num(d); return n == null ? undefined : n < 0 ? 'loss' as const : n > 0 ? 'gain' as const : undefined }
  return (
    <div className="anchor" id="performance">
      <Card id="value">
        <CardHeader title="Performance" sub={`All assets in ${currency}, converted by the backend at each point`} info="The backend’s consolidated reporting performance: every settlement asset converted with its own currency references at each cutoff. Ratios are shown as percentages."
          right={<Seg label="Period" options={PERIODS} value={period} onChange={setPeriod} disabled={(o) => (periodCovered(o, asOf, start) ? null : 'The portfolio’s history doesn’t cover this period')} />} />
        <div className="card-b">
          {r.loading ? <div className="skeleton" style={{ height: 'var(--space-12)' }} aria-busy="true" aria-label="Loading performance" />
            : r.error || !rp ? <p className="unavailable" role="status">Performance unavailable. {r.error ?? 'The portfolio has no eligible period opening.'} {r.error && <button type="button" className="link" onClick={r.retry}>Try again</button>}</p> : <>
            <div className="hl">
              {tile('Value', 'The backend’s complete value of every asset in the reporting currency at the cutoff.', rp.endingValue == null ? 'Unavailable' : reporting(num(rp.endingValue), currency), rp.openingValue == null ? 'Opening value unavailable' : `From ${reporting(num(rp.openingValue), currency)} on ${day(from)}`)}
              {tile('Time-weighted return', 'Return that removes the effect of deposits and withdrawals, chained across every asset in the reporting currency.', rp.twr != null ? `${num(rp.twr)! > 0 ? '+' : ''}${fmtRatio(ratio(rp.twr))}` : lastEligible ? `${num(lastEligible.twr)! > 0 ? '+' : ''}${fmtRatio(ratio(lastEligible.twr))}` : 'Unavailable',
                rp.twr != null ? `Since ${day(from)}` : lastEligible ? `Through ${instant(lastEligible.asOf)}, the latest eligible point (${reasonText(rp.twrUnavailableReason).replace(/\.$/, '').toLowerCase()} for the cutoff)` : reasonText(rp.twrUnavailableReason), signedTone(rp.twr ?? lastEligible?.twr))}
              {tile('Maximum drawdown', 'Largest fall from a previous peak of the consolidated return index in the period.', dd?.maximumDrawdown != null ? fmtRatio(ratio(dd.maximumDrawdown)) : 'Unavailable',
                dd?.maximumDrawdown != null ? (dd === rp ? `Since ${day(from)}` : `Through ${instant(through)}, the latest eligible point`) : through && r2.loading ? 'Loading…' : 'The backend didn’t establish a drawdown for this period.', signedTone(dd?.maximumDrawdown))}
              {tile('Tracked realized', 'Realized results of the tracked holdings, after fees, converted by the backend.', rp.tracked?.netRealized.knownSubtotal == null ? 'Unavailable' : `${num(rp.tracked.netRealized.knownSubtotal)! > 0 ? '+' : ''}${reporting(num(rp.tracked.netRealized.knownSubtotal), currency)}`, 'All time, after fees', signedTone(rp.tracked?.netRealized.knownSubtotal))}
              {tile('Tracked unrealized', 'Open positions at their mark minus their fee-inclusive basis, converted by the backend.', rp.tracked?.netUnrealized.knownSubtotal == null ? 'Unavailable' : `${num(rp.tracked.netUnrealized.knownSubtotal)! > 0 ? '+' : ''}${reporting(num(rp.tracked.netUnrealized.knownSubtotal), currency)}`, rp.tracked?.netUnrealized.unavailablePositions ? `${rp.tracked.netUnrealized.unavailablePositions} positions without a mark` : 'At the cutoff, after fees', signedTone(rp.tracked?.netUnrealized.knownSubtotal))}
              {tile('Return coverage', 'Points of the period where the backend could chain an eligible return (complete valuation and conversion).', `${rp.history.filter((p) => p.eligible).length} of ${rp.history.length}`, rp.endingEligible ? 'Including the cutoff' : `Cutoff qualified: ${reasonText(rp.endingReason).replace(/\.$/, '').toLowerCase()}`)}
            </div>
            <h4 className="perf-h">Value <small className="t3">{currency}</small></h4>
            {values.filter((p) => p.v != null).length > 1 ? <TimeChart label={`Portfolio value in ${currency}, all assets`} h={220} includeZero={false} yFmt={axis} series={[{ id: 'v', label: 'Value', color: 'var(--color-gain-fg)', points: values, area: 0.12 }]} readout={readout} />
              : <p className="unavailable">Needs at least two valuations in the period.</p>}
            <h4 className="perf-h">Cumulative return <small className="t3">time-weighted</small></h4>
            {twr.filter((p) => p.v != null).length > 1 ? <TimeChart label={`Cumulative time-weighted return, all assets in ${currency}`} h={160} yFmt={(x) => `${x.toFixed(2)}%`} series={[{ id: 'twr', label: 'Return', color: 'var(--color-accent-solid)', points: twr }]} readout={readout} />
              : <p className="unavailable">The backend didn’t return eligible return points for this period.</p>}
            <div className="anchor" id="drawdown">
              <h4 className="perf-h">Drawdown{dd && dd !== rp && <small className="t3">through {instant(through)}, the latest eligible point</small>}</h4>
              {dds.filter((d) => d.v != null).length > 1 ? <TimeChart label={`Drawdown from previous peak, all assets in ${currency}`} h={140} yFmt={(x) => `${x.toFixed(1)}%`} series={[{ id: 'dd', label: 'Drawdown', color: 'var(--color-loss-fg)', points: dds, area: 0.12 }]} readout={readout} />
                : <p className="unavailable">The backend didn’t return a drawdown series for the whole portfolio in this period.</p>}
            </div>
            <h4 className="perf-h">Trailing returns</h4>
            <dl className="conc-stats">
              {rp.trailing.map((t) => <div key={t.windowDays}><dt>{t.windowDays} days</dt><dd className={cx(t.value == null && 't3')}>{t.value == null ? reasonText(t.coverage) : fmtRatio(ratio(t.value))}</dd></div>)}
            </dl>
          </>}
        </div>
      </Card>
    </div>
  )
}
