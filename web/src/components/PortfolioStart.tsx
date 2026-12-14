/* First use inside the shell: two independent journeys, no wizard.
   - PortfolioStart (no portfolio selected): one primary action, Add account (AddAccount creates the first portfolio
     when the account is confirmed), then Scenario Lab research, the labelled Sample and a Paper portfolio. An empty
     portfolio can still be created explicitly. A public read-only visitor is offered only the Sample and Scenario Lab.
   - EmptyPortfolio (an Actual portfolio whose ledger has no records yet): what is actually going on, from its accounts
     and their latest synchronization: no sources yet, history still being read, an interrupted sync with a retry, or
     accounts with no activity. Never a zero-filled dashboard.
   Nothing here creates records, initializes the Sample or changes a scenario on its own. */
import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { DEMO_ID } from '../data/workspace'
import { FAILURE_TEXT, failureKind } from '../data/liveWorkspace'
import { WALLET_NAME, accountSync, availableWallets, syncAccount, type AccountSync, type WalletVenue } from '../data/live/sources'
import { listAccounts, type FinancialAccount } from '../data/live/records'
import { VENUE_OF } from '../data/live/marketCatalog'
import { useActiveWorkspace } from '../lib/workspaceContext'
import { joinList } from '../lib/text'
import { AddTransaction, RECORDS_CHANGED, type TxPreset } from './AddTransaction'
import { AddAccount } from './AddAccount'
import { Icon } from './Icon'
import { Button, Callout, cx } from './ui'
import { PlatformBadge } from './PlatformLogo'
import { CreatePaperPortfolio, CreatePortfolio } from './Workspace'

const PAGE: Record<string, string> = { '/overview': 'Overview', '/analytics': 'Analytics', '/risk': 'Risk', '/portfolio': 'Portfolio' }
const pageOf = (path: string) => Object.entries(PAGE).find(([p]) => path.startsWith(p))?.[1] ?? 'Overview'

/** The venues this environment can connect a public wallet on (none until known, none in the public demo). */
export function useConnectableWallets(enabled: boolean): WalletVenue[] {
  const [w, setW] = useState<WalletVenue[]>([])
  useEffect(() => { if (!enabled) return; let on = true; void availableWallets().then((x) => on && setW(x)); return () => { on = false } }, [enabled])
  return enabled ? w : []
}

