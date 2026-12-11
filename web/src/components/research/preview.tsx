import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@ds/tokens/tokens.css'
import '../../styles/components.css'
import '../../styles/app.css'
import '../../styles/responsive.css'
import { ResearchContext, type ResearchContextData } from './ResearchContext'

type Preview = { status: 'loading' | 'empty' | 'error' } | { status: 'ready'; data: ResearchContextData }

function PreviewPage() {
  const [result, setResult] = useState<Preview>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const query = new URLSearchParams(window.location.search)
    const market = query.get('market') ?? ''
    const asOf = query.get('asOf')
    if (!/^[0-9a-f-]{36}$/i.test(market)) return
    const request = new AbortController()
    const suffix = asOf ? '?' + new URLSearchParams({ asOf }) : ''
    void fetch('/scevia-local/v1/markets/' + market + '/research-context' + suffix, { signal: request.signal })
      .then(async (response) => {
        if (response.status === 404) return setResult({ status: 'empty' })
        if (!response.ok) throw new Error('context request failed')
        const data = await response.json() as ResearchContextData
        setResult(data.facts.length || data.spot?.points.length ? { status: 'ready', data } : { status: 'empty' })
      })
      .catch(() => { if (!request.signal.aborted) setResult({ status: 'error' }) })
    return () => request.abort()
  }, [attempt])

  const market = new URLSearchParams(window.location.search).get('market') ?? ''
  return <main>
    {!/^[0-9a-f-]{36}$/i.test(market) ? <p>Supply the canonical market UUID in the market query parameter.</p> : <>
      {result.status === 'loading' && <p role="status">Reading research evidence…</p>}
      {result.status === 'empty' && <p role="status">No reviewed evidence for this market and cutoff.</p>}
      {result.status === 'error' && <div role="alert">
        <p>Research evidence could not be loaded.</p>
        <button className="btn btn-secondary" onClick={() => { setResult({ status: 'loading' }); setAttempt(attempt + 1) }}>Try again</button>
      </div>}
      {result.status === 'ready' && <ResearchContext data={result.data} />}
    </>}
  </main>
}

if (import.meta.env.DEV) createRoot(document.getElementById('root')!).render(<PreviewPage />)
