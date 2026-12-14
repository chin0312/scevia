/* Portfolio management for a backend portfolio: its financial accounts and its records, read from the backend's
   accounting routes (the replay is the only actual ledger; nothing here derives or stores a record of its own).
   - Transactions: one bounded page at a time (≤ 25), filtered server-side by search, type, source and status.
   - Accounts: the portfolio's financial accounts, how their records arrive, rename, and pausing tracking of a
     connected account or wallet.
   - Imports: a canonical CSV is previewed (an expiring batch with a review revision), then exactly that preview is
     confirmed. A stale preview is refused by the backend and previewed again.
   Record decisions (exclude, restore, include, reset a correction) are previewed adjustments: the backend returns a
   frozen revision with the before/after effect, and only that revision is confirmed. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { NavLink, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Icon } from '../../components/Icon'
import { useConnectableWallets } from '../../components/PortfolioStart'
import { AddAccount } from '../../components/AddAccount'
import { accountSync, syncAccount, type AccountSync } from '../../data/live/sources'
import { syncLine } from '../../components/PortfolioStart'
import { AddTransaction, RECORDS_CHANGED, useHoldingEntry, useTransactionEntry, type TxPreset } from '../../components/AddTransaction'
import { BackendRecordDetail } from '../../components/PortfolioSidebar'
import { day, num } from '../../lib/format'
import { Button, Callout, Card, CardHeader, Chip, PlatformBadge, cx } from '../../components/ui'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { assetLabel } from '../../lib/fx'
import { count } from '../../lib/text'
import { venueName } from '../../data/venues'
import { KIND_LABEL, confirmAdjustment, confirmImport, listAccounts, listImports, listRecords, pausable, previewAdjustment, previewImport, postPaperSettlements, renameAccount, setAccountConnection, setAccountPaused, type AdjustAction, type AdjustPreview, type BackendRecord, type FinancialAccount, type ImportPreview, type RecordQuery } from '../../data/live/records'
import { VENUE_OF } from '../../data/live/marketCatalog'
import { describeInstruments, marketsFromScopes } from '../../data/live/instruments'
import { BackendError, FAILURE_TEXT, failureKind, type LivePortfolio, type LiveScope } from '../../data/liveWorkspace'
import { marketTitle, native } from './common'
import { Modal, useToast } from '../../components/overlays'

const PAGE = 25
const SECTIONS = [{ id: 'accounts', label: 'Accounts', icon: 'db' }, { id: 'transactions', label: 'Transactions', icon: 'list' }, { id: 'imports', label: 'Imports', icon: 'download' }] as const
const SOURCE: Record<string, string> = { provider: 'Provider sync', import: 'CSV import', manual: 'Manual entry', demo: 'Sample' }
/** A Kalshi account read with its owner's API key: disconnecting deletes the key, so reconnecting takes a new one. */
const keyBased = (a: FinancialAccount) => a.kind === 'authenticated_account' && a.venue === 'kalshi'
const ACCOUNT_KIND: Record<string, string> = { file_import: 'Imported or manual', public_wallet: 'Public wallet', authenticated_account: 'Connected account', fixture: 'Fixture' }
const venueOf = (v: string) => VENUE_OF[v] ?? v

