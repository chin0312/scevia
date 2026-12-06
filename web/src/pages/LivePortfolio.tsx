import { useState } from 'react'
import { useActiveWorkspace } from '../lib/workspaceContext'
import { backendRequest, record, rows, str, type ApiRecord } from '../data/liveWorkspace'
import { readDecimal } from '../data/workspace'
import { fmtNative, pct } from '../lib/format'
import { Button, Callout, Card, CardHeader, PageHead, Tile } from '../components/ui'

const amount = (value: unknown, asset: string) => {
  const n = readDecimal(value)
  return n === null ? 'Unavailable' : fmtNative(n, asset)
}
const metric = (parent: ApiRecord, key: string, format: (value: number) => string) => {
  const n = readDecimal(record(parent[key]).value)
  return n === null ? 'Unavailable' : format(n)
}
function DataTable({ headings, values }: { headings: string[]; values: string[][] }) {
  if (!values.length) return <p className="t3">No eligible evidence for this view.</p>
  return <div className="dt-wrap"><table className="dt"><thead><tr>{headings.map((name) => <th key={name} scope="col">{name}</th>)}</tr></thead>
    <tbody>{values.map((cells, i) => <tr key={i}>{cells.map((cell, j) => <td key={headings[j]}>{cell}</td>)}</tr>)}</tbody></table></div>
}

function MarketDiscovery() {
  const [markets, setMarkets] = useState<ApiRecord[]>([])
  const [references, setReferences] = useState<ApiRecord[]>([])
  const [status, setStatus] = useState<'idle' | 'loading' | 'empty' | 'unavailable' | 'ready'>('idle')
  const [selection, setSelection] = useState('')
  async function discover() {
    setStatus('loading')
    setReferences([])
    try {
      const result = record(await backendRequest('market-evidence/hyperliquid'))
      const eligible = rows(result.markets).filter((market) => str(market.id) && str(market.title))
      setMarkets(eligible)
      setStatus(eligible.length ? 'ready' : 'empty')
    } catch {
      setMarkets([])
      setStatus('unavailable')
    }
  }
  async function readMarket(market: ApiRecord) {
    setSelection(str(market.title) ?? '')
    setReferences([])
    setStatus('loading')
    try {
      const result = record(await backendRequest('market-evidence', { provider: 'hyperliquid', market: market.id }))
      const ids = rows(result.outcomes).flatMap((outcome) => str(outcome.id) ?? [])
      if (result.status !== 'identified' || !ids.length) throw new Error('market_reference_unavailable')
      const refs = record(await backendRequest('market-references?' + new URLSearchParams({ instruments: ids.join(',') })))
      setReferences(rows(refs.references).map((ref) => ({ ...ref, outcome: rows(result.outcomes).find((leg) => leg.id === (ref.id ?? ref.instrumentId))?.outcome })))
      setStatus('ready')
    } catch { setStatus('unavailable') }
  }
  return <Card><CardHeader title="Market discovery" sub="Hyperliquid outcome markets"
    right={<Button disabled={status === 'loading'} onClick={() => { void discover() }}>Browse markets</Button>} />
    {status === 'unavailable' && <p className="t3">Market evidence is currently unavailable.</p>}
    {status === 'empty' && <p className="t3">No markets were returned.</p>}
    {markets.map((row) => <div className="list-row" key={String(row.id)}><span>{String(row.title)}</span>
      <Button disabled={status === 'loading'} onClick={() => { void readMarket(row) }}>View prices</Button></div>)}
    {references.length > 0 && <><CardHeader title={selection} /><DataTable headings={['Outcome', 'Price', 'Availability']}
      values={references.map((row) => [str(row.outcome) ?? str(row.nativeInstrument) ?? 'Unknown',
        amount(row.price, str(row.asset) ?? 'USDC'), str(row.availability)?.replaceAll('_', ' ') ?? 'Unavailable'])} /></>}
  </Card>
}

