/* Scenario Lab views for backend portfolios, on the Fixture Lab's layout and charts: Build (positions you change, with
   the cash and value summary beside them), Analyze (portfolio, exposure and settlement impact) and the comparison of
   saved scenarios. Every figure is the backend's: a scenario's result and its start (the same frozen baseline with no
   changes). These views only group and add backend figures for display; nothing here prices, fees or settles. */
import { assetOfId } from './labMulti'
import { useState, type ReactNode } from 'react'
import { Icon } from '../../components/Icon'
import { InfoTip, Modal } from '../../components/overlays'
import { MarketSearch, type Pick } from '../../components/MarketPicker'
import { Button, Callout, Card, CardHeader, Chip, PlatformBadge, Seg, SideChip, Tabs, cx } from '../../components/ui'
import { add, parseDecimal } from '../../lib/decimal'
import { count } from '../../lib/text'
import { venueColor } from '../../data/venues'
import type { Baseline, Evaluation, Range } from '../../data/live/scenarios'
import { PairBars, RangeRows, StackBars, Waterfall, type StackSeg } from '../lab/charts'
import { contract, day, native, num, pricePlaces, venueName } from './common'

/** What the page knows about an instrument for display: its market, outcome, event and schedule. */
export interface Info { title: string; outcome: string | null; venue: string | null; eventId: string | null; eventName: string | null; resolvesAt: string | null; category: string | null }
/** One position the scenario changes: a held position's target, or a new market's purchase. */
export interface Change { key: string; bucket: string; instrument: string; target: string; price: string }
export type SizeMode = 'Shares' | 'Amount'
export type FeeMode = 'provider' | 'excluded' | 'rate'

