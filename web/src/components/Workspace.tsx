/* Portfolio selector, data status and the workspace gate.
   - PortfolioSelector (top bar chip): which portfolio is analyzed — Sample (fictional), Demo (real markets, virtual
     capital) or your own — its accounts with native denominations, and links to Portfolio management.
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
import { hasData, useActiveWorkspace } from '../lib/workspaceContext'
import { Icon, type IconName } from './Icon'
import { Menu, Modal, useToast } from './overlays'
import { Button, Callout, Chip, PlatformBadge, cx } from './ui'
import { assetsNeedingRates } from '../data/venues'
import { FAILURE_TEXT, type FailureKind } from '../data/liveWorkspace'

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
const shortName = (s: WorkspaceSnapshot) => (s.summary.mode === 'actual' ? s.summary.name.split(/\s+/)[0] : MODE_LABEL[s.summary.mode])
/** The data mode next to the name when the name itself doesn't say it (names can be changed). */
const modeTag = (s: WorkspaceSnapshot) => (s.summary.mode !== 'actual' && !s.summary.name.toLowerCase().includes(MODE_LABEL[s.summary.mode].toLowerCase()) ? MODE_LABEL[s.summary.mode] : null)

export function PortfolioSelector() {
  const nav = useNavigate()
  const { list, snapshot: s, select, create } = useActiveWorkspace()
  const [creating, setCreating] = useState(false)
  // Groups by kind, never by acquisition method: one portfolio can combine connected, imported and manual sources.
  const groups: { label: string; items: typeof list; empty?: string }[] = [
    { label: 'Portfolios', items: list.filter((x) => x.mode === 'actual'), empty: create ? 'None yet.' : 'Your own portfolios appear here once you have a Scevia account.' },
    { label: 'Paper portfolios', items: list.filter((x) => x.mode === 'paper') },
    { label: 'Demo', items: list.filter((x) => x.mode === 'demo') },
    { label: list.some((x) => x.mode === 'fixture' && x.id !== FIXTURE_ID) ? 'Sample and development fixtures' : 'Sample', items: list.filter((x) => x.mode === 'fixture') },
  ]
  const icon = (m: WorkspaceSummary['mode']): IconName => (m === 'demo' ? 'spark' : m === 'fixture' ? 'flask' : m === 'paper' ? 'layers' : 'db')
  const item = (w: WorkspaceSummary, close: () => void) => {
    const on = w.id === s.summary.id
    return (
      <button key={w.id} type="button" role="menuitemradio" aria-checked={on} className={cx('menu-i ws-opt', on && 'on')} onClick={() => { close(); select(w.id) }}>
        <Icon name={icon(w.mode)} />
        <span className="ws-opt-t"><b>{w.name}</b><small className="t3">{w.blurb}</small></span>
        {w.mode === 'paper' && <small className="ws-mode">Paper</small>}
        {on && <Icon name="check" size={14} />}
      </button>
    )
  }
  return (<>
    <Menu label="Portfolio" width={360} trigger={(t) => (
      <button type="button" className={cx('chip accent chip-btn', s.summary.mode === 'paper' && 'is-paper')} aria-label={`Portfolio: ${s.summary.name}${s.summary.mode === 'paper' ? ' (paper)' : ''}`} {...t}>
        {s.summary.mode === 'paper' && <Icon name="layers" size={12} />}
        <span className="chip-long">{s.summary.name}{modeTag(s) && <span className="chip-mode">{modeTag(s)}</span>}</span><span className="chip-short">{shortName(s)}</span>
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
        <div className="menu-sep" />
        <button type="button" role="menuitem" className="menu-i" disabled={!create} title={create ? undefined : 'Creating portfolios needs a Scevia account'} onClick={() => { close(); setCreating(true) }}><Icon name="plus" />Create portfolio{!create && <small className="t3" style={{ marginLeft: 'auto' }}>needs an account</small>}</button>
        <button type="button" role="menuitem" className="menu-i" disabled title="Paper portfolios need the paper portfolio service"><Icon name="layers" />Create paper portfolio<small className="t3" style={{ marginLeft: 'auto' }}>not available</small></button>
        {!list.some((x) => x.mode === 'demo' && x.id === s.summary.id) && list.some((x) => x.mode === 'demo') && <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); select(list.find((x) => x.mode === 'demo')!.id) }}><Icon name="spark" />Explore Demo</button>}
        {s.accounts.length > 0 && <>
          <div className="menu-sep" />
          <div className="menu-h">Accounts in {s.summary.name}</div>
          {s.accounts.map((a) => (
            <div className="menu-row acct-row" key={a.id}><span className="row"><PlatformBadge p={a.venue} size={18} /><span className="acct-name">{accountName(a.id, s.accounts)}</span></span><small className="t3">{PLATFORM_NAME[a.venue] ?? a.venue} {assetLabel(a.denomination)}</small></div>
          ))}
        </>}
        <div className="menu-sep" />
        <div className="menu-h">Manage portfolio</div>
        {PORTFOLIO_SECTIONS.map((x) => <button key={x.id} type="button" role="menuitem" className="menu-i" onClick={() => { close(); nav(`/portfolio/${x.id}`) }}><Icon name={x.icon} />{x.label}<small className="t3" style={{ marginLeft: 'auto' }}>{x.sub}</small></button>)}
      </>)}
    </Menu>
    {creating && create && <CreatePortfolio onClose={() => setCreating(false)} create={create} />}
  </>)
}

