/* The selected workspace, provided through React context. Pages read its identity, mode, revisions and freshness from
   here instead of assuming one global sample. Switching loads the other workspace asynchronously; refreshing keeps
   the current data on screen (no remount), so filters, selections, scroll position, open panels and inputs survive.
   The selection is remembered in this tab (`scevia-workspace`); each workspace's own state (scenarios, records)
   stays in storage untouched while another workspace is open.
   With the backend connected nothing is opened on the owner's behalf except their own portfolios: a valid remembered
   selection, else their first portfolio, else no portfolio (`NO_WORKSPACE`, the start state). The Sample opens only
   when chosen (or deep-linked with `?workspace=sample`); it is never initialized because an owner has no portfolio.
   A failed portfolio list is an error with a retry, never the start state. */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { DEMO_ID, FIXTURE_ID, bundledService, fixtureSnapshot, type WorkspaceService, type WorkspaceSnapshot, type WorkspaceSummary } from '../data/workspace'
import { failureKind, liveEnabled, liveWorkspaceService } from '../data/liveWorkspace'
import { devRequested } from '../data/devWorkspaces'
import { readStored, writeStored } from './storage'

export const WORKSPACE_KEY = 'scevia-workspace'
/** No portfolio selected: the owner has none yet, or chose to start without one. Pages show the start state. */
export const NO_WORKSPACE = 'none'
export const NO_WORKSPACE_SUMMARY: WorkspaceSummary = { id: NO_WORKSPACE, name: 'No portfolio', mode: 'actual', blurb: '', accountCount: null }
/** Who is using the workspace: the authenticated owner (may create and connect), a public read-only visitor (the
 *  hosted demo: evaluation only), the bundled fixture without a backend, or not known yet / not reachable. */
/** Who the visitor is to the backend. `unverified`: the portfolios loaded but the capabilities couldn't be read (or
 *  were malformed), so no owner control is offered until a retry confirms access. It never falls back to `owner`. */
export type WorkspaceAccess = 'loading' | 'owner' | 'public' | 'unverified' | 'unavailable' | 'fixture'
/** Whether this snapshot is the start state (no portfolio selected, nothing loading or failed). */
export const isNoWorkspace = (s: WorkspaceSnapshot) => s.summary.id === NO_WORKSPACE && s.status === 'unavailable'
const noWorkspace = (): WorkspaceSnapshot => ({ summary: NO_WORKSPACE_SUMMARY, status: 'unavailable', reason: 'none_selected', financialRevision: null, marketRevision: null, valuationAsOf: null, historyStart: null, accounts: [], streams: [], checkedAt: null, data: null })

/** The portfolio to open after the list arrives: a remembered selection that is still valid (listed for this owner,
 *  or the explicitly chosen Sample), else the first active Actual portfolio, then the first active Paper one, else none. */
export function initialSelection(list: WorkspaceSummary[], stored: string | null): string {
  if (stored === NO_WORKSPACE) return NO_WORKSPACE
  if (stored && list.some((x) => x.id === stored)) return stored
  const active = list.filter((x) => !x.archivedAt)
  return active.find((x) => x.mode === 'actual')?.id ?? active.find((x) => x.mode === 'paper')?.id ?? NO_WORKSPACE
}
/** `?workspace=sample` opens the Sample explicitly (a shared link); any other value is ignored. */
function deepLinked(): string | null {
  if (typeof window === 'undefined') return null
  return new URLSearchParams(window.location.search).get('workspace') === 'sample' ? DEMO_ID : null
}

