/* Historical Replay for a backend portfolio, on the backend's independent simulations:

     POST /simulations/:collection/replays/evaluate   configuration → preview (token, frozen result)
     POST /simulations/:collection/replays            { name, previewToken } → saved, unchanged

   A replay asks "what if I had entered these instruments on a past date with this much capital". The backend prices
   every entry from its own reference history and freezes the result; this card only builds the configuration and
   shows the backend's summary. Fees are unknown unless the user chooses the provider's schedule, never assumed zero.
   A replay is hypothetical: it never changes this portfolio, its analytics or its risk. */
import { useMemo, useState } from 'react'
import { Button, Callout, Card, CardHeader, Seg, Tile } from '../../components/ui'
import { parseDecimal } from '../../lib/decimal'
import { count } from '../../lib/text'
import { FAILURE_TEXT, failureKind } from '../../data/liveWorkspace'
import { ensureCollection, evaluateReplay, saveReplay, type ReplayPreview } from '../../data/live/simulations'
import type { ValuedHolding } from '../../data/live/contracts'
import { day, native, venueName } from './common'

const ASSETS = ['USD', 'USDC', 'PUSD', 'JUPUSD', 'MANA']
const VENUES = ['polymarket', 'kalshi', 'manifold', 'hyperliquid', 'jupiter']
const FEES = ['Unknown', 'Provider schedule'] as const
const pct = (r: { value: number } | null) => (r == null ? 'Unavailable' : `${(r.value * 100).toFixed(1)}%`)

