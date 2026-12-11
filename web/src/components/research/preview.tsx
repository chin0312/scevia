import { createRoot } from 'react-dom/client'
import '@ds/tokens/tokens.css'
import '../../styles/components.css'
import '../../styles/app.css'
import '../../styles/responsive.css'
import { useResearchContext } from '../../data/live/researchContext'
import { ResearchContext } from './ResearchContext'

function PreviewPage() {
  const query = new URLSearchParams(window.location.search)
  const { state, retry } = useResearchContext(query.get('market'), {
    asOf: query.get('asOf') ?? undefined, from: query.get('from') ?? undefined, through: query.get('through') ?? undefined,
  }, '/scevia-local/v1')
  return <main>
    {state.status === 'idle' && <p>Supply the canonical market UUID in the market query parameter.</p>}
    {state.status === 'loading' && <p role="status">Reading research evidence…</p>}
    {(state.status === 'missing' || state.status === 'unsupported') && <p role="status">No reviewed evidence for this market and cutoff.</p>}
    {state.status === 'error' && <div role="alert">
      <p>Research evidence could not be loaded.</p>
      <button className="btn btn-secondary" onClick={retry}>Try again</button>
    </div>}
    {state.status === 'ready' && <ResearchContext data={state.data} />}
  </main>
}

if (import.meta.env.DEV) createRoot(document.getElementById('root')!).render(<PreviewPage />)
