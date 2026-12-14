/* Portfolio selector, data status and the workspace gate.
   - PortfolioSelector (top bar chip): which portfolio is analyzed: your own (Actual), Paper (virtual capital) or the
     Sample (real markets, hypothetical holdings); archived portfolios are listed apart and can be restored. Its
     accounts with native denominations, and links to Portfolio management.
   - DataStatus (status pill beside it): each data stream's own freshness, a Refresh action and a link to Data
     coverage. There is no single "Live" light: the pill shows the least current of market, account and valuation.
   - WorkspaceGate: shows loading, unavailable and error states for a workspace without figures, instead of the page.
   Switching or refreshing never changes a scenario, a record or an input. */
import { useEffect, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { assetLabel } from '../lib/fx'
import { useReporting } from '../lib/reporting'
import { useMarketCatalog } from '../lib/marketContext'
import { FIXTURE_ID, MODE_LABEL, type WorkspaceSnapshot, type WorkspaceSummary } from '../data/workspace'
import { PLATFORM_NAME } from '../data/labels'
import { fmtDate } from '../lib/finance'
import { STATE_LABEL, STATE_TONE, STREAM_LABEL, ago, summaryState } from '../lib/freshness'
import { accountName } from '../lib/useWorkspace'
import { NO_WORKSPACE, hasData, isNoWorkspace, useActiveWorkspace } from '../lib/workspaceContext'
import { PortfolioStart, useEmptyActual } from './PortfolioStart'
import { Icon, type IconName } from './Icon'
import { Menu, Modal, useToast } from './overlays'
import { Button, Callout, Chip, PlatformBadge, cx } from './ui'
import { assetsNeedingRates } from '../data/venues'
import { FAILURE_TEXT, type FailureKind } from '../data/liveWorkspace'
import { VENUE_OF } from '../data/live/marketCatalog'
import { PAPER_FUNDING, paperIssues, type PaperFunding, type PaperInput } from '../data/live/paper'

const failureText = (reason: string | null) => (reason && reason in FAILURE_TEXT ? FAILURE_TEXT[reason as FailureKind] : 'Something went wrong while loading.')

export const PORTFOLIO_SECTIONS: { id: string; label: string; icon: IconName; sub: string }[] = [
  { id: 'accounts', label: 'Accounts', icon: 'db', sub: 'wallets and venue logins' },
  { id: 'sources', label: 'Sources', icon: 'link', sub: 'connections, CSV, manual' },
  { id: 'transactions', label: 'Transactions', icon: 'list', sub: 'records and decisions' },
  { id: 'imports', label: 'Imports & reconciliation', icon: 'download', sub: 'batches and review' },
  { id: 'coverage', label: 'Data coverage', icon: 'shield', sub: 'what figures are based on' },
]

/** Re-render every 30 s so relative times ("2 min ago") stay true without touching data. */
function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t) }, [])
  return now
}

/** For narrow screens: the data mode for Sample and Demo portfolios, otherwise the first word of the portfolio's
 *  own name. The full name is the button's accessible name and is shown in the menu. */
const shortName = (s: WorkspaceSnapshot) => (s.summary.id === NO_WORKSPACE ? (s.status === 'loading' ? 'Loading' : 'None') : s.summary.mode === 'actual' ? s.summary.name.split(/\s+/)[0] : MODE_LABEL[s.summary.mode])
/** The data mode next to the name when the name itself doesn't say it (names can be changed). */
const modeTag = (s: WorkspaceSnapshot) => (s.summary.archivedAt ? 'Archived' : s.summary.mode !== 'actual' && !s.summary.name.toLowerCase().includes(MODE_LABEL[s.summary.mode].toLowerCase()) ? MODE_LABEL[s.summary.mode] : null)