export function ReplayCard({ holdings, asset, asOf, names }: { holdings: ValuedHolding[]; asset: string; asOf: string; names: (id: string) => string }) {
  const instruments = useMemo(() => [...new Map(holdings.filter((h) => h.asset === asset && VENUES.includes(h.venue)).map((h) => [h.instrument, h])).values()], [holdings, asset])
  const [from, setFrom] = useState(() => new Date(Date.parse(asOf) - 90 * 86_400_000).toISOString().slice(0, 10))
  const [chosen, setChosen] = useState<Record<string, string>>({})
  const [fee, setFee] = useState<(typeof FEES)[number]>('Unknown')
  const [state, setState] = useState<{ busy?: boolean; preview?: ReplayPreview; config?: string; error?: string; saved?: string } | null>(null)
  const [name, setName] = useState('')
  const supported = ASSETS.includes(asset)
  const picks = Object.entries(chosen).filter(([, amt]) => parseDecimal(amt) != null && Number(amt) > 0)
  const venues = [...new Set(picks.map(([id]) => instruments.find((h) => h.instrument === id)!.venue))]
  const fromOk = !!from && Date.parse(from) < Date.parse(asOf)
  const config = {
    version: 1, from: new Date(from + 'T00:00:00Z').toISOString(), through: asOf, mode: 'retrospective',
    // One bucket per venue, funded with exactly the amounts entered: no extra capital is assumed.
    buckets: venues.map((v) => ({ id: v, venue: v, asset, capital: picks.filter(([id]) => instruments.find((h) => h.instrument === id)!.venue === v).reduce((s, [, a]) => s + Number(a), 0).toFixed(2) })),
    positions: picks.map(([id, amount], i) => ({ id: `p${i + 1}`, bucket: instruments.find((h) => h.instrument === id)!.venue, instrumentId: id,
      entry: { at: from, execution: { mode: 'reference', maxAgeSeconds: 86_400 }, fee: { mode: fee === 'Unknown' ? 'unknown' : 'provider' }, size: { mode: 'amount', value: amount } }, remainder: 'hold' })),
  }
  const key = JSON.stringify(config)
  const fresh = state?.config === key ? state : null
  const run = async () => {
    setState({ busy: true, config: key })
    try { const c = await ensureCollection(); setState({ preview: await evaluateReplay(c, config), config: key }) }
    catch (e) { setState({ error: FAILURE_TEXT[failureKind(e)], config: key }) }
  }
  const save = async () => {
    if (!fresh?.preview || !name.trim()) return
    try { const c = await ensureCollection(); const s = await saveReplay(c, name.trim(), fresh.preview.previewToken); setState({ ...fresh, saved: s.name }) }
    catch (e) { setState({ ...fresh, error: FAILURE_TEXT[failureKind(e)] }) }
  }
  const s = fresh?.preview?.summary
  return (
    <Card id="replay">
      <CardHeader title="Historical replay" sub="What if you had entered these instruments on a past date. Hypothetical: it never changes this portfolio." info="The backend prices each entry from its own reference history at that date and freezes the result. Fees stay unknown unless you choose the provider’s schedule." />
      <div className="card-b">
        {!supported ? <p className="unavailable">Historical replay supports USD, USDC, pUSD, JupUSD and MANA. This portfolio’s selected asset is {asset}.</p>
          : instruments.length === 0 ? <p className="unavailable">No held instrument on a venue the replay supports.</p> : <>
          <div className="comp-bar">
            <label className="tool">Entry date<input className="text-input" type="date" value={from} max={asOf.slice(0, 10)} onChange={(e) => setFrom(e.target.value)} aria-invalid={!fromOk} /></label>
            <span className="tool">Fees<Seg label="Replay fees" options={FEES} value={fee} onChange={setFee} /></span>
            <span className="t3">Through {day(asOf)}</span>
          </div>
          <div role="list" className="rp-list">{instruments.map((h) => (
            <div role="listitem" className="list-row" key={h.instrument}>
              <span><b>{names(h.instrument)}</b><small className="t3" style={{ display: 'block' }}>{venueName(h.venue)}</small></span>
              <label className="r tool">Amount ({asset})<input className="text-input rp-amt" inputMode="decimal" maxLength={16} placeholder="0" value={chosen[h.instrument] ?? ''}
                onChange={(e) => setChosen((c) => ({ ...c, [h.instrument]: e.target.value }))} aria-invalid={!!chosen[h.instrument] && parseDecimal(chosen[h.instrument]) == null} /></label>
            </div>))}</div>
          <div className="row rp-act">
            <Button size="sm" disabled={!picks.length || !fromOk || fresh?.busy} onClick={() => void run()}>{fresh?.busy ? 'Replaying…' : 'Replay'}</Button>
            <small className="t3">{picks.length ? `${count(picks.length, 'entry')} on ${count(venues.length, 'venue')}, funded with exactly these amounts` : 'Enter an amount for at least one instrument.'}</small>
          </div>
          {fresh?.error && <Callout tone="warn" icon="alert">Not replayed. {fresh.error}</Callout>}
          {s && <>
            <div className="tiles rp-tiles">
              <Tile label="Starting capital" value={native(s.starting, s.currency)} />
              <Tile label="Ending value" value={native(s.ending, s.currency)} foot={s.endingReferenceQuality ?? undefined} />
              <Tile label="Investment gain" value={native(s.investmentGain, s.currency)} />
              <Tile label="Time-weighted return" value={pct(s.twr)} />
              <Tile label="Maximum drawdown" value={pct(s.maximumDrawdown)} />
            </div>
            {s.performanceQuality && s.performanceQuality !== 'complete' && <p className="stale">Partial: {s.performanceQuality.replace(/_/g, ' ')}.</p>}
            <form className="row rp-act" onSubmit={(e) => { e.preventDefault(); void save() }}>
              <input className="text-input" maxLength={120} placeholder="Replay name" aria-label="Replay name" value={name} onChange={(e) => setName(e.target.value)} />
              <Button size="sm" variant="ghost" type="submit" disabled={!name.trim()}>Save replay</Button>
              {fresh?.saved && <small className="t3" role="status">Saved as {fresh.saved}. Reopening it shows this frozen result.</small>}
            </form>
          </>}
        </>}
      </div>
    </Card>
  )
}
