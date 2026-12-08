/* Historical Replay on the backend's independent simulations:

     POST   /simulations/:collection/replays/evaluate     configuration → preview (token, expiry, frozen result)
     POST   /simulations/:collection/replays              { name, previewToken } → saved, unchanged
     GET    /simulations/:collection/replays[/:id]        list, and reopen one saved replay (its frozen result)
     PATCH  /simulations/:collection/replays/:id          rename (revision-checked)
     DELETE /simulations/:collection/replays/:id?revision  delete (confirmed)
     POST   /simulations/:collection/replays/:id/duplicate, /compare

   A replay is built independently: virtual funding by venue and asset, any number of positions (from current holdings
   or any catalog market, open or closed), each with its own entry date, size, execution price, fee and optional exit,
   over a date range, in research mode (what happened, with references from the whole window) or knowledge mode (only
   what was known at each date). The backend prices every operation from its own reference history and freezes the
   result; this card only builds the configuration and shows the backend's result. Fees are unknown unless chosen,
   never assumed zero; a missing reference leaves the operation unconstructed, never guessed. Amounts stay decimal
   strings. A replay is hypothetical: it never changes this portfolio, its analytics or its risk. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Callout, Card, CardHeader, Chip, PlatformBadge, Seg, Tile } from '../../components/ui'
import { Modal, useToast } from '../../components/overlays'
import { readStored, writeStored } from '../../lib/storage'
import { researchExample } from '../../data/live/onboardingExample'
import { MarketSearch } from '../../components/MarketPicker'
import { TimeChart } from '../../components/TimeChart'
import { parseDecimal } from '../../lib/decimal'
import { count } from '../../lib/text'
import { BackendError, FAILURE_TEXT, failureKind } from '../../data/liveWorkspace'
import { providerCode } from '../../data/live/marketCatalog'
import {
  compareReplays, deleteReplay, duplicateReplay, ensureCollection, evaluateReplay, listReplays, readReplay, renameReplay, saveReplay,
  type ReplayComparison, type ReplayDetail, type ReplayListItem, type ReplayPreview, type ReplaySummary, type SavedReplay,
} from '../../data/live/simulations'
import type { ValuedHolding } from '../../data/live/contracts'
import { readLiveMarket } from '../../data/live/marketDetail'
import { contract, day, instant, native, num, pricePlaces, venueName } from './common'

/** Contracts to at most four decimals (the backend keeps the exact decimal). */
const qty = (d: string | null) => { const n = num(d); return n == null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: 4 }) }

const VENUE_ASSET: Record<string, string> = { polymarket: 'USDC', kalshi: 'USD', hyperliquid: 'USDC', jupiter: 'JUPUSD' }
const VENUES = Object.keys(VENUE_ASSET)
const pct = (r: { value: number } | null) => (r == null ? 'Unavailable' : `${(r.value * 100).toFixed(1)}%`)
const DATE = /^\d{4}-\d{2}-\d{2}$/
/** A calendar date the input produced, as UTC midnight, or null (an empty or impossible date never reaches toISOString). */
const dateStart = (d: string): string | null => {
  if (!DATE.test(d)) return null
  const t = Date.parse(d + 'T00:00:00Z')
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d ? new Date(t).toISOString() : null
}
const dec = (v: string) => { const p = parseDecimal(v, 8); return p.ok ? (p as { text: string }).text : null }
const DIMENSION: Record<string, string> = { period: 'Same period', reporting: 'Same reporting currency', methodology: 'Same methodology', fees: 'Same fee assumptions', sharedEvidence: 'No shared evidence changed', grid: 'Common valuation dates', coverage: 'Complete coverage' }
const REASON: Record<string, string> = {
  missing_execution_reference: 'no reference price near that date', entry_not_constructed: 'its entry wasn’t constructed', missing_trading_window: 'the market’s trading window isn’t verified',
  insufficient_cash: 'not enough cash in its account', outside_window: 'outside the replay window', unknown_hypothetical_fee: 'fee unknown', assumed_trading_window: 'trading window assumed',
}
const reason = (c: string) => REASON[c] ?? c.replace(/^replay_/, '').replaceAll('_', ' ')
const errText = (e: unknown) => {
  const code = e instanceof BackendError ? e.code : ''
  if (code === 'missing_trading_window' || code === 'replay_missing_trading_window') return 'A market’s trading window isn’t verified for that date. Allow unverified windows to replay it anyway (the result says so).'
  if (e instanceof BackendError && e.status === 409) return 'This replay changed since it was loaded. Reload the list and try again.'
  if (code.startsWith('replay_') || (e instanceof BackendError && e.status === 422)) return `The backend refused this replay (${reason(code)}).`
  return FAILURE_TEXT[failureKind(e)]
}

type Mode = 'Research' | 'Knowledge at the time'
type FeeMode = 'unknown' | 'provider' | 'zero' | 'fixed' | 'rate'
type SizeMode = 'amount' | 'quantity' | 'weight'
interface Bucket { id: string; venue: string; asset: string; capital: string }
interface Pos {
  key: string; instrumentId: string; title: string; outcome: string | null; venue: string; bucket: string
  entry: string; entryAt?: string | null; size: SizeMode; value: string; exec: 'reference' | 'assumed'; price: string; fee: FeeMode; feeValue: string
  exit: string; exitQty: string
}

