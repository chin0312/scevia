/* Notification centre (bell). All / Unread, a category filter, per-notification read state, mark all read, and a link
   to the notification preferences in Settings. Opening a notification marks only that one as read. */
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CATEGORY_LABEL, deriveNotifications, type NotifCategory, type Notif } from '../lib/notifications'
import { useSettings } from '../lib/settings'
import { useSessionState } from '../lib/useSessionState'
import { WORKSPACE_EVENT, readLocalEvents, useWorkspaceSnapshot } from '../lib/useWorkspace'
import { useActiveWorkspace } from '../lib/workspaceContext'
import { useFinanceCtx } from '../lib/financeContext'
import { scopedKey } from '../lib/storage'
import { useDetails } from './details'
import { Icon } from './Icon'
import { Menu } from './overlays'
import { cx } from './ui'
import { listInbox, markInboxRead, type InboxItem } from '../data/live/notifications'
import { FAILURE_TEXT, failureKind } from '../data/liveWorkspace'

const ago = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

/** A backend inbox item as a notification. Wording states only what the backend recorded; the schedule hint is a
    catalog date, not a verified resolution. */
function fromInbox(i: InboxItem): Notif {
  const base = { id: i.id, at: i.occurredAt, origin: 'backend' as const }
  switch (i.kind) {
    case 'sync_failed': return { ...base, category: 'sources', title: 'An account sync failed', body: 'The latest sync of a connected account didn’t complete. Its records may be out of date.', icon: 'alert', tone: 'loss', scope: 'account', to: '/portfolio/sources' }
    case 'reconciliation_required': return { ...base, category: 'imports', title: 'Records need reconciliation', body: 'The latest sync left records it couldn’t resolve.', icon: 'list', tone: 'warn', scope: 'account', to: '/portfolio/coverage' }
    case 'upcoming_resolution_schedule_hint': return { ...base, category: 'resolutions', title: 'A held market is scheduled to resolve within 7 days', body: 'From the event catalog’s schedule, not a verified resolution time.', icon: 'cal', tone: 'accent', scope: 'event', to: '/risk#calendar' }
    default: return { ...base, category: 'data', title: 'Portfolio notice', body: i.rawKind.replaceAll('_', ' '), icon: 'info', tone: 'accent', scope: 'portfolio' }
  }
}

/** The selected backend portfolio's inbox items. Read state is the backend's; marking read is per item, never owner-wide. */
function useBackendInbox(portfolioId: string | null) {
  const [st, setSt] = useState<{ key: string; items: InboxItem[]; error: string | null } | null>(null)
  const [tick, setTick] = useState(0)
  const [marked, setMarked] = useState<string[]>([])
  const key = `${portfolioId}|${tick}`
  useEffect(() => {
    if (!portfolioId) return
    let on = true
    listInbox().then((p) => on && setSt({ key, items: p.items.filter((i) => i.portfolioId === portfolioId), error: null }), (e) => on && setSt({ key, items: [], error: FAILURE_TEXT[failureKind(e)] }))
    return () => { on = false }
  }, [key, portfolioId])
  const cur = st && st.key === key ? st : null
  const markRead = (ids: string[]) => {
    const mine = new Set(cur?.items.map((i) => i.id))
    const todo = ids.filter((id) => mine.has(id))
    setMarked((m) => [...new Set([...m, ...todo])])
    Promise.allSettled(todo.map((id) => markInboxRead(id))).then((r) => { if (r.some((x) => x.status === 'rejected')) { setMarked((m) => m.filter((id) => !todo.includes(id))); setTick((t) => t + 1) } })
  }
  return { loading: !!portfolioId && !cur, error: cur?.error ?? null, items: cur?.items ?? [], marked: new Set(marked), markRead, retry: () => setTick((t) => t + 1) }
}