export function PortfolioStart() {
  const nav = useNavigate()
  const { pathname } = useLocation()
  const { list, select, create, createPaper } = useActiveWorkspace()
  const [creating, setCreating] = useState<'actual' | 'paper' | 'account' | null>(null)
  const page = pageOf(pathname)
  const owner = !!create
  const wallets = useConnectableWallets(owner)
  const sample = list.some((x) => x.id === DEMO_ID)
  // Archived portfolios still exist; they are reached from the portfolio menu and are never opened automatically.
  const archived = list.filter((x) => (x.mode === 'actual' || x.mode === 'paper') && x.archivedAt).length
  const automatic = wallets.length ? `${joinList(wallets.map((w) => WALLET_NAME[w]))} automatically, ` : ''
  return (
    <main className="ws-start" aria-labelledby="ws-start-h">
      <section className="page-head">
        <div>
          <div className="caps"><span className="accent">{page}</span></div>
          <h1 id="ws-start-h">{owner ? 'Track your prediction-market portfolio' : 'Explore Scevia'}</h1>
          <p className="t2 lab-intro">{owner
            ? `${page} analyzes your positions once an account is added. You can also research in Scenario Lab, look around the Sample, or start a paper portfolio.`
            : `${page} analyzes a portfolio’s records. Look around the Sample portfolio, or research hypothetical portfolios in Scenario Lab.`}</p>
        </div>
      </section>
      {owner && <section className="start-card start-hero" aria-labelledby="start-track">
        <div className="start-ic"><Icon name="link" size={18} /></div>
        <h2 id="start-track">Add your first account</h2>
        <p className="t2">Add {automatic}Kalshi and other venues from a CSV file, or enter holdings yourself. Read-only: Scevia never asks for a private key or seed phrase. Your first portfolio is created when you confirm.</p>
        <div className="row start-hero-actions">
          <Button variant="primary" icon="plus" onClick={() => setCreating('account')}>Add account</Button>
          <button type="button" className="link" onClick={() => setCreating('actual')}>or create an empty portfolio</button>
        </div>
      </section>}
      <div className={cx('start-grid', owner && createPaper && sample && 'three')}>
        <section className="start-card" aria-labelledby="start-lab">
          <div className="start-ic"><Icon name="flask" size={18} /></div>
          <h2 id="start-lab">Research in Scenario Lab</h2>
          <p className="t2">Build, analyze and compare hypothetical portfolios, or replay past markets. No portfolio needed.</p>
          <Button variant={owner ? undefined : 'primary'} icon="flask" onClick={() => nav('/scenario-lab')}>Open Scenario Lab</Button>
        </section>
        {sample && <section className="start-card" aria-labelledby="start-sample">
          <div className="start-ic"><Icon name="spark" size={18} /></div>
          <h2 id="start-sample">Explore the Sample</h2>
          <p className="t2">Hypothetical holdings on real markets, labelled Sample throughout. Nothing is added to your own portfolios.</p>
          <Button icon="spark" onClick={() => select(DEMO_ID)}>Open Sample portfolio</Button>
        </section>}
        {owner && createPaper && <section className="start-card" aria-labelledby="start-paper">
          <div className="start-ic"><Icon name="layers" size={18} /></div>
          <h2 id="start-paper">Paper portfolio</h2>
          <p className="t2">Virtual funding on real markets, tracked forward from a date you choose. It never joins your actual figures.</p>
          <Button icon="layers" onClick={() => setCreating('paper')}>Create paper portfolio</Button>
        </section>}
      </div>
      {archived > 0 && <p className="t3 ws-start-note">{archived === 1 ? 'One archived portfolio is' : `${archived} archived portfolios are`} listed in the portfolio menu, where it can be restored.</p>}
      {creating === 'account' && <AddAccount wallets={wallets} onClose={() => setCreating(null)} />}
      {creating === 'actual' && create && <CreatePortfolio onClose={() => setCreating(null)} create={create} />}
      {creating === 'paper' && createPaper && <CreatePaperPortfolio onClose={() => setCreating(null)} create={createPaper} />}
    </main>
  )
}

/** Whether the selected Actual portfolio's ledger has nothing to analyze yet: no holdings and no cash in its
 *  valuation. Any financial record (a trade, a deposit, a settlement, a declared opening) creates a cash or holding
 *  line, so a portfolio with history but no open positions, a fully closed one, or one with a legitimate zero cash
 *  balance is not empty and keeps its pages. What an empty portfolio is waiting for is decided by EmptyPortfolio. */
export function useEmptyActual(): boolean {
  const { snapshot: s } = useActiveWorkspace()
  const v = s.live?.valuation
  return s.summary.mode === 'actual' && !!v && v.holdings.length === 0 && v.cash.length === 0
}

type Sources = { state: 'loading' } | { state: 'error'; text: string } | { state: 'ready'; accounts: FinancialAccount[]; syncs: Map<string, AccountSync> }
/** What an empty Actual portfolio is waiting for, from its accounts and their authoritative synchronization state.
 *  Two reads (its accounts and `account-sync`), only in this state. An account that was never read, one whose read
 *  stopped, and one whose records didn't resolve to anything usable are each named; none is shown as an empty account. */
export type EmptyStage = 'loading' | 'error' | 'no_sources' | 'reading' | 'interrupted' | 'unread' | 'unusable' | 'no_activity' | 'awaiting_records'
export function emptyStage(src: Sources): EmptyStage {
  if (src.state !== 'ready') return src.state
  if (!src.accounts.length) return 'no_sources'
  const tracked = src.accounts.filter((a) => a.kind === 'public_wallet' || a.kind === 'authenticated_account')
  const syncs = tracked.map((a) => src.syncs.get(a.id))
  if (syncs.some((x) => x?.state === 'running' || x?.state === 'continuing')) return 'reading'
  if (syncs.some((x) => x?.state === 'interrupted' || x?.state === 'needs_attention')) return 'interrupted'
  if (syncs.some((x) => !x || x.state === 'never')) return 'unread'
  if (syncs.some((x) => x?.state === 'complete' && x.recordsStored > 0)) return 'unusable'
  if (tracked.length && tracked.length === src.accounts.length) return 'no_activity'
  return 'awaiting_records'
}

