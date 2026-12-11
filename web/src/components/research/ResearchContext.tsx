import type { ResearchContextData } from '../../data/live/researchContext'
import { TimeChart } from '../TimeChart'
import type { TimePoint } from '../../lib/timescale'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const utc = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })

export function ResearchContext({ data }: { data: ResearchContextData | null }) {
  if (!data || (!data.facts.length && !data.game && !data.spot?.points.length)) return null
  const title = data.spot ? data.spot.name + ' spot history' : data.game ? 'NFL matchup' : 'Federal funds target range'
  const history: TimePoint[] = []
  data.spot?.points.forEach((point, index, points) => {
    const prior = points[index - 1]
    if (prior && Date.parse(point.observedAt) - Date.parse(prior.observedAt) > 2 * 3_600_000) {
      history.push({ t: new Date(Date.parse(prior.observedAt) + 3_600_000).toISOString(), v: null })
    }
    history.push({ t: point.observedAt, v: point.value })
  })
  return <section className="card" aria-label={title}>
    <div className="card-h"><h2>{title}</h2></div>
    <div className="card-b section-stack">
      <div>
        <p>{data.contract.conditions}</p>
        <a className="btn btn-secondary" href={data.contract.url} target="_blank" rel="noreferrer">Market rules</a>
      </div>
      {data.facts.length > 0 && <dl className="section-stack">
        {data.facts.map((fact) => <div key={fact.id}>
          <dt>{fact.label} · <time dateTime={fact.availableBy}>{fact.publicationPrecision === 'conservative_day_bound' ? 'available by ' : ''}{utc.format(new Date(fact.availableBy))} UTC</time></dt>
          <dd><p>{fact.value}</p><a className="btn btn-ghost" href={fact.sourceUrl} target="_blank" rel="noreferrer">Federal Reserve statement</a></dd>
        </div>)}
      </dl>}
      {data.game && <div>
        <p>{data.game.away.name} at {data.game.home.name}</p>
        <p>Scheduled kickoff · <time dateTime={data.game.scheduledAt}>{utc.format(new Date(data.game.scheduledAt))} UTC</time></p>
        {data.game.reviewedKickoff && <p>Previously scheduled · <time dateTime={data.game.reviewedKickoff}>{utc.format(new Date(data.game.reviewedKickoff))} UTC</time></p>}
        {data.game.status === 'final' && <p>Final score · {data.game.away.score}–{data.game.home.score}</p>}
        <a className="btn btn-ghost" href={data.game.sourceUrl} target="_blank" rel="noreferrer">NFL Game Center</a>
      </div>}
      {data.spot && <div>
        <p>CoinGecko spot in USD. Contract reference · {data.contract.reference ?? 'See market rules'}</p>
        <TimeChart label={title + ' in USD'} includeZero={false} yFmt={(value) => usd.format(value)}
          series={[{ id: 'spot', label: data.spot.name, color: 'var(--color-data-1)', points: history }]}
          readout={(at) => { const point = history.find((item) => item.t === at); return point?.v != null ? usd.format(point.v) : null }} />
        <details>
          <summary>View {data.spot.points.length} observations</summary>
          <table className="dt" aria-label={title + ' observations'}>
            <thead><tr><th scope="col">Observed (UTC)</th><th scope="col">Spot (USD)</th></tr></thead>
            <tbody>{data.spot.points.map((point) => <tr key={point.observedAt}>
              <th scope="row">{utc.format(new Date(point.observedAt))}</th><td>{usd.format(point.value)}</td>
            </tr>)}</tbody>
          </table>
        </details>
        <a className="btn btn-ghost" href={data.spot.sourceUrl} target="_blank" rel="noreferrer">Data provided by CoinGecko</a>
      </div>}
    </div>
  </section>
}
