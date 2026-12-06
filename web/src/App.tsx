import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { useActiveWorkspace } from './lib/workspaceContext'
import { Callout } from './components/ui'
import { AppLayout } from './components/shell'

const LivePortfolio = lazy(() => import('./pages/LivePortfolio'))
const Overview = lazy(() => import('./pages/Overview'))
const Analytics = lazy(() => import('./pages/Analytics'))
const Risk = lazy(() => import('./pages/Risk'))
const ScenarioLab = lazy(() => import('./pages/ScenarioLab'))
const Portfolio = lazy(() => import('./pages/Portfolio'))
const Replay = lazy(() => import('./pages/Replay'))

/* Remount a page when its route changes (not on ?query changes). */
function Page({ el: El, liveSection }: { el: React.ComponentType; liveSection?: 'Overview' | 'Analytics' | 'Risk' }) {
  const { pathname } = useLocation()
  const { snapshot } = useActiveWorkspace()
  if (snapshot.live && !liveSection) return <Callout>This workflow currently requires the separate Sample workspace. Live results are available in Overview, Analytics and Risk.</Callout>
  return <Suspense fallback={<div className="page-loading" aria-busy="true" aria-label="Loading"><div className="skeleton" style={{ height: 240 }} /><div className="skeleton" style={{ height: 480 }} /></div>}>{snapshot.live && liveSection ? <LivePortfolio section={liveSection} /> : <El key={pathname} />}</Suspense>
}

export default function App() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<Navigate to="/overview" replace />} />
        <Route path="/overview" element={<Page el={Overview} liveSection="Overview" />} />
        <Route path="/analytics" element={<Page el={Analytics} liveSection="Analytics" />} />
        <Route path="/risk" element={<Page el={Risk} liveSection="Risk" />} />
        <Route path="/scenario-lab" element={<Page el={ScenarioLab} />} />
        <Route path="/scenario-lab/replay" element={<Page el={Replay} />} />
        <Route path="/portfolio" element={<Navigate to="/portfolio/accounts" replace />} />
        <Route path="/portfolio/:section" element={<Page el={Portfolio} />} />
        <Route path="/accounts" element={<Navigate to="/portfolio/accounts" replace />} />
        <Route path="*" element={<Navigate to="/overview" replace />} />
      </Route>
    </Routes>
  )
}