export function PortfolioSelector() {
  const nav = useNavigate()
  const { list, snapshot: s, select, create, createPaper, archive, restore } = useActiveWorkspace()
  const none = s.summary.id === NO_WORKSPACE
  const [creating, setCreating] = useState(false)
  const [creatingPaper, setCreatingPaper] = useState(false)
  const [lifecycle, setLifecycle] = useState<'archive' | 'restore' | null>(null)
  // Groups by kind, never by acquisition method: one portfolio can combine connected, imported and manual sources.
  // The authoritative Sample comes first in its group; a development fixture is labelled as one.
  const active = list.filter((x) => !x.archivedAt)
  const groups: { label: string; items: typeof list; empty?: string }[] = [
    // Groups the visitor can't fill (the public demo) are left out rather than shown with an action that would fail.
    { label: 'Portfolios', items: active.filter((x) => x.mode === 'actual'), empty: create ? 'None yet.' : undefined },
    { label: 'Paper portfolios', items: active.filter((x) => x.mode === 'paper'), empty: createPaper ? 'None yet.' : undefined },
    { label: active.some((x) => x.mode === 'fixture' && (x.id !== FIXTURE_ID || active.some((y) => y.mode === 'demo'))) ? 'Sample and development fixtures' : 'Sample', items: [...active.filter((x) => x.mode === 'demo'), ...active.filter((x) => x.mode === 'fixture')] },
    { label: 'Archived', items: list.filter((x) => x.archivedAt) },
  ]
  const canArchive = !!s.summary.capabilities?.archiveRestore && (s.summary.mode === 'actual' || s.summary.mode === 'paper')
  const icon = (m: WorkspaceSummary['mode']): IconName => (m === 'demo' ? 'spark' : m === 'fixture' ? 'flask' : m === 'paper' ? 'layers' : 'db')
  const item = (w: WorkspaceSummary, close: () => void) => {
    const on = w.id === s.summary.id
    return (
      <button key={w.id} type="button" role="menuitemradio" aria-checked={on} className={cx('menu-i ws-opt', on && 'on')} onClick={() => { close(); select(w.id) }}>
        <Icon name={icon(w.mode)} />
        <span className="ws-opt-t"><b>{w.name}</b><small className="t3">{w.blurb}</small></span>
        {w.archivedAt ? <small className="ws-mode">Archived</small> : w.mode === 'paper' && <small className="ws-mode">Paper</small>}
        {on && <Icon name="check" size={14} />}
      </button>
    )
  }
  return (<>
    <Menu label="Portfolio" width={360} trigger={(t) => (
      <button type="button" className={cx('chip accent chip-btn', s.summary.mode === 'paper' && 'is-paper')} aria-label={`Portfolio: ${none && s.status === 'loading' ? 'loading' : s.summary.name}${s.summary.mode === 'paper' ? ' (paper)' : ''}`} {...t}>
        {s.summary.mode === 'paper' && <Icon name="layers" size={12} />}
        <span className="chip-long"><span className="chip-name" title={s.summary.name}>{none && s.status === 'loading' ? 'Loading…' : s.summary.name}</span>{modeTag(s) && <span className="chip-mode">{modeTag(s)}</span>}</span><span className="chip-short">{shortName(s)}</span>
        {s.valuationAsOf && <span className="chip-date">as of {fmtDate(s.valuationAsOf.slice(0, 10))}</span>}
      </button>)}>
      {(close) => (<>
        {groups.filter((g) => g.items.length || g.empty).map((g, i) => (
          <div key={g.label} role="group" aria-label={g.label}>
            <div className={cx('menu-h', i > 0 && 'ws-sub')}>{g.label}</div>
            {g.items.length === 0 && <div className="menu-row t3 menu-note">{g.empty}</div>}
            {g.items.map((w) => item(w, close))}
          </div>
        ))}
        {(create || createPaper) && <div className="menu-sep" />}
        {create && <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); setCreating(true) }}><Icon name="plus" />Create portfolio</button>}
        {createPaper && <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); setCreatingPaper(true) }}><Icon name="layers" />Create paper portfolio</button>}
        {s.accounts.length > 0 && <>
          <div className="menu-sep" />
          <div className="menu-h">Accounts in {s.summary.name}</div>
          {s.accounts.map((a) => (
            <div className="menu-row acct-row" key={a.id}><span className="row"><PlatformBadge p={a.venue} size={18} /><span className="acct-name">{accountName(a.id, s.accounts)}</span></span><small className="t3">{PLATFORM_NAME[a.venue] ?? a.venue} {assetLabel(a.denomination)}</small></div>
          ))}
        </>}
        {!none && <>
          <div className="menu-sep" />
          <div className="menu-h">Manage portfolio</div>
          {PORTFOLIO_SECTIONS.map((x) => <button key={x.id} type="button" role="menuitem" className="menu-i" onClick={() => { close(); nav(`/portfolio/${x.id}`) }}><Icon name={x.icon} />{x.label}<small className="t3" style={{ marginLeft: 'auto' }}>{x.sub}</small></button>)}
        </>}
        {canArchive && (s.summary.archivedAt ? restore : archive) && <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); setLifecycle(s.summary.archivedAt ? 'restore' : 'archive') }}><Icon name={s.summary.archivedAt ? 'reset' : 'download'} />{s.summary.archivedAt ? 'Restore portfolio…' : 'Archive portfolio…'}</button>}
      </>)}
    </Menu>
    {creating && create && <CreatePortfolio onClose={() => setCreating(false)} create={create} />}
    {creatingPaper && createPaper && <CreatePaperPortfolio onClose={() => setCreatingPaper(false)} create={createPaper} />}
    {lifecycle && <ArchiveDialog action={lifecycle} name={s.summary.name} onClose={() => setLifecycle(null)} run={() => (lifecycle === 'archive' ? archive!(s.summary.id) : restore!(s.summary.id))} />}
  </>)
}