export default function LiveRecords() {
  const { section } = useParams()
  const s = SECTIONS.some((x) => x.id === section) ? section! : 'unsupported'
  const { snapshot, rename, create } = useActiveWorkspace()
  const entry = useTransactionEntry()
  const holding = useHoldingEntry()
  const [adding, setAdding] = useState<TxPreset | null>(null)
  const [renaming, setRenaming] = useState(false)
  const actual = snapshot.summary.mode === 'actual'
  // Read-only public wallets, only where this environment has authorized them and the owner can add sources.
  const canAdd = actual && !!create && !snapshot.summary.archivedAt
  const wallets = useConnectableWallets(canAdd)
  const [connecting, setConnecting] = useState(false)
  // Manual entry chosen in Add account for this portfolio arrives as navigation state; it opens once.
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    if ((location.state as { add?: string } | null)?.add !== 'holding' || !holding.ok) return
    setAdding({ intent: 'holding' })
    navigate(location.pathname + location.search, { replace: true, state: null })
  }, [location, navigate, holding.ok])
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
          <div className="actions">
            {actual && rename && <Button variant="ghost" onClick={() => setRenaming(true)}>Rename portfolio…</Button>}
            {canAdd && <Button variant="ghost" icon="link" onClick={() => setConnecting(true)}>Add account…</Button>}
            {holding.ok && <Button variant="ghost" icon="plus" onClick={() => setAdding({ intent: 'holding' })}>Add holding…</Button>}
            {entry.ok && <Button icon="plus" onClick={() => setAdding({ intent: 'transaction' })}>Record transaction…</Button>}
          </div>
        </section>
        {s === 'transactions' && <Transactions portfolioId={snapshot.live!.portfolioId} hypothetical={snapshot.summary.mode !== 'actual'} scopes={snapshot.live!.scopes} />}
        {s === 'accounts' && <Accounts portfolioId={snapshot.live!.portfolioId} editable={actual} live={snapshot.live ?? null} />}
        {s === 'imports' && (actual ? <Imports portfolioId={snapshot.live!.portfolioId} />
          : snapshot.summary.mode === 'paper' ? <Callout icon="info">A paper portfolio holds hypothetical trades only, so files and source connections can’t be added to it. Record paper trades with Record transaction.</Callout>
          : <Callout icon="info">The Sample’s records are curated, so files can’t be imported into it. Create a portfolio to import your own records.</Callout>)}
        {s === 'accounts' && snapshot.summary.mode === 'paper' && <PaperSettlements portfolioId={snapshot.live!.portfolioId} />}
        {s === 'unsupported' && <Callout icon="info">Data coverage for this portfolio is shown in Overview’s data status. Transactions, Accounts and Imports are available here.</Callout>}
      </main>
      {adding && <AddTransaction preset={adding} onClose={() => setAdding(null)} />}
      {connecting && <AddAccount wallets={wallets} current={snapshot.summary} onClose={() => setConnecting(false)} onManual={holding.ok ? () => setAdding({ intent: 'holding' }) : undefined} />}
      {renaming && rename && <RenameDialog title="Rename portfolio" label="Portfolio name" max={120} value={snapshot.summary.name} onClose={() => setRenaming(false)}
        save={(name) => rename(snapshot.summary.id, name)} />}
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

