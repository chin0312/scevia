/* Historical Replay for a backend portfolio, on the backend's independent simulations:

     POST /simulations/:collection/replays/evaluate     configuration → preview (token, expiry, frozen result)
     POST /simulations/:collection/replays              { name, previewToken } → saved, unchanged
     GET  /simulations/:collection/replays[/:id]        list, and reopen one saved replay (its frozen result)
     POST /simulations/:collection/replays/:id/duplicate, /compare

   A replay asks "what if I had entered these instruments on a past date with this much capital". The backend prices
   every entry from its own reference history and freezes the result; this card only builds the configuration and
   shows the backend's summary. Fees are unknown unless the user chooses the provider's schedule, never assumed zero.
   Amounts stay decimal strings (no floating-point sums). A replay is hypothetical: it never changes this portfolio,
   its analytics or its risk. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Callout, Card, CardHeader, Chip, Seg, Tile } from '../../components/ui'
import { add, cmp, isZero, parseDecimal } from '../../lib/decimal'
import { count } from '../../lib/text'
import { FAILURE_TEXT, failureKind } from '../../data/liveWorkspace'
import { compareReplays, duplicateReplay, ensureCollection, evaluateReplay, listReplays, readReplay, saveReplay, type ReplayComparison, type ReplayListItem, type ReplayPreview, type ReplaySummary, type SavedReplay } from '../../data/live/simulations'
import type { ValuedHolding } from '../../data/live/contracts'
import { readLiveMarket } from '../../data/live/marketDetail'
import { day, instant, native, venueName } from './common'

const ASSETS = ['USD', 'USDC', 'PUSD', 'JUPUSD', 'MANA']
const VENUES = ['polymarket', 'kalshi', 'manifold', 'hyperliquid', 'jupiter']
const FEES = ['Unknown', 'Provider schedule'] as const
const pct = (r: { value: number } | null) => (r == null ? 'Unavailable' : `${(r.value * 100).toFixed(1)}%`)
const DATE = /^\d{4}-\d{2}-\d{2}$/
/** A calendar date the input produced, as UTC midnight, or null (an empty or impossible date never reaches toISOString). */
const dateStart = (d: string): string | null => {
  if (!DATE.test(d)) return null
  const t = Date.parse(d + 'T00:00:00Z')
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d ? new Date(t).toISOString() : null
}
const DIMENSION: Record<string, string> = { period: 'Same period', reporting: 'Same reporting currency', methodology: 'Same methodology', fees: 'Same fee assumptions', sharedEvidence: 'No shared evidence changed', grid: 'Common valuation dates', coverage: 'Complete coverage' }
const errText = (e: unknown) => (e && typeof e === 'object' && 'code' in e && typeof (e as { code: unknown }).code === 'string' && (e as { code: string }).code.startsWith('replay_') ? (e as { code: string }).code.replace(/^replay_/, '').replaceAll('_', ' ') : FAILURE_TEXT[failureKind(e)])

function Summary({ s }: { s: ReplaySummary }) {
  return <>
    <div className="tiles rp-tiles">
      <Tile label="Starting capital" value={native(s.starting, s.currency)} />
      <Tile label="Ending value" value={native(s.ending, s.currency)} foot={s.endingReferenceQuality ?? undefined} />
      <Tile label="Investment gain" value={native(s.investmentGain, s.currency)} />
      <Tile label="Time-weighted return" value={pct(s.twr)} />
      <Tile label="Maximum drawdown" value={pct(s.maximumDrawdown)} />
    </div>
    {s.performanceQuality && s.performanceQuality !== 'complete' && <p className="stale">Partial: {s.performanceQuality.replace(/_/g, ' ')}.</p>}
  </>
}

/** The replay prices catalog instruments only: a Sample capture's outcome is replaced by its canonical instrument from
 *  market detail, and a holding without one can't be replayed (it's listed as such, never guessed). */
function useCanonical(instruments: string[], markets?: Map<string, string>) {
  const [map, setMap] = useState<Map<string, string | null> | null>(null)
  const key = instruments.join('|')
  useEffect(() => {
    let live = true
    Promise.all(instruments.map(async (id) => {
      const m = markets?.get(id)
      if (!m) return [id, null] as const
      try { const d = await readLiveMarket(m); return [id, d.identity.kind === 'canonical' ? id : d.outcomes.find((o) => o.id === id)?.canonicalInstrumentId ?? null] as const }
      catch { return [id, null] as const }
    })).then((rows) => live && setMap(new Map(rows)))
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, markets?.size])
  return map
}

