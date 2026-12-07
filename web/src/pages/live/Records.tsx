/* Portfolio management for a backend portfolio: its financial accounts and its records, read from the backend's
   accounting routes (the replay is the only actual ledger; nothing here derives or stores a record of its own).
   - Transactions: one bounded page at a time (≤ 25), filtered server-side by search, type, source and status.
   - Accounts: the portfolio's financial accounts and how their records arrive.
   Record decisions (exclude, restore, correct, duplicates) are reviewed adjustments on the backend; until that review
   flow is bound here they aren't offered. Imports and coverage stay on the Sample workspace for now. */
import { useEffect, useMemo, useState } from 'react'
import { NavLink, useParams, useSearchParams } from 'react-router-dom'
import { Icon } from '../../components/Icon'
import { AddTransaction, RECORDS_CHANGED, useTransactionEntry } from '../../components/AddTransaction'
import { BackendRecordDetail } from '../../components/PortfolioSidebar'
import { day, num } from '../../lib/format'
import { Button, Callout, Card, CardHeader, Chip, PlatformBadge, cx } from '../../components/ui'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { assetLabel } from '../../lib/fx'
import { count } from '../../lib/text'
import { venueName } from '../../data/venues'
import { KIND_LABEL, listAccounts, listRecords, type BackendRecord, type FinancialAccount, type RecordQuery } from '../../data/live/records'
import { VENUE_OF } from '../../data/live/marketCatalog'
import { FAILURE_TEXT, failureKind } from '../../data/liveWorkspace'

const PAGE = 25
const SECTIONS = [{ id: 'transactions', label: 'Transactions', icon: 'list' }, { id: 'accounts', label: 'Accounts', icon: 'db' }] as const
const SOURCE: Record<string, string> = { provider: 'Provider sync', import: 'CSV import', manual: 'Manual entry', demo: 'Demo seed' }
const ACCOUNT_KIND: Record<string, string> = { file_import: 'Imported or manual', public_wallet: 'Public wallet', authenticated_account: 'Connected account', fixture: 'Fixture' }
const venueOf = (v: string) => VENUE_OF[v] ?? v

export default function LiveRecords() {
  const { section } = useParams()
  const s = SECTIONS.some((x) => x.id === section) ? section! : 'unsupported'
  const { snapshot } = useActiveWorkspace()
  const entry = useTransactionEntry()
  const [adding, setAdding] = useState(false)
  const title = SECTIONS.find((x) => x.id === s)?.label ?? 'Portfolio'
  return (
    <div className="shell">
      <aside className="rail" aria-label="Portfolio sections">
        <h6 className="caps">Portfolio</h6>
        <ol>{SECTIONS.map((x) => <li key={x.id}><NavLink to={`/portfolio/${x.id}`} className={({ isActive }) => cx(isActive && 'on')}><Icon name={x.icon} />{x.label}</NavLink></li>)}</ol>
      </aside>
      <main>
        <section className="page-head anchor" id="summary">
          <div><div className="caps"><span className="accent">Portfolio</span> · {snapshot.summary.name}</div><h1>{title}</h1></div>
          <div className="actions"><Button icon="plus" disabled={!entry.ok} title={entry.ok ? undefined : entry.reason} onClick={() => setAdding(true)}>Add transaction…</Button></div>
        </section>
        {s === 'transactions' && <Transactions portfolioId={snapshot.live!.portfolioId} hypothetical={snapshot.summary.mode !== 'actual'} />}
        {s === 'accounts' && <Accounts portfolioId={snapshot.live!.portfolioId} />}
        {s === 'unsupported' && <Callout icon="info">Imports and data coverage for this portfolio are shown in Overview’s data status. Transactions and Accounts are available here.</Callout>}
      </main>
      {adding && <AddTransaction onClose={() => setAdding(false)} />}
    </div>
  )
}

type Load<T> = { state: 'loading' } | { state: 'error'; error: string } | { state: 'ready'; value: T }
function useLoad<T>(key: string, load: () => Promise<T>): [Load<T>, () => void] {
  const [s, setS] = useState<{ key: string; v: Load<T> } | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const on = () => setTick((t) => t + 1)
    window.addEventListener(RECORDS_CHANGED, on)
    return () => window.removeEventListener(RECORDS_CHANGED, on)
  }, [])
  useEffect(() => {
    let alive = true
    load().then((value) => alive && setS({ key, v: { state: 'ready', value } }), (e) => alive && setS({ key, v: { state: 'error', error: FAILURE_TEXT[failureKind(e)] } }))
    return () => { alive = false }
  }, [key, tick]) // eslint-disable-line react-hooks/exhaustive-deps
  // A result for other filters or another portfolio is never shown as the current one.
  return [s && s.key === key ? s.v : { state: 'loading' }, () => setTick((t) => t + 1)]
}

