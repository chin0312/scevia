import { Decimal } from 'decimal.js'
import { analyzePerformance, drawdowns, drawdownEpisodes, linkedReturn, rollingIndexReturns } from '../analytics/performance.js'
import type { Evidence } from '../accounting/model.js'
import { convertAmount, reportAmounts, type FxMode, type FxOptions, type loadFx } from './reference.js'

type Rates = Awaited<ReturnType<typeof loadFx>>
const D = Decimal.clone({ precision: 60 })
const scope = ({ venue, account }: { venue: string; account: string }) => JSON.stringify([venue, account])

export function consolidatePerformance(evidence: Evidence[], rates: Rates, assets: string[], currency: string,
  from: string, through: string, mode: FxMode, unsupportedScope = false, financialKnown = (_time: string) => true, preference: FxOptions = {}, financialPeriodKnown = financialKnown,
  replay?: { cutoffs: string[]; assumedUsdPerUnit?: Partial<Record<'USDC' | 'PUSD' | 'JUPUSD', string>> | undefined;
    projectAt?: NonNullable<Parameters<typeof analyzePerformance>[7]>; mixedFlowTimes?: Set<string> }, memo?: { scope: string }) {
  const times = [...new Set(evidence.filter(({ observation }) => ['deposit', 'withdrawal'].includes(observation.type)
    && observation.timestamp > from && observation.timestamp <= through).map(({ observation }) => observation.timestamp))].sort()
  if (times.length * assets.length > 1200) throw new Error('analytics_replay_limit')
  const before = (time: string) => new Date(Date.parse(time) - 1).toISOString()
  const native = assets.map((asset) => {
    const scopes = [...new Map(evidence.filter(({ observation }) => observation.asset === asset)
      .map(({ observation }) => [scope(observation), { venue: observation.venue, account: observation.account }])).values()]
    const data = analyzePerformance(evidence, [...new Set(scopes.map((item) => item.account))], asset, from, through, scopes,
      [...new Set([...times.flatMap((time) => [before(time), time]), ...(replay?.cutoffs ?? [])])], replay?.projectAt, { carryForward: !replay }, replay ? undefined : memo)
    return { asset, data, points: new Map([...data.history, ...data.anchors].map((value) => [value.asOf, value])) }
  })
  const at = (time: string) => {
    const points = native.map(({ asset, points }) => ({ asset, point: financialKnown(time) ? points.get(time) : undefined }))
    const completeFinancial = !unsupportedScope && points.length > 0 && points.every(({ point }) => point?.value != null)
    const amounts = reportAmounts(rates, points.map(({ asset, point }) => ({ asset, value: point?.value ?? point?.knownValue ?? null })), currency, time, { ...preference, mode }, replay?.assumedUsdPerUnit)
    const tracked = (metric: 'markedValue' | 'grossUnrealized' | 'netUnrealized' | 'grossRealized' | 'netRealized') => {
      const values = points.flatMap(({ asset, point }) => {
        const subtotal = point?.trackedHoldings[metric]
        return subtotal && (subtotal.eligiblePositions || subtotal.unavailablePositions) ? [{ asset, subtotal }] : []
      })
      if (!values.length) return null
      const references = values.map(({ asset, subtotal }) => {
        const reference = amounts.components.find((component) => component.asset === asset)!.reference
        return { asset, value: subtotal.knownSubtotal, reference, reportingValue: convertAmount(subtotal.knownSubtotal, reference.rate) }
      })
      const known = references.flatMap((row) => row.reportingValue === null ? [] : [row.reportingValue])
      return { knownSubtotal: known.length ? known.reduce((total, value) => total.plus(value), new D(0)).toFixed() : null, references,
        unavailablePositions: values.reduce((total, { subtotal }, i) => total + subtotal.unavailablePositions
          + (references[i]!.reportingValue === null ? subtotal.eligiblePositions : 0), 0) }
    }
    const carriedReferenceCount = points.reduce((total, { point }) => total + (point?.carriedReferenceCount ?? 0), 0)
    const lastObservationCount = points.reduce((total, { point }) => total + (point?.lastObservationCount ?? 0), 0)
    const oldestReferenceMarkAt = points.flatMap(({ point }) => point?.oldestReferenceMarkAt ?? []).sort().at(0) ?? null
    return { asOf: time, ...amounts, ...(!replay ? { marketReferenceQuality: {
      carriedReferenceCount, lastObservationCount, oldestReferenceMarkAt,
      valuationQuality: !completeFinancial || amounts.completeValue === null ? 'unavailable'
        : points.some(({ point }) => point?.valuationQuality === 'carry_forward_reference_estimate')
          ? 'carry_forward_reference_estimate' : 'reconstructed_selected_value',
    } } : {}), ...(!replay ? { trackedHoldings: {
      scope: 'selected_tracked_inventory', markedValue: tracked('markedValue'), grossUnrealized: tracked('grossUnrealized'),
      netUnrealized: tracked('netUnrealized'), grossRealized: tracked('grossRealized'), netRealized: tracked('netRealized'),
    } } : {}), completeValue: completeFinancial ? amounts.completeValue : null,
      financialCoverage: completeFinancial ? 'selected_complete' : 'partial_or_unavailable',
      fxCoverage: points.length && amounts.components.every((item) => item.reportingValue !== null) ? 'eligible' : 'partial_or_unavailable',
      eligible: completeFinancial && amounts.completeValue !== null && points.every(({ point }) => point?.returnEligible),
      // Financial incompleteness and FX incompleteness are reported separately, financial first.
      ineligibleReason: unsupportedScope ? 'unsupported_financial_scope' : !points.length ? 'no_supported_assets'
        : !completeFinancial ? 'native_valuation_incomplete' : amounts.completeValue === null ? 'fx_reference_missing'
        : points.find(({ point }) => !point?.returnEligible)?.point?.returnIneligibleReason ?? null }
  }
  const flows = times.map((time) => {
    const contributions = !financialKnown(time) ? [] : native.flatMap(({ asset, data }) => data.cashFlowBoundaries.filter((row) => row.timestamp === time)
      .map((row) => ({ asset, value: row.flow, valid: row.valid })))
    const known = reportAmounts(rates, contributions, currency, time, { ...preference, mode }, replay?.assumedUsdPerUnit)
    const prior = at(before(time)); const after = at(time)
    return { timestamp: time, before: prior, after, contributions, converted: known,
      valid: !replay?.mixedFlowTimes?.has(time) && contributions.length > 0 && contributions.every((item) => item.valid)
        && prior.components.every((item, index) => item.value === '0'
          || item.reference.rate === after.components[index]?.reference.rate)
        && prior.eligible && after.eligible && known.completeValue !== null }
  })
  const opening = at(from)
  const grid = [...new Set([...(native[0]?.data.history ?? []).map(({ asOf }) => asOf), ...(replay?.cutoffs ?? [])])].sort()
  const history = grid.map((asOf) => {
    const point = at(asOf)
    const localFlows = flows.filter((flow) => flow.timestamp <= asOf)
    const eligible = financialPeriodKnown(asOf) && opening.eligible && point.eligible && localFlows.every((flow) => flow.valid)
      && native.every(({ data }) => !data.unclassifiedFlowTimes.some((time) => time <= asOf))
    const spans: Array<{ opening: string; closing: string }> = []
    let initial = opening.completeValue
    if (eligible) {
      for (const flow of localFlows) {
        spans.push({ opening: initial!, closing: flow.before.completeValue! })
        initial = flow.after.completeValue
      }
      spans.push({ opening: initial!, closing: point.completeValue! })
    }
    const twr = eligible ? linkedReturn(spans)?.toFixed() ?? null : null
    return { ...point, twr, index: twr === null ? null : new D(twr).plus(1).toFixed() }
  })
  const sampled = history.length && history.every((point) => point.index !== null) ? drawdowns(history.map((point) => point.index!)) : null
  const rolling = replay ? null : rollingIndexReturns(history)
  const ending = history.at(-1)
  return { currency, evidenceMode: mode, ...(mode === 'knowledge' ? { financialKnowledge: 'conservative_current_evidence_only' } : {}), methodology: 'consolidated_cash_flow_boundary_twr', opening, ending: ending ?? null,
    twr: ending?.twr ?? null,
    twrUnavailableReason: ending?.twr != null ? null : !ending ? 'no_valuation_point' : opening.ineligibleReason ?? ending.ineligibleReason
      ?? (flows.some((flow) => !flow.valid) ? 'cash_flow_boundary_not_valued' : 'financial_knowledge_or_unclassified_flow'),
    maximumDrawdown: sampled?.maximum ?? null, cashFlowBoundaries: flows,
    ...(replay ? {} : { trailingReturns: rolling?.at(-1) ?? [],
      drawdownEpisodes: sampled ? drawdownEpisodes(history.map(({ asOf, index }) => ({ asOf, index: index! })),
        sampled.series, 'eligible_consolidated_reference_index') : null }),
    history: history.map((item, index) => ({ ...item, ...(rolling ? { rollingReturns: rolling[index] } : {}), drawdown: sampled?.series[index] ?? null })),
    native: mode === 'knowledge' && !financialPeriodKnown(through) ? [] : native.map(({ asset, data }) => ({ asset, opening: data.opening, ending: data.ending, returns: data.returns })) }
}
