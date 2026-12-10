/* First use inside the shell: two independent journeys, no wizard.
   - PortfolioStart (no portfolio selected): track your own portfolio (create, then connect, import or add records),
     a Paper portfolio, the labelled Sample, or research in Scenario Lab without any portfolio. A public read-only
     visitor is offered only what works there (the Sample and Scenario Lab).
   - EmptyPortfolio (an Actual portfolio without records yet): the ways to add its first records. Never a zero-filled
     dashboard.
   - ConnectWallet: a read-only public wallet on a venue this environment has authorized, then its first sync. A failed
     sync is stated with a retry; it is never reported as connected data.
   Nothing here creates records, initializes the Sample or changes a scenario on its own. */
import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { DEMO_ID } from '../data/workspace'
import { FAILURE_TEXT, failureKind } from '../data/liveWorkspace'
import { WALLET_NAME, availableWallets, registerWallet, syncAccount, validAddress, type RegisteredWallet, type SyncResult, type WalletVenue } from '../data/live/sources'
import { VENUE_OF } from '../data/live/marketCatalog'
import { useActiveWorkspace } from '../lib/workspaceContext'
import { joinList } from '../lib/text'
import { AddTransaction, RECORDS_CHANGED, type TxPreset } from './AddTransaction'
import { Icon } from './Icon'
import { Modal, useToast } from './overlays'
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
  const [creating, setCreating] = useState<'actual' | 'paper' | null>(null)
  const page = pageOf(pathname)
  const owner = !!create
  const sample = list.some((x) => x.id === DEMO_ID)
  // Archived portfolios still exist; they are reached from the portfolio menu and are never opened automatically.
  const archived = list.filter((x) => (x.mode === 'actual' || x.mode === 'paper') && x.archivedAt).length
  return (
    <main className="ws-start" aria-labelledby="ws-start-h">
      <section className="page-head">
        <div>
          <div className="caps"><span className="accent">{page}</span></div>
          <h1 id="ws-start-h">{owner ? 'Start with a portfolio, or research without one' : 'Explore Scevia'}</h1>
          <p className="t2 lab-intro">{owner
            ? `${page} analyzes a portfolio’s records. Add your own, try a paper portfolio, look around the Sample, or go straight to Scenario Lab.`
            : `${page} analyzes a portfolio’s records. Look around the Sample portfolio, or research hypothetical portfolios in Scenario Lab.`}</p>
        </div>
      </section>
      <div className={cx('start-grid', owner && 'four')}>
        {owner && <section className="start-card" aria-labelledby="start-track">
          <div className="start-ic"><Icon name="db" size={18} /></div>
          <h2 id="start-track">Track your portfolio</h2>
          <p className="t2">Create a portfolio, then add its records: a read-only public wallet where available, a CSV file, or holdings and transactions you enter.</p>
          <Button variant="primary" icon="plus" onClick={() => setCreating('actual')}>Create portfolio</Button>
        </section>}
        {owner && createPaper && <section className="start-card" aria-labelledby="start-paper">
          <div className="start-ic"><Icon name="layers" size={18} /></div>
          <h2 id="start-paper">Paper portfolio</h2>
          <p className="t2">Virtual funding on real markets, tracked forward from a date you choose. It never joins your actual figures.</p>
          <Button icon="layers" onClick={() => setCreating('paper')}>Create paper portfolio</Button>
        </section>}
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
      </div>
      {archived > 0 && <p className="t3 ws-start-note">{archived === 1 ? 'One archived portfolio is' : `${archived} archived portfolios are`} listed in the portfolio menu, where it can be restored.</p>}
      {creating === 'actual' && create && <CreatePortfolio onClose={() => setCreating(null)} create={create} />}
      {creating === 'paper' && createPaper && <CreatePaperPortfolio onClose={() => setCreating(null)} create={createPaper} />}
    </main>
  )
}

/** Whether the selected Actual portfolio has nothing to analyze yet: no holdings and no cash in its valuation. */
export function useEmptyActual(): boolean {
  const { snapshot: s } = useActiveWorkspace()
  const v = s.live?.valuation
  return s.summary.mode === 'actual' && !!v && v.holdings.length === 0 && v.cash.length === 0
}