function Transactions({ portfolioId, hypothetical }: { portfolioId: string; hypothetical: boolean }) {
  const [params, setParams] = useSearchParams()
  const q: RecordQuery = { search: params.get('q') ?? '', type: params.get('type') ?? '', source: (params.get('source') || undefined) as RecordQuery['source'], inclusion: (params.get('inclusion') || undefined) as RecordQuery['inclusion'] }
  const page = Math.max(0, Number(params.get('page') ?? 0) || 0)
  const [search, setSearch] = useState(q.search ?? '')
  const set = (patch: Record<string, string>) => {
    const p = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v); else p.delete(k)
    if (!('page' in patch)) p.delete('page')
    setParams(p, { replace: true })
  }
  // Search is sent once typing pauses, so each keystroke isn't a request.
  useEffect(() => {
    if (search === (q.search ?? '')) return
    const t = setTimeout(() => set({ q: search.trim() }), 300)
    return () => clearTimeout(t)
  }) // eslint-disable-line react-hooks/exhaustive-deps
  const key = JSON.stringify([portfolioId, q, page])
  const [res, reload] = useLoad(key, () => listRecords(portfolioId, { ...q, offset: page * PAGE, limit: PAGE }))
  const [accounts] = useLoad(portfolioId, () => listAccounts(portfolioId))
  const acct = useMemo(() => new Map(accounts.state === 'ready' ? accounts.value.map((a) => [a.id, a]) : []), [accounts])
  const [open, setOpen] = useState<BackendRecord | null>(null)
  const active = !!(q.search || q.type || q.source || q.inclusion)
  const total = res.state === 'ready' ? res.value.total : null, pages = total == null ? 1 : Math.max(1, Math.ceil(total / PAGE))
  return (<>
    {hypothetical && <Callout icon="info">These are hypothetical demo records, kept apart from actual portfolios.</Callout>}
    <Card id="transactions" flush>
      <CardHeader title="Records" />
      <div className="rec-filters" role="search" aria-label="Filter records">
        <input className="text-input" type="search" placeholder="Search market, instrument, reference…" aria-label="Search records" maxLength={100} value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="select" aria-label="Type" value={q.type} onChange={(e) => set({ type: e.target.value })}><option value="">All types</option>{['buy', 'sell', 'deposit', 'withdrawal', 'fee', 'settlement', 'redemption', 'rebate', 'reward', 'opening_position', 'opening_cash'].map((t) => <option key={t} value={t}>{KIND_LABEL[t]}</option>)}</select>
        <select className="select" aria-label="Source" value={q.source ?? ''} onChange={(e) => set({ source: e.target.value })}><option value="">All sources</option><option value="provider">Provider sync</option><option value="import">CSV import</option><option value="manual">Manual entry</option></select>
        <select className="select" aria-label="Status" value={q.inclusion ?? ''} onChange={(e) => set({ inclusion: e.target.value })}><option value="">Any status</option><option value="included">Included</option><option value="unresolved">Awaiting review</option><option value="excluded">Excluded</option></select>
        {active && <button type="button" className="link" onClick={() => { setSearch(''); setParams(new URLSearchParams(), { replace: true }) }}>Clear filters</button>}
      </div>
      <div className="dt-wrap" aria-busy={res.state === 'loading'}>
        <table className="dt rec-table">
          <thead><tr><th scope="col">Date</th><th scope="col">Account</th><th scope="col">Type</th><th scope="col">Instrument</th><th scope="col" className="r">Qty</th><th scope="col" className="r">Price</th><th scope="col" className="r">Amount</th><th scope="col" className="r">Fee</th><th scope="col">Source</th><th scope="col">Status</th></tr></thead>
          <tbody>
            {res.state === 'loading' && [0, 1, 2, 3].map((i) => <tr key={i}><td colSpan={10}><div className="skeleton tx-skel" /></td></tr>)}
            {res.state === 'error' && <tr><td colSpan={10}><div className="empty" role="status"><p>Records couldn’t be loaded. {res.error}</p><button type="button" className="link" onClick={reload}>Try again</button></div></td></tr>}
            {res.state === 'ready' && res.value.items.length === 0 && <tr><td colSpan={10}><div className="empty"><p>{active ? 'No records match these filters.' : 'No records yet.'}</p>{active && <button type="button" className="link" onClick={() => { setSearch(''); setParams(new URLSearchParams(), { replace: true }) }}>Clear filters</button>}</div></td></tr>}
            {res.state === 'ready' && res.value.items.map((r) => {
              const v = r.values, a = acct.get(v.account), trade = v.type === 'buy' || v.type === 'sell'
              return (
                <tr key={r.key} className={cx(r.inclusion === 'excluded' && 'excluded')}>
                  <td className="tnum">{day(v.timestamp)}</td>
                  <td><span className="row"><PlatformBadge p={venueOf(v.venue)} size={16} /><span className="acct-name" title={a?.label ?? v.account}>{a?.label ?? venueName(venueOf(v.venue))}</span></span></td>
                  <td>{KIND_LABEL[v.type] ?? v.type}</td>
                  <td className="mkt"><button type="button" className="link pb-link mono-s" onClick={() => setOpen(r)}>{v.instrument ?? 'Account activity'}</button></td>
                  <td className="r">{v.quantity == null ? '—' : num(v.quantity)}</td>
                  <td className="r">{v.price == null ? '—' : v.price}</td>
                  <td className="r">{v.amount == null ? '—' : `${num(v.amount)} ${assetLabel(v.asset)}`}</td>
                  <td className="r">{!trade ? <span className="t3">—</span> : v.fee == null ? <span className="t3">not reported</span> : `${num(v.fee)} ${assetLabel(v.feeAsset ?? v.asset)}`}</td>
                  <td className="t2">{SOURCE[r.acquisition] ?? r.acquisition}</td>
                  <td><span className="row">{r.inclusion === 'included' ? <span className="t2">Included</span> : r.inclusion === 'excluded' ? <Chip>Excluded</Chip> : <Chip tone="warn">Awaiting review</Chip>}{r.corrected && <Chip tone="info">Corrected</Chip>}</span></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="foot"><span>{total == null ? 'Loading…' : `${count(total, 'record')}${active ? ' match these filters' : ''}, page ${Math.min(page, pages - 1) + 1} of ${pages}`}</span>
        <span className="row"><Button size="sm" variant="ghost" disabled={page === 0 || res.state === 'loading'} onClick={() => set({ page: String(page - 1) })}>Previous</Button><Button size="sm" variant="ghost" disabled={page >= pages - 1 || res.state === 'loading'} onClick={() => set({ page: String(page + 1) })}>Next</Button></span></div>
    </Card>
    {open && <BackendRecordDetail r={open} title={null} onClose={() => setOpen(null)} />}
  </>)
}

function Accounts({ portfolioId }: { portfolioId: string }) {
  const [res, reload] = useLoad(portfolioId, () => listAccounts(portfolioId))
  return (
    <Card id="accounts" flush>
      <CardHeader title="Financial accounts" />
      <div className="dt-wrap" aria-busy={res.state === 'loading'}>
        <table className="dt">
          <thead><tr><th scope="col">Account</th><th scope="col">Venue</th><th scope="col">How records arrive</th></tr></thead>
          <tbody>
            {res.state === 'loading' && [0, 1].map((i) => <tr key={i}><td colSpan={3}><div className="skeleton tx-skel" /></td></tr>)}
            {res.state === 'error' && <tr><td colSpan={3}><div className="empty" role="status"><p>Accounts couldn’t be loaded. {res.error}</p><button type="button" className="link" onClick={reload}>Try again</button></div></td></tr>}
            {res.state === 'ready' && res.value.length === 0 && <tr><td colSpan={3}><div className="empty"><p>No accounts yet. Add a transaction to create a manual account.</p></div></td></tr>}
            {res.state === 'ready' && res.value.map((a: FinancialAccount) => (
              <tr key={a.id}><td>{a.label}</td><td><span className="row"><PlatformBadge p={venueOf(a.venue)} size={16} />{venueName(venueOf(a.venue))}</span></td><td className="t2">{ACCOUNT_KIND[a.kind] ?? a.kind}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}