const REPLAY_DRAFT_KEY = 'scevia-independent-replay-draft-v1'
interface ReplayDraft { from: string; through: string; currency: string; mode: Mode; buckets: Bucket[]; positions: Pos[]; allowWindow: boolean }
function readReplayDraft() {
  return readStored<ReplayDraft | null>(REPLAY_DRAFT_KEY, null, (value) => {
    const d = value as Partial<ReplayDraft> | null
    return d && typeof d.from === 'string' && typeof d.through === 'string' && typeof d.currency === 'string' &&
      (d.mode === 'Research' || d.mode === 'Knowledge at the time') &&
      Array.isArray(d.buckets) && d.buckets.every((b) => b && typeof b.id === 'string' && typeof b.venue === 'string' && typeof b.asset === 'string' && typeof b.capital === 'string') &&
      Array.isArray(d.positions) && d.positions.every((p) => p && typeof p.instrumentId === 'string' && typeof p.entry === 'string' && typeof p.value === 'string' && typeof p.title === 'string') ? d as ReplayDraft : null
  })
}

export function ReplayCard({ holdings, asset, asOf, names, markets, authorized = true }: { authorized?: boolean; holdings: ValuedHolding[]; asset: string; asOf: string; names: (id: string) => string; markets?: Map<string, string> }) {
  const [draft] = useState(readReplayDraft)
  const [edited, setEdited] = useState(!!draft)
  const [tab, setTab] = useState<'Build' | 'Result' | 'Saved'>('Build')
  // The replay window ends at the cutoff the card opened with, so a background refresh never changes a preview's identity.
  const [cutoff] = useState(asOf)
  const [mode, setMode] = useState<Mode>(draft?.mode ?? 'Research')
  const [from, setFrom] = useState(() => draft?.from ?? new Date(Date.parse(cutoff) - 60 * 86_400_000).toISOString().slice(0, 10))
  const [through, setThrough] = useState(() => draft?.through ?? cutoff.slice(0, 10))
  const [currency, setCurrency] = useState(draft?.currency ?? 'USD')
  const [buckets, setBuckets] = useState<Bucket[]>(() => draft?.buckets ?? [{ id: 'b1', venue: Object.entries(VENUE_ASSET).find(([, a]) => a === asset)?.[0] ?? 'polymarket', asset: VENUE_ASSET[Object.entries(VENUE_ASSET).find(([, a]) => a === asset)?.[0] ?? 'polymarket'], capital: '1000' }])
  const [positions, setPositions] = useState<Pos[]>(draft?.positions ?? [])
  const [allowWindow, setAllowWindow] = useState(draft?.allowWindow ?? false)
  const [search, setSearch] = useState(false)
  const toast = useToast()

  const startIso = dateStart(from)
  const throughDay = dateStart(through)
  const throughIso = throughDay == null ? null : through === cutoff.slice(0, 10) ? cutoff : new Date(Date.parse(throughDay) + 86_400_000 - 1).toISOString()
  const rangeOk = startIso != null && throughIso != null && Date.parse(startIso) < Date.parse(throughIso) && Date.parse(throughIso) <= Date.parse(cutoff)

  // Positions from current holdings: a Sample capture's outcome is replaced by its canonical catalog instrument.
  const canonical = useCanonical(useMemo(() => [...new Set(holdings.filter((h) => VENUES.includes(h.venue)).map((h) => h.instrument))], [holdings]), markets)
  const fromHoldings = holdings.filter((h, i, a) => VENUES.includes(h.venue) && canonical?.get(h.instrument) && a.findIndex((x) => x.instrument === h.instrument) === i)
  const defaultEntry = startIso ? new Date(Date.parse(startIso) + 86_400_000).toISOString().slice(0, 10) : from
  const addPosition = (p: { instrumentId: string; title: string; outcome: string | null; venue: string; asset: string | null }) => {
    if (positions.some((x) => x.instrumentId === p.instrumentId)) return
    changed()
    let bucket = buckets.find((b) => b.venue === p.venue && (!p.asset || b.asset === p.asset))
    if (!bucket) { bucket = { id: `b${Math.max(0, ...buckets.map((b) => Number(b.id.slice(1)) || 0)) + 1}`, venue: p.venue, asset: p.asset ?? VENUE_ASSET[p.venue] ?? 'USDC', capital: '0' }; setBuckets((bs) => [...bs, bucket!]) }
    setPositions((ps) => [...ps, { key: p.instrumentId, instrumentId: p.instrumentId, title: p.title, outcome: p.outcome, venue: p.venue, bucket: bucket!.id, entry: defaultEntry,
      size: 'amount', value: '', exec: 'reference', price: '', fee: 'unknown', feeValue: '', exit: '', exitQty: '' }])
  }
  const edit = (k: string, patch: Partial<Pos>) => setPositions((ps) => ps.map((p) => (p.key === k ? { ...p, ...patch } : p)))

  const problems: string[] = []
  if (!rangeOk) problems.push(startIso == null || throughIso == null ? 'Enter valid start and end dates.' : 'The start must be before the end, and the end no later than the current cutoff.')
  for (const b of buckets) if (dec(b.capital) == null) problems.push(`${venueName(b.venue)} funding: enter the starting capital.`)
  for (const p of positions) {
    const at = p.entryAt ?? dateStart(p.entry)
    if (!at || !startIso || !throughIso || Date.parse(at) <= Date.parse(startIso) || Date.parse(at) >= Date.parse(throughIso)) problems.push(`${p.title}: the entry date must be inside the replay window.`)
    if (dec(p.value) == null || Number(p.value) <= 0) problems.push(`${p.title}: enter the ${p.size === 'amount' ? 'amount' : p.size === 'quantity' ? 'contracts' : 'weight'}.`)
    if (p.size === 'weight' && Number(p.value) > 1) problems.push(`${p.title}: a weight is a fraction of the account (0.25 for 25%).`)
    if (p.exec === 'assumed' && dec(p.price) == null) problems.push(`${p.title}: enter the assumed price.`)
    if ((p.fee === 'fixed' || p.fee === 'rate') && dec(p.feeValue) == null) problems.push(`${p.title}: enter the fee.`)
    if (p.exit) { const x = dateStart(p.exit); if (!x || !at || Date.parse(x) <= Date.parse(at) || (throughIso && Date.parse(x) > Date.parse(throughIso))) problems.push(`${p.title}: the exit must be after the entry and inside the window.`)
      if (dec(p.exitQty) == null || Number(p.exitQty) <= 0) problems.push(`${p.title}: enter the contracts to sell at the exit.`) }
  }
  const feeOf = (p: Pos) => (p.fee === 'fixed' ? { mode: 'fixed', amount: dec(p.feeValue) } : p.fee === 'rate' ? { mode: 'rate', rate: dec(p.feeValue) } : { mode: p.fee })
  const execOf = (p: Pos) => (p.exec === 'assumed' ? { mode: 'assumed', price: dec(p.price) } : { mode: 'reference', maxAgeSeconds: 86_400 })
  const config = !problems.length && positions.length ? {
    version: 1, from: startIso, through: throughIso, mode: mode === 'Research' ? 'retrospective' : 'knowledge', currency,
    buckets: buckets.filter((b) => positions.some((p) => p.bucket === b.id)).map((b) => ({ id: b.id, venue: b.venue, asset: b.asset, capital: dec(b.capital) })),
    positions: positions.map((p, i) => ({
      id: `p${i + 1}`, bucket: p.bucket, instrumentId: p.instrumentId,
      entry: { at: p.entryAt ?? dateStart(p.entry), execution: execOf(p), fee: feeOf(p), size: { mode: p.size, value: dec(p.value) } },
      ...(p.exit ? { exits: [{ at: dateStart(p.exit), quantity: dec(p.exitQty), execution: { mode: 'reference', maxAgeSeconds: 86_400 }, fee: feeOf(p) }] } : {}),
      remainder: 'hold', ...(allowWindow ? { allowUnverifiedWindow: true } : {}),
    })),
  } : null
  const key = config ? JSON.stringify(config) : ''
  const [state, setState] = useState<{ busy?: boolean; preview?: ReplayPreview; config?: string; error?: string } | null>(null)
  const fresh = state?.config === key ? state : null
  const last = state?.preview ? state : null
  const run = async () => {
    if (!config) return
    setState({ busy: true, config: key })
    try { const c = await ensureCollection(); setState({ preview: await evaluateReplay(c, config), config: key }); setTab('Result') }
    catch (e) { setState({ error: errText(e), config: key }) }
  }
  const [tick, setTick] = useState(0)
  const [example, setExample] = useState<'idle' | 'loading' | 'unavailable'>('idle')
  const [confirmation, setConfirmation] = useState<'reset' | 'clear' | null>(null)
  const seeded = useRef(!!draft)
  const requestId = useRef(0)
  const loadExample = async () => {
    const request = ++requestId.current
    setExample('loading')
    try {
      const items = (await researchExample(true)).filter((item) => item.entryAt && Date.parse(item.entryAt) < Date.parse(cutoff))
      if (request !== requestId.current) return
      if (!items.length) { setExample('unavailable'); return }
      const earliest = Math.min(...items.map((item) => Date.parse(item.entryAt!)))
      setFrom(new Date(earliest - 86_400_000).toISOString().slice(0, 10))
      setThrough(cutoff.slice(0, 10))
      const buckets = [...new Map(items.map((item) => [item.venue + '|' + item.asset, item])).values()]
        .map((item, i) => ({ id: 'b' + (i + 1), venue: item.venue, asset: item.asset, capital: '1000' }))
      setBuckets(buckets)
      setPositions(items.map((item) => ({ key: item.instrumentId, ...item, entry: item.entryAt!.slice(0, 10),
        bucket: buckets.find((bucket) => bucket.venue === item.venue && bucket.asset === item.asset)!.id,
        size: 'amount', value: '200', exec: 'reference', price: '', fee: 'zero', feeValue: '', exit: '', exitQty: '' })))
      setAllowWindow(true)
      setEdited(true)
      setState(null)
      setExample('idle')
    } catch { if (request === requestId.current) setExample('unavailable') }
  }
  useEffect(() => {
    if (!authorized || seeded.current) return
    seeded.current = true
    void loadExample()
  }, [authorized]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (authorized && edited) writeStored(REPLAY_DRAFT_KEY, { from, through, currency, mode, buckets, positions, allowWindow })
  }, [authorized, edited, from, through, currency, mode, buckets, positions, allowWindow])
  const changed = () => { ++requestId.current; setEdited(true); if (example === 'loading') setExample('idle') }
  const clear = () => {
    changed(); setPositions([]); setState(null); setAllowWindow(false)
    setBuckets([{ id: 'b1', venue: 'kalshi', asset: 'USD', capital: '' }])
  }
  const titleOf = (id: string | null) => (id ? positions.find((p) => p.instrumentId === id)?.title ?? null : null)

  return (
    <Card id="replay">
      <CardHeader title="Historical replay" sub="What if you had held these positions over a past period. Hypothetical: it never changes this portfolio."
        info="Build it from any catalog market with virtual funding. The backend prices each operation from its own reference history and freezes the result. Fees stay unknown unless you set them, and a missing price leaves that operation out, never guessed."
        right={<Seg label="Replay view" options={['Build', 'Result', 'Saved'] as const} value={tab} onChange={setTab} disabled={(o) => (o === 'Saved' && !authorized ? 'Sign in first' : o === 'Result' && !last ? 'Replay first' : null)} />} />
      {tab === 'Build' && <div className="card-b" onChangeCapture={changed}>
        <div className="row" style={{ flexWrap: 'wrap', gap: 'var(--space-2)' }}>
          {authorized ? <>
            <Button variant="ghost" disabled={example === 'loading'} onClick={() => edited ? setConfirmation('reset') : void loadExample()}>Reset example</Button>
            <Button variant="ghost" onClick={() => setConfirmation('clear')}>Clear all</Button>
          </> : <p className="t2">Sign in to select markets, evaluate or save. You can edit funding and dates here.</p>}
          {example === 'loading' && <small role="status">Checking example history…</small>}
          {example === 'unavailable' && <small role="status">Example history is unavailable. Choose another market to build your replay.</small>}
        </div>
        <div className="comp-bar"  style={{ flexWrap: 'wrap' }}>
          <span className="tool">Mode<Seg label="Replay mode" options={['Research', 'Knowledge at the time'] as const} value={mode} onChange={setMode} /></span>
          <label className="tool">From<input className="text-input" type="date" value={from} max={through} onChange={(e) => setFrom(e.target.value)} aria-invalid={!rangeOk} /></label>
          <label className="tool">Through<input className="text-input" type="date" value={through} max={cutoff.slice(0, 10)} onChange={(e) => setThrough(e.target.value)} aria-invalid={!rangeOk} /></label>
          <label className="tool">Report in<select className="select" value={currency} onChange={(e) => setCurrency(e.target.value)}>{['USD', ...new Set(buckets.map((b) => b.asset))].filter((x, i, a) => a.indexOf(x) === i).map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
        </div>
        <p className="t3">{mode === 'Research' ? 'Research: values use the references recorded for each date, including later corrections.' : 'Knowledge at the time: each date uses only what was published by then.'}</p>

        <h4 className="comp-h">Virtual funding</h4>
        <div className="row" style={{ flexWrap: 'wrap', gap: 'var(--space-3)' }}>
          {buckets.map((b, i) => <span key={b.id} className="row">
            <select className="select" aria-label={`Funding ${i + 1} venue`} disabled={positions.some((p) => p.bucket === b.id)} value={b.venue} onChange={(e) => setBuckets((bs) => bs.map((x) => (x.id === b.id ? { ...x, venue: e.target.value, asset: VENUE_ASSET[e.target.value] } : x)))}>{VENUES.map((v) => <option key={v} value={v}>{venueName(v)}</option>)}</select>
            <input className="num-input" inputMode="decimal" aria-label={`Funding ${i + 1} starting capital (${b.asset})`} value={b.capital} onChange={(e) => setBuckets((bs) => bs.map((x) => (x.id === b.id ? { ...x, capital: e.target.value } : x)))} />
            <span className="t3">{b.asset}</span>
            {buckets.length > 1 && !positions.some((p) => p.bucket === b.id) && <Button size="sm" variant="ghost" aria-label={`Remove funding ${i + 1}`} onClick={() => setBuckets((bs) => bs.filter((x) => x.id !== b.id))}>Remove</Button>}
          </span>)}
          {buckets.length < 8 && <Button size="sm" variant="ghost" onClick={() => setBuckets((bs) => [...bs, { id: `b${Math.max(0, ...bs.map((x) => Number(x.id.slice(1)) || 0)) + 1}`, venue: 'polymarket', asset: 'USDC', capital: '0' }])}>Add funding</Button>}
        </div>

        <h4 className="comp-h">Positions</h4>
        <div className="row rp-holds" style={{ flexWrap: 'wrap', gap: 'var(--space-2)' }}>
          {authorized && <Button size="sm" onClick={() => setSearch(true)}>Add market</Button>}
          {!canonical && holdings.length > 0 && <small className="t3" aria-busy="true">Checking holdings…</small>}
          {fromHoldings.filter((h) => !positions.some((p) => p.instrumentId === canonical!.get(h.instrument))).map((h) =>
            <Button key={h.instrument} size="sm" variant="ghost" onClick={() => addPosition({ instrumentId: canonical!.get(h.instrument)!, title: names(h.instrument), outcome: null, venue: h.venue, asset: h.asset })}>+ {names(h.instrument)}</Button>)}
        </div>
        {positions.length === 0 ? <div className="empty"><p>Add a market or one of your holdings. Any catalog market can be replayed, including closed ones.</p></div> :
            <div className="builder live-builder">{positions.map((p) => {
              const opts = buckets.filter((b) => b.venue === p.venue)
              return <div key={p.key} className="brow live-brow replay-brow">
                <div className="brow-i"><PlatformBadge p={p.venue === 'polymarket' ? 'pm' : p.venue === 'kalshi' ? 'ks' : p.venue} /><span className="brow-t"><b>{p.title}</b>{p.outcome && <> <Chip tone={p.outcome.toUpperCase() === 'YES' ? 'yes' : 'no'}>{p.outcome.toUpperCase()}</Chip></>}<small className="t3" style={{ display: 'block' }}>{venueName(p.venue)}</small></span></div>
                <div className="brow-f"><span className="brow-l">Funding account</span>{opts.length ? <select className="select" aria-label={`Account for ${p.title}`} value={p.bucket} onChange={(e) => edit(p.key, { bucket: e.target.value })}>{opts.map((b) => <option key={b.id} value={b.id}>{venueName(b.venue)} {b.asset}</option>)}</select> : <small className="t3 warn-t">Add {venueName(p.venue)} funding</small>}</div>
                <div className="brow-f"><span className="brow-l">Entry date</span><input className="text-input" type="date" aria-label={`Entry date for ${p.title}`} value={p.entry} min={from} max={through} onChange={(e) => edit(p.key, { entry: e.target.value, entryAt: null })} /></div>
                <div className="brow-f"><span className="brow-l">Size</span><span className="row"><select className="select" aria-label={`Size for ${p.title}`} value={p.size} onChange={(e) => edit(p.key, { size: e.target.value as SizeMode })}><option value="amount">Amount</option><option value="quantity">Contracts</option><option value="weight">Share of account</option></select>
                  <input className="num-input" inputMode="decimal" aria-label={`${p.size === 'amount' ? 'Amount' : p.size === 'quantity' ? 'Contracts' : 'Share'} for ${p.title}`} placeholder={p.size === 'weight' ? '0.25' : '0'} value={p.value} onChange={(e) => edit(p.key, { value: e.target.value })} /></span></div>
                <div className="brow-f"><span className="brow-l">Execution price</span><span className="row"><select className="select" aria-label={`Price for ${p.title}`} value={p.exec} onChange={(e) => edit(p.key, { exec: e.target.value as Pos['exec'] })}><option value="reference">Reference on that date</option><option value="assumed">My price</option></select>
                  {p.exec === 'assumed' && <input className="num-input" inputMode="decimal" aria-label={`Assumed price for ${p.title}`} placeholder="0.50" value={p.price} onChange={(e) => edit(p.key, { price: e.target.value })} />}</span></div>
                <div className="brow-f"><span className="brow-l">Fee</span><span className="row"><select className="select" aria-label={`Fee for ${p.title}`} value={p.fee} onChange={(e) => edit(p.key, { fee: e.target.value as FeeMode })}><option value="unknown">Unknown</option><option value="provider">Venue schedule</option><option value="zero">No fee</option><option value="fixed">Fixed amount</option><option value="rate">Rate of notional</option></select>
                  {(p.fee === 'fixed' || p.fee === 'rate') && <input className="num-input" inputMode="decimal" aria-label={`Fee ${p.fee === 'rate' ? 'rate' : 'amount'} for ${p.title}`} placeholder={p.fee === 'rate' ? '0.02' : '0.00'} value={p.feeValue} onChange={(e) => edit(p.key, { feeValue: e.target.value })} />}</span></div>
                <div className="brow-f"><span className="brow-l">Exit (optional)</span><span className="row"><input className="text-input" type="date" aria-label={`Exit date for ${p.title}`} value={p.exit} min={p.entry} max={through} onChange={(e) => edit(p.key, { exit: e.target.value })} />
                  {p.exit && <input className="num-input" inputMode="decimal" aria-label={`Contracts sold at exit for ${p.title}`} placeholder="Contracts" value={p.exitQty} onChange={(e) => edit(p.key, { exitQty: e.target.value })} />}</span></div>
                <div className="row live-row-actions"><Button size="sm" variant="ghost" aria-label={`Remove ${p.title}`} onClick={() => { changed(); setPositions((ps) => ps.filter((x) => x.key !== p.key)) }}>Remove</Button></div>
              </div>
            })}</div>}
        <label className="check"><input type="checkbox" checked={allowWindow} onChange={(e) => setAllowWindow(e.target.checked)} />Replay entries even where the market’s trading window isn’t verified (the result marks them)</label>
        <div className="row rp-act">
          <Button disabled={!authorized || !config || !!fresh?.busy} onClick={() => void run()}>{fresh?.busy ? 'Replaying…' : 'Replay'}</Button>
          <small className="t3" role="status">{positions.length === 0 ? 'Add at least one position.' : problems.length ? problems[0] + (problems.length > 1 ? ` (and ${problems.length - 1} more)` : '') : `${count(positions.length, 'position')}, ${day(startIso!)} to ${day(throughIso!)}`}</small>
        </div>
        {fresh?.error && <Callout tone="warn" icon="alert">Not replayed. {fresh.error}</Callout>}
      </div>}
      {tab === 'Result' && last?.preview && <div className="card-b">
        {last.config !== key && <Callout icon="info">The setup changed since this result. Replay again to update it.</Callout>}
        <ReplayResult s={last.preview.summary} d={last.preview.detail} title={titleOf} />
        <SaveReplay preview={last.preview} onSaved={() => { setTick((t) => t + 1); toast('Replay saved') }} />
      </div>}
      {tab === 'Saved' && <div className="card-b"><SavedReplays tick={tick} onChanged={() => setTick((t) => t + 1)} /></div>}
      {confirmation && <Modal title={confirmation === 'reset' ? 'Reset this example?' : 'Clear this replay?'} onClose={() => setConfirmation(null)}
        footer={<><Button variant="ghost" onClick={() => setConfirmation(null)}>Cancel</Button><Button variant="primary" onClick={() => {
          if (confirmation === 'reset') void loadExample()
          else clear()
          setConfirmation(null)
        }}>{confirmation === 'reset' ? 'Reset example' : 'Clear all'}</Button></>}>
        <p>Changes to this draft will be replaced. Saved replays stay available.</p>
      </Modal>}
      {search && <Modal title="Add a market to the replay" sub="Any catalog market, open or closed. Choose one outcome." width={720} onClose={() => setSearch(false)} footer={<Button variant="ghost" onClick={() => setSearch(false)}>Done</Button>}>
        <MarketSearch allowClosed isPicked={(p) => !!p.i.canonicalOutcomeId && positions.some((x) => x.instrumentId === p.i.canonicalOutcomeId)}
          blocked={(p) => (p.i.canonicalOutcomeId && positions.some((x) => x.instrumentId === p.i.canonicalOutcomeId) ? 'In this replay' : null)}
          toggle={(p) => { if (p.i.canonicalOutcomeId) addPosition({ instrumentId: p.i.canonicalOutcomeId, title: p.i.marketTitle, outcome: p.i.outcome, venue: providerCode(p.i.provider), asset: p.i.denomination ?? null }) }} />
      </Modal>}
    </Card>
  )
}