/** An Actual portfolio without records: how to add its first ones, on Overview, Analytics and Risk. */
export function EmptyPortfolio() {
  const nav = useNavigate()
  const { pathname } = useLocation()
  const { snapshot: s, create } = useActiveWorkspace()
  const wallets = useConnectableWallets(!!create && !s.summary.archivedAt)
  const [adding, setAdding] = useState<TxPreset | null>(null)
  const [connecting, setConnecting] = useState(false)
  const page = pageOf(pathname)
  const accounts = s.summary.accountCount ?? 0
  const archived = !!s.summary.archivedAt
  return (
    <main className="ws-start" aria-labelledby="ws-empty-h">
      <section className="page-head">
        <div>
          <div className="caps"><span className="accent">{page}</span> · {s.summary.name}</div>
          <h1 id="ws-empty-h">{accounts > 0 ? 'Waiting for the first records' : 'Add the first records'}</h1>
          <p className="t2 lab-intro">{archived ? 'This portfolio is archived. Restore it from the portfolio menu to add records.'
            : accounts > 0 ? `${accounts === 1 ? 'One account is' : `${accounts} accounts are`} in this portfolio, with no holdings or cash recorded yet. ${page} appears once records arrive.`
              : `${page} appears once this portfolio has records. Choose how to add them; you can combine methods later.`}</p>
        </div>
      </section>
      {!archived && <div className={cx('start-grid', wallets.length > 0 && 'three')}>
        {wallets.length > 0 && <section className="start-card" aria-labelledby="empty-wallet">
          <div className="start-ic"><Icon name="link" size={18} /></div>
          <h2 id="empty-wallet">Connect a public wallet</h2>
          <p className="t2">Read-only tracking of a public address on {joinList(wallets.map((w) => WALLET_NAME[w]))}. Scevia never asks for a private key or seed phrase.</p>
          <Button variant="primary" icon="link" onClick={() => setConnecting(true)}>Connect wallet</Button>
        </section>}
        <section className="start-card" aria-labelledby="empty-import">
          <div className="start-ic"><Icon name="download" size={18} /></div>
          <h2 id="empty-import">Import a CSV file</h2>
          <p className="t2">Preview the file’s rows and issues, then confirm. Nothing is saved before you confirm.</p>
          <Button variant={wallets.length ? undefined : 'primary'} icon="download" onClick={() => nav('/portfolio/imports')}>Import CSV</Button>
        </section>
        <section className="start-card" aria-labelledby="empty-manual">
          <div className="start-ic"><Icon name="plus" size={18} /></div>
          <h2 id="empty-manual">Enter records</h2>
          <p className="t2">Add a current holding, or <button type="button" className="link" onClick={() => setAdding({ intent: 'transaction' })}>record a transaction</button> (buy, sell, deposit, withdrawal or fee). Each is reviewed before it’s saved.</p>
          <Button icon="plus" onClick={() => setAdding({ intent: 'holding' })}>Add holding</Button>
        </section>
      </div>}
      {adding && <AddTransaction preset={adding} onClose={() => setAdding(null)} />}
      {connecting && s.live && <ConnectWallet portfolioId={s.live.portfolioId} wallets={wallets} onClose={() => setConnecting(false)} />}
    </main>
  )
}

type Step = { state: 'idle' } | { state: 'registering' } | { state: 'syncing'; account: RegisteredWallet } | { state: 'synced'; account: RegisteredWallet; result: SyncResult }
  | { state: 'sync_failed'; account: RegisteredWallet; text: string } | { state: 'failed'; text: string }

