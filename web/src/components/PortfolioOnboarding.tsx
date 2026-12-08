import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { backendRequest, FAILURE_TEXT, failureKind } from '../data/liveWorkspace'
import { DEMO_ID } from '../data/workspace'
import { NO_WORKSPACE, useActiveWorkspace } from '../lib/workspaceContext'
import { AddTransaction, RECORDS_CHANGED } from './AddTransaction'
import { Button, Callout, PlatformBadge } from './ui'
import { Icon } from './Icon'
import { Modal } from './overlays'
import { CreatePaperPortfolio, CreatePortfolio } from './Workspace'

const WALLETS = { polymarket: 'Polymarket', hyperliquid: 'Hyperliquid', jupiter: 'Jupiter' } as const
type Wallet = keyof typeof WALLETS
type Setup = 'manual' | 'paper' | 'connect'
type Capabilities = { portfolioModes?: string[]; profile?: string; sample?: { sourceConfigured?: boolean }; runtime?: { continuousAccountTrackingConfigured?: boolean } }

function availableWallets(product: Capabilities, providers: unknown): Wallet[] {
  if (product.profile !== 'local' || product.runtime?.continuousAccountTrackingConfigured !== true || !providers || typeof providers !== 'object') return []
  const data = providers as { items?: { providerCode: string; accountKinds?: string[]; liveAccess?: string }[]; marketData?: { providerCode: string; actualAccountTracking?: boolean }[]; jupiterPrediction?: { walletTracking?: string } }
  const poly = Array.isArray(data.items) && data.items.some((p) => p?.providerCode === 'polymarket' && p.liveAccess === 'enabled' && p.accountKinds?.includes('public_wallet'))
  const hyper = Array.isArray(data.marketData) && data.marketData.some((p) => p?.providerCode === 'hyperliquid' && p.actualAccountTracking === true)
  const jupiter = typeof data.jupiterPrediction?.walletTracking === 'string' && data.jupiterPrediction.walletTracking.startsWith('positions,')
  return [...(poly ? ['polymarket'] as const : []), ...(hyper ? ['hyperliquid'] as const : []), ...(jupiter ? ['jupiter'] as const : [])]
}

function useSetupCapabilities(enabled: boolean) {
  const [state, setState] = useState<{ product: Capabilities; wallets: Wallet[] } | 'error' | null>(null)
  useEffect(() => {
    if (!enabled) return
    let active = true
    Promise.all([backendRequest('product-capabilities'), backendRequest('providers').catch(() => null)]).then(([raw, providers]) => {
      if (!active) return
      const product = raw as Capabilities
      setState(Array.isArray(product?.portfolioModes) ? { product, wallets: availableWallets(product, providers) } : 'error')
    }, () => { if (active) setState('error') })
    return () => { active = false }
  }, [enabled])
  return enabled ? state : null
}