interface Ctx {
  list: WorkspaceSummary[]
  access: WorkspaceAccess
  /** Re-reads access after an `unverified` answer. */
  retryAccess?: () => void
  snapshot: WorkspaceSnapshot
  select: (id: string) => void
  refresh: () => Promise<{ changed: boolean; failed?: boolean } | null>
  /** Result of the last refresh in this tab, for "Checked · no new data". */
  lastRefresh: { at: string; changed: boolean; failed?: boolean } | null
  /** Create an actual portfolio and open it (or, with `open: false`, only list it); absent when the service can't. */
  create?: (name: string, opts?: { open?: boolean; id?: string }) => Promise<WorkspaceSummary>
  /** Rename an actual portfolio; absent when the service can't. */
  rename?: (id: string, name: string) => Promise<void>
  /** Create a Paper portfolio and open it. */
  createPaper?: (input: import('../data/live/paper').PaperInput) => Promise<void>
  /** Archive or restore a portfolio the backend allows it for; records, scenarios and replays are kept. */
  archive?: (id: string) => Promise<void>
  restore?: (id: string) => Promise<void>
}

const placeholder = (s: WorkspaceSummary): WorkspaceSnapshot => ({
  summary: s, status: 'loading', reason: null, financialRevision: null, marketRevision: null, valuationAsOf: null, historyStart: null, accounts: [], streams: [], checkedAt: null, data: null,
})

/** Fail-closed: an error, or anything but an explicit `owner` / `public`, is `unverified`. */
export async function readAccess(service: Pick<WorkspaceService, 'access'>): Promise<'owner' | 'public' | 'unverified'> {
  if (!service.access) return 'unverified'
  try {
    const a: unknown = await service.access()
    return a === 'owner' || a === 'public' ? a : 'unverified'
  } catch { return 'unverified' }
}

const WorkspaceCtx = createContext<Ctx | null>(null)

