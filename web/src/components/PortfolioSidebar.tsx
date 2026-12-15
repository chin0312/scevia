/* Overview sidebar: Data sources with a quick acquisition action, and the selected portfolio's recent transactions.
   - The `+` beside Data sources opens the acquisition methods. Each one says whether it works for this portfolio:
     connections follow the venue's declared account methods (market discovery says nothing about accounts), CSV import
     and manual entry go to the same workflows as Portfolio management. Manage data sources stays the detailed place.
   - Transaction history is a short view of the same records as Portfolio › Transactions (never a second copy, never
     derived from P&L or chart points, and a market price refresh is never a transaction). Clicking a row opens the
     record's detail in place; View all opens Transactions. */
import { heldTitle, useBareEventNames } from '../pages/live/common'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from './Icon'
import { Drawer, Menu } from './overlays'
import { Button, Chip, PlatformBadge, cx } from './ui'
import { AddTransaction, RECORDS_CHANGED, useHoldingEntry, useTransactionEntry, type TxPreset } from './AddTransaction'
import { RecordDetail, acctName } from './RecordDetail'
import { useActiveWorkspace } from '../lib/workspaceContext'
import { useWorkspace } from '../lib/useWorkspace'
import * as R from '../lib/records'
import { assetLabel } from '../lib/fx'
import { day, num, qty } from '../lib/format'
import { knownVenues, venueName } from '../data/venues'
import { KIND_LABEL, listRecords, type BackendRecord } from '../data/live/records'
import { describeInstruments, marketsFromScopes, type InstrumentInfo } from '../data/live/instruments'
import { VENUE_OF } from '../data/live/marketCatalog'
import { FAILURE_TEXT, failureKind, type LiveScope } from '../data/liveWorkspace'

const RECENT = 5
const TRANSACTION_TYPES = new Set(['buy', 'sell', 'deposit', 'withdrawal', 'fee', 'rebate', 'reward', 'settlement', 'redemption', 'opening_position', 'opening_cash'])

/** The acquisition menu behind the `+`, and Add transaction when chosen. */
export function DataSourcesCard({ children }: { children: ReactNode }) {
  const nav = useNavigate()
  const { snapshot } = useActiveWorkspace()
  const entry = useTransactionEntry()
  const [adding, setAdding] = useState<TxPreset | null>(null)
  const mode = snapshot.summary.mode
  const hypothetical = mode === 'demo' || mode === 'paper'
  const venues = knownVenues().filter((v) => !v.fixture)
  const method = (kind: 'public-wallet' | 'read-only-account') => venues.flatMap((v) => v.accountMethods.filter((m) => m.kind === kind && m.status === 'available').map(() => v.name))
  const wallets = method('public-wallet'), accounts = method('read-only-account')
  const csv = !hypothetical
  const holdingEntry = useHoldingEntry()
  const connect = [...new Set([...wallets, ...accounts])]
  // Only methods that work here are offered; connections are one line, with the venues that support them.
  const items: { label: string; sub: string; icon: Parameters<typeof Icon>[0]['name']; on: boolean; run: () => void }[] = [
    ...(holdingEntry.ok ? [{ label: 'Add holding', sub: 'a position you hold now', icon: 'plus' as const, on: true, run: () => setAdding({ intent: 'holding' }) }] : []),
    { label: 'Record transaction', sub: entry.ok ? 'buy, sell, deposit…' : 'not available here', icon: 'edit', on: entry.ok, run: () => setAdding({ intent: 'transaction' }) },
    { label: 'Add by market link', sub: entry.ok ? 'paste a link or market id' : 'not available here', icon: 'link', on: entry.ok, run: () => setAdding({ intent: holdingEntry.ok ? 'holding' : 'transaction', find: 'Paste link' }) },
    { label: 'Import CSV', sub: csv ? 'preview before confirming' : 'not available here', icon: 'download', on: csv, run: () => nav('/portfolio/imports?action=import') },
    { label: 'Connect wallet or account', sub: connect.length && !hypothetical ? connect.join(', ') : 'not enabled', icon: 'shield', on: connect.length > 0 && !hypothetical, run: () => nav('/portfolio/sources') },
  ]
  return (
    <div className="rail-card side-card" aria-label="Data sources">
      <div className="side-h"><b>Data sources</b>
        {hypothetical ? null : <Menu label="Add to portfolio" align="left" width={280} trigger={(t) => <button type="button" className="icon-btn side-add" aria-label="Add to portfolio" {...t}><Icon name="plus" size={14} /></button>}>
          {(close) => <>
            <div className="menu-h">Add to {snapshot.summary.name}</div>
            {items.map((x) => <button key={x.label} type="button" role="menuitem" className="menu-i" disabled={!x.on} onClick={() => { close(); x.run() }}><Icon name={x.icon} />{x.label}<small className="t3" style={{ marginLeft: 'auto' }}>{x.sub}</small></button>)}
          </>}
        </Menu>}
      </div>
      {children}
      <button type="button" className="link" style={{ textAlign: 'left' }} onClick={() => nav('/portfolio/sources')}>Manage data sources</button>
      {adding && <AddTransaction preset={adding} onClose={() => setAdding(null)} />}
    </div>
  )
}

