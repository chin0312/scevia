/* Scenario Lab examples for a backend portfolio (the Fixture's "Or explore an example"). Each example is a rule over
   the portfolio's own open positions on every platform and asset, never fixed instruments: it is offered only where it
   applies, and it only prefills an unsaved draft against a fresh baseline. Examples trade only instruments whose frozen
   baseline carries the provider's published fee schedule (Kalshi's series schedule), so the default provider fee
   estimate is known and the analysis is complete; a step without one is left out rather than priced at a guessed rate. */
import type { InstrumentRow } from '../../data/live/contracts'
import type { Baseline } from '../../data/live/scenarios'
import type { Change } from './labViews'

/** One change of an example: a held position's target as a share of its quantity. */
type Step = { account: string; instrument: string; factor: number }
export interface LiveExample { id: string; name: string; steps: Step[] }

const n = (v: string | null | undefined) => (v == null || v === '' ? null : Number(v))
const value = (r: InstrumentRow) => n(r.knownMarketValue) ?? -1
const RULES: { id: string; name: string; pick: (rows: InstrumentRow[]) => Step[] | null }[] = [
  { id: 'trim-crypto', name: 'Trim crypto, add to rates', pick: (rows) => {
    const crypto = rows.filter((r) => r.category === 'Crypto')
    const rates = rows.filter((r) => r.category === 'Economics').sort((a, b) => value(b) - value(a))[0]
    return crypto.length && rates ? [...crypto.map((r) => ({ account: r.account, instrument: r.instrument, factor: 0.5 })), { account: rates.account, instrument: rates.instrument, factor: 1.5 }] : null
  } },
  { id: 'exit-longshots', name: 'Exit sports longshots', pick: (rows) => {
    const longshots = rows.filter((r) => r.category === 'Sports' && n(r.mark) != null && n(r.mark)! < 0.3)
    return longshots.length ? longshots.map((r) => ({ account: r.account, instrument: r.instrument, factor: 0 })) : null
  } },
  { id: 'reduce-largest', name: 'Halve the largest position', pick: (rows) => {
    const top = [...rows].sort((a, b) => value(b) - value(a))[0]
    return top && value(top) > 0 ? [{ account: top.account, instrument: top.instrument, factor: 0.5 }] : null
  } },
]

const FEE_SCHEDULE_VENUES = new Set(['kalshi'])
/** Examples that apply to this portfolio, across every settlement asset. */
export function liveExamples(scopes: { asset: string; rows: InstrumentRow[] }[]): LiveExample[] {
  const rows = scopes.flatMap((s) => s.rows.filter((r) => r.lifecycle === 'open' && FEE_SCHEDULE_VENUES.has(r.venue)))
  return RULES.flatMap((rule) => { const steps = rule.pick(rows); return steps?.length ? [{ id: rule.id, name: rule.name, steps }] : [] })
}

const qty = (v: number) => String(Math.max(0, Math.floor(v * 100) / 100))
/** The example's rows against the frozen baseline: targets at the frozen marks. A step whose holding, mark or fee
 *  schedule is unknown is left out rather than guessed. */
export function applyExample(ex: LiveExample, b: Baseline): Change[] {
  return ex.steps.flatMap((st): Change[] => {
    const bucket = b.buckets.find((x) => x.account === st.account)
    const held = bucket && b.holdings.find((h) => h.bucket === bucket.id && h.instrument === st.instrument)
    const instrument = b.instruments.find((i) => i.id === st.instrument)
    if (!bucket || !held || n(held.quantity) == null || !instrument?.feeSchedule) return []
    const price = held.mark ?? instrument.mark
    return price ? [{ key: bucket.id + '|' + st.instrument, bucket: bucket.id, instrument: st.instrument, target: qty(n(held.quantity)! * st.factor), price }] : []
  })
}