export function useNotificationsList() {
  const { settings } = useSettings()
  const ws = useWorkspaceSnapshot()
  const [local, setLocal] = useState(readLocalEvents)
  useEffect(() => { const on = () => setLocal(readLocalEvents()); window.addEventListener(WORKSPACE_EVENT, on); return () => window.removeEventListener(WORKSPACE_EVENT, on) }, [])
  // Notifications belong to the portfolio they describe: the sample's derived and local events only show for it.
  const { snapshot } = useActiveWorkspace(), mode = snapshot.summary.mode, origin = snapshot.summary.name
  const backendId = snapshot.live?.portfolioId ?? null
  const inbox = useBackendInbox(backendId)
  const { F, hasPortfolio } = useFinanceCtx()
  const list = useMemo(() => (hasPortfolio ? deriveNotifications(F, settings, ws.records, local, new Set(ws.batches.map((b) => b.id))) : []), [F, hasPortfolio, settings, ws.records, ws.batches, local])
  const [read, setRead] = useSessionState<string[]>(scopedKey('scevia-notif-read', snapshot.summary.id), [], (v) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null))
  const readSet = new Set(read)
  const markRead = (ids: string[]) => setRead((r) => [...new Set([...r, ...ids])].slice(-500))
  if (backendId) {
    const blist = inbox.items.map(fromInbox), readIds = new Set([...inbox.items.filter((i) => i.readAt).map((i) => i.id), ...inbox.marked])
    return { mode, origin, hasPortfolio: true, list: blist, isRead: (n: Notif) => readIds.has(n.id), markRead: inbox.markRead, unread: blist.filter((n) => !readIds.has(n.id)).length, loading: inbox.loading, error: inbox.error, retry: inbox.retry }
  }
  return { mode, origin, hasPortfolio, list, isRead: (n: Notif) => readSet.has(n.id), markRead, unread: list.filter((n) => !readSet.has(n.id)).length, loading: false, error: null as string | null, retry: () => {} }
}

export function NotificationCentre() {
  const nav = useNavigate()
  const details = useDetails()
  const { open: openSettings } = useSettings()
  const { list, isRead, markRead, unread, origin, hasPortfolio, loading, error, retry } = useNotificationsList()
  const [show, setShow] = useState<'All' | 'Unread'>('All')
  const [cat, setCat] = useState<NotifCategory | 'all'>('all')
  const cats = [...new Set(list.map((n) => n.category))]
  const shown = list.filter((n) => (show === 'All' || !isRead(n)) && (cat === 'all' || n.category === cat))
  return (
    <Menu label="Notifications" width={400} trigger={(t) => <button type="button" className={cx('icon-btn', unread > 0 && 'has-badge')} aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} {...t}><Icon name="bell" size={18} />{unread > 0 && <span className="badge" />}</button>}>
      {(close) => (<>
        <div className="menu-h">Notifications <button type="button" role="menuitem" className="link" onClick={() => markRead(list.map((n) => n.id))} disabled={!unread}>{unread ? 'Mark all read' : 'All read'}</button></div>
        <div className="notif-filters">
          <div className="seg" role="group" aria-label="Show">{(['All', 'Unread'] as const).map((o) => <button key={o} type="button" role="menuitemradio" aria-checked={show === o} className={cx(show === o && 'on')} onClick={() => setShow(o)}>{o}{o === 'Unread' && unread ? ` (${unread})` : ''}</button>)}</div>
          {cats.length > 1 && <select className="select" aria-label="Notification category" value={cat} onChange={(e) => setCat(e.target.value as NotifCategory | 'all')}><option value="all">All categories</option>{cats.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</select>}
        </div>
        <div className="notif-list">
          {loading && <div className="menu-row"><div className="skeleton" style={{ height: 48 }} /></div>}
          {error && <div className="menu-row" role="status">Notifications couldn’t be loaded. {error} <button type="button" role="menuitem" className="link" onClick={retry}>Try again</button></div>}
          {!loading && !error && shown.length === 0 && <div className="menu-row t3">{list.length === 0 ? (hasPortfolio ? 'No notifications with your current preferences.' : 'No notifications for this portfolio.') : show === 'Unread' ? 'You’re all caught up.' : 'Nothing in this category.'}</div>}
          {shown.map((n) => (
            <div key={n.id} className={cx('notif-item', !isRead(n) && 'unread')}>
              <button type="button" role="menuitem" className="menu-i notif" onClick={() => { close(); markRead([n.id]); if (n.detail) details.open(n.detail); else if (n.to) nav(n.to) }}>
                <span className={`ic ${n.tone}`}><Icon name={n.icon} size={14} /></span>
                <span><b>{n.title}</b><small>{n.body}</small><small className="notif-meta">{CATEGORY_LABEL[n.category]}, {ago(n.at)}{n.origin === 'local' ? `, ${origin} records` : ''}</small></span>
              </button>
              {!isRead(n) && <button type="button" role="menuitem" className="icon-btn notif-dot" aria-label={`Mark “${n.title}” as read`} title="Mark as read" onClick={() => markRead([n.id])}><span /></button>}
            </div>
          ))}
        </div>
        <div className="menu-sep" />
        <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); openSettings('Notifications') }}><Icon name="gear" />Notification preferences</button>
        <div className="menu-row t3 notif-note">Shown while Scevia is open. Email and push aren’t available yet.</div>
      </>)}
    </Menu>
  )
}
