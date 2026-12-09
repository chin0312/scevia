/* The Fixture's Scenario Lab entry for a backend portfolio: three starting paths (modify this portfolio, build from
   scratch with virtual capital, Historical Replay). Nothing is created until the reader picks a path. */
import { useNavigate } from 'react-router-dom'
import { Icon } from '../../components/Icon'
import { Button, PlatformBadge, cx } from '../../components/ui'
import { parseDecimal } from '../../lib/decimal'
import { count } from '../../lib/text'
import { venueName } from './common'
import type { LiveExample } from './labExamples'

import { defaultFundingAsset, type VirtualBucket } from './labMulti'

export function LabHome({ value, cash, positions, events, loading, vb, setVb, vbOk, onCurrent, onScratch, examples = [], onExample, resume, independent }: {
  value: string | null; cash: string | null; positions: number; events: number; loading: boolean
  vb: VirtualBucket[]; setVb: (f: (v: VirtualBucket[]) => VirtualBucket[]) => void; vbOk: boolean
  onCurrent: () => void; onScratch: () => void
  examples?: LiveExample[]; onExample?: (ex: LiveExample) => void
  /** The draft still open in this tab, if it has anything to return to. */
  resume?: { title: string; detail: string; onResume: () => void } | null
  /** The independent example: virtual funds on real markets, available without a portfolio. */
  independent?: { onStart: () => void; busy: boolean; error: string | null }
}) {
  const empty = !loading && positions === 0
  const nav = useNavigate()
  // Every platform; each one's capital settles in its own asset (no asset choice).
  const venues = ['polymarket', 'kalshi', 'jupiter', 'hyperliquid']
  const cashOf = (venue: string) => vb.find((b) => b.venue === venue)?.cash ?? ''
  const setCash = (venue: string, cash: string) => setVb((xs) => { const rest = xs.filter((x) => x.venue !== venue); return cash.trim() === '' && rest.length ? rest : [...rest, { id: `v-${venue}`, venue, asset: xs.find((x) => x.venue === venue)?.asset ?? defaultFundingAsset(venue), cash }].sort((a, b) => venues.indexOf(a.venue) - venues.indexOf(b.venue)) })
  const invalid = (venue: string) => { const v = cashOf(venue); return v.trim() !== '' && !parseDecimal(v).ok }
  return (
    <div className="lab-home">
      <section className="page-head anchor" id="summary">
        <div><div className="head-row"><h1>Scenario Lab</h1></div><p className="t2 lab-intro">Build, analyze and compare hypothetical portfolios.</p></div>
      </section>
      {resume && <section className="home-resume" aria-labelledby="resume-h">
        <div><h3 id="resume-h">{resume.title}</h3><small className="t3">{resume.detail}</small></div>
        <Button variant="primary" icon="arrowRight" onClick={resume.onResume}>Resume</Button>
      </section>}
      <div className="start-grid three">
        <section className="start-card" aria-labelledby="start-current">
          <div className="start-ic"><Icon name="layers" size={18} /></div>
          <h2 id="start-current">Modify your current portfolio</h2>
          <p className="t2">Adjust existing positions and see how the changes affect your portfolio.</p>
          {empty ? <p className="unavailable" role="status">This portfolio has no open positions right now. Build from scratch and Historical Replay don’t need one.</p> : <dl className="start-facts">
            <div><dt>Portfolio value</dt><dd>{loading ? '…' : value ?? 'Unavailable'}</dd></div>
            <div><dt>Cash</dt><dd>{loading ? '…' : cash ?? 'Unavailable'}</dd></div>
            <div><dt>Positions</dt><dd>{positions}{' '}<small className="t3">in {count(events, 'event')}</small></dd></div>
          </dl>}
          <Button variant="primary" icon="layers" disabled={empty} onClick={onCurrent}>Modify current portfolio</Button>
        </section>
        <section className="start-card" aria-labelledby="start-scratch">
          <div className="start-ic"><Icon name="plus" size={18} /></div>
          <h2 id="start-scratch">Build from scratch</h2>
          <p className="t2">Create a hypothetical portfolio with virtual funds.</p>
          <fieldset className="setup-f"><legend className="l">Starting capital</legend>
            <div className="row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap', marginTop: 'var(--space-2)' }}>
              {venues.map((v) => (
                <label key={v} className={cx('fund', invalid(v) && 'has-error')}><PlatformBadge p={v} size={18} />
                  <input className="num-input" inputMode="decimal" placeholder={venueName(v)} aria-label={`Starting capital on ${venueName(v)}`} value={cashOf(v)} aria-invalid={invalid(v)} onChange={(e) => setCash(v, e.target.value)} /></label>
              ))}
            </div>
            {!vbOk && <small className="loss">Enter amounts such as 1000 or 1000.50.</small>}
          </fieldset>
          <Button icon="plus" disabled={!vbOk} onClick={onScratch}>Build from scratch</Button>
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
      <section className="home-ex" aria-labelledby="ex-h">
        <h3 id="ex-h" className="caps">Explore an example</h3>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          {independent && <Button size="sm" variant="ghost" icon="flask" disabled={independent.busy} onClick={independent.onStart}>{independent.busy ? 'Preparing example…' : 'Cross-venue research example'}</Button>}
          {onExample && examples.map((ex) => <Button key={ex.id} size="sm" variant="ghost" icon="flask" onClick={() => onExample(ex)}>{ex.name}</Button>)}
        </div>
        <small className="t3">{independent ? 'The research example uses virtual funds on real markets and needs no portfolio. ' : ''}{onExample && !examples.length && !empty ? 'Examples from this portfolio need an open holding with an eligible price.' : ''}</small>
        {independent?.error && <small className="loss" role="alert">The example couldn’t be prepared. {independent.error}</small>}
      </section>
    </div>
  )
}
