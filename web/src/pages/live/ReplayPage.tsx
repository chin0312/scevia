/* Historical Replay as its own page (the Fixture's /scenario-lab/replay): a start card, then the replay builder on the
   backend's independent simulations. A replay never changes this portfolio, its analytics or its risk. */
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { SectionRail, useHashScroll, type RailSection } from '../../components/shell'
import { PageHead } from '../../components/ui'
import { describeInstruments, marketsFromScopes, type InstrumentInfo } from '../../data/live/instruments'
import { ReplayCard } from './Replay'
import { useActiveWorkspace } from '../../lib/workspaceContext'
import { marketTitle, useBareEventNames } from './common'

const count = (s: { exposure: { ok: boolean; value?: { instruments: { lifecycle: string }[] } } }) => (s.exposure.ok ? s.exposure.value!.instruments.filter((i) => i.lifecycle === 'open').length : 0)
const RAIL: RailSection[] = [{ id: 'replay', label: 'Start', icon: 'clock' }]

export default function LiveReplayPage() {
  useHashScroll()
  const { snapshot, access } = useActiveWorkspace()
  const live = snapshot.live
  const [cutoff] = useState(() => new Date().toISOString())
  const rows = useMemo(() => live?.scopes.flatMap((s) => (s.exposure.ok ? s.exposure.value.instruments : [])) ?? [], [live])
  const events = useBareEventNames(rows.map((i) => ({ title: i.title, event: i.event })))
  // Holdings outside the exposure result (closed or settled) are described through the instrument lookup.
  const ids = (live?.valuation.holdings ?? []).map((h) => h.instrument).filter((id) => !rows.some((i) => i.instrument === id))
  const [described, setDescribed] = useState<Map<string, InstrumentInfo>>(new Map())
  useEffect(() => { if (!live || !ids.length) return; let on = true; describeInstruments(ids, fetch, { portfolioId: live.portfolioId, accountOf: (i) => live.valuation.holdings.find((h) => h.instrument === i)?.account ?? null }).then((m) => on && setDescribed(m), () => undefined); return () => { on = false } }, [ids.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  const titles = new Map([...rows.map((i) => [i.instrument, marketTitle(i.title, i.event ? events.get(i.event) : null)] as const), ...[...described].map(([id, d]) => [id, marketTitle(d.title)] as const)])
  const markets = useMemo(() => marketsFromScopes(live?.scopes ?? []), [live])
  const asset = [...(live?.scopes ?? [])].sort((a, b) => count(b) - count(a))[0]?.asset ?? 'USDC'
  return (
    <div className="shell">
      <SectionRail title="Historical Replay" sections={RAIL} />
      <main>
        <PageHead title="Historical Replay" />
        <ReplayCard holdings={live?.valuation.holdings ?? []} asset={asset} asOf={cutoff} authorized={access === 'authenticated'}
          names={(id) => titles.get(id) ?? 'Unnamed market'} markets={markets} />
        <Link className="link" to="/scenario-lab">Back to Scenario Lab</Link>
      </main>
    </div>
  )
}