export function ReplayCard({ holdings, asset, asOf, names, markets }: { holdings: ValuedHolding[]; asset: string; asOf: string; names: (id: string) => string; markets?: Map<string, string> }) {
  const instruments = useMemo(() => [...new Map(holdings.filter((h) => h.asset === asset && VENUES.includes(h.venue)).map((h) => [h.instrument, h])).values()], [holdings, asset])
  // The replay window ends at the cutoff the card opened with, so a background refresh never changes a preview's identity.
  const [through] = useState(asOf)
  const [from, setFrom] = useState(() => new Date(Date.parse(through) - 90 * 86_400_000).toISOString().slice(0, 10))
  const [chosen, setChosen] = useState<Record<string, string>>({})
  const [fee, setFee] = useState<(typeof FEES)[number]>('Unknown')
  const [state, setState] = useState<{ busy?: boolean; preview?: ReplayPreview; config?: string; error?: string } | null>(null)
  const [name, setName] = useState('')
  const [saving, setSaving] = useState<{ token: string; busy: boolean; saved?: SavedReplay; error?: string } | null>(null)
  const [list, setList] = useState<{ items: ReplayListItem[] } | { error: string } | null>(null)
  const [tick, setTick] = useState(0)
  const supported = ASSETS.includes(asset)
  // Only instruments still listed count: a selection left over from another asset or a sold holding is dropped.
  const canonical = useCanonical(instruments.map((h) => h.instrument), markets)
  const byId = new Map(instruments.filter((h) => canonical?.get(h.instrument)).map((h) => [h.instrument, h]))
  const picks = Object.entries(chosen).filter(([id, amt]) => byId.has(id) && (() => { const p = parseDecimal(amt, 6); return p.ok && !isZero(p.text) && cmp(p.text, '0') > 0 })())
    .map(([id, amt]) => [id, (parseDecimal(amt, 6) as { text: string }).text] as const).sort(([a], [b]) => (a < b ? -1 : 1))
  const venues = [...new Set(picks.map(([id]) => byId.get(id)!.venue))].sort()
  const start = dateStart(from)
  const fromOk = start != null && Date.parse(start) < Date.parse(through)
  // The backend requires every entry strictly inside the window, so the window opens one day before the entry date.
  const config = start == null ? null : {
    version: 1, from: new Date(Date.parse(start) - 86_400_000).toISOString(), through, mode: 'retrospective',
    // One bucket per venue, funded with exactly the amounts entered (summed as decimals): no extra capital is assumed.
    buckets: venues.map((v) => ({ id: v, venue: v, asset, capital: picks.filter(([id]) => byId.get(id)!.venue === v).reduce((s, [, a]) => add(s, a), '0') })),
    // Position ids follow the instrument, so the same selection always produces the same configuration.
    positions: picks.map(([id, amount]) => ({ id: `p-${id.slice(0, 8)}`, bucket: byId.get(id)!.venue, instrumentId: canonical!.get(id)!,
      entry: { at: start, execution: { mode: 'reference', maxAgeSeconds: 86_400 }, fee: { mode: fee === 'Unknown' ? 'unknown' : 'provider' }, size: { mode: 'amount', value: amount } }, remainder: 'hold' })),
  }
  const key = config ? JSON.stringify(config) : ''
  const fresh = state?.config === key ? state : null
  const expired = !!fresh?.preview && Date.parse(fresh.preview.expiresAt) <= Date.now()
  const run = async () => {
    if (!config) return
    setState({ busy: true, config: key }); setSaving(null)
    try { const c = await ensureCollection(); setState({ preview: await evaluateReplay(c, config), config: key }) }
    catch (e) { setState({ error: errText(e), config: key }) }
  }
  const inFlight = useRef(false)
  const save = async () => {
    const p = fresh?.preview
    // One save per preview: a second click, or a preview already saved, does nothing.
    if (!p || !name.trim() || inFlight.current || saving?.token === p.previewToken && (saving.busy || saving.saved)) return
    inFlight.current = true
    setSaving({ token: p.previewToken, busy: true })
    try {
      const c = await ensureCollection()
      const s = await saveReplay(c, name.trim(), p.previewToken)
      // Read it back before saying it can be reopened.
      const back = await readReplay(c, s.id)
      setSaving({ token: p.previewToken, busy: false, saved: back }); setTick((t) => t + 1)
    } catch (e) { setSaving({ token: p.previewToken, busy: false, error: errText(e) }) } finally { inFlight.current = false }
  }
  useEffect(() => {
    let live = true
    ensureCollection().then((c) => listReplays(c)).then((items) => live && setList({ items }), (e) => live && setList({ error: errText(e) }))
    return () => { live = false }
  }, [tick])
  const sv = saving && fresh?.preview && saving.token === fresh.preview.previewToken ? saving : null
  return (
    <Card id="replay">
      <CardHeader title="Historical replay" sub="What if you had entered these instruments on a past date. Hypothetical: it never changes this portfolio." info="The backend prices each entry from its own reference history at that date and freezes the result. Fees stay unknown unless you choose the provider’s schedule." />
      <div className="card-b">
        {!supported ? <p className="unavailable">Historical replay supports USD, USDC, pUSD, JupUSD and MANA. This portfolio’s selected asset is {asset}.</p>
          : instruments.length === 0 ? <p className="unavailable">No held instrument on a venue the replay supports.</p>
          : !canonical ? <div className="skeleton" style={{ height: 80 }} aria-busy="true" />
          : byId.size === 0 ? <p className="unavailable">None of these holdings maps to a catalog instrument with recorded history, so none can be replayed.</p> : <>
          <div className="comp-bar">
            <label className="tool">Entry date<input className="text-input" type="date" value={from} max={through.slice(0, 10)} onChange={(e) => setFrom(e.target.value)} aria-invalid={!fromOk} /></label>
            <span className="tool">Fees<Seg label="Replay fees" options={FEES} value={fee} onChange={setFee} /></span>
            <span className="t3">Through {day(through)}</span>
          </div>
          {!fromOk && <p className="t3 warn-t" role="status">{start == null ? 'Enter a valid entry date.' : 'The entry date must be before the end of the replay.'}</p>}
          {byId.size < instruments.length && <p className="t3">{count(instruments.length - byId.size, 'holding')} without a catalog instrument can’t be replayed and {instruments.length - byId.size === 1 ? 'isn’t' : 'aren’t'} listed.</p>}
          <div role="list" className="rp-list">{instruments.filter((h) => byId.has(h.instrument)).map((h) => (
            <div role="listitem" className="list-row" key={h.instrument}>
              <span><b>{names(h.instrument)}</b><small className="t3" style={{ display: 'block' }}>{venueName(h.venue)}</small></span>
              <label className="r tool">Amount ({asset})<input className="text-input rp-amt" inputMode="decimal" maxLength={16} placeholder="0" value={chosen[h.instrument] ?? ''}
                onChange={(e) => setChosen((c) => ({ ...c, [h.instrument]: e.target.value }))} aria-invalid={!!chosen[h.instrument] && !parseDecimal(chosen[h.instrument], 6).ok} /></label>
            </div>))}</div>
          <div className="row rp-act">
            <Button size="sm" disabled={!picks.length || !fromOk || fresh?.busy} onClick={() => void run()}>{fresh?.busy ? 'Replaying…' : 'Replay'}</Button>
            <small className="t3">{picks.length ? `${count(picks.length, 'entry')} on ${count(venues.length, 'venue')}, funded with exactly these amounts` : 'Enter an amount for at least one instrument.'}</small>
          </div>
          {fresh?.error && <Callout tone="warn" icon="alert">Not replayed. {fresh.error}</Callout>}
          {fresh?.preview && <>
            <Summary s={fresh.preview.summary} />
            <form className="row rp-act" onSubmit={(e) => { e.preventDefault(); void save() }}>
              <input className="text-input" maxLength={120} placeholder="Replay name" aria-label="Replay name" value={name} onChange={(e) => setName(e.target.value)} />
              <Button size="sm" variant="ghost" type="submit" disabled={!name.trim() || expired || !!sv?.busy || !!sv?.saved}>{sv?.busy ? 'Saving…' : sv?.saved ? 'Saved' : 'Save replay'}</Button>
              <small className="t3" role="status">{sv?.saved ? `Saved as ${sv.saved.name}; it’s listed below with this frozen result.`
                : sv?.error ? `Not saved. ${sv.error}` : expired ? 'This preview expired. Replay again to save it.' : `Preview kept until ${instant(fresh.preview.expiresAt)}.`}</small>
            </form>
          </>}
        </>}
        <SavedReplays list={list} onChanged={() => setTick((t) => t + 1)} />
      </div>
    </Card>
  )
}