export function WorkspaceProvider({ children, service: given, autoRefreshMin = 0 }: { children: ReactNode; service?: WorkspaceService; autoRefreshMin?: number }) {
  const service = useMemo(() => given ?? (liveEnabled ? liveWorkspaceService() : bundledService()), [given])
  // The backend decides the selection once its list arrives; the bundled fixture (no backend, or the development
  // service) keeps its synchronous default.
  const resolving = (!given && liveEnabled) || !!given?.access
  const [list, setList] = useState<WorkspaceSummary[]>(() => resolving ? [] : [fixtureSnapshot().summary])
  const [access, setAccess] = useState<WorkspaceAccess>(resolving ? 'loading' : 'fixture')
  // The development fixture is never restored into normal navigation with the backend connected; it needs the explicit
  // development request (`?devWorkspaces=1`).
  const [stored] = useState(() => {
    const linked = resolving ? deepLinked() : null
    if (linked) { writeStored(WORKSPACE_KEY, linked); return linked }
    const v = readStored<string | null>(WORKSPACE_KEY, resolving ? null : FIXTURE_ID, (x) => (typeof x === 'string' && x.length < 100 ? x : null))
    return resolving && v === FIXTURE_ID && !devRequested() ? null : v
  })
  // The bundled fixture is available synchronously, so the first paint never flashes a loading state for it. With the
  // backend, the first paint is a loading state until the list says which portfolio (if any) to open.
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot>(() => (!resolving && stored === FIXTURE_ID ? fixtureSnapshot()
    : placeholder(stored && stored !== NO_WORKSPACE ? { id: stored, name: stored === DEMO_ID ? 'Sample portfolio' : 'Portfolio', mode: stored === DEMO_ID ? 'demo' : 'actual', blurb: '', accountCount: null } : NO_WORKSPACE_SUMMARY)))
  const [lastRefresh, setLastRefresh] = useState<Ctx['lastRefresh']>(null)
  const req = useRef(0)
  // Access answers can arrive out of order (a retry while an earlier request is still pending); only the latest counts.
  const accessReq = useRef(0)
  const snapRef = useRef(snapshot)
  snapRef.current = snapshot

  const load = useCallback((id: string) => {
    const n = ++req.current
    const accept = (s: WorkspaceSnapshot) => {
      if (req.current !== n) return
      setSnapshot(s)
      if (hasData(s)) setList((items) => items.some((item) => item.id === s.summary.id) ? items : [...items, s.summary])
    }
    service.load(id, accept).then(accept).catch((e: unknown) => {
      // Keep the kind of failure (authorization, backend, invalid response…) so it isn't presented as empty data.
      const kind = e && typeof e === 'object' && 'kind' in e && typeof e.kind === 'string' ? e.kind : 'load_failed'
      if (req.current === n) setSnapshot((cur) => ({ ...cur, status: 'error', reason: kind }))
    })
  }, [service])

  // Reads the owner's list and opens the right workspace: the remembered one when it is still valid, else the first
  // personal portfolio, else the start state. Without the backend the list only fills the selector.
  const resolve = useCallback((remembered: string | null) => {
    const n = ++req.current
    const m = ++accessReq.current
    if (resolving) setAccess('loading')
    const who = resolving ? readAccess(service) : Promise.resolve(null)
    Promise.all([service.list(), who]).then(([l, a]) => {
      setList(l)
      if (!resolving) { if (snapRef.current.status === 'loading') load(snapRef.current.summary.id); return }
      if (accessReq.current === m) setAccess(a ?? 'unverified')
      if (req.current !== n) return
      const id = initialSelection(l, remembered)
      if (id === NO_WORKSPACE) { setSnapshot(noWorkspace()); return }
      setSnapshot(placeholder(l.find((x) => x.id === id) ?? snapRef.current.summary))
      load(id)
    }, (e: unknown) => {
      if (!resolving) { if (snapRef.current.status === 'loading') load(snapRef.current.summary.id); return }
      if (accessReq.current === m) setAccess('unavailable')
      if (req.current === n) setSnapshot({ ...placeholder({ ...NO_WORKSPACE_SUMMARY, name: 'Your portfolios' }), status: 'error', reason: failureKind(e) })
    })
  }, [service, resolving, load])
  useEffect(() => { resolve(stored) }, [resolve, stored])
  /** Asks again who the visitor is, without reloading the portfolio list or changing the selection. */
  const retryAccess = useCallback(() => {
    if (!resolving) return
    const m = ++accessReq.current
    setAccess('loading')
    void readAccess(service).then((a) => { if (accessReq.current === m) setAccess(a) })
  }, [service, resolving])
  // Fill in the real summary once the list arrives.
  useEffect(() => { const s = list.find((x) => x.id === snapshot.summary.id); if (s && s !== snapshot.summary && snapshot.status === 'loading') setSnapshot((c) => ({ ...c, summary: s })) }, [list, snapshot.summary, snapshot.status])

  const select = useCallback((id: string) => {
    if (id === snapRef.current.summary.id && hasData(snapRef.current)) return
    // Retrying a failed list, or returning to the start state.
    if (id === NO_WORKSPACE) {
      if (snapRef.current.status === 'error' && snapRef.current.summary.id === NO_WORKSPACE) { resolve(readStored<string | null>(WORKSPACE_KEY, null)); return }
      writeStored(WORKSPACE_KEY, NO_WORKSPACE); req.current++; setLastRefresh(null); setSnapshot(noWorkspace()); return
    }
    writeStored(WORKSPACE_KEY, id)
    setLastRefresh(null)
    const s = list.find((x) => x.id === id) ?? { id, name: 'Portfolio', mode: 'actual' as const, blurb: '', accountCount: null }
    setSnapshot(placeholder(s))
    load(id)
  }, [list, load, resolve])

  const refresh = useCallback(async () => {
    const cur = snapRef.current
    if (cur.status === 'loading' || cur.status === 'refreshing' || cur.summary.id === NO_WORKSPACE) return null
    const n = ++req.current
    setSnapshot({ ...cur, status: 'refreshing' })
    try {
      const r = await service.refresh(cur)
      if (req.current !== n) return null
      setSnapshot(r.snapshot)
      const res = { at: r.snapshot.checkedAt ?? new Date().toISOString(), changed: r.changed }
      setLastRefresh(res)
      return { changed: r.changed }
    } catch {
      // The last usable data stays, marked as not refreshed; it is never presented as newly synchronized.
      if (req.current === n) { setSnapshot({ ...cur, reason: 'refresh_failed' }); setLastRefresh({ at: new Date().toISOString(), changed: false, failed: true }) }
      return { changed: false, failed: true }
    }
  }, [service])

  // Optional periodic check while the tab is visible. It never changes a scenario or an input; only new revisions
  // change figures, and the page stays mounted.
  useEffect(() => {
    if (!autoRefreshMin) return
    const t = setInterval(() => { if (document.visibilityState === 'visible') void refresh() }, autoRefreshMin * 60_000)
    return () => clearInterval(t)
  }, [autoRefreshMin, refresh])

  // Public visitors evaluate only: nothing that would be refused is offered.
  const writable = access === 'owner' || access === 'fixture'
  const create = useMemo(() => (service.create && writable ? async (name: string, opts?: { open?: boolean; id?: string }) => {
    const made = await service.create!(name, opts?.id)
    setList((l) => [...l.filter((x) => x.id !== made.id), made])
    if (opts?.open === false) return made
    writeStored(WORKSPACE_KEY, made.id)
    setLastRefresh(null)
    setSnapshot(placeholder(made))
    load(made.id)
    return made
  } : undefined), [service, load, writable])
  const rename = useMemo(() => (service.rename && writable ? async (id: string, name: string) => {
    const saved = await service.rename!(id, name)
    setList((l) => l.map((x) => (x.id === id ? { ...x, name: saved } : x)))
    setSnapshot((cur) => (cur.summary.id === id ? { ...cur, summary: { ...cur.summary, name: saved } } : cur))
  } : undefined), [service, writable])
  const createPaper = useMemo(() => (service.createPaper && writable ? async (input: import('../data/live/paper').PaperInput) => {
    const made = await service.createPaper!(input)
    setList((l) => [...l.filter((x) => x.id !== made.id), made])
    writeStored(WORKSPACE_KEY, made.id)
    setLastRefresh(null)
    setSnapshot(placeholder(made))
    load(made.id)
  } : undefined), [service, load, writable])
  const archive = useMemo(() => (service.archive && writable ? async (id: string) => {
    const at = await service.archive!(id)
    setList((l) => l.map((x) => (x.id === id ? { ...x, archivedAt: at } : x)))
    setSnapshot((cur) => (cur.summary.id === id ? { ...cur, summary: { ...cur.summary, archivedAt: at } } : cur))
  } : undefined), [service, writable])
  const restore = useMemo(() => (service.restore && writable ? async (id: string) => {
    await service.restore!(id)
    setList((l) => l.map((x) => (x.id === id ? { ...x, archivedAt: null } : x)))
    setSnapshot((cur) => (cur.summary.id === id ? { ...cur, summary: { ...cur.summary, archivedAt: null } } : cur))
  } : undefined), [service, writable])
  const value = useMemo(() => ({ list, access, retryAccess, snapshot, select, refresh, lastRefresh, create, rename, createPaper, archive, restore }), [list, access, retryAccess, snapshot, select, refresh, lastRefresh, create, rename, createPaper, archive, restore])
  return <WorkspaceCtx.Provider value={value}>{children}</WorkspaceCtx.Provider>
}

/** The selected workspace. Outside a provider (unit tests of isolated components) it is the fixture. */
export function useActiveWorkspace(): Ctx {
  const c = useContext(WorkspaceCtx)
  return c ?? { list: [fixtureSnapshot().summary], access: 'fixture', snapshot: fixtureSnapshot(), select: () => {}, refresh: async () => null, lastRefresh: null }
}

/** True when the selected workspace has figures to show (ready, or refreshing with the previous data). */
export const hasData = (s: WorkspaceSnapshot) => s.status === 'ready' || (s.status === 'refreshing' && s.financialRevision !== null)