export function PortfolioOnboarding({ section }: { section: 'Overview' | 'Analytics' | 'Risk' | 'Portfolio' }) {
  const { access, list, snapshot, select, create, createPaper, refresh } = useActiveWorkspace()
  const nav = useNavigate()
  const ready = access === 'authenticated'
  const caps = useSetupCapabilities(ready)
  const usable = caps && caps !== 'error' ? caps : null
  const [setup, setSetup] = useState<Setup | null>(null)
  const [open, setOpen] = useState(false)
  const emptyActual = snapshot.summary.id !== NO_WORKSPACE && snapshot.summary.mode === 'actual'
  const existing = list.find((p) => !p.archivedAt && (p.mode === 'actual' || p.mode === 'paper'))
  const begin = (method: Setup) => {
    if (method !== 'paper' && emptyActual) setOpen(true)
    setSetup(method)
  }
  const finish = () => { setOpen(false); setSetup(null); nav('/overview') }
  const title = emptyActual ? 'Add your first holdings'
    : section === 'Analytics' ? 'Portfolio analytics'
    : section === 'Risk' ? 'Understand your portfolio risk' : 'Add your first portfolio'
  return <main className="ws-state" aria-labelledby="onboarding-title">
    <div className={section === 'Overview' || section === 'Portfolio' ? 'ws-state-card onboarding-overview' : 'ws-state-card'}>
      <h1 id="onboarding-title">{title}</h1>
      <p className="t2">{section === 'Analytics' ? 'Create or connect a portfolio to see performance, attribution and trading research.'
        : section === 'Risk' ? 'Add positions to see market, event and liquidity exposure.'
          : 'Track your positions across prediction markets in one place.'}</p>
      {access === 'loading' && <p className="t3" role="status">Checking your portfolios…</p>}
      {access === 'signed-out' && <p className="t2">Sign in to add a portfolio or explore the Sample.</p>}
      {(access === 'unavailable' || caps === 'error') && <Callout tone="warn">Portfolio setup couldn’t load. <Button size="sm" onClick={() => window.location.reload()}>Try again</Button></Callout>}
      {ready && !caps && <p role="status" className="t3">Checking portfolio setup options…</p>}
      {usable && (section === 'Overview' || section === 'Portfolio' ? <div className="start-grid onboarding-methods">
        {usable.product.portfolioModes?.includes('actual') && create && <>
          {!!usable.wallets.length && <section className="start-card">
            <Icon name="link" /><h2>Connect an account</h2>
            <p className="t2">Import your positions and track them automatically with read-only access.</p>
            <div className="row">{usable.wallets.map((wallet) => <PlatformBadge key={wallet} p={wallet === 'polymarket' ? 'pm' : wallet} size={18} />)}</div>
            <Button onClick={() => begin('connect')}>Connect an account</Button>
          </section>}
          <section className="start-card"><Icon name="edit" /><h2>Add holdings manually</h2>
            <p className="t2">Enter your existing positions and track them from today.</p>
            <Button variant="primary" onClick={() => begin('manual')}>Add holdings manually</Button>
          </section>
        </>}
        {usable.product.portfolioModes?.includes('paper') && createPaper && <section className="start-card"><Icon name="layers" /><h2>Create a paper portfolio</h2>
          <p className="t2">Explore the markets with virtual capital.</p>
          <Button onClick={() => begin('paper')}>Create a paper portfolio</Button>
        </section>}
      </div> : <Button variant="primary" onClick={() => nav('/overview')}>Add portfolio</Button>)}
      <div className="row" style={{ flexWrap: 'wrap', gap: 'var(--space-2)' }}>
        {usable?.product.sample?.sourceConfigured && <Button variant="ghost" onClick={() => { select(DEMO_ID); nav('/overview') }}>Explore sample portfolio</Button>}
        {existing && !emptyActual && <Button variant="ghost" onClick={() => { select(existing.id); nav('/overview') }}>Open {existing.name}</Button>}
      </div>
      {!ready && <div className="row" style={{ flexWrap: 'wrap', gap: 'var(--space-3)' }}>
        <Link to="/scenario-lab" className="link">Try a scenario example</Link>
        <Link to="/scenario-lab/replay" className="link">Try a replay example</Link>
      </div>}
    </div>
    {/* The first-record modal opens on the created portfolio from the route, after its owner-scoped load. */}
    {setup === 'manual' && !open && create && <CreatePortfolio onClose={() => setSetup(null)} create={async (name) => { await create(name); nav('/overview?setup=holding') }} />}
    {setup === 'connect' && !open && create && <CreatePortfolio onClose={() => setSetup(null)} create={async (name) => { await create(name); nav('/overview?setup=connect') }} />}
    {setup === 'paper' && createPaper && <CreatePaperPortfolio onClose={() => setSetup(null)} create={async (input) => { await createPaper(input); nav('/overview') }} />}
    {open && setup === 'manual' && <AddTransaction preset={{ intent: 'holding' }} onClose={finish} />}
    {open && setup === 'connect' && !!usable?.wallets.length && <ConnectWallet portfolioId={snapshot.live!.portfolioId} wallets={usable.wallets} onClose={finish} onSaved={async () => { await refresh(); finish() }} />}
  </main>
}

export function ContinuePortfolioSetup({ method, onClose }: { method: string; onClose: () => void }) {
  const { access, snapshot, refresh } = useActiveWorkspace()
  const caps = useSetupCapabilities(access === 'authenticated' && method === 'connect')
  if (access !== 'authenticated' || !snapshot.live || snapshot.summary.mode !== 'actual' || snapshot.summary.archivedAt) return null
  if (method === 'holding') return <AddTransaction preset={{ intent: 'holding' }} onClose={onClose} />
  if (method !== 'connect') return null
  if (!caps) return <p role="status">Checking wallet tracking support…</p>
  if (caps === 'error' || !caps.wallets.length) return <Callout tone="warn">No wallet connection is available. <Button onClick={onClose}>Continue to Overview</Button></Callout>
  return <ConnectWallet portfolioId={snapshot.live.portfolioId} wallets={caps.wallets} onClose={onClose} onSaved={async () => { await refresh(); onClose() }} />
}

function ConnectWallet({ portfolioId, wallets, onClose, onSaved }: { portfolioId: string; wallets: Wallet[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const [venue, setVenue] = useState(wallets[0])
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const valid = wallets.includes(venue) && (venue === 'jupiter' ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address.trim()) : /^0x[0-9a-f]{40}$/i.test(address.trim()))
  async function connect() {
    if (!valid || busy) return
    setBusy(true)
    setError('')
    try {
      await backendRequest(`portfolios/${encodeURIComponent(portfolioId)}/sources/${venue}`, { walletAddress: address.trim() })
      window.dispatchEvent(new Event(RECORDS_CHANGED))
      await onSaved()
    } catch (e) { setError(FAILURE_TEXT[failureKind(e)]); setBusy(false) }
  }
  return <Modal title="Track a public wallet" onClose={() => { if (!busy) onClose() }} footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!valid || busy} onClick={() => void connect()}>{busy ? 'Connecting…' : 'Connect wallet'}</Button></>}>
    <p className="t2">Tracking is read-only. Use the public address that holds your positions.</p>
    <label className="add-field">Provider<select className="select" value={venue} onChange={(e) => setVenue(e.target.value as Wallet)}>{wallets.map((w) => <option key={w} value={w}>{WALLETS[w]}</option>)}</select></label>
    <label className="add-field">Public wallet address<input className="text-input" autoComplete="off" value={address} onChange={(e) => setAddress(e.target.value)} /></label>
    {error && <Callout tone="warn">{error}</Callout>}
  </Modal>
}