/** Archive or restore, confirmed first. Archiving keeps every record, scenario and replay; it stops background
 *  acquisition for the portfolio's own holdings and lists it under Archived. Nothing is deleted. */
function ArchiveDialog({ action, name, onClose, run }: { action: 'archive' | 'restore'; name: string; onClose: () => void; run: () => Promise<void> }) {
  const [state, setState] = useState<'idle' | 'saving' | 'failed'>('idle')
  const toast = useToast()
  const go = async () => {
    if (state === 'saving') return
    setState('saving')
    try { await run(); toast(action === 'archive' ? `Archived ${name}` : `Restored ${name}`); onClose() } catch { setState('failed') }
  }
  return (
    <Modal title={action === 'archive' ? `Archive ${name}?` : `Restore ${name}?`} onClose={onClose} width={460}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={state === 'saving'} onClick={() => void go()}>{state === 'saving' ? (action === 'archive' ? 'Archiving…' : 'Restoring…') : action === 'archive' ? 'Archive portfolio' : 'Restore portfolio'}</Button></>}>
      {action === 'archive' ? <p className="t2">The portfolio moves to Archived. Its records, saved scenarios and replays are kept and stay readable, and it no longer drives background tracking of its holdings. You can restore it at any time. Nothing is deleted.</p>
        : <p className="t2">The portfolio returns to your list and its holdings are tracked again.</p>}
      {state === 'failed' && <Callout tone="warn" icon="alert">That didn’t work. Nothing changed. Try again.</Callout>}
    </Modal>
  )
}

/** Paper portfolio: virtual native funding per venue and asset, from an inception date. Amounts are sent exactly as
 *  typed; the backend validates them. One client id per form makes a retry safe. */