/** One account's line in an empty portfolio or Portfolio › Accounts. `retry` offers a read when nothing else will. */
export function syncLine(sync: AccountSync | undefined): { text: string; retry: 'read' | 'retry' | null } {
  if (!sync || sync.state === 'never') return { text: 'Not read yet', retry: 'read' }
  if (sync.state === 'running') return { text: 'Reading now…', retry: null }
  if (sync.state === 'continuing') return { text: `Reading history in the background${sync.currentComplete ? ' · current positions read' : ''}`, retry: null }
  if (sync.state === 'complete') return { text: `Synchronized ${sync.lastSuccessAt ? day(sync.lastSuccessAt) : ''}${sync.historyCoverage === 'bounded' ? ' · recent history only' : ''}`.trim(), retry: null }
  if (sync.state === 'needs_attention') return { text: 'The venue refused part of the records', retry: 'retry' }
  return { text: sync.currentComplete ? 'History interrupted · current positions read' : 'Interrupted', retry: 'retry' }
}

/** An Actual portfolio without records: what it is waiting for, and how to add records. */
export function EmptyPortfolio() {
  const nav = useNavigate()
  const location = useLocation()
  const { snapshot: s, create, refresh } = useActiveWorkspace()
  const archived = !!s.summary.archivedAt
  const owner = !!create && !archived
  const wallets = useConnectableWallets(owner)
  const [adding, setAdding] = useState<TxPreset | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [src, setSrc] = useState<Sources>({ state: 'loading' })
  const [tick, setTick] = useState(0)
  const [syncing, setSyncing] = useState<string | null>(null)
  const page = pageOf(location.pathname)
  const id = s.live?.portfolioId
  useEffect(() => {
    if (!id) return
    let on = true
    Promise.all([listAccounts(id), accountSync(id)])
      .then(([accounts, syncs]) => on && setSrc({ state: 'ready', accounts, syncs }), (e: unknown) => on && setSrc({ state: 'error', text: FAILURE_TEXT[failureKind(e)] }))
    return () => { on = false }
  }, [id, tick])
  useEffect(() => { const h = () => setTick((t) => t + 1); window.addEventListener(RECORDS_CHANGED, h); return () => window.removeEventListener(RECORDS_CHANGED, h) }, [])
  const stage = emptyStage(src)
  // While history is being read in the background, check again every 20 s (at most 15 times) and reload the figures.
  const polls = useRef(0)
  useEffect(() => {
    if (stage !== 'reading' || polls.current >= 15) return
    const t = setTimeout(() => { polls.current++; setTick((n) => n + 1); void refresh() }, 20_000)
    return () => clearTimeout(t)
  }, [stage, tick, refresh])
  const retry = async (a: FinancialAccount) => {
    if (syncing) return
    setSyncing(a.id)
    try { await syncAccount(a.id) } catch { /* the run's own status is read back below */ }
    setSyncing(null); setTick((n) => n + 1); void refresh()
  }
  const ready = src.state === 'ready' ? src : null
  const tracked = ready?.accounts.filter((a) => a.kind === 'public_wallet' || a.kind === 'authenticated_account') ?? []
  const n = ready?.accounts.length ?? 0
  const heading: Record<EmptyStage, [string, string]> = {
    loading: ['Add the first records', `${page} appears once this portfolio has records.`],
    error: ['Add the first records', `${page} appears once this portfolio has records.`],
    no_sources: ['Add the first account', `${page} appears once this portfolio has records. Add an account, or enter holdings yourself.`],
    reading: ['Reading investment history', `Scevia is reading ${n === 1 ? 'this account’s' : 'these accounts’'} records. ${page} appears as they arrive; you can leave this page.`],
    interrupted: ['Synchronization interrupted', `${n === 1 ? 'The account is' : 'The accounts are'} added, but reading records didn’t finish. Try again; nothing is added twice.`],
    unread: ['Records not read yet', `${n === 1 ? 'The account is' : 'The accounts are'} added, but ${n === 1 ? 'its' : 'their'} records haven’t been read. Read them now; nothing is added twice.`],
    unusable: ['Nothing to value yet', 'Records were read, but none matched a supported market and outcome, so there are no positions to show. They’re kept for review in Portfolio › Imports.'],
    no_activity: ['No investment activity yet', `${n === 1 ? 'The account has' : 'The accounts have'} no positions or trades. Scevia keeps tracking ${n === 1 ? 'it' : 'them'}; ${page} appears when activity does.`],
    awaiting_records: ['Waiting for the first records', `${n === 1 ? 'One account is' : `${n} accounts are`} in this portfolio, with no records yet. Add them from a file or by hand.`],
  }
  const [title, text] = archived ? ['Add the first records', 'This portfolio is archived. Restore it from the portfolio menu to add records.'] : heading[stage]
  return (
    <main className="ws-start" aria-labelledby="ws-empty-h">
      <section className="page-head">
        <div>
          <div className="caps"><span className="accent">{page}</span> · {s.summary.name}</div>
          <h1 id="ws-empty-h">{title}</h1>
          <p className="t2 lab-intro">{text}</p>
        </div>
      </section>
      {src.state === 'error' && <Callout tone="warn" icon="alert">This portfolio’s accounts couldn’t be read. {src.text} <button type="button" className="link" onClick={() => setTick((t) => t + 1)}>Try again</button></Callout>}
      {tracked.length > 0 && <ul className="aa-status-list" aria-label="Accounts">
        {tracked.map((a) => {
          const sync = ready!.syncs.get(a.id)
          const line = syncLine(sync)
          const text = sync?.state === 'complete' ? sync.recordsStored ? `${sync.recordsStored} records read, none usable yet` : `No activity found${sync.lastSuccessAt ? ` · checked ${day(sync.lastSuccessAt)}` : ''}` : line.text
          return <li key={a.id} className="aa-status">
            <PlatformBadge p={VENUE_OF[a.venue] ?? a.venue} size={20} /><span className="aa-status-t"><b>{a.label}</b><small className="t3">{text}</small></span>
            {owner && line.retry && <Button size="sm" icon="reset" disabled={syncing !== null} onClick={() => void retry(a)}>{syncing === a.id ? 'Reading…' : line.retry === 'read' ? 'Read records' : 'Try again'}</Button>}
          </li>
        })}
      </ul>}
      {owner && stage !== 'loading' && <section className="start-card start-hero" aria-labelledby="empty-add">
        <div className="start-ic"><Icon name="link" size={18} /></div>
        <h2 id="empty-add">{n ? 'Add another account' : 'Add an account'}</h2>
        <p className="t2">{wallets.length ? `${joinList(wallets.map((w) => WALLET_NAME[w]))} accounts are read automatically. ` : ''}Kalshi and other venues are added from a CSV file. Nothing is saved before you confirm.</p>
        <div className="row start-hero-actions">
          <Button variant={stage === 'no_sources' || stage === 'awaiting_records' ? 'primary' : undefined} icon="plus" onClick={() => setConnecting(true)}>Add account</Button>
          <Button variant="ghost" icon="download" onClick={() => nav('/portfolio/imports')}>Import CSV</Button>
          <Button variant="ghost" icon="edit" onClick={() => setAdding({ intent: 'holding' })}>Add holding</Button>
        </div>
      </section>}
      {adding && <AddTransaction preset={adding} onClose={() => setAdding(null)} />}
      {connecting && <AddAccount wallets={wallets} current={s.summary} onClose={() => setConnecting(false)} onManual={() => setAdding({ intent: 'holding' })} />}
    </main>
  )
}
function day(iso: string) { return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) }
