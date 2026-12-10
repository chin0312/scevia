/* Historical Replay as its own page (the Fixture's /scenario-lab/replay): a start card, then the replay builder on the
   backend's independent simulations. A replay never changes this portfolio, its analytics or its risk. It needs no
   portfolio: without one, positions come from market search only. */
import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { SectionRail, useHashScroll, type RailSection } from '../../components/shell'
import { Button, Card, PageHead } from '../../components/ui'
import { describeInstruments, marketsFromScopes, type InstrumentInfo } from '../../data/live/instruments'
import { ReplayCard } from './Replay'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import type { LivePortfolio } from '../../data/liveWorkspace'
import { heldTitle, marketTitle, useBareEventNames } from './common'

const count = (s: { exposure: { ok: boolean; value?: { instruments: { lifecycle: string }[] } } }) => (s.exposure.ok ? s.exposure.value!.instruments.filter((i) => i.lifecycle === 'open').length : 0)
const RAIL: RailSection[] = [{ id: 'replay', label: 'Start', icon: 'clock' }]
/** No portfolio: no holdings to offer, valued now. */
const NONE = { scopes: [], valuation: { holdings: [], asOf: '' }, portfolioId: '' } as unknown as LivePortfolio

export default function LiveReplayPage() {
  useHashScroll()
  const { snapshot } = useActiveWorkspace()
  const live = snapshot.live ?? NONE
  const [params] = useSearchParams()
  const location = useLocation()
  const [started, setStarted] = useState(() => params.has('start') || (location.state as { start?: boolean } | null)?.start === true)
  const rows = useMemo(() => live.scopes.flatMap((s) => (s.exposure.ok ? s.exposure.value.instruments : [])), [live])
  const events = useBareEventNames(rows.map((i) => ({ title: i.title, event: i.event, venue: i.venue })))
  // Holdings outside the exposure result (closed or settled) are described through the instrument lookup.
  const ids = live.valuation.holdings.map((h) => h.instrument).filter((id) => !rows.some((i) => i.instrument === id))
  const [described, setDescribed] = useState<Map<string, InstrumentInfo>>(new Map())
  useEffect(() => { if (!ids.length || !snapshot.live) return; let on = true; describeInstruments(ids, fetch, { portfolioId: live.portfolioId, asOf: live.valuation.asOf, accountOf: (i) => live.valuation.holdings.find((h) => h.instrument === i)?.account ?? null }).then((m) => on && setDescribed(m), () => undefined); return () => { on = false } }, [ids.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  const titles = new Map([...rows.map((i) => [i.instrument, heldTitle(i.title, i.event ? events.get(i.event) : null)] as const), ...[...described].map(([id, d]) => [id, marketTitle(d.title)] as const)])
  const markets = useMemo(() => marketsFromScopes(live.scopes), [live])
  const asset = [...live.scopes].sort((a, b) => count(b) - count(a))[0]?.asset ?? 'USDC'
  return (
    <div className="shell">
      <SectionRail title="Historical Replay" sections={RAIL} />
      <main>
        <PageHead title="Historical Replay" />
        {!started ? (
          <Card id="replay"><div className="card-b">
            <p className="t2">Test hypothetical trades over a past period, in markets that traded then.</p>
            <div className="row" style={{ marginTop: 'var(--space-3)' }}>
              <Button variant="primary" icon="clock" onClick={() => setStarted(true)}>Start a historical replay</Button>
              <Link className="link" to="/scenario-lab">Back to Scenario Lab</Link>
            </div>
          </div></Card>
        ) : (
          <div>
            <ReplayCard holdings={live.valuation.holdings} asset={asset} asOf={live.valuation.asOf || new Date().toISOString()} names={(id) => titles.get(id) ?? 'Unnamed market'} markets={markets} />
          </div>
        )}
      </main>
    </div>
  )
}
