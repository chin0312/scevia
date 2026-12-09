/* Scenario Lab Build views for backend portfolios, on the Fixture Lab's layout: the assumptions strip, the positions you
   change, the cash and value summary beside them, and adding markets (Analyze: labAnalyze.tsx; Compare: labCompare.tsx). Every figure is the backend's: a scenario's result and its start (the same frozen baseline with no
   changes). These views only group and add backend figures for display; nothing here prices, fees or settles. */
import { assetOfId } from './labMulti'
import { useState, type ReactNode } from 'react'
import { Icon } from '../../components/Icon'
import { InfoTip, Modal } from '../../components/overlays'
import { MarketSearch, type Pick } from '../../components/MarketPicker'
import { Button, Callout, Card, CardHeader, Chip, PlatformBadge, Seg, SideChip, Tabs, cx } from '../../components/ui'
import { add, parseDecimal } from '../../lib/decimal'
import { count } from '../../lib/text'
import type { Baseline, Evaluation, Range } from '../../data/live/scenarios'
import { contract, day, native, num, pricePlaces, venueName } from './common'

/** What the page knows about an instrument for display: its market, outcome, event and schedule. */
export interface Info { title: string; outcome: string | null; venue: string | null; eventId: string | null; eventName: string | null; resolvesAt: string | null; category: string | null }
/** One position the scenario changes: a held position's target, or a new market's purchase. */
export interface Change { key: string; bucket: string; instrument: string; target: string; price: string }
export type SizeMode = 'Shares' | 'Amount'
export type FeeMode = 'provider' | 'excluded' | 'rate'

const dec = (v: string) => { const p = parseDecimal(v); return p.ok ? (p as { text: string }).text : null }
/** Adds backend decimals for display; any missing value makes the total unavailable. */
export const sum = (xs: (string | null | undefined)[]) => xs.reduce<string | null>((s, x) => (s == null || x == null ? null : add(s, x)), '0')
const n0 = (d: string | null | undefined) => num(d) ?? 0
const qty = (d: string | null) => { const n = num(d); return n == null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: 2 }) }

/* ── Header strip ─────────────────────────────────────────── */
export function AssumptionStrip({ scratch, added, fee, asOf, asset, assumptions, onEdit }: { scratch: boolean; added: string | null; fee: string; asOf: string | null; asset: string; assumptions: number; onEdit: () => void }) {
  return (
    <div className="assume-bar" role="group" aria-label="Scenario assumptions">
      <span><span className="t3">Starts from</span> {scratch ? 'empty portfolio' : 'current portfolio'}</span>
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

export function CashValue({ r, busy, error, asset, venueOf, onAnalyze, onCover, onRetry }: { r: Evaluation | null; busy: boolean; error: string | null; onRetry?: () => void; asset: string; venueOf: (bucket: string) => string; onAnalyze: () => void; onCover: (bucket: string, amount: string) => void }) {
  const f = r?.funding ?? []
  const buys = sum(f.map((x) => x.purchases)), sells = sum(f.map((x) => x.grossSales)), short = f.filter((x) => n0(x.nativeShortfall ?? x.shortfall) > 0)
  const end = sum(f.map((x) => x.endingCash))
  return (
    <Card id="build-summary" className="build-summary">
      <CardHeader title="Cash & value" sub={busy ? 'Updating…' : 'Updates as you type'} />
      <div className="card-b bs" aria-live="polite" aria-busy={busy}>
        {error && <Callout tone="warn" icon="alert">Not calculated. {error} {onRetry && !busy && <button type="button" className="link" onClick={onRetry}>Try again</button>}</Callout>}
        {!r && !error && <div className="skeleton" style={{ height: 180 }} />}
        {r && <>
          <Line l="Starting cash" v={native(sum(f.map((x) => x.startingCash)), asset)} />
          {n0(r.bridge.addedCapital) > 0 && <Line sub l="incl. added capital" v={native(r.bridge.addedCapital, asset)} />}
          <Line l="Purchases" v={buys != null && n0(buys) ? `−${native(buys, asset)}` : native(buys, asset)} />
          <Line l="Sales" v={sells != null && n0(sells) ? `+${native(sells, asset)}` : native(sells, asset)} />
          <Line l={<>Est. fees{r.bridge.fees == null && <span className="stale"> unknown</span>}</>} v={r.bridge.fees == null ? 'Unknown' : n0(r.bridge.fees) ? `−${native(String(Math.abs(n0(r.bridge.fees))), asset)}` : native('0', asset)} />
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

export { dec }