interface Row { key: string; type: string; title: string; side: string | null; venue: string; amount: string | null; asset: string | null; time: string; status: string | null; tone: 'warn' | null }

/** The selected portfolio's latest transactions. */
export function TransactionHistory({ className }: { className?: string }) {
  const nav = useNavigate()
  const { snapshot } = useActiveWorkspace()
  const entry = useTransactionEntry()
  const [adding, setAdding] = useState(false)
  const live = snapshot.live
  const backend = useBackendRecords(live?.portfolioId ?? null, undefined, live?.scopes)
  const [ws, setWs] = useWorkspace()
  const [open, setOpen] = useState<string | null>(null)
  const assetOf = (accountId: string) => snapshot.accounts.find((a) => a.id === accountId)?.denomination ?? snapshot.data?.accounts.find((a) => a.id === accountId)?.denomination ?? null
  const held = useMemo(() => (live?.scopes ?? []).flatMap((s) => (s.exposure.ok ? s.exposure.value.instruments : [])), [live])
  const titles = useMemo(() => new Map(held.map((i) => [i.instrument, { title: i.title, outcome: i.outcome, event: i.event }])), [held])
  // An outcome of a multi-outcome event (“No change”) is shown with its event, as on the other pages.
  const eventNames = useBareEventNames(held.map((i) => ({ title: i.title, event: i.event, venue: i.venue })))
  const rows: Row[] | null = live
    ? backend.state === 'ready' ? backend.items.map((r) => {
      const v = r.values
      // A catalog lookup can come back without a title; the holding's own title from exposure is then used.
      const known = v.instrument ? backend.titles.get(v.instrument) : undefined
      const t = v.instrument ? (known?.title ? known : titles.get(v.instrument) ?? known ?? null) : null
      const trade = v.type === 'buy' || v.type === 'sell' || v.type === 'settlement' || v.type === 'opening_position'
      return { key: r.key, type: KIND_LABEL[v.type] ?? v.type, title: heldTitle(t?.title, v.instrument ? eventNames.get(titles.get(v.instrument)?.event ?? '') : null) ?? (v.instrument ? 'Unmapped instrument' : venueName(VENUE_OF[v.venue] ?? v.venue)), side: v.type === 'buy' || v.type === 'sell' ? t?.outcome ?? null : null,
        venue: VENUE_OF[v.venue] ?? v.venue, amount: trade ? (v.quantity == null ? null : `${num(v.quantity)} sh`) : v.amount == null ? null : `${v.type === 'withdrawal' || v.type === 'fee' ? '−' : '+'}${num(v.amount)}`,
        asset: trade ? null : v.asset, time: v.timestamp, status: r.inclusion === 'excluded' ? 'Excluded' : r.inclusion === 'unresolved' ? 'Awaiting review' : null, tone: r.inclusion === 'unresolved' ? 'warn' : null }
    }) : null
    : [...ws.records].sort((a, b) => (R.effective(b).time < R.effective(a).time ? -1 : 1)).slice(0, RECENT).map((r) => {
      const e = R.effective(r), st = R.statusOf(r, ws.records), c = R.cashEffect(e), venue = ws.accounts.find((a) => a.id === r.accountId)?.venue ?? ''
      // Trades and settlements are shown by contracts; settlement cash arrives with the redemption.
      const trade = e.type === 'buy' || e.type === 'sell' || e.type === 'settlement'
      return { key: r.key, type: R.TYPE_LABEL[e.type], title: e.instrument ?? acctName(ws, r.accountId), side: e.type === 'buy' || e.type === 'sell' ? e.side : null, venue,
        amount: trade ? (e.quantity == null ? null : `${qty(e.quantity)} sh`) : c == null ? null : `${c < 0 ? '−' : '+'}${num(Math.abs(c))}`,
        asset: trade ? null : assetOf(r.accountId), time: e.time, status: st === 'included' ? null : R.STATUS_LABEL[st], tone: st === 'review' ? 'warn' : null }
    })
  const total = live ? (backend.state === 'ready' ? backend.count : null) : ws.records.length
  const hypothetical = snapshot.summary.mode === 'demo' || snapshot.summary.mode === 'paper'
  const detail = open ? (live ? backend.state === 'ready' ? backend.items.find((r) => r.key === open) ?? null : null : ws.records.find((r) => r.key === open) ?? null) : null
  return (
    <div className={cx('rail-card side-card tx-card', className)} aria-label="Transaction history">
      <div className="side-h"><b>Transaction history</b>
        {entry.ok ? <button type="button" className="icon-btn side-add" aria-label="Add transaction" onClick={() => setAdding(true)}><Icon name="plus" size={14} /></button>
          : null}
      </div>
      {hypothetical && <small className="t3">{snapshot.summary.mode === 'paper' ? 'Hypothetical transactions' : 'Simulated trades on real markets'}</small>}
      {rows == null ? (backend.state === 'error'
        ? <div className="tx-empty" role="status"><span>Transactions couldn’t be loaded. {backend.error}</span><button type="button" className="link" onClick={backend.reload}>Try again</button></div>
        : <div aria-busy="true" aria-label="Loading transactions">{[0, 1, 2].map((i) => <div key={i} className="skeleton tx-skel" />)}</div>)
        : rows.length === 0 ? <div className="tx-empty"><span>No transactions yet.</span></div>
        : <ul className="tx-list">{rows.map((r) => (
          <li key={r.key}><button type="button" className={cx('tx-row', r.status === 'Excluded' && 'is-excluded')} onClick={() => setOpen(r.key)} aria-label={`${r.type}: ${r.title}${r.side ? ` ${r.side}` : ''}, ${day(r.time)}`}>
            <span className="tx-t"><span className="tx-type">{r.type}</span>{r.side && <span className="t3">{r.side}</span>}</span>
            <span className="tx-a tnum">{r.amount ?? <span className="t3">unknown</span>}{r.asset ? ` ${assetLabel(r.asset)}` : ''}</span>
            <span className="tx-m" title={r.title}><PlatformBadge p={r.venue} size={14} /><span>{r.title}</span></span><small className="tx-d t3">{day(r.time)}</small>
            {r.status && <span className="tx-s"><Chip tone={r.tone ?? undefined}>{r.status}</Chip></span>}
          </button></li>))}</ul>}
            <button type="button" className="link" style={{ textAlign: 'left' }} onClick={() => nav('/portfolio/transactions')}>View all transactions{total != null && total > RECENT ? ` (${total})` : ''}</button>
      {adding && <AddTransaction onClose={() => setAdding(false)} />}
      {detail && 'values' in detail && <BackendRecordDetail r={detail} title={(backend.state === 'ready' ? backend.titles.get(detail.values.instrument ?? '')?.title : null) ?? titles.get(detail.values.instrument ?? '')?.title ?? null} onClose={() => setOpen(null)} />}
      {detail && !('values' in detail) && <RecordDetail r={detail} ws={ws} dups={R.duplicateCandidates(ws.records)[detail.key] ?? []} onClose={() => setOpen(null)} onChange={(_, records) => setWs({ ...ws, records })} />}
    </div>
  )
}