function Transactions({ portfolioId, hypothetical, scopes }: { portfolioId: string; hypothetical: boolean; scopes: LiveScope[] }) {
  const [params, setParams] = useSearchParams()
  const q: RecordQuery = { search: params.get('q') ?? '', type: params.get('type') ?? '', source: (params.get('source') || undefined) as RecordQuery['source'], inclusion: (params.get('inclusion') || undefined) as RecordQuery['inclusion'],
    account: params.get('account') || undefined, instrument: params.get('instrument') || undefined }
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
  const [adjust, setAdjust] = useState<{ r: BackendRecord; action: AdjustAction } | null>(null)
  const active = !!(q.search || q.type || q.source || q.inclusion || q.account || q.instrument)
  const ids = res.state === 'ready' ? res.value.items.flatMap((r) => (r.values.instrument ? [r.values.instrument] : [])).join(',') : ''
  const [titles] = useLoad('titles|' + ids, () => {
    const items = res.state === 'ready' ? res.value.items : []
    const known = marketsFromScopes(scopes)
    return describeInstruments(ids ? ids.split(',') : [], fetch, { portfolioId, accountOf: (id) => items.find((r) => r.values.instrument === id)?.values.account ?? null, marketOf: (id) => known.get(id) ?? null })
  })
  const info = (id: string | null) => { const v = id && titles.state === 'ready' ? titles.value.get(id) ?? null : null; return v ? { ...v, title: marketTitle(v.title) ?? v.title } : null }
  const cols = hypothetical ? 10 : 11
  const total = res.state === 'ready' ? res.value.total : null, pages = total == null ? 1 : Math.max(1, Math.ceil(total / PAGE))
  return (<>
    {hypothetical && <Callout icon="info">These records are hypothetical and kept apart from your actual portfolios.</Callout>}
    <Card id="transactions" flush>
      <CardHeader title="Records" />
      <div className="rec-filters" role="search" aria-label="Filter records">
        <input className="text-input" type="search" placeholder="Search market, instrument, reference…" aria-label="Search records" maxLength={100} value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="select" aria-label="Type" value={q.type} onChange={(e) => set({ type: e.target.value })}><option value="">All types</option>{['buy', 'sell', 'deposit', 'withdrawal', 'fee', 'settlement', 'redemption', 'rebate', 'reward', 'opening_position', 'opening_cash'].map((t) => <option key={t} value={t}>{KIND_LABEL[t]}</option>)}</select>
        <select className="select" aria-label="Source" value={q.source ?? ''} onChange={(e) => set({ source: e.target.value })}><option value="">All sources</option><option value="provider">Provider sync</option><option value="import">CSV import</option><option value="manual">Manual entry</option></select>
        <select className="select" aria-label="Status" value={q.inclusion ?? ''} onChange={(e) => set({ inclusion: e.target.value })}><option value="">Any status</option><option value="included">Included</option><option value="unresolved">Awaiting review</option><option value="excluded">Excluded</option></select>
        {(q.instrument || q.account) && <Chip>{q.instrument ? `One holding${info(q.instrument ?? null)?.title ? `: ${info(q.instrument ?? null)!.title}` : ''}` : 'One account'}</Chip>}
        {active && <button type="button" className="link" onClick={() => { setSearch(''); setParams(new URLSearchParams(), { replace: true }) }}>Clear filters</button>}
      </div>
      <div className="dt-wrap" aria-busy={res.state === 'loading'}>
        <table className="dt rec-table">
          <thead><tr><th scope="col">Date</th><th scope="col">Account</th><th scope="col">Type</th><th scope="col">Market and outcome</th><th scope="col" className="r">Qty</th><th scope="col" className="r">Price</th><th scope="col" className="r">Amount</th><th scope="col" className="r">Fee</th><th scope="col">Source</th><th scope="col">Status</th>{!hypothetical && <th scope="col"><span className="sr-only">Actions</span></th>}</tr></thead>
          <tbody>
            {res.state === 'loading' && [0, 1, 2, 3].map((i) => <tr key={i}><td colSpan={cols}><div className="skeleton tx-skel" /></td></tr>)}
            {res.state === 'error' && <tr><td colSpan={cols}><div className="empty" role="status"><p>Records couldn’t be loaded. {res.error}</p><button type="button" className="link" onClick={reload}>Try again</button></div></td></tr>}
            {res.state === 'ready' && res.value.items.length === 0 && <tr><td colSpan={cols}><div className="empty"><p>{active ? 'No records match these filters.' : 'No records yet.'}</p>{active && <button type="button" className="link" onClick={() => { setSearch(''); setParams(new URLSearchParams(), { replace: true }) }}>Clear filters</button>}</div></td></tr>}
            {res.state === 'ready' && res.value.items.map((r) => {
              const v = r.values, a = acct.get(v.account), trade = v.type === 'buy' || v.type === 'sell'
              return (
                <tr key={r.key} className={cx(r.inclusion === 'excluded' && 'excluded')}>
                  <td className="tnum">{day(v.timestamp)}</td>
                  <td><span className="row"><PlatformBadge p={venueOf(v.venue)} size={16} /><span className="acct-name" title={a?.label ?? v.account}>{a?.label ?? venueName(venueOf(v.venue))}</span></span></td>
                  <td>{KIND_LABEL[v.type] ?? v.type}</td>
                  <td className="mkt"><button type="button" className="link pb-link" onClick={() => setOpen(r)}>{v.instrument ? info(v.instrument)?.title ?? 'Unnamed instrument' : 'Account activity'}</button>{info(v.instrument)?.outcome && <small className="t3"> {info(v.instrument)!.outcome}</small>}</td>
                  <td className="r">{v.quantity == null ? '—' : num(v.quantity)}</td>
                  <td className="r">{v.price == null ? '—' : v.price}</td>
                  <td className="r">{v.amount == null ? '—' : `${num(v.amount)} ${assetLabel(v.asset)}`}</td>
                  <td className="r">{!trade ? <span className="t3">—</span> : v.fee == null ? <span className="t3">not reported</span> : `${num(v.fee)} ${assetLabel(v.feeAsset ?? v.asset)}`}</td>
                  <td className="t2">{SOURCE[r.acquisition] ?? r.acquisition}</td>
                  <td><span className="row">{r.inclusion === 'included' ? <span className="t2">Included</span> : r.inclusion === 'excluded' ? <Chip>Excluded</Chip> : <Chip tone="warn">Awaiting review</Chip>}{r.corrected && <Chip tone="info">Corrected</Chip>}</span></td>
                  {!hypothetical && <td className="r">{ACTIONS(r).map(([action, label]) => <Button key={action} size="sm" variant="ghost" onClick={() => setAdjust({ r, action })}>{label}</Button>)}</td>}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="foot"><span>{total == null ? 'Loading…' : `${count(total, 'record')}${active ? ' match these filters' : ''}, page ${Math.min(page, pages - 1) + 1} of ${pages}`}</span>
        <span className="row"><Button size="sm" variant="ghost" disabled={page === 0 || res.state === 'loading'} onClick={() => set({ page: String(page - 1) })}>Previous</Button><Button size="sm" variant="ghost" disabled={page >= pages - 1 || res.state === 'loading'} onClick={() => set({ page: String(page + 1) })}>Next</Button></span></div>
    </Card>
    {adjust && <AdjustDialog portfolioId={portfolioId} r={adjust.r} action={adjust.action} title={info(adjust.r.values.instrument)?.title ?? null} onClose={() => setAdjust(null)} />}
    {open && <BackendRecordDetail r={open} title={info(open.values.instrument)?.title ?? null} onClose={() => setOpen(null)} />}
  </>)
}

/** Posts the settlement of paper positions whose markets have a verified resolution (the backend's replay decides
 *  which; nothing is settled from a title or a price). Idempotent: already-posted settlements aren't posted again. */
function PaperSettlements({ portfolioId }: { portfolioId: string }) {
  const [state, setState] = useState<'idle' | 'busy' | { posted: number } | { error: string }>('idle')
  const toast = useToast()
  const run = async () => {
    setState('busy')
    try {
      const posted = await postPaperSettlements(portfolioId)
      setState({ posted }); toast(posted ? `Posted ${count(posted, 'paper settlement')}` : 'No paper settlement to post')
      if (posted) window.dispatchEvent(new Event(RECORDS_CHANGED))
    } catch (e) { setState({ error: e instanceof BackendError && e.code === 'paper_posting_scope_unavailable' ? 'Settlements can’t be posted for this portfolio now (archived, or its evidence is too large to replay).' : FAILURE_TEXT[failureKind(e)] }) }
  }
  return (
    <Card id="paper-settlements">
      <CardHeader title="Paper settlements" sub="Settle paper positions on markets with a verified resolution" />
      <div className="card-b">
        <p className="t2">Each paper position on a market the backend has verified as resolved is settled at the verified outcome, as a paper record. Markets without a verified resolution stay open.</p>
        <div className="row"><Button size="sm" disabled={state === 'busy'} onClick={() => void run()}>{state === 'busy' ? 'Posting…' : 'Post verified settlements'}</Button>
          {typeof state === 'object' && ('posted' in state ? <span className="t3" role="status">{state.posted ? `${count(state.posted, 'settlement')} posted.` : 'Nothing new to settle.'}</span> : <span className="t3 warn-t" role="status">{state.error}</span>)}</div>
      </div>
    </Card>
  )
}

function Accounts({ portfolioId, editable, live }: { portfolioId: string; editable: boolean; live: LivePortfolio | null }) {
  const nav = useNavigate()
  const [res, reload] = useLoad(portfolioId, () => listAccounts(portfolioId))
  // Each tracked account's latest synchronization (one read). Its failure only hides the status line.
  const [syncs, setSyncs] = useState<Map<string, AccountSync> | null>(null)
  const [syncTick, setSyncTick] = useState(0)
  useEffect(() => { let on = true; accountSync(portfolioId).then((m) => on && setSyncs(m), () => on && setSyncs(null)); return () => { on = false } }, [portfolioId, syncTick])
  const [renaming, setRenaming] = useState<FinancialAccount | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState<{ id: string; text: string } | null>(null)
  const [connecting, setConnecting] = useState<{ a: FinancialAccount; action: 'disconnect' | 'reconnect' } | null>(null)
  const toast = useToast()
  const connection = async (a: FinancialAccount, action: 'disconnect' | 'reconnect') => {
    setBusy(a.id); setFailed(null)
    try {
      await setAccountConnection(portfolioId, a.id, action)
      toast(action === 'disconnect' ? `Disconnected ${a.label}` : `Reconnected ${a.label}`)
      window.dispatchEvent(new Event(RECORDS_CHANGED)); reload()
      setConnecting(null)
    } catch (e) { setFailed({ id: a.id, text: FAILURE_TEXT[failureKind(e)] }); setConnecting(null) } finally { setBusy(null) }
  }
  const readNow = async (a: FinancialAccount) => {
    if (busy) return
    setBusy(a.id); setFailed(null)
    try {
      const r = await syncAccount(a.id)
      if (r.status === 'failed') setFailed({ id: a.id, text: 'The venue didn’t return this account’s records.' })
      window.dispatchEvent(new Event(RECORDS_CHANGED))
    } catch (e) { setFailed({ id: a.id, text: FAILURE_TEXT[failureKind(e)] }) } finally { setBusy(null); setSyncTick((n) => n + 1) }
  }
  const pause = async (a: FinancialAccount) => {
    if (busy) return
    setBusy(a.id); setFailed(null)
    try {
      const status = await setAccountPaused(portfolioId, a.id, !a.pausedAt)
      toast(status === 'paused' ? `Paused tracking of ${a.label}` : `Resumed tracking of ${a.label}`)
      window.dispatchEvent(new Event(RECORDS_CHANGED))
    } catch (e) { setFailed({ id: a.id, text: FAILURE_TEXT[failureKind(e)] }) } finally { setBusy(null) }
  }
  return (
    <Card id="accounts">
      <CardHeader title="Financial accounts" info="A venue is where positions are held. An account is one wallet or login there. How records arrive is its source. Pausing stops new records from being collected; records already received stay in the portfolio." />
      <div className="card-b acct-grid" aria-busy={res.state === 'loading'}>
        {res.state === 'loading' && [0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 'var(--space-12)' }} />)}
        {res.state === 'error' && <div className="empty" role="status"><p>Accounts couldn’t be loaded. {res.error}</p><button type="button" className="link" onClick={reload}>Try again</button></div>}
        {res.state === 'ready' && res.value.length === 0 && <div className="empty"><p>No accounts yet. Record a transaction to create a manual account{editable ? ', import a CSV file, or connect a public wallet where available' : ''}.</p></div>}
        {res.state === 'ready' && res.value.map((a: FinancialAccount) => {
          const cash = live?.valuation.cash.filter((c) => c.account === a.id) ?? []
          const opening = cash.map((c) => c.openingInventoryAt).filter(Boolean).sort()[0] ?? null
          const inFigures = !!live?.scopes.some((sc) => sc.accounts.includes(a.id))
          const sync = syncs?.get(a.id)
          return (
            <div className="acct-card" key={a.id}>
              <div className="row"><PlatformBadge p={venueOf(a.venue)} size={20} /><b className="acct-name" title={a.label}>{a.label}</b>
                {!pausable(a) ? <Chip>Imported</Chip> : a.disconnectedAt ? <Chip tone="warn">Disconnected</Chip> : a.pausedAt ? <Chip tone="warn">Paused</Chip> : <Chip tone="info">Connected</Chip>}</div>
              <dl className="kv kv-sm">
                <dt>Venue</dt><dd>{venueName(venueOf(a.venue))}</dd>
                <dt>Sources</dt><dd>{ACCOUNT_KIND[a.kind] ?? a.kind}</dd>
                <dt>Tracking</dt><dd>{!pausable(a) ? 'Not tracked' : a.disconnectedAt ? `Disconnected ${day(a.disconnectedAt)}` : a.pausedAt ? `Paused ${day(a.pausedAt)}` : 'Tracking'}</dd>
                {pausable(a) && syncs && <><dt>Records</dt><dd className={cx(syncLine(sync).retry === 'retry' && 'warn-fg')}>{syncLine(sync).text}</dd></>}
                {cash.some((c) => c.balance != null) && <><dt>Cash</dt><dd>{cash.flatMap((c) => (c.balance == null ? [] : [native(c.balance, c.asset)])).join(', ')}</dd></>}
                <dt>Opening state</dt><dd className={cx(!opening && 'warn-fg')}>{opening ? `Declared ${day(opening)}` : 'Unknown before first record'}</dd>
                <dt>In figures</dt><dd>{inFigures ? 'Portfolio figures' : 'Records only'}</dd>
              </dl>
              {failed?.id === a.id && <small className="t3 warn-t" role="status">Not changed. {failed.text}</small>}
              {a.disconnectedAt && keyBased(a) && <small className="t3">To reconnect, add it again with a read-only API key (Add account › Kalshi).</small>}
              <div className="row acct-actions">
                <Button size="sm" onClick={() => nav(`/portfolio/transactions?account=${encodeURIComponent(a.id)}`)}>Transactions</Button>
                {editable && pausable(a) && !a.disconnectedAt && !a.pausedAt && syncs && syncLine(sync).retry && <Button size="sm" icon="reset" disabled={busy !== null} onClick={() => void readNow(a)}>{busy === a.id ? 'Reading…' : syncLine(sync).retry === 'read' ? 'Read records' : 'Try again'}</Button>}
                {editable && pausable(a) && !a.disconnectedAt && <Button size="sm" variant="ghost" disabled={busy === a.id} onClick={() => void pause(a)}>{busy === a.id ? 'Saving…' : a.pausedAt ? 'Resume' : 'Pause'}</Button>}
                {editable && pausable(a) && !(a.disconnectedAt && keyBased(a)) && <Button size="sm" variant="ghost" disabled={busy === a.id} onClick={() => setConnecting({ a, action: a.disconnectedAt ? 'reconnect' : 'disconnect' })}>{a.disconnectedAt ? 'Reconnect…' : 'Disconnect…'}</Button>}
                {editable && <Button size="sm" variant="ghost" icon="edit" aria-label={`Rename ${a.label}`} onClick={() => setRenaming(a)} />}
              </div>
            </div>
          )
        })}
      </div>
      {connecting && <Modal title={connecting.action === 'disconnect' ? `Disconnect ${connecting.a.label}?` : `Reconnect ${connecting.a.label}?`} onClose={() => setConnecting(null)}
        footer={<><Button variant="ghost" onClick={() => setConnecting(null)}>Cancel</Button><Button variant="primary" disabled={busy === connecting.a.id} onClick={() => void connection(connecting.a, connecting.action)}>{busy === connecting.a.id ? 'Saving…' : connecting.action === 'disconnect' ? 'Disconnect' : 'Reconnect'}</Button></>}>
        <p className="t2">{connecting.action === 'disconnect'
          ? `Scevia stops collecting new records from this source.${keyBased(connecting.a) ? ' Its API key is deleted from Scevia.' : ''} Records already received stay in the portfolio and in every figure. To collect again, ${keyBased(connecting.a) ? 'add it again with a read-only API key' : 'reconnect it; resuming alone isn’t enough'}.`
          : 'Scevia resumes collecting records from this source, subject to the venue’s eligibility. Nothing received earlier changes.'}</p>
      </Modal>}
      {renaming && <RenameDialog title="Rename account" label="Account name" max={100} value={renaming.label} onClose={() => setRenaming(null)}
        save={async (label) => { await renameAccount(portfolioId, renaming.id, label); window.dispatchEvent(new Event(RECORDS_CHANGED)) }} />}
    </Card>
  )
}

/** The latest synchronization of a tracked account, in words. */

/** A name edit saved by the backend. The dialog stays open with the reason when the save fails. */
function RenameDialog({ title, label, value, max, save, onClose }: { title: string; label: string; value: string; max: number; save: (v: string) => Promise<void>; onClose: () => void }) {
  const [v, setV] = useState(value)
  const [state, setState] = useState<{ saving: boolean; error: string | null }>({ saving: false, error: null })
  const toast = useToast()
  const t = v.trim(), ok = t.length > 0 && t.length <= max && t !== value
  const submit = async () => {
    if (!ok || state.saving) return
    setState({ saving: true, error: null })
    try { await save(t); toast(`Renamed to ${t}`); onClose() } catch (e) { setState({ saving: false, error: FAILURE_TEXT[failureKind(e)] }) }
  }
  return (
    <Modal title={title} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={!ok || state.saving} onClick={() => void submit()}>{state.saving ? 'Saving…' : 'Save name'}</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <label className="add-field"><span className="l">{label}</span><input data-autofocus className="text-input" maxLength={max} value={v} onChange={(e) => setV(e.target.value)} aria-label={label} /></label>
        {state.error && <Callout tone="warn" icon="alert">Not renamed. {state.error}</Callout>}
      </form>
    </Modal>
  )
}

const ACTIONS = (r: BackendRecord): [AdjustAction, string][] =>
  r.inclusion === 'excluded' ? [['restore', 'Restore']] : r.inclusion === 'unresolved' ? [['include', 'Include'], ['exclude', 'Exclude']]
    : [['exclude', 'Exclude'], ...(r.corrected ? [['reset_correction', 'Undo correction'] as [AdjustAction, string]] : [])]
const ACTION_TEXT: Record<AdjustAction, string> = { include: 'Include this record', exclude: 'Exclude this record', restore: 'Restore this record', reset_correction: 'Undo this record’s correction', reset_all: 'Reset this record' }

/** Preview → confirm of one record decision. The backend replays the portfolio with the change and returns a frozen
 *  revision; confirming submits that exact revision. A 409 means something changed since: preview again. */
function AdjustDialog({ portfolioId, r, action, title, onClose }: { portfolioId: string; r: BackendRecord; action: AdjustAction; title: string | null; onClose: () => void }) {
  const req = useMemo(() => ({ changes: [{ key: r.key, action }] }), [r.key, action])
  const [tick, setTick] = useState(0)
  const [pv, setPv] = useState<{ tick: number; v: AdjustPreview | null; error: string | null } | null>(null)
  const [saving, setSaving] = useState<'idle' | 'saving' | 'stale' | string>('idle')
  const toast = useToast()
  useEffect(() => {
    let alive = true
    previewAdjustment(portfolioId, req).then((v) => alive && setPv({ tick, v, error: null }), (e) => alive && setPv({ tick, v: null, error: e instanceof BackendError && e.status === 422 ? 'The backend can’t apply this change to this record.' : FAILURE_TEXT[failureKind(e)] }))
    return () => { alive = false }
  }, [portfolioId, req, tick])
  const cur = pv && pv.tick === tick ? pv : null
  const confirm = async () => {
    if (!cur?.v || saving === 'saving') return
    setSaving('saving')
    try {
      await confirmAdjustment(portfolioId, req, cur.v.revision)
      toast(`${ACTION_TEXT[action]}: saved`); window.dispatchEvent(new Event(RECORDS_CHANGED)); onClose()
    } catch (e) {
      setSaving(e instanceof BackendError && e.status === 409 ? 'stale' : FAILURE_TEXT[failureKind(e)])
    }
  }
  const v = cur?.v
  return (
    <Modal title={ACTION_TEXT[action]} sub={title ?? KIND_LABEL[r.values.type] ?? r.values.type} onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button>
        {saving === 'stale' ? <Button onClick={() => { setSaving('idle'); setTick((t) => t + 1) }}>Preview again</Button>
          : <Button disabled={!v || saving === 'saving'} onClick={() => void confirm()}>{saving === 'saving' ? 'Saving…' : 'Confirm change'}</Button>}</>}>
      <div aria-live="polite" aria-busy={!cur}>
        {!cur && <div className="skeleton" style={{ height: 80 }} />}
        {cur?.error && <Callout tone="warn" icon="alert">The change couldn’t be previewed. {cur.error} <button type="button" className="link" onClick={() => setTick((t) => t + 1)}>Try again</button></Callout>}
        {v && <dl className="kv">
          <div><dt>Records affected</dt><dd className="tnum">{v.affected}</dd></div>
          <div><dt>Holdings</dt><dd className="tnum">{v.beforeHoldings ?? '—'} → {v.afterHoldings ?? '—'}</dd></div>
          <div><dt>Discrepancies</dt><dd className="tnum">{v.beforeDiscrepancies ?? '—'} → {v.afterDiscrepancies ?? '—'}</dd></div>
        </dl>}
        {v && <p className="t3 note">The portfolio is recalculated from its records after the change. The original record is kept and can be restored.</p>}
        {saving === 'stale' && <Callout tone="warn" icon="alert">Records changed since this preview, so nothing was saved. Preview again to review the current effect.</Callout>}
        {saving !== 'idle' && saving !== 'saving' && saving !== 'stale' && <Callout tone="warn" icon="alert">Not saved. {saving}</Callout>}
      </div>
    </Modal>
  )
}

/** CSV import: choose a file (read in the browser and sent to the backend's preview; never fetched from a URL), review
 *  the preview, confirm that exact preview. An import can replace an earlier active one. */
function Imports({ portfolioId }: { portfolioId: string }) {
  const [res, reload] = useLoad('imports|' + portfolioId, () => listImports(portfolioId))
  const [accounts] = useLoad(portfolioId, () => listAccounts(portfolioId))
  const [file, setFile] = useState<{ name: string; csv: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [account, setAccount] = useState('')
  const [replaces, setReplaces] = useState('')
  const [pv, setPv] = useState<{ state: 'idle' } | { state: 'loading' } | { state: 'error'; text: string } | { state: 'ready'; v: ImportPreview }>({ state: 'idle' })
  const [confirming, setConfirming] = useState<'idle' | 'saving' | 'stale' | string>('idle')
  const toast = useToast()
  const reset = () => { setPv({ state: 'idle' }); setConfirming('idle') }
  const pick = async (f: File | undefined) => {
    reset()
    if (!f) { setFile(null); return }
    if (f.size > 500_000) { setFile(null); setPv({ state: 'error', text: 'The file is larger than 500 KB. Split it into smaller files.' }); return }
    setFile({ name: f.name, csv: await f.text() })
  }
  const preview = async () => {
    if (!file) return
    setPv({ state: 'loading' }); setConfirming('idle')
    try { setPv({ state: 'ready', v: await previewImport(portfolioId, { csv: file.csv, accountId: account || undefined, replaces: replaces || undefined }) }) }
    catch (e) { setPv({ state: 'error', text: e instanceof BackendError && e.status === 409 ? 'The import limit is reached, or the import it replaces has changed.' : FAILURE_TEXT[failureKind(e)] }) }
  }
  const confirm = async () => {
    if (pv.state !== 'ready' || !pv.v.ok || confirming === 'saving') return
    setConfirming('saving')
    try {
      await confirmImport(portfolioId, pv.v.batchId, pv.v.reviewRevision, replaces || undefined)
      toast(`Imported ${file?.name ?? 'file'}`); window.dispatchEvent(new Event(RECORDS_CHANGED))
      setFile(null); setReplaces(''); reset()
    } catch (e) { setConfirming(e instanceof BackendError && e.status === 409 ? 'stale' : FAILURE_TEXT[failureKind(e)]) }
  }
  const acctName = (id: string | null) => (id && accounts.state === 'ready' ? accounts.value.find((a) => a.id === id)?.label ?? 'An account' : 'Standalone')
  const active = res.state === 'ready' ? res.value.filter((b) => b.status === 'active') : []
  const v = pv.state === 'ready' ? pv.v : null
  return (<>
    <Card id="import">
      <CardHeader title="Import a CSV file" sub="Canonical Scevia CSV. The file is checked and previewed first; nothing changes until you confirm." />
      <div className="card-b">
        <div className="row tx-fields" style={{ flexWrap: 'wrap' }}>
          <div className="add-field"><span className="l">File</span>
            <span className="row"><input ref={fileRef} className="sr-only" type="file" accept=".csv,text/csv" aria-label="CSV file" tabIndex={-1} onChange={(e) => void pick(e.target.files?.[0])} />
              <Button size="sm" icon="download" onClick={() => fileRef.current?.click()}>{file ? 'Choose another file…' : 'Choose CSV file…'}</Button>
              <span className="t2">{file ? file.name : 'No file chosen'}</span></span></div>
          <label className="add-field"><span className="l">Supplements account</span><select className="select" aria-label="Supplements account" value={account} onChange={(e) => { setAccount(e.target.value); reset() }}>
            <option value="">None (standalone records)</option>{accounts.state === 'ready' && accounts.value.filter((a) => !a.manual).map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
          {active.length > 0 && <label className="add-field"><span className="l">Replaces</span><select className="select" aria-label="Replaces import" value={replaces} onChange={(e) => { setReplaces(e.target.value); reset() }}>
            <option value="">Nothing (a new import)</option>{active.map((b) => <option key={b.batchId} value={b.batchId}>{b.createdAt ? day(b.createdAt) : 'Import'} · {acctName(b.accountId)}</option>)}</select></label>}
        </div>
        <div className="row"><Button disabled={!file || pv.state === 'loading'} onClick={() => void preview()}>{pv.state === 'loading' ? 'Checking…' : 'Preview import'}</Button></div>
        <div aria-live="polite">
          {pv.state === 'error' && <Callout tone="warn" icon="alert">Not previewed. {pv.text}</Callout>}
          {v && !v.ok && <Callout tone="warn" icon="alert">The file wasn’t accepted{v.code ? ` (${v.code.replaceAll('_', ' ')})` : ''}. Nothing was imported.
            {v.issues.length > 0 && <ul>{v.issues.slice(0, 10).map((i, n) => <li key={n}>Row {i.row ?? '?'}: {i.code.replaceAll('_', ' ')}{i.field ? ` (${i.field})` : ''}</li>)}{v.issues.length > 10 && <li>and {v.issues.length - 10} more</li>}</ul>}</Callout>}
          {v?.ok && <>
            <dl className="kv">
              <div><dt>Rows</dt><dd className="tnum">{v.rows}</dd></div>
              <div><dt>Awaiting review after import</dt><dd className="tnum">{v.unresolvedRows}</dd></div>
              <div><dt>Matched events</dt><dd className="tnum">{v.matchedEvents ?? '—'}</dd></div>
              <div><dt>Discrepancies from this file</dt><dd className="tnum">{v.discrepancies ?? '—'}</dd></div>
            </dl>
            {v.confirmedAt ? <Callout icon="info">This exact file is already imported.</Callout>
              : <div className="row"><Button disabled={confirming === 'saving'} onClick={() => void confirm()}>{confirming === 'saving' ? 'Importing…' : replaces ? 'Confirm replacement' : 'Confirm import'}</Button>
                {v.expiresAt && <small className="t3">Preview valid until {new Date(v.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</small>}</div>}
            {confirming === 'stale' && <Callout tone="warn" icon="alert">Records changed since this preview, so nothing was imported. <button type="button" className="link" onClick={() => void preview()}>Preview again</button></Callout>}
            {confirming !== 'idle' && confirming !== 'saving' && confirming !== 'stale' && <Callout tone="warn" icon="alert">Not imported. {confirming}</Callout>}
          </>}
        </div>
      </div>
    </Card>
    <Card id="history" flush>
      <CardHeader title="Import history" />
      <div className="dt-wrap" aria-busy={res.state === 'loading'}>
        <table className="dt">
          <thead><tr><th scope="col">Created</th><th scope="col">Account</th><th scope="col">Status</th></tr></thead>
          <tbody>
            {res.state === 'loading' && <tr><td colSpan={3}><div className="skeleton tx-skel" /></td></tr>}
            {res.state === 'error' && <tr><td colSpan={3}><div className="empty" role="status"><p>Imports couldn’t be loaded. {res.error}</p><button type="button" className="link" onClick={reload}>Try again</button></div></td></tr>}
            {res.state === 'ready' && res.value.length === 0 && <tr><td colSpan={3}><div className="empty"><p>No imports yet.</p></div></td></tr>}
            {res.state === 'ready' && res.value.map((b) => <tr key={b.batchId}><td className="tnum">{b.createdAt ? day(b.createdAt) : '—'}</td><td>{acctName(b.accountId)}</td>
              <td>{b.status === 'active' ? <span className="t2">Active</span> : b.status === 'superseded' ? <Chip>Superseded</Chip> : b.status === 'preview' ? <Chip tone="info">Preview, not confirmed</Chip> : b.status === 'expired' ? <span className="t3">Preview expired</span> : b.status}</td></tr>)}
          </tbody>
        </table>
      </div>
    </Card>
  </>)
}