/** Saved replays: reopen one (its frozen result as saved), duplicate it, or compare two to four. */
function SavedReplays({ list, onChanged }: { list: { items: ReplayListItem[] } | { error: string } | null; onChanged: () => void }) {
  const [open, setOpen] = useState<{ id: string; v?: SavedReplay; error?: string } | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [cmpState, setCmp] = useState<{ ids: string; v?: ReplayComparison; error?: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const reopen = async (id: string) => {
    setOpen({ id })
    try { setOpen({ id, v: await readReplay(await ensureCollection(), id) }) } catch (e) { setOpen({ id, error: errText(e) }) }
  }
  const duplicate = async (r: ReplayListItem) => {
    if (busy) return
    setBusy(r.id)
    try { await duplicateReplay(await ensureCollection(), r.id, `${r.name} (copy)`.slice(0, 120)); onChanged() } catch (e) { setOpen({ id: r.id, error: errText(e) }) } finally { setBusy(null) }
  }
  const compare = async () => {
    const ids = picked.join('|')
    setCmp({ ids })
    try { setCmp({ ids, v: await compareReplays(await ensureCollection(), picked) }) } catch (e) { setCmp({ ids, error: errText(e) }) }
  }
  if (!list) return <div className="skeleton" style={{ height: 60 }} aria-busy="true" />
  if ('error' in list) return <p className="t3">Saved replays couldn’t be loaded. {list.error}</p>
  const items = list.items
  const c = cmpState?.ids === picked.join('|') ? cmpState : null
  return <>
    <h4 className="comp-h">Saved replays</h4>
    {items.length === 0 ? <p className="t3">No saved replays yet.</p> : <div role="list">{items.map((r) => (
      <div role="listitem" className="list-row" key={r.id}>
        <label className="check"><input type="checkbox" checked={picked.includes(r.id)} disabled={!picked.includes(r.id) && picked.length >= 4} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, r.id] : p.filter((x) => x !== r.id)))} />
          <span><b>{r.name}</b><small className="t3" style={{ display: 'block' }}>{r.updatedAt ? `Saved ${day(r.updatedAt)}` : 'Saved'}</small></span></label>
        <span className="row r"><Button size="sm" variant="ghost" onClick={() => void reopen(r.id)}>Reopen</Button><Button size="sm" variant="ghost" disabled={busy === r.id} onClick={() => void duplicate(r)}>{busy === r.id ? 'Duplicating…' : 'Duplicate'}</Button></span>
      </div>))}</div>}
    {items.length >= 2 && <div className="row rp-act"><Button size="sm" disabled={picked.length < 2} onClick={() => void compare()}>Compare {picked.length >= 2 ? picked.length : ''} replays</Button><small className="t3">Choose two to four.</small></div>}
    {open && <div className="rp-open">
      {open.error ? <p className="t3 warn-t" role="status">{open.error}</p> : !open.v ? <p className="t3" aria-busy="true">Reopening…</p> : <>
        <h4 className="comp-h">{open.v.name} <Chip>frozen result, revision {open.v.revision}</Chip></h4><Summary s={open.v.summary} /></>}
    </div>}
    {c && (c.error ? <p className="t3 warn-t" role="status">Not compared. {c.error}</p> : !c.v ? <p className="t3" aria-busy="true">Comparing…</p> : <>
      <div className="dt-wrap"><table className="dt compact" aria-label="Replay comparison"><thead><tr><th scope="col">Replay</th><th scope="col" className="r">Start</th><th scope="col" className="r">End</th><th scope="col" className="r">Return</th><th scope="col" className="r">Max drawdown</th></tr></thead>
        <tbody>{c.v.items.map((it) => <tr key={it.id}><td>{it.name}</td><td className="r">{native(it.summary.starting, it.summary.currency)}</td><td className="r">{native(it.summary.ending, it.summary.currency)}</td><td className="r tnum">{pct(it.summary.twr)}</td><td className="r tnum">{pct(it.summary.maximumDrawdown)}</td></tr>)}</tbody></table></div>
      <p className={c.v.compatible ? 't3 comp-denom' : 'stale'}>{c.v.compatible ? 'Comparable on every dimension the backend checks.' : `Not directly comparable: ${Object.entries(c.v.dimensions).filter(([, ok]) => !ok).map(([k]) => (DIMENSION[k] ?? k).toLowerCase()).join(', ')} differs. Figures are shown side by side, not ranked.`}</p>
    </>)}
  </>
}