export default function LivePortfolio({ section }: { section: 'Overview' | 'Analytics' | 'Risk' }) {
  const { snapshot, refresh } = useActiveWorkspace()
  if (!snapshot.live) return null
  const { valuation, scopes } = snapshot.live
  const reporting = record(valuation.reporting)
  const currency = str(reporting.currency) ?? 'USD'
  return <main>
    <PageHead title={section} caption={snapshot.summary.name}
      actions={<Button onClick={() => { void refresh() }} disabled={snapshot.status === 'refreshing'} icon="reset">Refresh now</Button>} />
    {snapshot.reason && <Callout tone="warn">{snapshot.reason === 'partial_market_refresh' ? 'Some markets did not return fresh prices.' : 'The last refresh failed. Showing the previous backend result.'}</Callout>}
    {section === 'Overview' && <>
      <div className="tiles">
        <Tile label="Reporting portfolio value" value={amount(reporting.completeValue, currency)} />
        <Tile label="Known reconstructed subtotal" value={amount(reporting.reconstructedKnownSubtotal, currency)} />
        <Tile label="Valued as of" value={new Date(snapshot.valuationAsOf!).toLocaleString()} />
      </div>
      <Card><CardHeader title="Native balances" /><DataTable headings={['Venue', 'Cash', 'Portfolio value']}
        values={rows(valuation.cash).map((row) => [str(row.venue) ?? 'Unknown', amount(row.balance, String(row.asset)),
          amount(row.portfolioValue, String(row.asset))])} /></Card>
      {scopes.map(({ asset, exposure }) => <Card key={asset}><CardHeader title={`Holdings · ${asset}`} />
        <DataTable headings={['Market', 'Venue', 'Outcome', 'Quantity', 'Mark', 'Market value']}
          values={rows(record(exposure.exposure).instruments).map((row) => [str(row.title) ?? 'Unmapped instrument',
            str(row.venue) ?? 'Unknown', str(row.outcome) ?? 'Unavailable', str(row.quantity) ?? 'Unavailable',
            row.markStatus === 'stale' ? 'Stale reference' : amount(row.mark, asset), amount(row.knownMarketValue, asset)])} /></Card>)}
      <MarketDiscovery />
    </>}
    {section === 'Analytics' && scopes.map(({ asset, performance }) => <Card key={asset}>
      <CardHeader title={`Performance · ${asset}`} sub="Canonical financial evidence" />
      <div className="tiles">
        <Tile label="Investment gain" value={metric(record(performance?.bridge), 'netInvestmentGain', (v) => fmtNative(v, asset))} />
        <Tile label="Time-weighted return" value={metric(record(performance?.returns), 'twr', pct)} />
        <Tile label="Maximum drawdown" value={metric(record(performance?.returns), 'maximumDrawdown', pct)} />
      </div>
      <DataTable headings={['As of', 'Value', 'Valuation quality']} values={rows(performance?.history).slice(-30).map((point) =>
        [str(point.asOf) ?? 'Unavailable', amount(point.value, asset), str(point.valuationQuality)?.replaceAll('_', ' ') ?? 'Unavailable'])} />
    </Card>)}
    {section === 'Risk' && scopes.map(({ asset, exposure }) => {
      const eventNames = new Map(rows(record(exposure.exposure).instruments).flatMap((row) =>
        typeof row.event === 'string' && typeof row.title === 'string' ? [[row.event, row.title] as const] : []))
      const liquidity = record(exposure.liquidity)
      const instruments = new Map(rows(record(exposure.exposure).instruments).map((row) => [row.instrument, row.title]))
      const settlement = record(record(exposure.settlement).result)
      return <Card key={asset}><CardHeader title={`Exposure · ${asset}`} />
        <DataTable headings={['Event exposure', 'Known value', 'Unavailable marks']}
          values={rows(record(exposure.exposure).byEvent).map((row) => [eventNames.get(String(row.event)) ?? 'Unmapped event',
            amount(row.knownValue, asset), String(row.unavailableMarks ?? 'Unavailable')])} />
        <CardHeader title="Observed top-of-book depth" />
        <DataTable headings={['Instrument', 'Best bid', 'Best ask', 'Visible bid value']}
          values={rows(liquidity.rows).map((row) => [str(instruments.get(row.instrument)) ?? 'Unmapped instrument',
            amount(row.bestBid, asset), amount(row.bestAsk, asset), amount(row.visibleBidValue, asset)])} />
        {settlement.status !== 'exact' && <p className="t3">Verified settlement range unavailable.</p>}
        {settlement.status === 'exact' && <p>Gross payout range {amount(record(settlement.worst).payout, asset)} – {amount(record(settlement.best).payout, asset)}</p>}
      </Card>
    })}
    {!scopes.length && <Callout>No eligible native asset balances or holdings were returned.</Callout>}
  </main>
}
