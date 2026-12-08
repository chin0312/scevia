/** Unsaved examples over the selected portfolio's eligible open positions. */
import type { InstrumentRow } from '../../data/live/contracts'
import type { Baseline } from '../../data/live/scenarios'
import type { Change } from './labViews'

type Step = { account: string; instrument: string; factor: number }
export interface LiveExample { id: string; name: string; steps: Step[] }
type Scope = { asset: string; rows: InstrumentRow[] }
const n = (v: string | null | undefined) => v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v)
const step = (r: InstrumentRow, factor: number): Step => ({ account: r.account, instrument: r.instrument, factor })
const monetaryPolicy = (r: InstrumentRow) => r.category === 'Economics' &&
  /\b(?:fed(?:eral reserve)?|fomc|central bank|ecb|bank of (?:england|japan|canada)|reserve bank)\b/i.test(r.title ?? '') &&
  /\b(?:rates?|basis points?|cut|hike|decision)\b/i.test(r.title ?? '')

export function liveExamples(scopes: Scope[], reportingRates: ReadonlyMap<string, string | null>): LiveExample[] {
  const eligible = scopes.flatMap(({ asset, rows }) => rows.flatMap((row) => {
    const mark = n(row.mark), quantity = n(row.quantity), marketValue = n(row.knownMarketValue)
    const rate = n(reportingRates.get(asset))
    return row.lifecycle === 'open' && mark != null && mark > 0 && mark < 1 && quantity != null && quantity > 0
      && marketValue != null && marketValue > 0 ? [{ row, asset, value: rate != null && rate > 0 ? marketValue * rate : null }] : []
  })).sort((a, b) => a.asset.localeCompare(b.asset) || a.row.account.localeCompare(b.row.account) || a.row.instrument.localeCompare(b.row.instrument))
  const comparable = eligible.filter((h) => h.value !== null).sort((a, b) => b.value! - a.value!)
  const rows = eligible.map(({ row }) => row)
  const rates = [...comparable.map(({ row }) => row), ...rows].find(monetaryPolicy)
  const crypto = rows.filter((r) => r.category === 'Crypto')
  const longshots = rows.filter((r) => r.category === 'Sports' && Number(r.mark) < 0.3)
  const canHalve = (r: InstrumentRow) => Number(r.quantity) >= 0.02
  const largest = comparable.find(({ row }) => canHalve(row))?.row
  const singleHolding = largest ?? rows.find(canHalve)
  return [
    ...(rates && crypto.length ? [{ id: 'trim-crypto', name: 'Trim eligible crypto, add to rates', steps: [...crypto.map((r) => step(r, 0.5)), step(rates, 1.5)] }] : []),
    ...(longshots.length ? [{ id: 'exit-longshots', name: 'Exit eligible sports longshots', steps: longshots.map((r) => step(r, 0)) }] : []),
    ...(singleHolding ? [{ id: 'reduce-largest', name: largest ? 'Halve the largest eligible position' : 'Halve an eligible position', steps: [step(singleHolding, 0.5)] }] : []),
  ]
}

/** All steps must bind to one exact holding and a valid frozen mark. The fee assumption is explicit. */
export function applyExample(example: LiveExample, baseline: Baseline): { changes: Change[]; fee: 'provider' | 'excluded' } | null {
  const changes: Change[] = []
  let allSchedules = true
  for (const selected of example.steps) {
    const holdings = baseline.holdings.filter((h) => h.instrument === selected.instrument && baseline.buckets.some((b) => b.id === h.bucket && b.account === selected.account))
    const held = holdings.length === 1 ? holdings[0] : null
    const instrument = baseline.instruments.find((i) => i.id === selected.instrument)
    const price = held?.mark ?? instrument?.mark
    const quantity = n(held?.quantity), mark = n(price)
    if (!held || !held.quantityKnown || quantity == null || quantity <= 0 || mark == null || mark <= 0 || mark >= 1) return null
    allSchedules &&= !!instrument?.feeSchedule
    const target = Math.floor(quantity * selected.factor * 100) / 100
    if (target === quantity || selected.factor > 0 && target === 0) return null
    changes.push({ key: held.bucket + '|' + held.instrument, bucket: held.bucket, instrument: held.instrument, target: String(target), price: price! })
  }
  return changes.length ? { changes, fee: allSchedules ? 'provider' : 'excluded' } : null
}