export function CreatePaperPortfolio({ onClose, create }: { onClose: () => void; create: (i: PaperInput) => Promise<void> }) {
  const [name, setName] = useState('')
  const [inception, setInception] = useState(() => new Date().toISOString().slice(0, 10))
  const [rows, setRows] = useState<PaperFunding[]>([{ venue: 'kalshi', asset: 'USD', cash: '' }])
  const [clientId] = useState(() => crypto.randomUUID())
  const [state, setState] = useState<'idle' | 'saving' | 'failed'>('idle')
  const toast = useToast()
  const input: PaperInput = { name, clientId, inception: inception ? `${inception}T00:00:00.000Z` : '', funding: rows }
  const issues = paperIssues(input)
  const submit = async () => {
    if (issues.length || state === 'saving') return
    setState('saving')
    try { await create(input); toast(`Created ${name.trim()}`); onClose() } catch { setState('failed') }
  }
  const set = (i: number, patch: Partial<PaperFunding>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  return (
    <Modal title="Create paper portfolio" onClose={onClose} width={520}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!!issues.length || state === 'saving'} onClick={() => void submit()}>{state === 'saving' ? 'Creating…' : 'Create paper portfolio'}</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); void submit() }} className="paper-form">
        <label className="add-field"><span className="l">Name</span><input data-autofocus className="text-input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} aria-label="Paper portfolio name" /></label>
        <label className="add-field"><span className="l">Inception</span><input className="text-input" type="date" value={inception} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setInception(e.target.value)} aria-label="Inception date" /></label>
        <fieldset className="paper-funding"><legend className="l">Virtual funding</legend>
          {rows.map((r, i) => (
            <div className="row" key={i}>
              <select className="select" aria-label={`Venue ${i + 1}`} value={r.venue} onChange={(e) => set(i, { venue: e.target.value, asset: PAPER_FUNDING[e.target.value][0] })}>{Object.keys(PAPER_FUNDING).map((v) => <option key={v} value={v}>{PLATFORM_NAME[VENUE_OF[v] ?? v] ?? v[0].toUpperCase() + v.slice(1)}</option>)}</select>
              <select className="select" aria-label={`Asset ${i + 1}`} value={r.asset} onChange={(e) => set(i, { asset: e.target.value })}>{PAPER_FUNDING[r.venue].map((a) => <option key={a} value={a}>{assetLabel(a)}</option>)}</select>
              <input className="text-input" inputMode="decimal" maxLength={40} placeholder="Amount" aria-label={`Cash ${i + 1}`} value={r.cash} onChange={(e) => set(i, { cash: e.target.value.trim() })} />
              {rows.length > 1 && <button type="button" className="icon-btn" aria-label={`Remove funding ${i + 1}`} onClick={() => setRows((x) => x.filter((_, j) => j !== i))}><Icon name="x" size={14} /></button>}
            </div>))}
          {rows.length < 6 && <button type="button" className="link" onClick={() => setRows((r) => [...r, { venue: 'polymarket', asset: 'USDC', cash: '' }])}>Add funding</button>}
        </fieldset>
      </form>
      <p className="t3">Virtual capital in each venue’s own asset. Hypothetical trades use real markets with explicit fees, and never connect to a real account.</p>
      {issues.length > 0 && (name || rows.some((r) => r.cash)) && <ul className="t3 plain-list">{issues.map((x) => <li key={x}>{x}</li>)}</ul>}
      {state === 'failed' && <Callout tone="warn" icon="alert">The paper portfolio couldn’t be created. Trying again won’t create a duplicate.</Callout>}
    </Modal>
  )
}

/** Name a new portfolio. Its sources (wallets, accounts, CSV files, manual records) are added afterwards. */
export function CreatePortfolio({ onClose, create }: { onClose: () => void; create: (name: string) => Promise<unknown> }) {
  const [name, setName] = useState('')
  const [state, setState] = useState<'idle' | 'saving' | 'failed'>('idle')
  const toast = useToast()
  const submit = async () => {
    if (!name.trim() || state === 'saving') return
    setState('saving')
    try { await create(name.trim()); toast(`Created ${name.trim()}`); onClose() } catch { setState('failed') }
  }
  return (
    <Modal title="Create portfolio" onClose={onClose} width={440}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!name.trim() || state === 'saving'} onClick={() => void submit()}>{state === 'saving' ? 'Creating…' : 'Create portfolio'}</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <label className="add-field"><span className="l">Name</span><input data-autofocus className="text-input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} aria-label="Portfolio name" /></label>
      </form>
      <p className="t3">Add wallets, accounts, CSV files or manual records to it afterwards.</p>
      {state === 'failed' && <Callout tone="warn" icon="alert">The portfolio couldn’t be created. Try again.</Callout>}
    </Modal>
  )
}

