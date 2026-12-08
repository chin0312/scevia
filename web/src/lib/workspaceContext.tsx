/* The selected workspace, provided through React context. Pages read its identity, mode, revisions and freshness from
   here instead of assuming one global sample. Switching loads the other workspace asynchronously; refreshing keeps
   the current data on screen (no remount), so filters, selections, scroll position, open panels and inputs survive.
   The selection is remembered in this tab (`scevia-workspace`); each workspace's own state (scenarios, records)
   stays in storage untouched while another workspace is open. */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { DEMO_ID, FIXTURE_ID, bundledService, fixtureSnapshot, type WorkspaceService, type WorkspaceSnapshot, type WorkspaceSummary } from '../data/workspace'
import { liveEnabled, liveWorkspaceService } from '../data/liveWorkspace'
import { devRequested } from '../data/devWorkspaces'
import { readStored, writeStored } from './storage'

export const NO_WORKSPACE = 'none'
const introduction: WorkspaceSummary = { id: NO_WORKSPACE, name: 'No portfolio', mode: 'actual', blurb: '', accountCount: null }
export type Access = 'loading' | 'authenticated' | 'signed-out' | 'unavailable' | 'fixture'

export const WORKSPACE_KEY = 'scevia-workspace'

interface Ctx {
  access: Access
  list: WorkspaceSummary[]
  snapshot: WorkspaceSnapshot
  select: (id: string) => void
  refresh: () => Promise<{ changed: boolean; failed?: boolean } | null>
  /** Result of the last refresh in this tab, for "Checked · no new data". */
  lastRefresh: { at: string; changed: boolean; failed?: boolean } | null
  /** Create an actual portfolio and open it; absent when the service can't create portfolios. */
  create?: (name: string) => Promise<void>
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

const WorkspaceCtx = createContext<Ctx | null>(null)

export function WorkspaceProvider({ children, service: given, autoRefreshMin = 0 }: { children: ReactNode; service?: WorkspaceService; autoRefreshMin?: number }) {
  const service = useMemo(() => given ?? (liveEnabled ? liveWorkspaceService() : bundledService()), [given])
  const native = !given && liveEnabled
  const visitor = !given && !import.meta.env.DEV
  const [access, setAccess] = useState<Access>(native ? 'loading' : visitor ? 'signed-out' : 'fixture')
  const [list, setList] = useState<WorkspaceSummary[]>(() => native || visitor ? [] : [fixtureSnapshot().summary])
  // A fresh live workspace opens a personal portfolio when one exists. Sample is selected explicitly.
  const listRef = useRef(list)
  listRef.current = list
  const [storedSelection] = useState(() => readStored<string | null>(WORKSPACE_KEY, null, (v) => typeof v === 'string' && v.length < 100 ? v : null))
  const [selected] = useState(() => {
    const stored = storedSelection ?? (native || visitor ? NO_WORKSPACE : FIXTURE_ID)
    if (visitor) return NO_WORKSPACE
    if (native && new URLSearchParams(window.location.search).get('workspace') === 'sample') return DEMO_ID
    return native && stored === FIXTURE_ID && !devRequested() ? NO_WORKSPACE : stored
  })
  // The bundled fixture is available synchronously, so the first paint never flashes a loading state for it.
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot>(() => (selected === NO_WORKSPACE ? { ...placeholder(introduction), status: 'ready' } : selected === FIXTURE_ID ? fixtureSnapshot() : placeholder({ id: selected, name: 'Portfolio', mode: 'actual', blurb: '', accountCount: null })))
  const [lastRefresh, setLastRefresh] = useState<Ctx['lastRefresh']>(null)
  const req = useRef(0)
  const snapRef = useRef(snapshot)
  snapRef.current = snapshot


  const load = useCallback((id: string) => {
    const n = ++req.current
    service.load(id).then((s) => { if (req.current === n) setSnapshot(s) }).catch((e: unknown) => {
      // Keep the kind of failure (authorization, backend, invalid response…) so it isn't presented as empty data.
      const kind = e && typeof e === 'object' && 'kind' in e && typeof e.kind === 'string' ? e.kind : 'load_failed'
      if (req.current === n) setSnapshot((cur) => ({ ...cur, status: 'error', reason: kind }))
    })
  }, [service])

  // A non-fixture selection (restored from storage) loads on mount.
  useEffect(() => { if (snapRef.current.status === 'loading') load(snapRef.current.summary.id) }, [load])
  // Fill in the real summary once the list arrives.
  useEffect(() => { const s = list.find((x) => x.id === snapshot.summary.id); if (s && s !== snapshot.summary && snapshot.status === 'loading') setSnapshot((c) => ({ ...c, summary: s })) }, [list, snapshot.summary, snapshot.status])

  const select = useCallback((id: string) => {
    if (id === snapRef.current.summary.id && hasData(snapRef.current)) return
    if (id === NO_WORKSPACE) {
      ++req.current
      writeStored(WORKSPACE_KEY, id)
      setLastRefresh(null)
      setSnapshot({ ...placeholder(introduction), status: 'ready' })
      return
    }
    writeStored(WORKSPACE_KEY, id)
    setLastRefresh(null)
    const s = listRef.current.find((x) => x.id === id) ?? { id, name: 'Portfolio', mode: 'actual' as const, blurb: '', accountCount: null }
    setSnapshot(placeholder(s))
    load(id)
  }, [load])

  useEffect(() => {
    if (visitor) return
    let active = true
    service.list().then((items) => {
      if (!active) return
      setList(items)
      if (!native) return
      setAccess('authenticated')
      const current = snapRef.current.summary.id
      if ((current === NO_WORKSPACE && storedSelection == null) || (current !== NO_WORKSPACE && !items.some((item) => item.id === current))) {
        const personal = items.find((item) => !item.archivedAt && (item.mode === 'actual' || item.mode === 'paper'))
        select(personal?.id ?? NO_WORKSPACE)
      }
    }, (error: unknown) => {
      if (!active || !native) return
      setAccess(error && typeof error === 'object' && 'status' in error && error.status === 401 ? 'signed-out' : 'unavailable')
    })
    return () => { active = false }
  // Initial owner discovery must not rerun on workspace selection.
  }, [service, native, visitor, select, storedSelection])

  const refresh = useCallback(async () => {
    const cur = snapRef.current
    if (cur.summary.id === NO_WORKSPACE) return null
    if (cur.status === 'loading' || cur.status === 'refreshing') return null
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

  const create = useMemo(() => (service.create ? async (name: string) => {
    const made = await service.create!(name)
    setList((l) => [...l.filter((x) => x.id !== made.id), made])
    writeStored(WORKSPACE_KEY, made.id)
    setLastRefresh(null)
    setSnapshot(placeholder(made))
    load(made.id)
  } : undefined), [service, load])
  const rename = useMemo(() => (service.rename ? async (id: string, name: string) => {
    const saved = await service.rename!(id, name)
    setList((l) => l.map((x) => (x.id === id ? { ...x, name: saved } : x)))
    setSnapshot((cur) => (cur.summary.id === id ? { ...cur, summary: { ...cur.summary, name: saved } } : cur))
  } : undefined), [service])
  const createPaper = useMemo(() => (service.createPaper ? async (input: import('../data/live/paper').PaperInput) => {
    const made = await service.createPaper!(input)
    setList((l) => [...l.filter((x) => x.id !== made.id), made])
    writeStored(WORKSPACE_KEY, made.id)
    setLastRefresh(null)
    setSnapshot(placeholder(made))
    load(made.id)
  } : undefined), [service, load])
  const archive = useMemo(() => (service.archive ? async (id: string) => {
    const at = await service.archive!(id)
    setList((l) => l.map((x) => (x.id === id ? { ...x, archivedAt: at } : x)))
    setSnapshot((cur) => (cur.summary.id === id ? { ...cur, summary: { ...cur.summary, archivedAt: at } } : cur))
  } : undefined), [service])
  const restore = useMemo(() => (service.restore ? async (id: string) => {
    await service.restore!(id)
    setList((l) => l.map((x) => (x.id === id ? { ...x, archivedAt: null } : x)))
    setSnapshot((cur) => (cur.summary.id === id ? { ...cur, summary: { ...cur.summary, archivedAt: null } } : cur))
  } : undefined), [service])
  const value = useMemo(() => ({ access, list, snapshot, select, refresh, lastRefresh, create, rename, createPaper, archive, restore }), [access, list, snapshot, select, refresh, lastRefresh, create, rename, createPaper, archive, restore])
  return <WorkspaceCtx.Provider value={value}>{children}</WorkspaceCtx.Provider>
}

/** The selected workspace. Outside a provider (unit tests of isolated components) it is the fixture. */
export function useActiveWorkspace(): Ctx {
  const c = useContext(WorkspaceCtx)
  return c ?? { access: 'fixture', list: [fixtureSnapshot().summary], snapshot: fixtureSnapshot(), select: () => {}, refresh: async () => null, lastRefresh: null }
}

/** True when the selected workspace has figures to show (ready, or refreshing with the previous data). */
export const hasData = (s: WorkspaceSnapshot) => s.status === 'ready' || (s.status === 'refreshing' && s.financialRevision !== null)
