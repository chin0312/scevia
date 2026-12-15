/* Evidence tables for a backend portfolio: the plain record of what the backend returned, reachable with ?view=evidence
   beside the full Overview, Analytics and Risk pages. Kept until those pages are verified against a running backend. */
import { useActiveWorkspace } from '../lib/workspaceContext'
import { fmtRatio } from '../lib/format'
import { Card, CardHeader, PageHead, Tile } from '../components/ui'
import { MarketDiscovery } from './live/MarketDiscovery'
import { LiveNotices, Unavailable, contract, instant, native, pricePlaces, useWholeScopes } from './live/common'

function DataTable({ headings, values }: { headings: string[]; values: string[][] }) {
  if (!values.length) return <p className="t3">No eligible evidence for this view.</p>
  return <div className="dt-wrap"><table className="dt"><thead><tr>{headings.map((name) => <th key={name} scope="col">{name}</th>)}</tr></thead>
    <tbody>{values.map((cells, i) => <tr key={i}>{cells.map((cell, j) => <td key={headings[j]}>{cell}</td>)}</tr>)}</tbody></table></div>
}

export default function LivePortfolio({ section }: { section: 'Overview' | 'Analytics' | 'Risk' }) {
  const { snapshot } = useActiveWorkspace()
  if (!snapshot.live) return null
  return <Evidence section={section} live={snapshot.live} name={snapshot.summary.name} />
}

function Evidence({ section, live, name }: { section: 'Overview' | 'Analytics' | 'Risk'; live: NonNullable<ReturnType<typeof useActiveWorkspace>['snapshot']['live']>; name: string }) {
  // Per-asset history is shown only here and in Analytics; it is read when this section needs it.
  const scopes = useWholeScopes(live, section === 'Analytics')
  const { valuation } = live
  return <main>
    <PageHead title={`${section} evidence`} caption={name} />
    <LiveNotices live={live} />
    {section === 'Overview' && <>
      <div className="tiles">
        <Tile label={`Value in ${valuation.reporting.currency}`} value={valuation.reporting.completeValue ?? 'Unavailable'} />
        <Tile label="Known reconstructed subtotal" value={valuation.reporting.reconstructedKnownSubtotal ?? 'Unavailable'} />
        <Tile label="Valued as of" value={instant(valuation.asOf)} />
      </div>
      <Card><CardHeader title="Native balances" /><DataTable headings={['Venue', 'Cash', 'Portfolio value']}
        values={valuation.cash.map((row) => [row.venue, native(row.balance, row.asset), native(row.portfolioValue, row.asset)])} /></Card>
      {scopes.map(({ asset, exposure }) => <Card key={asset}><CardHeader title={`Holdings in ${asset}`} />
        {exposure.ok ? <DataTable headings={['Market', 'Venue', 'Outcome', 'Quantity', 'Mark', 'Market value']}
          values={exposure.value.instruments.map((row) => [row.title ?? 'Unmapped instrument', row.venue, row.outcome ?? 'Unavailable', row.quantity,
            row.markStatus === 'stale' ? 'Stale reference' : contract(row.mark, pricePlaces(row.mark), asset), native(row.knownMarketValue, asset)])} />
          : <div className="card-b"><Unavailable r={exposure} what="Holdings" /></div>}</Card>)}
      <MarketDiscovery />
    </>}
    {section === 'Analytics' && scopes.map(({ asset, performance }) => <Card key={asset}>
      <CardHeader title={`Performance in ${asset}`} sub="Canonical financial evidence" />
      {performance.ok ? <>
        <div className="tiles">
          <Tile label="Time-weighted return" value={fmtRatio(performance.value.twr.value)} />
          <Tile label="Maximum drawdown" value={fmtRatio(performance.value.maximumDrawdown.value)} />
        </div>
        <DataTable headings={['As of', 'Value', 'Valuation quality']} values={performance.value.history.slice(-30).map((point) =>
          [instant(point.asOf), native(point.value, asset), point.quality.replaceAll('_', ' ')])} />
      </> : <div className="card-b"><Unavailable r={performance} what="Performance" /></div>}
    </Card>)}
    {section === 'Risk' && scopes.map(({ asset, exposure }) => <Card key={asset}><CardHeader title={`Exposure in ${asset}`} />
      {exposure.ok ? <>
        <DataTable headings={['Instrument', 'Best bid', 'Best ask', 'Visible bid value (indicative)']}
          values={(exposure.value.liquidity?.rows ?? []).map((row) => { const p = pricePlaces(row.bestBid, row.bestAsk)
            return [exposure.value.instruments.find((i) => i.instrument === row.instrument)?.title ?? 'Unmapped instrument', contract(row.bestBid, p, asset), contract(row.bestAsk, p, asset), native(row.visibleBidValue, asset)] })} />
        {exposure.value.settlement.status === 'exact' ? <p>Gross payout range {native(exposure.value.settlement.worstPayout, asset)} – {native(exposure.value.settlement.bestPayout, asset)}</p>
          : <p className="t3">Verified settlement range unavailable.</p>}
      </> : <div className="card-b"><Unavailable r={exposure} what="Exposure" /></div>}
    </Card>)}
    {!scopes.length && <p className="t3">No eligible native asset balances or holdings were returned.</p>}
  </main>
}