/** The replay prices catalog instruments only: a Sample capture's outcome is replaced by its canonical instrument from
 *  market detail, and a holding without one can't be replayed (it isn't offered, never guessed). */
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

function Summary({ s }: { s: ReplaySummary }) {
  return <>
    <div className="tiles rp-tiles">
      <Tile label="Starting capital" value={native(s.starting, s.currency)} />
      <Tile label="Ending value" value={native(s.ending, s.currency)} foot={s.ending == null ? 'Needs every price and fee' : undefined} />
      <Tile label="Investment gain" value={native(s.investmentGain, s.currency)} />
      <Tile label="Time-weighted return" value={pct(s.twr)} foot={`Maximum drawdown ${pct(s.maximumDrawdown).toLowerCase() === 'unavailable' ? 'unavailable' : pct(s.maximumDrawdown)}`} />
    </div>
  </>
}

const STATUS: Record<string, string> = { evaluated: 'Complete', partial: 'Partly constructed', unfunded: 'Not enough funding' }
const OP: Record<string, string> = { buy: 'Buy', sell: 'Sell', redeem: 'Redeem', settle: 'Settlement' }
/** A replay's frozen result: summary, value over time, what couldn't be constructed, funding and every operation. */
function ReplayResult({ s, d, title }: { s: ReplaySummary; d: ReplayDetail; title: (instrumentId: string | null) => string | null }) {
  const [hover, setHover] = useState<string | null>(null)
  const posTitle = (id: string | null) => { const p = d.positions.find((x) => x.id === id); return title(p?.instrumentId ?? null) ?? (p ? `Position ${p.id}` : 'Replay') }
  const assetOf = (bucket: string) => d.funding.find((b) => b.id === bucket)?.asset ?? s.currency
  const complete = d.history.filter((h) => h.value != null).length > 1
  const series = complete ? [{ id: 'v', label: 'Value', color: 'var(--color-gain-fg)', points: d.history.map((h) => ({ t: h.asOf, v: h.value })), area: 0.12 }]
    : [{ id: 'k', label: 'Known components', color: 'var(--color-text-tertiary)', dash: '4 3', points: d.history.map((h) => ({ t: h.asOf, v: h.known })) }]
  const markers = d.positions.flatMap((p) => p.operations.flatMap((o) => (o.at ? [{ t: o.at, label: `${OP[o.type] ?? o.type} · ${posTitle(p.id)}` }] : [])))
  return <>
    <div className="row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap' }}><Chip>{STATUS[d.status] ?? d.status}</Chip>{d.range.from && d.range.through && <span className="t3">{day(d.range.from)} to {day(d.range.through)}</span>}</div>
    <Summary s={s} />
    {d.missing.length > 0 && <Callout tone="warn" icon="alert">{count(d.missing.length, 'operation')} couldn’t be constructed: {d.missing.slice(0, 4).map((m) => `${posTitle(m.position)}${m.at ? ` on ${day(m.at)}` : ''} (${reason(m.reason)})`).join('; ')}{d.missing.length > 4 ? '…' : ''}. Figures that depend on them are unavailable.</Callout>}
    <h4 className="comp-h">Value over time ({s.currency})</h4>
    {d.history.filter((h) => (complete ? h.value : h.known) != null).length > 1
      ? <TimeChart label={`Replay value in ${s.currency}`} h={220} includeZero={false} series={series} markers={markers} hover={hover} onHover={setHover}
          yFmt={(v) => v.toLocaleString('en-US', { maximumFractionDigits: 0 })}
          readout={(t) => { const h = d.history.find((x) => x.asOf === t); return h && <><div className="t3">{instant(t)}</div><b>{h.value != null ? native(String(h.value), s.currency) : `Known part ${native(h.known == null ? null : String(h.known), s.currency)}`}</b>{h.quality && <div className="t3">{h.quality.replaceAll('_', ' ')}</div>}</> }} />
      : <p className="unavailable">Needs at least two valued dates.</p>}
    {!complete && d.history.length > 1 && <p className="t3">The complete value is unavailable on these dates; the dashed line is only the part with known values.</p>}
    <h4 className="comp-h">Funding</h4>
    <div className="dt-wrap"><table className="dt compact"><thead><tr><th scope="col">Account</th><th scope="col" className="r">Starting capital</th><th scope="col" className="r">Lowest known cash</th><th scope="col" className="r">Closing cash</th></tr></thead>
      <tbody>{d.funding.map((b) => <tr key={b.id}><td>{venueName(b.venue)} {b.asset}</td><td className="r">{native(b.capital, b.asset)}</td><td className="r">{native(b.minimumKnownCash, b.asset)}</td><td className="r">{b.closingCash == null ? 'Unknown' : native(b.closingCash, b.asset)}</td></tr>)}</tbody></table></div>
    <h4 className="comp-h">Operations</h4>
    <div className="dt-wrap"><table className="dt compact"><thead><tr><th scope="col">Date</th><th scope="col">Position</th><th scope="col">Type</th><th scope="col" className="r">Contracts</th><th scope="col" className="r">Price</th><th scope="col" className="r">Gross</th><th scope="col" className="r">Fee</th></tr></thead>
      <tbody>{d.positions.flatMap((p) => p.operations.map((o) => <tr key={p.id + o.id}><td className="t2">{o.at ? instant(o.at) : '—'}</td><td>{posTitle(p.id)}</td><td>{OP[o.type] ?? o.type}</td><td className="r tnum">{qty(o.quantity)}</td><td className="r tnum">{o.price == null ? '—' : contract(o.price, pricePlaces(o.price), assetOf(p.bucket))}</td><td className="r tnum">{o.gross == null ? '—' : native(o.gross, assetOf(p.bucket))}</td><td className="r tnum">{o.fee != null ? native(o.fee, assetOf(p.bucket)) : o.feeMode === 'unknown' ? 'Unknown' : '—'}</td></tr>))}
        {d.positions.every((p) => !p.operations.length) && <tr><td colSpan={7}><div className="empty"><p>No operation could be constructed.</p></div></td></tr>}</tbody></table></div>
    {d.warnings.length > 0 && <details className="rp-support"><summary>Evidence notes ({d.warnings.length})</summary><ul className="plain">{d.warnings.map((w, i) => <li key={i} className="t3">{posTitle(w.position)}{w.at ? `, ${day(w.at)}` : ''}: {reason(w.code)}</li>)}</ul></details>}
  </>
}