type Backend = { state: 'idle' | 'loading'; reload: () => void } | { state: 'error'; error: string; reload: () => void }
  | { state: 'ready'; items: BackendRecord[]; exhausted: boolean; count: number | null; titles: Map<string, InstrumentInfo>; reload: () => void }
/** The backend portfolio's latest transactions (economic time, newest first). Records are read page by page (50) until
 *  `limit` transactions are found or 4 pages were read, so market marks and support records can't hide the latest
 *  transactions. `count` is the number of transactions when every record was read, else null. */
export function useBackendRecords(portfolioId: string | null, limit = RECENT, scopes: LiveScope[] = [], scope: { venue?: string | null; currency?: string } = {}): Backend {
  // The instrument → market map from what the workspace already read; read when the records arrive, not a dependency.
  const scopesRef = useRef(scopes)
  useEffect(() => { scopesRef.current = scopes })
  const [s, setS] = useState<{ id: string | null; v: { items: BackendRecord[]; exhausted: boolean; count: number | null; titles: Map<string, InstrumentInfo> } | { error: string } | null }>({ id: null, v: null })
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((t) => t + 1), [])
  useEffect(() => {
    const on = () => setTick((t) => t + 1)
    window.addEventListener(RECORDS_CHANGED, on)
    return () => window.removeEventListener(RECORDS_CHANGED, on)
  }, [])
  useEffect(() => {
    if (!portfolioId) return
    let alive = true
    ;(async () => {
      const found: BackendRecord[] = []
      let offset = 0, total = Infinity, pages = 0
      while (found.length < limit && offset < total && pages < 4) {
        const p = await listRecords(portfolioId, { offset, limit: 50, ...(scope.venue ? { venue: scope.venue } : {}), ...(scope.currency ? { currency: scope.currency } : {}) })
        total = p.total; offset += p.items.length; pages++
        found.push(...p.items.filter((r) => TRANSACTION_TYPES.has(r.values.type)))
        if (!p.items.length) break
      }
      const exhausted = offset >= total
      const items = found.slice(0, limit)
      const known = marketsFromScopes(scopesRef.current)
      const titles = await describeInstruments(items.flatMap((r) => (r.values.instrument ? [r.values.instrument] : [])), fetch, { portfolioId, accountOf: (i) => items.find((r) => r.values.instrument === i)?.values.account ?? null, marketOf: (i) => known.get(i) ?? null }).catch(() => new Map<string, InstrumentInfo>())
      return { items, exhausted, count: exhausted ? found.length : null, titles }
    })().then((v) => alive && setS({ id: JSON.stringify([portfolioId, scope.venue ?? null, scope.currency ?? null]), v }), (e) => alive && setS({ id: JSON.stringify([portfolioId, scope.venue ?? null, scope.currency ?? null]), v: { error: FAILURE_TEXT[failureKind(e)] } }))
    return () => { alive = false }
  }, [portfolioId, limit, tick, scope.venue, scope.currency]) // eslint-disable-line react-hooks/exhaustive-deps
  // Results of another portfolio or scope are never shown.
  const id = JSON.stringify([portfolioId, scope.venue ?? null, scope.currency ?? null])
  if (!portfolioId || s.id !== id || !s.v) return { state: portfolioId ? 'loading' : 'idle', reload }
  return 'error' in s.v ? { state: 'error', error: s.v.error, reload } : { state: 'ready', ...s.v, reload }
}

