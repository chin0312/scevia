/* Analytics for a backend portfolio: the established performance highlights and charts bound to the backend's
   performance result, trade results from the backend's posted exit fills, and all assets consolidated in the
   reporting currency, trailing return windows and a period comparison from the backend. Nothing is estimated from
   aggregates; a window the backend can't establish keeps its reason. */
import { TimeChart } from '../../components/TimeChart'
import { SectionRail, useHashScroll, type RailSection } from '../../components/shell'
import { Card, CardHeader, PageHead, cx } from '../../components/ui'
import { InfoTip } from '../../components/overlays'
import { fmtRatio } from '../../lib/format'
import { count } from '../../lib/text'
import type { RatioMetric } from '../../data/live/contracts'
import { ReportingPerformanceCard } from './Research'
import { TradeResearchCard } from './TradeResearch'
import { PeriodicReturnsCard, ReturnWindowsCard } from './Periodic'
import { AllAssetsComposition, LiveComposition, TrackedAttributionCard } from './Composition'
import { ConsolidatedPerformance } from './Consolidated'
import { useReporting } from '../../lib/reporting'
import { LiveNotices, QUALITY, QualityChip, Unavailable, instant, native, num, reasonText, useLive, useScope, useSectionAsset, day, axis } from './common'
import { useActiveWorkspace } from '../../lib/workspaceContext'

const RAIL: RailSection[] = [
  { id: 'performance', label: 'Performance', icon: 'trend', children: [{ id: 'value', label: 'Value' }, { id: 'drawdown', label: 'Drawdown' }, { id: 'periodic', label: 'Periodic returns' }] },
  { id: 'composition', label: 'Portfolio composition', icon: 'grid' },
  { id: 'attribution', label: 'Attribution', icon: 'bars' },
  { id: 'costs', label: 'Trading costs', icon: 'table' },
  { id: 'research', label: 'Trading research', icon: 'spark' },
  { id: 'windows', label: 'Return windows', icon: 'flask' },
]

function Metric({ label, m, help, signed }: { label: string; m: RatioMetric; help: string; signed?: boolean }) {
  const v = m.value?.value
  return (
    <div className={cx('hl-tile', v == null ? 'neutral' : signed && v < 0 ? 'bad' : 'neutral')}>
      <div className="l">{label}<InfoTip text={help} label={`About ${label}`} /></div>
      <div className={cx('v', v != null && signed && v > 0 && 'gain', v != null && signed && v < 0 && 'loss', v == null && 't3')}>{v != null && signed && v > 0 ? '+' : ''}{fmtRatio(m.value)}</div>
      <div className="f">{v == null ? reasonText(m.reason) : <>Since the period opening {m.quality === 'carry_forward_reference_estimate' && <QualityChip q={m.quality} />}</>}</div>
    </div>
  )
}