function SaveReplay({ preview, onSaved }: { preview: ReplayPreview; onSaved: () => void }) {
  const [name, setName] = useState('')
  const [st, setSt] = useState<{ token: string; busy: boolean; saved?: SavedReplay; error?: string } | null>(null)
  const inFlight = useRef(false)
  const cur = st?.token === preview.previewToken ? st : null
  const expired = Date.parse(preview.expiresAt) <= Date.now()
  const save = async () => {
    // One save per preview: a second click, or a preview already saved, does nothing.
    if (!name.trim() || inFlight.current || cur?.busy || cur?.saved) return
    inFlight.current = true
    setSt({ token: preview.previewToken, busy: true })
    try {
      const c = await ensureCollection()
      const s = await saveReplay(c, name.trim(), preview.previewToken)
      // Read it back before saying it can be reopened.
      const back = await readReplay(c, s.id)
      setSt({ token: preview.previewToken, busy: false, saved: back }); onSaved()
    } catch (e) { setSt({ token: preview.previewToken, busy: false, error: errText(e) }) } finally { inFlight.current = false }
  }
  return <form className="row rp-act" onSubmit={(e) => { e.preventDefault(); void save() }}>
    <input className="text-input" maxLength={120} placeholder="Replay name" aria-label="Replay name" value={name} onChange={(e) => setName(e.target.value)} />
    <Button size="sm" type="submit" disabled={!name.trim() || expired || !!cur?.busy || !!cur?.saved}>{cur?.busy ? 'Saving…' : cur?.saved ? 'Saved' : 'Save replay'}</Button>
    <small className="t3" role="status">{cur?.saved ? `Saved as ${cur.saved.name} and read back unchanged (revision ${cur.saved.revision}).`
      : cur?.error ? `Not saved. ${cur.error}` : expired ? 'This preview expired. Replay again to save it.' : `Preview kept until ${instant(preview.expiresAt)}.`}</small>
  </form>
}