/** A backend record's detail: effective values beside the original observation, inclusion and its reason. */
export function BackendRecordDetail({ r, title, onClose }: { r: BackendRecord; title: string | null; onClose: () => void }) {
  const v = r.values, o = r.original
  const show = (x: number | null) => (x == null ? 'Not reported' : num(x))
  const differs = (k: keyof typeof v) => v[k] !== o[k]
  const SOURCE: Record<string, string> = { provider: 'Provider sync', import: 'CSV import', manual: 'Manual entry', demo: 'Sample (hypothetical)' }
  return (
    <Drawer title={`${KIND_LABEL[v.type] ?? v.type}: ${title ?? (v.instrument ? 'Unmapped instrument' : venueName(VENUE_OF[v.venue] ?? v.venue))}`} sub={SOURCE[r.acquisition] ?? r.acquisition} onClose={onClose}>
      <dl className="kv">
        <dt>Status</dt><dd>{r.inclusion === 'included' ? 'Included' : r.inclusion === 'excluded' ? 'Excluded' : 'Awaiting review'}{r.reason ? <small className="t3">, {r.reason.replaceAll('_', ' ')}</small> : null}</dd>
        <dt>Venue</dt><dd>{venueName(VENUE_OF[v.venue] ?? v.venue)}</dd>
        <dt>Time</dt><dd>{v.timestamp.replace('T', ' ').slice(0, 16)} UTC{differs('timestamp') && <small className="t3">, originally {o.timestamp.replace('T', ' ').slice(0, 16)}</small>}</dd>
        {v.instrument && <><dt>Instrument</dt><dd className="mono-s">{v.instrument}</dd></>}
        <dt>Asset</dt><dd>{assetLabel(v.asset)}</dd>
        {v.quantity != null && <><dt>Quantity</dt><dd>{num(v.quantity)}{differs('quantity') && <small className="t3">, originally {show(o.quantity)}</small>}</dd></>}
        {v.price != null && <><dt>Price</dt><dd>{v.price}{differs('price') && <small className="t3">, originally {show(o.price)}</small>}</dd></>}
        {v.amount != null && <><dt>Amount</dt><dd>{num(v.amount)}</dd></>}
        {(v.type === 'buy' || v.type === 'sell') && <><dt>Fee</dt><dd>{v.fee == null ? 'Not reported (unknown, not 0)' : `${num(v.fee)} ${assetLabel(v.feeAsset ?? v.asset)}`}</dd></>}
        {r.corrected && <><dt>Correction</dt><dd>Reviewed correction applied; the original is kept</dd></>}
        <dt>Record</dt><dd className="mono-s">{r.key}</dd>
      </dl>
      <div className="drawer-actions" style={{ justifyContent: 'flex-start' }}><Button size="sm" variant="ghost" onClick={onClose}>Close</Button></div>
    </Drawer>
  )
}