const DATA = ['var(--color-data-1)', 'var(--color-data-2)', 'var(--color-data-3)', 'var(--color-data-4)', 'var(--color-data-5)', 'var(--color-data-6)']
const CASH_COLOR = 'var(--color-border-strong)'
const dec = (v: string) => { const p = parseDecimal(v); return p.ok ? (p as { text: string }).text : null }
/** Adds backend decimals for display; any missing value makes the total unavailable. */
export const sum = (xs: (string | null | undefined)[]) => xs.reduce<string | null>((s, x) => (s == null || x == null ? null : add(s, x)), '0')
const n0 = (d: string | null | undefined) => num(d) ?? 0
const qty = (d: string | null) => { const n = num(d); return n == null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: 2 }) }
const signed = (v: number, asset: string) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${native(String(Math.abs(v)), asset)}`

/* ── Header strip ─────────────────────────────────────────── */
export function AssumptionStrip({ scratch, added, fee, asOf, asset, assumptions, onEdit }: { scratch: boolean; added: string | null; fee: string; asOf: string | null; asset: string; assumptions: number; onEdit: () => void }) {
  return (
    <div className="assume-bar" role="group" aria-label="Scenario assumptions">
      <span><span className="t3">Starts from</span> {scratch ? 'empty portfolio' : 'current portfolio'}</span>
      <span><span className="t3">Reporting currency</span> {asset || '—'}</span>
      <span><span className="t3">Added capital</span> {added ? native(added, asset) : 'none'}</span>
      <span><span className="t3">Fees</span> {fee}</span>
      <span><span className="t3">Outcome assumptions</span> {assumptions ? count(assumptions, 'outcome') : 'none'}</span>
      <span><span className="t3">Prices</span> frozen {asOf ? day(asOf) : 'when captured'}</span>
      <span><span className="t3">Execution</span> your assumed prices</span>
      <button type="button" className="link" onClick={onEdit}>Edit assumptions</button>
    </div>
  )
}

/* ── Build: positions ─────────────────────────────────────── */
function Row({ c, info, held, mark, op, mode, error, selected, onSelect, onChange, onRemove, asset, account }: {
  c: Change; info: Info | undefined; held: string | null; mark: string | null; op: Evaluation['operations'][number] | undefined; mode: SizeMode; error: string | null
  selected: boolean; onSelect: (on: boolean) => void; onChange: (c: Change) => void; onRemove: () => void; asset: string; account: string
}) {
  const title = info?.title ?? 'Unnamed market', side = info?.outcome?.toUpperCase() ?? null, venue = info?.venue ?? 'polymarket'
  const delta = num(op?.delta ?? null)
  const act = delta == null ? ['—', 'none'] : delta < -1e-9 ? (num(c.target) === 0 && mode === 'Shares' ? ['Exit', 'exit'] : [`Sell ${qty(String(-delta))}`, 'sell']) : delta > 1e-9 ? [`Buy ${qty(String(delta))}`, 'buy'] : ['No change', 'none']
  const fee = op?.feeStatus === 'unavailable' || (op && op.feeAmount == null) ? <span className="stale" title="Fee unknown: set a fee in the assumptions">Unknown</span>
    : op?.feeStatus === 'excluded' ? <span className="t3">Excluded</span> : op ? native(op.feeAmount, asset) : '—'
  const incomplete = !c.target.trim() || !c.price.trim()
  return (
    <div className={cx('brow', 'brow-sel', error && 'has-error', incomplete && !error && 'incomplete', selected && 'is-sel')} role="row">
      <div className="brow-c" role="cell"><input type="checkbox" checked={selected} onChange={(e) => onSelect(e.target.checked)} aria-label={`Select ${title}`} /></div>
      <div className="brow-i" role="cell">
        <PlatformBadge p={venue} />
        <span className="brow-t"><b title={title}>{title}</b>
          <small className="t3">{side === 'YES' || side === 'NO' ? <SideChip side={side} /> : side ? <Chip>{side}</Chip> : null}{held == null ? <Chip tone="accent">New</Chip> : <Chip>Held</Chip>}
            {mark ? `Price ${contract(mark, pricePlaces(mark), asset)}` : 'No reference price'}{info?.resolvesAt ? `, resolves ${day(info.resolvesAt)}` : ''}</small>
          <small className="t3">{account}</small></span>
      </div>
      <div className="brow-n r" role="cell"><span className="brow-l">Current</span>{held == null ? '0' : qty(held)}</div>
      <div className="brow-f" role="cell"><label className="brow-l" htmlFor={`q-${c.key}`}>{mode === 'Shares' ? 'Target (Shares)' : `Buy amount (${asset})`}</label>
        <input id={`q-${c.key}`} className="num-input" inputMode="decimal" placeholder={mode === 'Shares' ? 'shares' : 'amount'} aria-label={mode === 'Shares' ? `Target shares of ${title}` : `Amount to buy of ${title}`}
          value={c.target} onChange={(e) => onChange({ ...c, target: e.target.value })} aria-invalid={!!error && /quantity|amount/i.test(error)} />
        {held != null && mode === 'Shares' && <span className="brow-quick"><button type="button" className="link" onClick={() => onChange({ ...c, target: '0' })}>Exit</button><button type="button" className="link" onClick={() => onChange({ ...c, target: held })}>Current</button></span>}
      </div>
      <div className="brow-n" role="cell"><span className="brow-l">Trade</span><span className={cx('act', act[1])}>{act[0]}</span></div>
      <div className="brow-f" role="cell"><label className="brow-l" htmlFor={`p-${c.key}`}>Assumed price</label>
        <input id={`p-${c.key}`} className="num-input" inputMode="decimal" placeholder={mark ? `ref ${num(mark)}` : '0.01–0.99'} aria-label={`Assumed price for ${title}`}
          value={c.price} onChange={(e) => onChange({ ...c, price: e.target.value })} aria-invalid={!!error && /price/i.test(error)} />
        {!c.price.trim() && mark && <button type="button" className="link brow-quick" onClick={() => onChange({ ...c, price: mark })}>Use reference {num(mark)}</button>}
      </div>
      <div className="brow-n r" role="cell"><span className="brow-l">Notional</span>{op?.notional == null ? '—' : native(op.notional, asset)}</div>
      <div className="brow-n r" role="cell"><span className="brow-l">Est. fee</span>{fee}</div>
      <div className="brow-x" role="cell"><button type="button" className="icon-btn" aria-label={`Remove ${title} from scenario`} title={held == null ? 'Remove from scenario' : 'Remove the change (back to your current holding)'} onClick={onRemove}><Icon name="x" size={14} /></button></div>
      {(error || incomplete) && <div className="brow-msg" role="cell">{error ? <span role="alert" className="loss">{error}. Left out of the results until fixed.</span> : <span className="t3">Enter a {mode === 'Shares' ? 'target' : 'buy amount'}{c.price.trim() ? '' : ' and an assumed price'} to include this position.</span>}</div>}
    </div>
  )
}

export function PositionsCard({ changes, info, baseline, result, mode, onMode, errors, onChanges, onAdd, scratch, asset, accountOf }: {
  changes: Change[]; info: (id: string) => Info | undefined; baseline: Baseline; result: Evaluation | null; mode: SizeMode; onMode: (m: SizeMode) => void
  errors: Record<string, string>; onChanges: (fn: (cs: Change[]) => Change[]) => void; onAdd: () => void; scratch: boolean; asset: string; accountOf: (bucket: string) => string
}) {
  const [sel, setSel] = useState<Set<string>>(new Set())
  const picked = changes.filter((c) => sel.has(c.key)).map((c) => c.key), all = changes.length > 0 && picked.length === changes.length
  const heldOf = (c: Change) => baseline.holdings.find((h) => h.bucket === c.bucket && h.instrument === c.instrument)
  const markOf = (id: string) => baseline.holdings.find((h) => h.instrument === id)?.mark ?? baseline.instruments.find((i) => i.id === id)?.mark ?? null
  const bulk = (fn: (c: Change) => Change | null) => { const ids = new Set(picked); onChanges((cs) => cs.flatMap((c) => (ids.has(c.key) ? (fn(c) ? [fn(c)!] : []) : [c]))); setSel(new Set()) }
  return (
    <Card id="positions" flush>
      <CardHeader title={`Positions${changes.length ? ` (${changes.length})` : ''}`} sub={scratch ? 'Bought from zero with this scenario’s virtual capital' : 'Only positions you change are listed. The rest of your portfolio stays as it is.'}
        right={<div className="row" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <span className="t3 seg-label">Size by <InfoTip text="Shares: the target quantity (a held position trades the difference). Amount: how much to buy at your assumed price." /></span>
          <Seg label="Size positions by" options={['Shares', 'Amount'] as const} value={mode} onChange={onMode} />
          <Button size="sm" variant="primary" icon="plus" onClick={onAdd}>Add markets…</Button></div>} />
      {picked.length > 0 && <div className="bulk-bar" role="toolbar" aria-label="Selected positions">
        <b>{picked.length} selected</b>
        <Button size="sm" onClick={() => bulk((c) => (markOf(c.instrument) ? { ...c, price: markOf(c.instrument)! } : c))}>Use reference prices</Button>
        {mode === 'Shares' && <Button size="sm" onClick={() => bulk((c) => ({ ...c, target: '0' }))}>Set target to 0</Button>}
        <Button size="sm" variant="ghost" icon="trash" onClick={() => bulk(() => null)}>Remove from scenario</Button>
        <button type="button" className="link" onClick={() => setSel(new Set())}>Clear selection</button>
      </div>}
      {changes.length > 1 && <div className="sel-all"><label className="check"><input type="checkbox" checked={all} aria-label="Select all positions" onChange={(e) => setSel(e.target.checked ? new Set(changes.map((c) => c.key)) : new Set())} />{all ? 'All selected' : 'Select all'}</label>{!picked.length && <small className="t3">to change several positions at once</small>}</div>}
      <div role="table" aria-label="Scenario positions" className="builder">
        {changes.length > 0 && <div className="brow brow-sel brow-h" role="row">
          <span role="columnheader"><span className="sr-only">Select</span></span>
          <span role="columnheader">Position</span><span role="columnheader" className="r">Current</span><span role="columnheader">{mode === 'Shares' ? 'Target (Shares)' : 'Buy amount'}</span><span role="columnheader">Trade</span>
          <span role="columnheader">Assumed price</span><span role="columnheader" className="r">Notional</span><span role="columnheader" className="r">Est. fee</span><span role="columnheader"><span className="sr-only">Remove</span></span></div>}
        {changes.map((c, k) => {
          const h = heldOf(c)
          const op = result?.operations.find((o) => o.bucket === c.bucket && o.instrument === c.instrument)
          return <Row key={c.key} c={c} info={info(c.instrument)} held={h ? h.quantity : null} mark={markOf(c.instrument)} mode={mode} error={errors[c.key] ?? null} asset={assetOfId(c.bucket) ?? asset} account={accountOf(c.bucket)}
            op={op?.nativeAmounts ? { ...op, ...op.nativeAmounts } : op} selected={sel.has(c.key)}
            onSelect={(on) => setSel((s) => { const x = new Set(s); if (on) x.add(c.key); else x.delete(c.key); return x })}
            onChange={(next) => onChanges((cs) => cs.map((x, i) => (i === k ? next : x)))} onRemove={() => onChanges((cs) => cs.filter((_, i) => i !== k))} />
        })}
      </div>
      {changes.length === 0 && <div className="empty" style={{ borderTop: '1px solid var(--color-border-subtle)' }}>
        <p>{scratch ? 'An empty portfolio. Add markets and size them with this scenario’s capital.' : 'No changes yet: this scenario equals your current portfolio.'}</p>
        <Button size="sm" variant="primary" icon="plus" onClick={onAdd}>Add markets…</Button></div>}
    </Card>
  )
}

/* ── Build: cash and value ────────────────────────────────── */
const Line = ({ l, v, tone, sub }: { l: ReactNode; v: ReactNode; tone?: string; sub?: boolean }) => <div className={cx('bs-line', sub && 'sub')}><span>{l}</span><span className={cx('r', tone)}>{v}</span></div>
const rangeOf = (r: Range | undefined, asset: string) => (r?.worst == null || r.best == null ? 'Unavailable' : `${native(r.worst, asset)} – ${native(r.best, asset)}`)
export const changePct = (d: string | null) => { const n = num(d); return n == null ? 'n/a' : Math.abs(n) < 0.00005 ? '—' : `${n > 0 ? '+' : '−'}${Math.abs(n * 100).toFixed(2)}%` }

export function CashValue({ r, busy, error, asset, venueOf, onAnalyze, onCover }: { r: Evaluation | null; busy: boolean; error: string | null; asset: string; venueOf: (bucket: string) => string; onAnalyze: () => void; onCover: (bucket: string, amount: string) => void }) {
  const f = r?.funding ?? []
  const buys = sum(f.map((x) => x.purchases)), sells = sum(f.map((x) => x.grossSales)), short = f.filter((x) => n0(x.nativeShortfall ?? x.shortfall) > 0)
  const end = sum(f.map((x) => x.endingCash))
  return (
    <Card id="build-summary" className="build-summary">
      <CardHeader title="Cash & value" sub={busy ? 'Updating…' : 'Updates as you type'} />
      <div className="card-b bs" aria-live="polite" aria-busy={busy}>
        {error && <Callout tone="warn" icon="alert">Not calculated. {error}</Callout>}
        {!r && !error && <div className="skeleton" style={{ height: 180 }} />}
        {r && <>
          <Line l="Starting cash" v={native(sum(f.map((x) => x.startingCash)), asset)} />
          {n0(r.bridge.addedCapital) > 0 && <Line sub l="incl. added capital" v={native(r.bridge.addedCapital, asset)} />}
          <Line l="Purchases" v={buys != null && n0(buys) ? `−${native(buys, asset)}` : native(buys, asset)} />
          <Line l="Sales" v={sells != null && n0(sells) ? `+${native(sells, asset)}` : native(sells, asset)} />
          <Line l={<>Est. fees{r.bridge.fees == null && <span className="stale"> unknown</span>}</>} v={r.bridge.fees == null ? 'Unknown' : n0(r.bridge.fees) ? `−${native(r.bridge.fees, asset)}` : native('0', asset)} />
          <Line l={<b>Cash after trades</b>} v={<b>{native(end, asset)}</b>} tone={n0(end) < 0 ? 'loss' : undefined} />
          {f.length > 1 && f.map((x) => <Line key={x.bucket} sub l={venueName(venueOf(x.bucket))} v={native(x.endingCash, asset)} tone={n0(x.endingCash) < 0 ? 'loss' : undefined} />)}
          {short.length > 0 && <div className="bs-warn" role="status"><Icon name="alert" size={14} /><span><b>Funding shortfall.</b> Needs {short.map((x) => `${native(x.nativeShortfall ?? x.shortfall, assetOfId(x.bucket) ?? asset)} more on ${venueName(venueOf(x.bucket))}`).join(' and ')}. Cash isn’t moved between venues and nothing is borrowed.
            <span className="row" style={{ flexWrap: 'wrap', gap: 'var(--space-2)', marginTop: 'var(--space-2)' }}>{short.map((x) => <Button key={x.bucket} size="sm" onClick={() => onCover(x.bucket, (x.nativeShortfall ?? x.shortfall)!)}>Add {native(x.nativeShortfall ?? x.shortfall, assetOfId(x.bucket) ?? asset)} on {venueName(venueOf(x.bucket))}</Button>)}</span></span></div>}
          <div className="bs-sep" />
          <Line l={<>Value at reference marks <InfoTip text="Cash plus positions at the frozen reference prices. A trade at your assumed price changes it only by the gap to the mark and fees." /></>} v={native(r.bridge.endingValue, asset)} />
          <Line sub l="change from start" v={changePct(r.bridge.normalizedChange)} tone={num(r.bridge.normalizedChange) == null || Math.abs(num(r.bridge.normalizedChange)!) < 0.00005 ? undefined : num(r.bridge.normalizedChange)! > 0 ? 'gain' : 'loss'} />
          <Line l="Settlement range" v={rangeOf(r.settlement.verified, asset)} />
        </>}
        <Button size="sm" icon="compare" onClick={onAnalyze} disabled={!r}>Analyze this scenario</Button>
      </div>
    </Card>
  )
}

/* ── Add markets: your holdings, or search ────────────────── */
export function AddMarkets({ holdings, info, present, onAddHeld, onAddMarket, busy, error, onClose, scratch }: {
  holdings: { key: string; bucket: string; instrument: string; quantity: string; mark: string | null }[]; info: (id: string) => Info | undefined; present: Set<string>
  onAddHeld: (keys: string[]) => void; onAddMarket: (p: Pick) => Promise<boolean>; busy: boolean; error: string | null; onClose: () => void; scratch: boolean
}) {
  const [tab, setTab] = useState<'Your holdings' | 'Search markets'>(scratch || !holdings.length ? 'Search markets' : 'Your holdings')
  const [q, setQ] = useState('')
  const [pick, setPick] = useState<Set<string>>(new Set())
  const list = holdings.filter((h) => !q.trim() || (info(h.instrument)?.title ?? '').toLowerCase().includes(q.trim().toLowerCase()))
  const free = list.filter((h) => !present.has(h.key)), allOn = free.length > 0 && free.every((h) => pick.has(h.key))
  const flip = (k: string) => setPick((s) => { const x = new Set(s); if (x.has(k)) x.delete(k); else x.add(k); return x })
  return (
    <Modal title="Add markets" sub="Pick one or more outcomes, then add them together." width={720} onClose={onClose}
      footer={<div className="addpos-foot">
        <div className="addpos-basket" aria-live="polite">{tab === 'Search markets' ? <span className="t3">{busy ? 'Adding…' : 'A market you choose is added to the scenario at once.'}</span>
          : pick.size === 0 ? <span className="t3">Nothing selected yet</span> : [...pick].map((k) => { const h = holdings.find((x) => x.key === k)!, i = info(h.instrument), side = i?.outcome?.toUpperCase()
            return <span key={k} className="basket-chip"><PlatformBadge p={i?.venue ?? 'polymarket'} size={16} /><span className="bc-t">{i?.title ?? 'Unnamed market'}</span>{side === 'YES' || side === 'NO' ? <SideChip side={side} /> : null}
              <button type="button" className="icon-btn" aria-label={`Remove ${i?.title ?? 'market'} from selection`} onClick={() => flip(k)}>×</button></span> })}</div>
        <div className="row"><Button variant="ghost" onClick={onClose}>{tab === 'Search markets' ? 'Done' : 'Cancel'}</Button>
          {tab === 'Your holdings' && <Button variant="primary" disabled={!pick.size} onClick={() => { onAddHeld([...pick]); onClose() }}>{pick.size ? `Add ${count(pick.size, 'position')}` : 'Add positions'}</Button>}</div>
      </div>}>
      {!scratch && <Tabs label="Add from" options={['Your holdings', 'Search markets'] as const} value={tab} onChange={setTab} />}
      {error && <Callout tone="warn" icon="alert">{error}</Callout>}
      <div className="addpos">
        {tab === 'Your holdings' ? <>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <input data-autofocus autoFocus className="text-input" style={{ flex: 1, minWidth: 200 }} type="search" placeholder="Filter your holdings" aria-label="Filter your holdings" value={q} onChange={(e) => setQ(e.target.value)} />
            <button type="button" className="link" disabled={!free.length} onClick={() => setPick(allOn ? new Set() : new Set(free.map((h) => h.key)))}>{allOn ? 'Clear these' : `Select all ${free.length}`}</button>
          </div>
          <div className="addpos-list" role="list">
            {list.length === 0 && <div className="empty"><p>{holdings.length ? `No holdings match “${q}”.` : 'No open positions to change.'}</p></div>}
            {list.map((h) => { const i = info(h.instrument), side = i?.outcome?.toUpperCase(), already = present.has(h.key), on = pick.has(h.key)
              return <label className={cx('addpos-item', 'pickable', on && 'on', already && 'is-disabled')} role="listitem" key={h.key}>
                <input type="checkbox" checked={already || on} disabled={already} onChange={() => flip(h.key)} aria-label={`Select ${i?.title ?? 'market'}`} />
                <PlatformBadge p={i?.venue ?? 'polymarket'} />
                <span className="addpos-t"><b>{i?.title ?? 'Unnamed market'}</b><small className="t3">{side === 'YES' || side === 'NO' ? <SideChip side={side} /> : null} {qty(h.quantity)} shares{h.mark ? ` at ${num(h.mark)!.toFixed(2)}` : ''}{i?.venue ? ` on ${venueName(i.venue)}` : ''}</small></span>
                <small className="t3">{already ? 'In scenario' : ''}</small></label> })}
          </div>
        </> : <MarketSearch isPicked={(p) => !!p.i.canonicalOutcomeId && present.has(p.i.canonicalOutcomeId)}
          blocked={(p) => (p.i.canonicalOutcomeId && present.has(p.i.canonicalOutcomeId) ? 'in scenario' : null)}
          toggle={(p) => { if (p.i.canonicalOutcomeId && !present.has(p.i.canonicalOutcomeId)) void onAddMarket(p) }} />}
      </div>
    </Modal>
  )
}

/* ── Analyze ──────────────────────────────────────────────── */
function Mini({ l, v, f, tone, info }: { l: string; v: string; f: string; tone?: 'loss' | 'warn'; info?: string }) {
  return <div className="an-mini"><div className="l">{l}{info && <InfoTip text={info} />}</div><div className={cx('v', tone === 'loss' && 'loss', tone === 'warn' && 'warn-fg')}>{v}</div><div className="f">{f}</div></div>
}
interface Pos { key: string; instrument: string; venue: string; value: number | null; basis: number | null; quantity: number | null }
const positionsOf = (r: Evaluation, venueOf: (b: string) => string): Pos[] => r.positions.filter((p) => n0(p.quantity) !== 0)
  .map((p) => ({ key: p.bucket + '|' + p.instrument, instrument: p.instrument, venue: venueOf(p.bucket), value: num(p.value), basis: num(p.basis), quantity: num(p.quantity) }))

type By = 'Category' | 'Venue' | 'Event'
function groups(ps: Pos[], by: By, info: (id: string) => Info | undefined) {
  const out = new Map<string, { label: string; value: number }>()
  for (const p of ps) {
    if (p.value == null) return null
    const i = info(p.instrument)
    const [k, l] = by === 'Venue' ? [p.venue, venueName(p.venue)] : by === 'Event' ? [i?.eventId ?? p.instrument, i?.eventName ?? i?.title ?? 'Unnamed event'] : [i?.category ?? 'Other', i?.category ?? 'Other']
    const g = out.get(k) ?? { label: l, value: 0 }; g.value += p.value; out.set(k, g)
  }
  return out
}
function Allocation({ B, A, cashB, cashA, info, asset }: { B: Pos[]; A: Pos[]; cashB: number | null; cashA: number | null; info: (id: string) => Info | undefined; asset: string }) {
  const [by, setBy] = useState<By>('Category')
  const [basis, setBasis] = useState<'Open positions' | 'Incl. cash'>('Open positions')
  const withCash = basis === 'Incl. cash'
  const gb = groups(B, by, info), ga = groups(A, by, info)
  const keys = [...new Set([...(gb?.keys() ?? []), ...(ga?.keys() ?? [])])]
  const color = (k: string, i: number) => (by === 'Venue' ? venueColor(k) : DATA[i % DATA.length])
  const segs = (g: ReturnType<typeof groups>, cash: number | null): { segs: StackSeg[] | null; total: number | null } => {
    if (!g || (withCash && cash == null)) return { segs: null, total: null }
    const s: StackSeg[] = keys.flatMap((k, i) => (g.get(k)?.value ? [{ key: k, label: g.get(k)!.label, value: g.get(k)!.value, color: color(k, i) }] : []))
    if (withCash) s.push({ key: 'cash', label: 'Cash', value: Math.max(0, cash!), color: CASH_COLOR })
    return { segs: s, total: s.reduce((t, x) => t + x.value, 0) }
  }
  const b = segs(gb, cashB), a = segs(ga, cashA)
  const rows = [...keys, ...(withCash ? ['cash'] : [])].map((k, i) => {
    const bv = k === 'cash' ? Math.max(0, cashB ?? 0) : gb?.get(k)?.value ?? 0, av = k === 'cash' ? Math.max(0, cashA ?? 0) : ga?.get(k)?.value ?? 0
    return { key: k, label: k === 'cash' ? 'Cash' : (ga?.get(k) ?? gb?.get(k))?.label ?? k, color: k === 'cash' ? CASH_COLOR : color(k, i), bv, av, bs: b.total ? bv / b.total : null, as: a.total ? av / a.total : null }
  }).sort((p, q) => q.av - p.av || q.bv - p.bv)
  const largest = (xs: typeof rows, s: 'as' | 'bs') => xs.filter((x) => x.key !== 'cash').reduce((m, x) => Math.max(m, x[s] ?? 0), 0)
  const money = (v: number) => native(String(v), asset, 0)
  return (
    <Card id="a-alloc">
      <CardHeader title="Allocation" sub={withCash ? '% of total value at reference marks (cash + positions)' : '% of open-position value at reference marks (cash excluded)'}
        info="Market-value allocation at the frozen reference marks. It differs from capital committed (cost) and from settlement exposure."
        right={<div className="row" style={{ flexWrap: 'wrap' }}><Seg label="Allocation basis" options={['Open positions', 'Incl. cash'] as const} value={basis} onChange={setBasis} /><Seg label="Allocation by" options={['Category', 'Venue', 'Event'] as const} value={by} onChange={setBy} /></div>} />
      <div className="card-b">
        {b.segs == null || a.segs == null ? <p className="t3">Allocation is unavailable: a position has no reference price, so its market value is unknown.</p> : rows.length === 0 ? <div className="empty"><p>No open positions.</p></div> : <>
          <StackBars label="Allocation before and after" rows={[{ key: 'b', label: 'Start', segs: b.segs, total: b.total, note: b.total != null ? money(b.total) : undefined }, { key: 'a', label: 'Scenario', segs: a.segs, total: a.total, note: a.total != null ? money(a.total) : undefined }]} />
          <div className="dt-wrap"><table className="dt alloc-impact">
            <thead><tr><th scope="col">{by}</th><th scope="col" className="r">Start</th><th scope="col" className="r">%</th><th scope="col" className="r">Scenario</th><th scope="col" className="r">%</th><th scope="col" className="r">Change</th></tr></thead>
            <tbody>{rows.map((r) => { const d = r.as != null && r.bs != null ? r.as - r.bs : null
              return <tr key={r.key}><td><span className="row"><i className="sw" style={{ background: r.color }} />{r.label}{!r.bv && r.av ? <Chip tone="accent">New</Chip> : r.bv && !r.av ? <Chip>Exited</Chip> : null}</span></td>
                <td className="r t2">{r.bv ? money(r.bv) : '—'}</td><td className="r t3">{r.bs == null ? '—' : `${Math.round(r.bs * 100)}%`}</td>
                <td className="r">{r.av ? money(r.av) : '—'}</td><td className="r">{r.as == null ? '—' : `${Math.round(r.as * 100)}%`}</td>
                <td className={cx('r', d == null || Math.abs(d) < 0.0005 ? 't3' : 't2')}>{d == null ? '—' : Math.abs(d) < 0.0005 ? '0 pts' : `${d > 0 ? '+' : '−'}${Math.abs(d * 100).toFixed(1)} pts`}</td></tr> })}</tbody>
          </table></div>
          <p className="t3 chart-note">Largest {by.toLowerCase()}{withCash ? ' (excluding cash)' : ''}: {b.total ? `${Math.round(largest(rows, 'bs') * 100)}%` : 'nothing held'} at the start → {a.total ? `${Math.round(largest(rows, 'as') * 100)}%` : 'nothing held'} in the scenario.</p>
        </>}
      </div>
    </Card>
  )
}

function byEvent(ps: Pos[], info: (id: string) => Info | undefined, pick: (p: Pos) => number | null) {
  const out = new Map<string, { title: string; v: number | null; resolves: string | null }>()
  for (const p of ps) { const i = info(p.instrument), k = i?.eventId ?? p.instrument, g = out.get(k) ?? { title: i?.eventName ?? i?.title ?? 'Unnamed event', v: 0, resolves: i?.resolvesAt ?? null }
    const x = pick(p); g.v = g.v == null || x == null ? null : g.v + x; out.set(k, g) }
  return out
}
function Exposure({ B, A, info, asset }: { B: Pos[]; A: Pos[]; info: (id: string) => Info | undefined; asset: string }) {
  const [metric, setMetric] = useState<'Value at marks' | 'Committed'>('Value at marks')
  const pick = (p: Pos) => (metric === 'Committed' ? p.basis : p.value)
  const eb = byEvent(B, info, pick), ea = byEvent(A, info, pick)
  const ids = [...new Set([...ea.keys(), ...eb.keys()])]
  const rows = ids.map((id) => ({ id, b: eb.get(id), a: ea.get(id) })).sort((p, q) => (q.a?.v ?? 0) - (p.a?.v ?? 0))
    .filter((r, i) => i < 10 || r.a?.v !== r.b?.v)
  const total = [...ea.values()].reduce((s, e) => s + (e.v ?? 0), 0), top = rows[0]
  return (
    <Card id="a-exposure">
      <CardHeader title="Event exposure" sub={metric === 'Committed' ? 'Capital committed per event (cost basis incl. fees)' : 'Value per event at the frozen reference marks'}
        info="Per event, every position on it added together. Committed capital is cost basis; value at marks is quantity × reference price."
        right={<Seg label="Exposure metric" options={['Value at marks', 'Committed'] as const} value={metric} onChange={setMetric} />} />
      <div className="card-b">
        {rows.length === 0 ? <div className="empty"><p>No open positions.</p></div> : <>
          <PairBars label="Event exposure before and after" fmtV={(v) => native(String(v), asset, 0)}
            rows={rows.map((r) => ({ key: r.id, label: (r.a ?? r.b)!.title, before: r.b ? r.b.v : null, after: r.a ? r.a.v : 0, tag: !r.b ? <Chip tone="accent">New</Chip> : !r.a ? <Chip>Exited</Chip> : null }))} />
          {top?.a?.v != null && total > 0 && <p className="t3 chart-note">Largest event: {top.a.title}, {Math.round((top.a.v / total) * 100)}% of {metric === 'Committed' ? 'committed capital' : 'position value'} in the scenario.</p>}
        </>}
      </div>
    </Card>
  )
}

function Timeline({ B, A, info, asset }: { B: Pos[]; A: Pos[]; info: (id: string) => Info | undefined; asset: string }) {
  const eb = byEvent(B, info, (p) => p.basis), ea = byEvent(A, info, (p) => p.basis)
  const rows = [...new Set([...ea.keys(), ...eb.keys()])].map((id) => ({ id, a: ea.get(id), b: eb.get(id) }))
    .map((r) => ({ ...r, when: (r.a ?? r.b)!.resolves, title: (r.a ?? r.b)!.title })).sort((p, q) => (p.when ?? '9999').localeCompare(q.when ?? '9999'))
  const dated = rows.filter((r) => r.when), months = [...new Set(dated.map((r) => r.when!.slice(0, 7)))]
  const tot = (s: 'a' | 'b') => dated.reduce((t, r) => t + (r[s]?.v ?? 0), 0), totalA = tot('a'), totalB = tot('b')
  const after = (m: string, s: 'a' | 'b') => dated.filter((r) => r.when!.slice(0, 7) > m).reduce((t, r) => t + (r[s]?.v ?? 0), 0)
  const now = Date.now()
  return (
    <Card id="a-timeline">
      <CardHeader title="Resolution timeline" sub="Committed capital by scheduled resolution date" info="Dates are scheduled resolution dates from market data. Markets can resolve later than scheduled, and redemption into cash can come later still." />
      <div className="card-b">
        {rows.length === 0 ? <div className="empty"><p>No open positions.</p></div> : <>
          <div className="tl-months" role="list" aria-label="Committed capital scheduled to resolve after each month">
            {months.map((m) => { const left = after(m, 'a'), leftB = after(m, 'b'), max = Math.max(totalA, totalB) || 1
              return <div role="listitem" key={m} className="tl-m"><span className="t3">{new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' })}</span>
                <div className="tl-track"><i className="b" style={{ width: `${(leftB / max) * 100}%` }} /><i className="a" style={{ width: `${(left / max) * 100}%` }} /></div>
                <span className="r">{native(String(left), asset, 0)}<small className="t3"> scheduled after</small></span></div> })}
          </div>
          <div className="tl-list">
            {rows.map((r) => <div key={r.id} className="tl-li"><span className="t3 tnum">{r.when ? day(r.when) : 'Undated'}</span><span className="tl-t">{r.title}</span>
              <span className="r tnum"><span className="t3">{r.b?.v == null ? '—' : native(String(r.b.v), asset, 0)}</span> → {r.a?.v == null ? '—' : native(String(r.a.v), asset, 0)}</span>
              <small className="t3 r">{r.when ? `${Math.max(0, Math.round((Date.parse(r.when) - now) / 86_400_000))}d` : ''}</small></div>)}
          </div>
          <div className="legend chart-note"><span><i style={{ background: 'var(--color-border-strong)' }} />start</span><span><i style={{ background: 'var(--color-accent-solid)' }} />scenario</span></div>
        </>}
      </div>
    </Card>
  )
}

export function AnalyzeView({ r, start, asset, info, venueOf, outcomes, onEdit, extra }: { r: Evaluation; start: Evaluation | null; asset: string; info: (id: string) => Info | undefined; venueOf: (b: string) => string; outcomes: number; onEdit: () => void; extra?: ReactNode }) {
  const b = r.bridge, sb = start?.bridge
  const A = positionsOf(r, venueOf), B = start ? positionsOf(start, venueOf) : []
  const cashA = num(sum(r.funding.map((x) => x.endingCash))), cashB = start ? num(sum(start.funding.map((x) => x.endingCash))) : null
  const committed = (e: Evaluation | null) => (e ? num(sum(e.positions.filter((p) => n0(p.quantity) !== 0).map((p) => p.basis))) : null)
  const v = r.settlement.verified, sv = start?.settlement.verified, cond = r.settlement.conditional
  const short = num(r.knownAdditionalCapitalRequired ?? r.additionalCapitalRequired)
  const steps = [num(b.startingValue), num(b.addedCapital), num(b.executionEffect), num(b.fees), num(b.remarkEffect), num(b.endingValue)]
  const bridgeOk = steps[0] != null && steps[5] != null
  const money = (x: number | null) => (x == null ? 'Unavailable' : native(String(x), asset))
  return (<>
    {r.status === 'underfunded' && <Callout tone="warn" icon="alert">Not enough cash on a venue for these trades{short ? `: at least ${native(String(short), asset)} more is needed` : ''}. Add virtual capital in Build to fund them. <button type="button" className="link" onClick={onEdit}>Back to Build</button></Callout>}
    <section className="an-area section-stack anchor" id="a-portfolio" aria-labelledby="a-portfolio-h">
      <h2 className="an-area-h" id="a-portfolio-h">Portfolio impact</h2>
      <section className="an-summary anchor" id="a-summary" aria-label="Scenario summary">
        <div className="an-primary">
          <div className="an-big">
            <div className="l">Value at reference marks <InfoTip text="Cash plus positions at the frozen reference prices. Trades at your assumed price move value between cash and contracts; only the gap to the mark and fees change it. Added capital is part of the start, never a gain." /></div>
            <div className="v">{native(b.endingValue, asset)}</div>
            <div className="f">{b.startingValue == null ? 'Start unavailable' : `Start ${native(b.startingValue, asset)}`}, <span className={cx(num(b.normalizedChange) == null || Math.abs(num(b.normalizedChange)!) < 0.00005 ? 't3' : num(b.normalizedChange)! > 0 ? 'gain' : 'loss')}>{num(b.normalizedChange) == null ? 'change unavailable' : Math.abs(num(b.normalizedChange)!) < 0.00005 ? 'no change' : `${changePct(b.normalizedChange)} from start`}</span></div>
          </div>
          <div className="an-big">
            <div className="l">Feasible settlement range <InfoTip text="Cash plus each winning contract’s payout, in the worst and best joint outcome that the reviewed settlement rules and relationships allow. Not a forecast: no outcome is weighted by likelihood." /></div>
            <div className="v">{v.worst == null || v.best == null ? 'Unavailable' : <>{native(v.worst, asset)} <span className="t3">to</span> {native(v.best, asset)}</>}</div>
            <div className="f">{sv?.worst == null || sv.best == null ? 'Start unavailable' : `Start ${native(sv.worst, asset)} to ${native(sv.best, asset)}`}</div>
          </div>
        </div>
        <div className="an-secondary">
          <Mini l="Cash after trades" v={money(cashA)} f={cashB == null ? 'start unavailable' : `start ${money(cashB)}`} tone={cashA != null && cashA < 0 ? 'loss' : undefined} />
          <Mini l="Capital committed" v={money(committed(r))} f={start ? `start ${money(committed(start))}` : 'start unavailable'} info="Cost basis of open positions, including acquisition fees." />
          <Mini l="Est. fees on trades" v={b.fees == null ? 'Unknown' : native(b.fees, asset)} f={b.fees == null ? 'set a fee in the assumptions' : 'hypothetical trades only'} tone={b.fees == null ? 'warn' : undefined} />
          <Mini l="Funding required" v={short ? native(String(short), asset) : 'None'} f={short ? 'beyond cash on its venue' : 'fits available cash'} tone={short ? 'warn' : undefined} />
        </div>
      </section>
      <Card id="a-bridge">
        <CardHeader title="Value bridge" sub={`From start to scenario value at reference prices, in ${asset}`} />
        <div className="card-b">{!bridgeOk ? <p className="t3">Unavailable: a position has no reference price, so value at mark can’t be calculated.</p> : <>
          <Waterfall label="Value bridge" steps={[
            { label: 'Start', value: steps[0]!, kind: 'total' },
            { label: 'Added capital', value: steps[1] ?? 0, kind: 'step', note: 'contributed', muted: !steps[1] },
            { label: 'Price vs. mark', value: steps[2] ?? 0, kind: 'step', note: 'your prices', muted: !steps[2] || Math.abs(steps[2]) < 0.005 },
            { label: 'Est. fees', value: -(steps[3] ?? 0), kind: 'step', note: steps[3] == null ? 'unknown' : undefined, muted: !steps[3] },
            ...(steps[4] ? [{ label: 'Mark changes', value: steps[4], kind: 'step' as const, note: 'assumed' }] : []),
            { label: 'Scenario', value: steps[5]!, kind: 'total' },
          ]} />
          {steps[3] == null && <p className="t3 chart-note stale">Fees are unknown and not included. Set a fee in the assumptions to include them.</p>}
        </>}</div>
      </Card>
    </section>

    <section className="an-area section-stack anchor" id="a-exposure-area" aria-labelledby="a-exposure-h">
      <h2 className="an-area-h" id="a-exposure-h">Exposure impact</h2>
      <Allocation B={B} A={A} cashB={cashB} cashA={cashA} info={info} asset={asset} />
      <div className="joined stack" id="a-events">
        <Exposure B={B} A={A} info={info} asset={asset} />
        <Timeline B={B} A={A} info={info} asset={asset} />
      </div>
    </section>

    <section className="an-area section-stack anchor" id="a-settle" aria-labelledby="a-settle-h">
      <h2 className="an-area-h" id="a-settle-h">Settlement impact</h2>
      <Card id="a-range">
        <CardHeader title="Settlement range" sub="Worst and best value at settlement, before and after" />
        <div className="card-b">
          <div className="range-pair">
            <RangeRows label="Settlement range" rows={[
              { key: 'b', label: 'Start', text: `Start: ${rangeOf(sv, asset)}`, lo: num(sv?.worst), hi: num(sv?.best), ref: num(sb?.endingValue), color: 'var(--color-text-tertiary)' },
              { key: 'a', label: 'Scenario', text: `Scenario: ${rangeOf(v, asset)}`, lo: num(v.worst), hi: num(v.best), ref: num(b.endingValue), color: 'var(--color-accent-solid)' },
              ...(outcomes ? [{ key: 'c', label: 'With assumptions', text: `With your outcome assumptions: ${rangeOf(cond, asset)}`, lo: num(cond.worst), hi: num(cond.best), ref: num(b.endingValue), color: 'var(--color-data-3)' }] : []),
            ]} />
            <div className="dt-wrap range-tbl"><table className="dt">
              <thead><tr><th scope="col" /><th scope="col" className="r">Worst feasible</th><th scope="col" className="r">At reference marks</th><th scope="col" className="r">Best feasible</th></tr></thead>
              <tbody>{([['Start', sv, sb?.endingValue], ['Scenario', v, b.endingValue], ...(outcomes ? [['With assumptions', cond, b.endingValue]] : [])] as [string, Range | undefined, string | null | undefined][]).map(([l, m, ref]) =>
                <tr key={l}><th scope="row">{l}</th><td className="r">{native(m?.worst, asset)}</td><td className="r">{native(ref, asset)}</td><td className="r">{native(m?.best, asset)}</td></tr>)}</tbody>
            </table></div>
          </div>
          <div className="legend chart-note"><span><i style={{ background: 'var(--color-accent-solid)' }} />worst ○ to ● best</span><span><i className="ln" style={{ background: 'var(--color-text-primary)' }} />value at reference marks</span></div>
        </div>
      </Card>
      {extra}
    </section>

    <section className="an-area section-stack anchor" id="a-positions-area" aria-labelledby="a-positions-h">
      <h2 className="an-area-h" id="a-positions-h">Positions</h2>
      <Card id="a-positions" flush>
        <CardHeader title="Positions in detail" sub="Every position after the scenario’s trades, at the frozen reference marks" right={<Button size="sm" variant="ghost" icon="edit" onClick={onEdit}>Edit in Build</Button>} />
        <div className="dt-wrap"><table className="dt">
          <thead><tr><th scope="col">Position</th><th scope="col" className="r">Start</th><th scope="col" className="r">Scenario</th><th scope="col">Trade</th><th scope="col" className="r">Notional</th><th scope="col" className="r">Est. fee</th><th scope="col" className="r">Value at mark</th><th scope="col" className="r">Cost basis</th><th scope="col" className="r">Unrealized</th></tr></thead>
          <tbody>{r.positions.map((p) => { const i = info(p.instrument), op = r.operations.find((o) => o.bucket === p.bucket && o.instrument === p.instrument), d = num(op?.delta ?? null), side = i?.outcome?.toUpperCase()
            return <tr key={p.bucket + p.instrument}><td className="mkt"><span className="row"><PlatformBadge p={venueOf(p.bucket)} /><span><b>{i?.title ?? 'Unnamed market'}</b> {side === 'YES' || side === 'NO' ? <SideChip side={side} /> : null}</span></span></td>
              <td className="r tnum t2">{qty(p.initialQuantity)}</td><td className="r tnum">{qty(p.quantity)}</td>
              <td>{d == null || Math.abs(d) < 1e-9 ? <span className="t3">—</span> : <span className={cx('act', d > 0 ? 'buy' : 'sell')}>{d > 0 ? 'Buy' : 'Sell'} {qty(String(Math.abs(d)))}</span>}</td>
              <td className="r">{op?.notional == null ? '—' : native(op.notional, asset)}</td><td className="r">{!op ? '—' : op.feeAmount == null ? <span className="stale">Unknown</span> : native(op.feeAmount, asset)}</td>
              <td className="r">{native(p.value, asset)}</td><td className="r t2">{native(p.basis, asset)}</td>
              <td className={cx('r', n0(p.unrealized) > 0 ? 'gain' : n0(p.unrealized) < 0 ? 'loss' : '')}>{num(p.unrealized) == null ? 'Unavailable' : signed(num(p.unrealized)!, asset)}</td></tr> })}</tbody>
        </table></div>
      </Card>
    </section>
  </>)
}

export { dec }