/** Name a new portfolio. Its sources (wallets, accounts, CSV files, manual records) are added afterwards. */
function CreatePortfolio({ onClose, create }: { onClose: () => void; create: (name: string) => Promise<void> }) {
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
  const now = useNow()
  const state = s.status === 'loading' ? 'refreshing' : s.status === 'refreshing' ? 'refreshing' : s.status === 'unavailable' || s.status === 'error' ? 'unavailable' : summaryState(s.streams)
  const busy = s.status === 'loading' || s.status === 'refreshing'
  const failed = s.reason === 'refresh_failed' && !busy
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
  // Scenario Lab needs no portfolio: building from scratch and historical replays use virtual capital only.
  if (hasData(s) || pathname.startsWith('/scenario-lab')) return <>{children}</>
  if (s.status === 'loading') return <div className="page-loading" aria-busy="true" aria-label={`Loading ${s.summary.name}`}><div className="skeleton" style={{ height: 240 }} /><div className="skeleton" style={{ height: 480 }} /></div>
  const demo = s.summary.mode === 'demo'
  return (
    <main className="ws-state" aria-labelledby="ws-state-h">
      <div className="ws-state-card">
        <div className="start-ic"><Icon name={demo ? 'spark' : 'info'} size={18} /></div>
        <h1 id="ws-state-h">{s.status === 'error' ? `${s.summary.name} couldn’t be loaded` : `${s.summary.name} isn’t available`}</h1>
        {demo ? <>
          {s.status === 'error' ? <p className="t2" role="status">{failureText(s.reason)}</p>
            : <p className="t2">The Demo portfolio tracks virtual capital in real, currently listed markets, using the same calculations as your own portfolios. It needs Scevia’s approved real-market data, which isn’t available right now, so there are no figures to show.</p>}
          <p className="t3">Nothing is substituted: the Sample portfolio’s fictional markets are never shown as the demo. Your Sample portfolio, scenarios and settings are unchanged.</p>
        </> : <p className="t2">{s.status === 'error' ? `${failureText(s.reason)} Your other portfolios, scenarios and settings are unchanged.` : 'This portfolio has no data to show yet.'}</p>}
        <div className="row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          {list.some((x) => x.id === FIXTURE_ID) && <Button variant="primary" icon="flask" onClick={() => select(FIXTURE_ID)}>Open Sample portfolio</Button>}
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