export function DataStatus() {
  const nav = useNavigate()
  const toast = useToast()
  const { snapshot: s, refresh, lastRefresh } = useActiveWorkspace()
  const empty = useEmptyActual()
  const now = useNow()
  const state = s.status === 'loading' ? 'refreshing' : s.status === 'refreshing' ? 'refreshing' : s.status === 'unavailable' || s.status === 'error' ? 'disconnected' : summaryState(s.streams)
  const busy = s.status === 'loading' || s.status === 'refreshing'
  const failed = s.reason === 'refresh_failed' && !busy
  // With no portfolio data (none connected, or the Sample isn't provisioned) there is nothing to report: the status
  // pill is omitted rather than labelled as unavailable. Portfolio pages carry their own recovery.
  if (s.status === 'unavailable' && !s.data && !s.live) return null
  // An Actual portfolio without records has no data streams to qualify yet; its page says how to add records.
  if (empty) return null
  const doRefresh = async () => {
    const r = await refresh()
    if (r?.failed) toast('Couldn’t refresh. Showing the last data, not newly checked.', 'info')
    else if (r) toast(r.changed ? 'Updated with new data' : s.summary.mode === 'fixture' ? 'Checked. The sample portfolio has no new data' : 'Checked. No new data')
  }
  return (
    <Menu label="Data status" width={380} trigger={(t) => (
      <button type="button" className={cx('ds-pill', `tone-${failed ? 'warn' : STATE_TONE[state]}`)} aria-label={`Data status: ${failed ? 'Refresh failed' : STATE_LABEL[state]}`} {...t}>
        <span className={cx('ds-dot', busy && 'spin')} aria-hidden="true" /><span className="ds-text">{failed ? 'Refresh failed' : STATE_LABEL[state]}</span>
      </button>)}>
      {(close) => (<>
        <div className="menu-h"><span>Data status<small>{s.summary.name}{s.valuationAsOf ? `, valued as of ${fmtDate(s.valuationAsOf.slice(0, 10), { month: 'short', day: 'numeric', year: 'numeric' })}` : ''}</small></span></div>
        {s.streams.length === 0 && <div className="menu-row t3">{s.status === 'loading' ? 'Loading…' : 'No data to report.'}</div>}
        <ul className="ds-list" aria-label="Data streams">
          {s.streams.map((x) => (
            <li key={x.id} className="ds-row">
              <span className="ds-l">{STREAM_LABEL[x.id]}<small className="t3">{x.detail}</small></span>
              <span className="ds-r"><span className={cx('ds-state', `tone-${STATE_TONE[s.status === 'refreshing' && (x.id === 'market' || x.id === 'account') ? 'refreshing' : x.state]}`)}>{STATE_LABEL[s.status === 'refreshing' && (x.id === 'market' || x.id === 'account') ? 'refreshing' : x.state]}</span>
                {x.asOf && <small className="t3">{x.id === 'history' ? 'from' : 'as of'} {fmtDate(x.asOf.slice(0, 10), x.id === 'history' ? { month: 'short', day: 'numeric', year: 'numeric' } : undefined)}</small>}</span>
            </li>
          ))}
        </ul>
        {failed
          ? <div className="menu-row menu-note" role="status"><span className="stale">The last refresh failed {ago(lastRefresh?.at ?? null, now)}.</span> <span className="t3">Showing data from the previous successful check{s.checkedAt ? ` (${ago(s.checkedAt, now)})` : ''}; it isn’t newly synchronized.</span></div>
          : <div className="menu-row t3 menu-note">{s.checkedAt ? `Last checked ${ago(s.checkedAt, now)}${lastRefresh ? (lastRefresh.changed ? ', new data found' : ', no new data') : ''}.` : 'Not checked in this tab yet.'} Refreshing keeps your filters, selections and inputs.</div>}
        <div className="menu-sep" />
        <button type="button" role="menuitem" className="menu-i" disabled={busy || s.status === 'unavailable'} onClick={() => { void doRefresh() }}><Icon name="reset" />{busy ? 'Refreshing…' : failed ? 'Try again' : 'Refresh now'}</button>
        <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); nav('/portfolio/coverage') }}><Icon name="shield" />Data coverage<small className="t3" style={{ marginLeft: 'auto' }}>what figures are based on</small></button>
      </>)}
    </Menu>
  )
}

