export interface ResearchContextData {
  schemaVersion: 1
  category: 'crypto' | 'economics' | 'sports'
  asOf: string
  contract: { conditions: string; url: string }
  facts: Array<{ id: string; label: string; value: string; observedOn: string; sourceUrl: string; availableBy: string }>
  spot: {
    from: string
    through: string
    sourceUrl: string
    points: Array<{ observedAt: string; value: number }>
  } | null
  coverage: string
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const utc = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })

export function ResearchContext({ data }: { data: ResearchContextData | null }) {
  if (!data || (!data.facts.length && !data.spot?.points.length)) return null
  const title = { crypto: 'Bitcoin spot context', economics: 'Federal Reserve decisions', sports: 'Super Bowl LIX result' }[data.category]

  return <section className="card" aria-label={title}>
    <div className="card-h"><h2>{title}</h2></div>
    <div className="card-b section-stack">
      <div>
        <p>{data.contract.conditions}</p>
        <a className="btn btn-secondary" href={data.contract.url} target="_blank" rel="noreferrer">Market rules</a>
      </div>
      {data.facts.length > 0 && <dl className="section-stack">
        {data.facts.map((fact) => <div key={fact.id}>
          <dt>{fact.label} · <time dateTime={fact.observedOn}>{fact.observedOn}</time></dt>
          <dd>
            <p>{fact.value}</p>
            <a className="btn btn-ghost" href={fact.sourceUrl} target="_blank" rel="noreferrer">View source</a>
          </dd>
        </div>)}
      </dl>}
      {data.spot && <div>
        <p>CoinGecko reports BTC in USD. The contract uses the Binance BTC/USDT candle.</p>
        <table className="dt" aria-label="Latest available Bitcoin spot observations before the contract cutoff">
          <thead><tr><th scope="col">Observation (UTC)</th><th scope="col">BTC spot (USD)</th></tr></thead>
          <tbody>{data.spot.points.slice(-6).map((point) => <tr key={point.observedAt}>
            <th scope="row">{utc.format(new Date(point.observedAt))}</th><td>{usd.format(point.value)}</td>
          </tr>)}</tbody>
        </table>
        <p>{data.spot.points.length > 6 ? 'Latest six observations in the three-day archive.' : 'Available observations in the three-day archive.'} CoinGecko does not provide original publication times for this series.</p>
        <a className="btn btn-ghost" href={data.spot.sourceUrl} target="_blank" rel="noreferrer">Data provided by CoinGecko</a>
      </div>}
    </div>
  </section>
}
