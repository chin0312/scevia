import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { useActiveWorkspace } from './lib/workspaceContext'
import { Callout } from './components/ui'
import { liveEnabled } from './data/liveWorkspace'
import { AppLayout } from './components/shell'

const LivePortfolio = lazy(() => import('./pages/LivePortfolio'))
const LIVE = { Overview: lazy(() => import('./pages/live/Overview')), Analytics: lazy(() => import('./pages/live/Analytics')), Risk: lazy(() => import('./pages/live/Risk')), Portfolio: lazy(() => import('./pages/live/Records')), Lab: lazy(() => import('./pages/live/ScenarioLab')), Replay: lazy(() => import('./pages/live/ReplayPage')) }
const Overview = lazy(() => import('./pages/Overview'))
const Analytics = lazy(() => import('./pages/Analytics'))
const Risk = lazy(() => import('./pages/Risk'))
const ScenarioLab = lazy(() => import('./pages/ScenarioLab'))
const Portfolio = lazy(() => import('./pages/Portfolio'))
const Replay = lazy(() => import('./pages/Replay'))

/* Remount a page when its route changes (not on ?query changes). */
function Page({ el: El, liveSection }: { el: React.ComponentType; liveSection?: 'Overview' | 'Analytics' | 'Risk' | 'Portfolio' | 'Lab' | 'Replay' }) {
  const { pathname, search } = useLocation()
  const { snapshot } = useActiveWorkspace()
  // A backend portfolio uses the same pages bound to the backend's results; ?view=evidence shows the plain evidence tables.
  const Live = liveSection && (liveSection !== 'Portfolio' && liveSection !== 'Lab' && liveSection !== 'Replay' && new URLSearchParams(search).get('view') === 'evidence' ? null : LIVE[liveSection])
  if (liveEnabled && snapshot.summary.mode !== 'fixture' && liveSection === 'Lab')
    return <Suspense fallback={<div className="page-loading" aria-busy="true" aria-label="Loading Scenario Lab" />}><LIVE.Lab key={pathname} /></Suspense>
  if (liveEnabled && snapshot.summary.mode !== 'fixture' && liveSection === 'Replay' && !snapshot.live && snapshot.status !== 'loading' && snapshot.status !== 'refreshing')
    return <Callout>Open a portfolio to start Historical Replay, or explore an independent scenario in Scenario Lab.</Callout>
  // A backend portfolio never shows the Fixture's page while it loads: its controls would act on sample state.
  if (snapshot.summary.mode !== 'fixture' && !snapshot.live && liveSection && (snapshot.status === 'loading' || snapshot.status === 'refreshing')) return <div className="page-loading" aria-busy="true" aria-label="Loading"><div className="skeleton" style={{ height: 240 }} /><div className="skeleton" style={{ height: 480 }} /></div>
  if (snapshot.live && !liveSection) return <Callout>This workflow currently requires the separate Sample workspace. Live results are available in Overview, Analytics, Risk, Portfolio and Scenario Lab.</Callout>
  return <Suspense fallback={<div className="page-loading" aria-busy="true" aria-label="Loading"><div className="skeleton" style={{ height: 240 }} /><div className="skeleton" style={{ height: 480 }} /></div>}>{snapshot.live && liveSection ? (Live ? <Live key={pathname} /> : <LivePortfolio section={liveSection as 'Overview' | 'Analytics' | 'Risk'} />) : <El key={pathname} />}</Suspense>
}

export default function App() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<Navigate to="/overview" replace />} />
        <Route path="/overview" element={<Page el={Overview} liveSection="Overview" />} />
        <Route path="/analytics" element={<Page el={Analytics} liveSection="Analytics" />} />
        <Route path="/risk" element={<Page el={Risk} liveSection="Risk" />} />
        <Route path="/scenario-lab" element={<Page el={ScenarioLab} liveSection="Lab" />} />
        <Route path="/scenario-lab/replay" element={<Page el={Replay} liveSection="Replay" />} />
        <Route path="/portfolio" element={<Navigate to="/portfolio/accounts" replace />} />
        <Route path="/portfolio/:section" element={<Page el={Portfolio} liveSection="Portfolio" />} />
        <Route path="/accounts" element={<Navigate to="/portfolio/accounts" replace />} />
        <Route path="*" element={<Navigate to="/overview" replace />} />
      </Route>
    </Routes>
  )
}