/** Shows the page only when the selected workspace has figures; otherwise its loading, unavailable or error state. */
export function WorkspaceGate({ children }: { children: ReactNode }) {
  const { snapshot: s, select, list } = useActiveWorkspace()
  const { pathname } = useLocation()
  const nav = useNavigate()
  // Scenario Lab needs no portfolio: building from scratch and historical replays use virtual capital only.
  if (hasData(s) || pathname.startsWith('/scenario-lab')) return <>{children}</>
  // No portfolio selected: the start state (create or connect, Paper, the Sample, or research in Scenario Lab).
  if (isNoWorkspace(s)) return <PortfolioStart />
  if (s.status === 'loading') return <div className="page-loading" aria-busy="true" aria-label={`Loading ${s.summary.name}`}><div className="skeleton" style={{ height: 240 }} /><div className="skeleton" style={{ height: 480 }} /></div>
  const demo = s.summary.mode === 'demo'
  // The owner's list couldn't be read: an error with a retry, never the start state or another workspace's data.
  if (s.summary.id === NO_WORKSPACE) return (
    <main className="ws-state" aria-labelledby="ws-state-h">
      <div className="ws-state-card">
        <div className="start-ic"><Icon name="info" size={18} /></div>
        <h1 id="ws-state-h">Your portfolios couldn’t be loaded</h1>
        <p className="t2" role="status">{failureText(s.reason)} Nothing has changed in your portfolios.</p>
        <div className="row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <Button variant="primary" icon="reset" onClick={() => select(NO_WORKSPACE)}>Try again</Button>
          <Button icon="flask" onClick={() => nav('/scenario-lab')}>Research in Scenario Lab</Button>
        </div>
      </div>
    </main>
  )
  return (
    <main className="ws-state" aria-labelledby="ws-state-h">
      <div className="ws-state-card">
        <div className="start-ic"><Icon name={demo ? 'spark' : 'info'} size={18} /></div>
        <h1 id="ws-state-h">{s.status === 'error' ? `${s.summary.name} couldn’t be loaded` : `${s.summary.name} isn’t available`}</h1>
        {demo ? <>
          {s.status === 'error' ? <p className="t2" role="status">{failureText(s.reason)}</p>
            : <p className="t2">{s.reason === 'sample_service_unavailable' ? 'The Sample portfolio holds hypothetical positions in real markets and runs on the Scevia service, which isn’t connected here.' : s.reason === 'authorized_demo_dataset_unavailable' ? 'The Sample portfolio holds hypothetical positions in real markets. Its approved market data isn’t available right now, so there are no figures to show.' : `The Sample portfolio isn’t available (${s.reason ?? 'unknown reason'}).`}</p>}
          <p className="t3">Nothing is substituted: fictional fixture data is never shown in its place. Your other portfolios, scenarios and settings are unchanged.</p>
        </> : <p className="t2">{s.status === 'error' ? `${failureText(s.reason)} Your other portfolios, scenarios and settings are unchanged.` : 'This portfolio has no data to show yet.'}</p>}
        <div className="row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          {list.some((x) => x.id === FIXTURE_ID) && s.summary.id !== FIXTURE_ID && <Button variant="primary" icon="flask" onClick={() => select(FIXTURE_ID)}>Open {list.find((x) => x.id === FIXTURE_ID)!.name}</Button>}
          <Button icon="reset" onClick={() => select(s.summary.id)}>Try again</Button>
        </div>
      </div>
    </main>
  )
}


/** The market data mode for Scenario Lab and Historical Replay, shown once in the page header: the catalog's own
 *  label (e.g. "Sample market data") when the catalog isn't live provider data, nothing when it is. */
export function MarketDataLabel() {
  const c = useMarketCatalog()
  return c.live ? null : <Chip tone="info">{c.label}</Chip>
}

/** Concise, state-specific data issues next to a figure: out-of-date sources and exchange rates that can't be used
 *  as is. Renders nothing when everything is current, so healthy dashboards carry no provenance strip; the details
 *  (sources, observation times, rates, providers) live in Data status, Data coverage and Settings › Rates in use.
 *  A held asset without a rate to USD makes converted totals partial; a missing USD to reporting-currency rate means
 *  values stay in USD. */
export function DataIssues({ denominations, stale = [] }: { denominations: string[]; stale?: { label: string; asOf: string }[] }) {
  const { currency, fx } = useReporting()
  const assets = assetsNeedingRates(denominations)
  const legs = [...assets.map((a) => fx.reference(a, 'USD')), ...(currency === 'USD' ? [] : [fx.reference('USD', currency)])]
  const issues = [
    ...stale.map((x) => `${x.label} data from ${fmtDate(x.asOf.slice(0, 10))}`),
    ...legs.filter((r) => r.rate == null && r.base !== 'USD').map((r) => `Partial total: no ${assetLabel(r.base)} to USD rate`),
    ...legs.filter((r) => r.rate == null && r.base === 'USD').map(() => `Shown in USD: no USD to ${currency} rate`),
    ...legs.filter((r) => r.rate != null && r.freshness === 'stale').map((r) => `${assetLabel(r.base)} to ${assetLabel(r.quote)} rate out of date`),
  ]
  if (issues.length === 0) return null
  return <div className="data-issues" role="status" aria-label="Data issues">{issues.map((x) => <span key={x} className="stale">{x}</span>)}</div>
}