export default function LiveAnalytics() {
  useHashScroll()
  const live = useLive()
  const { snapshot } = useActiveWorkspace()
  const { all, scope: chosen, control } = useScope(live)
  // Sections that are per settlement asset by nature (attribution, costs, periodic returns) take one asset in the
  // whole-portfolio view, with their own picker; aggregate sections use the backend's reporting-currency results.
  const section = useSectionAsset(live, all, chosen)
  const scope = section.scope
  const asset = scope?.asset ?? ''
  const perf = scope?.performance.ok ? scope.performance.value : null
  const values = (perf?.history ?? []).map((p) => ({ t: p.asOf, v: num(p.value) }))
  const dds = (perf?.history ?? []).map((p) => ({ t: p.asOf, v: p.drawdown ? p.drawdown.value * 100 : null }))
  const period = scope?.period
  const { currency } = useReporting()
  const from = perf?.from ?? (period && period.from !== null ? period.from : null)
  const readout = (t: string) => { const p = perf!.history.find((h) => h.asOf === t); return p && <><div className="t3">{instant(t)}</div><b>{native(p.value, asset)}</b><div className="t3">Drawdown {fmtRatio(p.drawdown)}{p.quality !== 'reconstructed_selected_value' ? `, ${QUALITY[p.quality].toLowerCase()}` : ''}{p.staleReferenceCount ? `, ${count(p.staleReferenceCount, 'stale mark')}` : ''}</div></> }

  return (
    <div className="shell">
      <SectionRail title="Analytics" sections={RAIL} />
      <main>
        <PageHead title="Portfolio performance" caption={all ? `All assets, reported in ${currency}` : perf ? `${asset}, ${day(perf.from, { month: 'short', day: 'numeric', year: 'numeric' })} to ${day(perf.asOf, { month: 'short', day: 'numeric', year: 'numeric' })}` : asset} actions={control} />
        <LiveNotices live={live} scope={all ? undefined : scope} />
        {period && period.from !== null && period.bounded && <p className="t3">The period is limited to the latest 365 days the backend analyses at once.</p>}

        {all ? <ConsolidatedPerformance live={live} start={snapshot.historyStart} currency={currency} /> : <div className="anchor" id="performance">
          <Card id="value">
            <CardHeader title="Performance" sub={perf ? `Valued ${instant(perf.asOf)}` : undefined} info="All figures are the backend’s performance result for this asset. Ratios are shown as percentages." />
            <div className="card-b">
              {!perf ? scope && <Unavailable r={scope.performance} what="Performance" /> : <>
                <div className="hl">
                  <div className="hl-tile neutral"><div className="l">Value<InfoTip text="The backend’s portfolio value for this asset at the cutoff." label="About Value" /></div><div className="v">{native(perf.ending.value, asset)}</div><div className="f">From {native(perf.opening.value, asset)} on {day(perf.from)} <QualityChip q={perf.ending.quality} /></div></div>
                  <div className={cx('hl-tile', (num(perf.ending.gain) ?? 0) < 0 ? 'bad' : 'neutral')}><div className="l">Investment gain<InfoTip text="Change in value since the period opening after deposits and withdrawals, from the backend." label="About Investment gain" /></div><div className={cx('v', (num(perf.ending.gain) ?? 0) > 0 && 'gain', (num(perf.ending.gain) ?? 0) < 0 && 'loss', perf.ending.gain == null && 't3')}>{perf.ending.gain == null ? 'Unavailable' : `${(num(perf.ending.gain) ?? 0) > 0 ? '+' : ''}${native(perf.ending.gain, asset)}`}</div><div className="f">Since {day(perf.from)}</div></div>
                  <Metric label="Time-weighted return" m={perf.twr} signed help="Return that removes the effect of deposits and withdrawals." />
                  <Metric label="Maximum drawdown" m={perf.maximumDrawdown} signed help="Largest fall from a previous peak of the portfolio value in the period." />
                  <Metric label="Annualized volatility" m={perf.annualizedVolatility} help="Standard deviation of daily returns, annualized." />
                  <Metric label="Money-weighted return (annualized)" m={perf.annualizedMwr} signed help="Internal rate of return of the period’s external flows and values." />
                </div>
                <h4 className="perf-h">Value <small className="t3">{asset}</small></h4>
                {values.length > 1 ? <TimeChart label={`Portfolio value in ${asset}`} h={220} includeZero={false} yFmt={axis}
                  series={[{ id: 'v', label: 'Value', color: 'var(--color-gain-fg)', points: values, area: 0.12 }]} readout={readout} />
                  : <p className="unavailable">Needs at least two valuations in the period.</p>}
                <div className="anchor" id="drawdown">
                  <h4 className="perf-h">Drawdown</h4>
                  {dds.filter((d) => d.v != null).length > 1 ? <TimeChart label={`Drawdown from previous peak, ${asset}`} h={160} yFmt={(x) => `${x.toFixed(1)}%`}
                    series={[{ id: 'dd', label: 'Drawdown', color: 'var(--color-loss-fg)', points: dds, area: 0.12 }]} readout={readout} />
                    : <p className="unavailable">{perf.maximumDrawdown.value ? `Maximum drawdown ${fmtRatio(perf.maximumDrawdown.value)} from the backend; the chart needs at least two valuations.` : reasonText(perf.maximumDrawdown.reason)}</p>}
                </div>
              </>}
            </div>
          </Card>
        </div>}

        {all && section.control && <div className="section-asset row"><span className="t3">Periodic returns, attribution and trading costs are per settlement asset:</span>{section.control}</div>}
        <PeriodicReturnsCard perf={perf} asset={asset} />

        {all ? <AllAssetsComposition scopes={live.scopes.flatMap((sc) => (sc.exposure.ok ? [{ asset: sc.asset, exp: sc.exposure.value }] : []))} portfolioId={live.portfolioId} asOf={live.valuation.asOf} from={snapshot.historyStart} currency={currency} />
          : <LiveComposition exp={scope?.exposure.ok ? scope.exposure.value : null} asset={asset} portfolioId={live.portfolioId} asOf={live.valuation.asOf} from={from} />}
        <TrackedAttributionCard perf={perf} exp={scope?.exposure.ok ? scope.exposure.value : null} asset={asset} />

        <Card id="costs">
          <CardHeader title="Trading costs" sub="Execution fees against traded notional" />
          <div className="card-b">
            {!perf ? scope && <Unavailable r={scope.performance} what="Trading costs" /> : (
              <dl className="conc-stats">
                <div><dt>Traded notional</dt><dd>{native(perf.grossNotional, asset)}</dd></div>
                <div><dt>Net execution fees</dt><dd>{native(perf.netExecutionFees, asset)}</dd></div>
                <div><dt>Fees ÷ notional</dt><dd>{fmtRatio(perf.feeToNotional.value, 2)}</dd></div>
                <div><dt>Fee effects not reported</dt><dd>{perf.unknownFeeEffects ?? 'Unavailable'}</dd></div>
              </dl>
            )}
            {perf && perf.unknownFeeEffects != null && perf.unknownFeeEffects > 0 && <p className="stale">{count(perf.unknownFeeEffects, 'fill')} had no reported fee, so fee totals are incomplete{perf.feeToNotional.value == null ? ` and the fee ratio is unavailable (${reasonText(perf.feeToNotional.reason).toLowerCase()})` : ''}.</p>}
          </div>
        </Card>

        <TradeResearchCard portfolioId={live.portfolioId} asset={all ? null : asset} currency={currency} asOf={live.valuation.asOf} from={all ? snapshot.historyStart : from} />
        {!all && <ReportingPerformanceCard portfolioId={live.portfolioId} asOf={live.valuation.asOf} from={from} currency={currency} />}
        <ReturnWindowsCard perf={perf} asset={asset} portfolioId={live.portfolioId} />
      </main>
    </div>
  )
}
