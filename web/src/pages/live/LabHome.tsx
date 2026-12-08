/* The Fixture's Scenario Lab entry for a backend portfolio: three starting paths (modify this portfolio, build from
   scratch with virtual capital, Historical Replay). Nothing is created until the reader picks a path. */
import { useNavigate } from 'react-router-dom'
import { Icon } from '../../components/Icon'
import { Button } from '../../components/ui'
import { count } from '../../lib/text'

export function LabHome({ value, cash, positions, events, loading, onCurrent, onScratch }: {
  value: string | null; cash: string | null; positions: number; events: number; loading: boolean
  onCurrent: () => void; onScratch: () => void
}) {
  const nav = useNavigate()
  return (
    <div className="lab-home">
      <section className="page-head anchor" id="summary">
        <div><div className="head-row"><h1>Scenario Lab</h1></div><p className="t2 lab-intro">Build, analyze and compare hypothetical portfolios.</p></div>
      </section>
      <div className="start-grid three">
        <section className="start-card" aria-labelledby="start-current">
          <div className="start-ic"><Icon name="layers" size={18} /></div>
          <h2 id="start-current">Modify your current portfolio</h2>
          <p className="t2">Adjust existing positions and see how the changes affect your portfolio.</p>
          <dl className="start-facts">
            <div><dt>Portfolio value</dt><dd>{loading ? '…' : value ?? 'Unavailable'}</dd></div>
            <div><dt>Cash</dt><dd>{loading ? '…' : cash ?? 'Unavailable'}</dd></div>
            <div><dt>Positions</dt><dd>{positions}{' '}<small className="t3">in {count(events, 'event')}</small></dd></div>
          </dl>
          <Button variant="primary" icon="layers" onClick={onCurrent}>Modify current portfolio</Button>
        </section>
        <section className="start-card" aria-labelledby="start-scratch">
          <div className="start-ic"><Icon name="plus" size={18} /></div>
          <h2 id="start-scratch">Independent example</h2>
          <p className="t2">Explore an editable example with virtual funds and recorded market references.</p>
          <Button icon="plus" onClick={onScratch}>Open independent example</Button>
        </section>
        <section className="start-card" aria-labelledby="start-replay">
          <div className="start-ic"><Icon name="clock" size={18} /></div>
          <h2 id="start-replay">Historical Replay</h2>
          <p className="t2">Test hypothetical trades against past markets and their recorded outcomes.</p>
          <dl className="start-facts">
            <div><dt>Starting capital</dt><dd>Virtual funds</dd></div>
            <div><dt>Entry and exit prices</dt><dd>Set by you</dd></div>
            <div><dt>Outcomes</dt><dd>Historical</dd></div>
          </dl>
          <Button icon="clock" onClick={() => nav('/scenario-lab/replay', { state: { start: true } })}>Start Historical Replay</Button>
        </section>
      </div>
    </div>
  )
}