/** Registers a read-only public wallet, then runs its first bounded sync. Each step reports its own outcome. */
export function ConnectWallet({ portfolioId, wallets, onClose }: { portfolioId: string; wallets: WalletVenue[]; onClose: () => void }) {
  const { refresh } = useActiveWorkspace()
  const toast = useToast()
  const [venue, setVenue] = useState<WalletVenue>(wallets[0])
  const [address, setAddress] = useState('')
  const [step, setStep] = useState<Step>({ state: 'idle' })
  const busy = step.state === 'registering' || step.state === 'syncing'
  const valid = validAddress(venue, address)
  const sync = async (account: RegisteredWallet) => {
    setStep({ state: 'syncing', account })
    try {
      const result = await syncAccount(account.id)
      window.dispatchEvent(new Event(RECORDS_CHANGED))
      if (result.status === 'failed') { setStep({ state: 'sync_failed', account, text: 'The venue didn’t return this wallet’s records.' }); return }
      setStep({ state: 'synced', account, result })
      void refresh()
    } catch (e) { setStep({ state: 'sync_failed', account, text: FAILURE_TEXT[failureKind(e)] }) }
  }
  const connect = async () => {
    if (!valid || busy) return
    setStep({ state: 'registering' })
    try {
      const account = await registerWallet(portfolioId, venue, address)
      window.dispatchEvent(new Event(RECORDS_CHANGED))
      await sync(account)
    } catch (e) { setStep({ state: 'failed', text: FAILURE_TEXT[failureKind(e)] }) }
  }
  const done = step.state === 'synced'
  const finish = () => { if (done) toast(`Connected ${step.account.label}`); onClose() }
  return (
    <Modal title="Connect a public wallet" onClose={() => { if (!busy) finish() }} width={480}
      footer={done ? <Button variant="primary" onClick={finish}>Done</Button>
        : step.state === 'sync_failed' ? <><Button variant="ghost" onClick={onClose}>Close</Button><Button variant="primary" icon="reset" onClick={() => void sync(step.account)}>Try sync again</Button></>
          : <><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!valid || busy} onClick={() => void connect()}>{step.state === 'registering' ? 'Connecting…' : step.state === 'syncing' ? 'Syncing…' : 'Connect wallet'}</Button></>}>
      {step.state === 'synced' || step.state === 'sync_failed' || step.state === 'syncing' ? <>
        <p className="t2 row"><PlatformBadge p={VENUE_OF[venue] ?? venue} size={18} /> <b>{step.account.label}</b>{step.account.alreadyRegistered && <small className="t3">already in this portfolio</small>}</p>
        {step.state === 'syncing' && <p className="t3" role="status" aria-busy="true">Reading this wallet’s records from {WALLET_NAME[venue]}…</p>}
        {step.state === 'synced' && <p className="t2" role="status">{step.result.persisted > 0 ? `${step.result.persisted} record${step.result.persisted === 1 ? '' : 's'} received.` : 'No new records found for this wallet.'}{step.result.status === 'partial' ? ' Some records couldn’t be read yet; they’re retried on the next sync.' : ''}{step.result.unresolved > 0 ? ` ${step.result.unresolved} need review in Imports & reconciliation.` : ''}</p>}
        {step.state === 'sync_failed' && <Callout tone="warn" icon="alert">The wallet is added, but its first sync didn’t complete. {step.text} It has no records until a sync succeeds.</Callout>}
      </> : <form onSubmit={(e) => { e.preventDefault(); void connect() }} className="paper-form">
        <p className="t2">Tracking is read-only: Scevia reads the public address that holds your positions. It never asks for a private key, seed phrase or trading access.</p>
        <label className="add-field"><span className="l">Venue</span>
          <select className="select" value={venue} disabled={busy} onChange={(e) => setVenue(e.target.value as WalletVenue)} aria-label="Venue">{wallets.map((w) => <option key={w} value={w}>{WALLET_NAME[w]}</option>)}</select></label>
        <label className="add-field"><span className="l">Public wallet address</span>
          <input data-autofocus className="text-input mono" autoComplete="off" spellCheck={false} maxLength={64} value={address} disabled={busy} aria-invalid={!!address && !valid} aria-label="Public wallet address"
            placeholder={venue === 'jupiter' ? 'Solana address' : '0x…'} onChange={(e) => setAddress(e.target.value)} /></label>
        {!!address && !valid && <small className="loss">Enter a {venue === 'jupiter' ? 'Solana' : '0x'} public address.</small>}
        {step.state === 'failed' && <Callout tone="warn" icon="alert">The wallet wasn’t added. {step.text}</Callout>}
      </form>}
    </Modal>
  )
}