/** Saved replays: reopen one (its frozen result as saved), rename, duplicate, delete (confirmed), or compare two to four. */
function SavedReplays({ tick, onChanged }: { tick: number; onChanged: () => void }) {
  const [list, setList] = useState<{ items: ReplayListItem[] } | { error: string } | null>(null)
  useEffect(() => {
    let live = true
    ensureCollection().then((c) => listReplays(c)).then((items) => live && setList({ items }), (e) => live && setList({ error: errText(e) }))
    return () => { live = false }
  }, [tick])
  const [open, setOpen] = useState<{ id: string; v?: SavedReplay; error?: string } | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [cmpState, setCmp] = useState<{ ids: string; v?: ReplayComparison; error?: string } | null>(null)
  const [dialog, setDialog] = useState<{ kind: 'rename' | 'duplicate' | 'delete'; r: ReplayListItem } | null>(null)
  const toast = useToast()
  const reopen = async (id: string) => {
    setOpen({ id })
    try { setOpen({ id, v: await readReplay(await ensureCollection(), id) }) } catch (e) { setOpen({ id, error: errText(e) }) }
  }
  const compare = async () => {
    const ids = picked.join('|')
    setCmp({ ids })
    try { setCmp({ ids, v: await compareReplays(await ensureCollection(), picked) }) } catch (e) { setCmp({ ids, error: errText(e) }) }
  }
  const finish = (text: string) => { toast(text); setDialog(null); onChanged() }
  if (!list) return <div className="skeleton" style={{ height: 60 }} aria-busy="true" />
  if ('error' in list) return <div className="empty" role="status"><p>Saved replays couldn’t be loaded. {list.error}</p><button type="button" className="link" onClick={onChanged}>Try again</button></div>
  const items = list.items
  const c = cmpState?.ids === picked.join('|') ? cmpState : null
  const palette = ['var(--color-data-1)', 'var(--color-data-2)', 'var(--color-data-3)', 'var(--color-data-4)']
  return <>
    {items.length === 0 ? <div className="empty"><p>No saved replays yet. Replay a setup and save it to keep its frozen result.</p></div> : <div role="list">{items.map((r) => (
      <div role="listitem" className="list-row" key={r.id}>
        <label className="check"><input type="checkbox" checked={picked.includes(r.id)} disabled={!picked.includes(r.id) && picked.length >= 4} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, r.id] : p.filter((x) => x !== r.id)))} />
          <span><b>{r.name}</b><small className="t3" style={{ display: 'block' }}>{r.updatedAt ? `Saved ${day(r.updatedAt)}` : 'Saved'} · revision {r.revision}</small></span></label>
        <span className="row r" style={{ flexWrap: 'wrap' }}>
          <Button size="sm" variant="ghost" onClick={() => void reopen(r.id)}>Reopen</Button>
          <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'rename', r })}>Rename</Button>
          <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'duplicate', r })}>Duplicate</Button>
          <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'delete', r })}>Delete…</Button></span>
      </div>))}</div>}
    {items.length >= 2 && <div className="row rp-act"><Button size="sm" disabled={picked.length < 2} onClick={() => void compare()}>Compare {picked.length >= 2 ? picked.length : ''} replays</Button><small className="t3">Choose two to four.</small></div>}
    {open && <div className="rp-open">
      {open.error ? <p className="t3 warn-t" role="status">{open.error}</p> : !open.v ? <p className="t3" aria-busy="true">Reopening…</p> : <>
        <h4 className="comp-h">{open.v.name} <Chip>frozen result, revision {open.v.revision}</Chip></h4>
        <ReplayResult s={open.v.summary} d={open.v.detail} title={() => null} /></>}
    </div>}
    {c && (c.error ? <p className="t3 warn-t" role="status">Not compared. {c.error}</p> : !c.v ? <p className="t3" aria-busy="true">Comparing…</p> : <>
      <div className="dt-wrap"><table className="dt compact" aria-label="Replay comparison"><thead><tr><th scope="col">Replay</th><th scope="col" className="r">Start</th><th scope="col" className="r">End</th><th scope="col" className="r">Return</th><th scope="col" className="r">Max drawdown</th></tr></thead>
        <tbody>{c.v.items.map((it) => <tr key={it.id}><td>{it.name}</td><td className="r">{native(it.summary.starting, it.summary.currency)}</td><td className="r">{native(it.summary.ending, it.summary.currency)}</td><td className="r tnum">{pct(it.summary.twr)}</td><td className="r tnum">{pct(it.summary.maximumDrawdown)}</td></tr>)}</tbody></table></div>
      {c.v.compatible && c.v.items.some((it) => it.normalized.filter((p) => p.index != null).length > 1)
        ? <TimeChart label="Replays indexed to 100 at their start" h={200} includeZero={false} yFmt={(v) => v.toFixed(0)}
            series={c.v.items.map((it, i) => ({ id: it.id, label: it.name, color: palette[i % palette.length], points: it.normalized.map((p) => ({ t: p.asOf, v: p.index })) }))} />
        : null}
      <p className={c.v.compatible ? 't3 comp-denom' : 'stale'}>{c.v.compatible ? 'Comparable on every dimension the backend checks.' : `Not directly comparable: ${Object.entries(c.v.dimensions).filter(([, ok]) => !ok).map(([k]) => (DIMENSION[k] ?? k).toLowerCase()).join(', ')} differs. Figures are shown side by side, not ranked or charted together.`}</p>
    </>)}
    {dialog?.kind === 'rename' && <NameModal title="Rename replay" action="Rename" initial={dialog.r.name} onClose={() => setDialog(null)}
      run={async (n) => { await renameReplay(await ensureCollection(), dialog.r.id, dialog.r.revision, n); if (open?.id === dialog.r.id) void reopen(dialog.r.id); finish(`Renamed to ${n}`) }} />}
    {dialog?.kind === 'duplicate' && <NameModal title="Duplicate replay" action="Duplicate" initial={`${dialog.r.name} (copy)`.slice(0, 120)} onClose={() => setDialog(null)}
      run={async (n) => { await duplicateReplay(await ensureCollection(), dialog.r.id, n); finish(`Saved ${n}`) }} />}
    {dialog?.kind === 'delete' && <DeleteModal name={dialog.r.name} onClose={() => setDialog(null)}
      run={async () => { await deleteReplay(await ensureCollection(), dialog.r.id, dialog.r.revision); if (open?.id === dialog.r.id) setOpen(null); setPicked((p) => p.filter((x) => x !== dialog.r.id)); finish(`Deleted ${dialog.r.name}`) }} />}
  </>
}

function NameModal({ title, action, initial, run, onClose }: { title: string; action: string; initial: string; run: (name: string) => Promise<void>; onClose: () => void }) {
  const [v, setV] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async () => { if (!v.trim() || busy) return; setBusy(true); setError(null); try { await run(v.trim()) } catch (e) { setError(errText(e)) } finally { setBusy(false) } }
  return <Modal title={title} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={!v.trim() || busy} onClick={() => void go()}>{busy ? 'Saving…' : action}</Button></>}>
    <label className="add-field"><span className="l">Name</span><input className="text-input" maxLength={120} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void go() }} /></label>
    {error && <Callout tone="warn" icon="alert">{error}</Callout>}
  </Modal>
}
function DeleteModal({ name, run, onClose }: { name: string; run: () => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async () => { setBusy(true); setError(null); try { await run() } catch (e) { setError(errText(e)) } finally { setBusy(false) } }
  return <Modal title="Delete this replay?" sub={name} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => void go()}>{busy ? 'Deleting…' : 'Delete replay'}</Button></>}>
    <p>The saved replay and its frozen result are removed. Other replays, scenarios and portfolios don’t change. This can’t be undone.</p>
    {error && <Callout tone="warn" icon="alert">{error}</Callout>}
  </Modal>
}
