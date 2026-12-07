/* Backend trading research and consolidated reporting for the live Analytics page. Trade research covers posted exit
   fills (sales) after the period opening, grouped by one dimension, with the fills themselves paged on the server.
   A win rate counts only fills with a known realized result; the excluded count is shown beside it. */
import { useEffect, useState } from 'react'
import { Button, Callout, Card, CardHeader, Chip, Tile } from '../../components/ui'
import { count } from '../../lib/text'
import { FAILURE_TEXT, failureKind } from '../../data/liveWorkspace'
import { RESEARCH_GROUPS, readReportingPerformance, readTradeResearch, type ResearchGroup, type ReportingPerformance, type TradeResearch } from '../../data/live/research'
import { day, native, num, reasonText, reporting, venueName } from './common'

const PAGE = 25
const GROUP_LABEL: Record<ResearchGroup, string> = { venue: 'Venue', market: 'Market', outcome: 'Outcome', entryBasisBand: 'Entry price', exitQuantityBand: 'Exit size', preExitPositionSizeBand: 'Position before exit', account: 'Account' }
const BAND: Record<string, string> = { '0_to_0.25': 'Below 0.25', '0.25_to_0.50': '0.25 to 0.50', '0.50_to_0.75': '0.50 to 0.75', '0.75_or_more': '0.75 or more', under_10: 'Under 10 contracts', '10_to_100': '10 to 100', '100_to_1000': '100 to 1,000', '1000_or_more': '1,000 or more' }
const BASIS: Record<string, string> = { verified: 'Reported amount', user_declared: 'Declared amount', quantity_times_price: 'Quantity × price' }
const pct = (d: string | null) => { const x = num(d); return x == null ? 'Unavailable' : `${(x * 100).toFixed(1)}%` }

function useRead<T>(key: string, read: () => Promise<T>) {
  const [st, setSt] = useState<{ key: string; v: T | null; error: string | null } | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => { let on = true; read().then((v) => on && setSt({ key: key + tick, v, error: null }), (e) => on && setSt({ key: key + tick, v: null, error: FAILURE_TEXT[failureKind(e)] })); return () => { on = false } }, [key, tick]) // eslint-disable-line react-hooks/exhaustive-deps
  return { cur: st && st.key === key + tick ? st : null, retry: () => setTick((t) => t + 1) }
}

export function TradeResearchCard({ portfolioId, asset, asOf, from }: { portfolioId: string; asset: string; asOf: string; from: string | null }) {
  const [group, setGroup] = useState<ResearchGroup>('venue')
  const [second, setSecond] = useState<ResearchGroup | ''>('')
  const [page, setPage] = useState(0)
  const key = JSON.stringify([portfolioId, asset, asOf, from, group, second, page])
  const { cur, retry } = useRead<TradeResearch>(key, () => readTradeResearch(portfolioId, { asset, asOf, from: from!, groupBy: group, ...(second ? { secondaryGroupBy: second } : {}), offset: page * PAGE, limit: PAGE }))
  const r = cur?.v
  // Group names: venue and band labels; a market's title when one of its fills is on this page.
  const label = (dim: ResearchGroup, id: string | null) => (id == null ? (dim === 'preExitPositionSizeBand' ? 'Not established' : 'Not mapped') : dim === 'venue' ? venueName(id) : dim === 'outcome' ? id.toUpperCase()
    : dim === 'market' ? r?.items.find((i) => i.market === id)?.title ?? 'Market' : dim === 'account' ? 'Account' : BAND[id] ?? id)
  const pages = r ? Math.max(1, Math.ceil(r.total / PAGE)) : 1
  if (!from) return <Card id="research"><CardHeader title="Trade results" /><div className="card-b"><p className="unavailable">Trade results need an eligible period opening for {asset}.</p></div></Card>
  const controls = <span className="row">
    <select className="select" aria-label="Group by" value={group} onChange={(e) => { const g = e.target.value as ResearchGroup; setGroup(g); if (second === g) setSecond(''); setPage(0) }}>{RESEARCH_GROUPS.map((g) => <option key={g} value={g}>{GROUP_LABEL[g]}</option>)}</select>
    <select className="select" aria-label="Then by" value={second} onChange={(e) => { setSecond(e.target.value as ResearchGroup | ''); setPage(0) }}><option value="">No second grouping</option>{RESEARCH_GROUPS.filter((g) => g !== group).map((g) => <option key={g} value={g}>then {GROUP_LABEL[g]}</option>)}</select>
  </span>
  return (
    <Card id="research" flush>
      <CardHeader title="Trade results" sub={`Exit fills (sales) in ${asset} since ${day(from)}, from the backend’s posted ledger`} info="Exit fills only. Results of positions held to settlement are a separate population and aren’t mixed in. Win rate counts fills with a known net result; the rest are shown as excluded." right={controls} />
      {!cur && <div className="card-b"><div className="skeleton" style={{ height: 160 }} /></div>}
      {cur?.error && <div className="card-b"><Callout tone="warn" icon="alert">Trade results couldn’t be loaded. {cur.error} <button type="button" className="link" onClick={retry}>Try again</button></Callout></div>}
      {r && r.sampleCount === 0 && <div className="card-b"><div className="empty"><p>No exit fills in this period. Trade results start with the first sale.</p></div></div>}
      {r && r.sampleCount > 0 && <>
        <div className="card-b">
          <div className="tiles">
            <Tile label="Exit fills" value={String(r.sampleCount)} foot={`${r.postedCount} posted to the ledger`} />
            <Tile label="Missing cost basis" value={String(r.missingBasis)} foot="Excluded from win rate and results" />
            <Tile label="Missing fee" value={String(r.missingFee)} foot="Net results unavailable for these" />
          </div>
          {r.availability === 'work_limit' && <Callout tone="warn" icon="alert">The backend reached its work limit, so these results cover part of the period.</Callout>}
        </div>
        <div className="dt-wrap"><table className="dt" aria-label="Trade results by group">
          <thead><tr><th scope="col">{GROUP_LABEL[group]}</th>{second && <th scope="col">{GROUP_LABEL[second]}</th>}<th scope="col" className="r">Fills</th><th scope="col" className="r">With known result</th><th scope="col" className="r">Win rate</th><th scope="col" className="r">Known net realized</th></tr></thead>
          <tbody>{r.groups.map((g) => <tr key={`${g.id}|${g.secondaryId}`}><td>{label(group, g.id)}</td>{second && <td>{label(second, g.secondaryId)}</td>}<td className="r tnum">{g.sampleCount}</td><td className="r tnum">{g.eligibleCount}{g.excludedCount ? <small className="t3"> ({g.excludedCount} excluded)</small> : null}</td>
            <td className="r">{g.eligibleCount < 5 && g.winRate != null ? <span title="Fewer than 5 fills with a known result">{pct(g.winRate)} <Chip>small sample</Chip></span> : pct(g.winRate)}</td><td className="r">{native(g.knownNetRealized, asset)}</td></tr>)}</tbody>
        </table></div>
        <div className="dt-wrap"><table className="dt rec-table" aria-label="Exit fills">
          <thead><tr><th scope="col">Date</th><th scope="col">Market and outcome</th><th scope="col" className="r">Quantity</th><th scope="col" className="r">Proceeds</th><th scope="col" className="r">Entry (avg. execution)</th><th scope="col" className="r">Fee</th><th scope="col" className="r">Gross realized</th><th scope="col" className="r">Net realized</th></tr></thead>
          <tbody>{r.items.map((i) => <tr key={i.id}><td className="tnum">{day(i.at)}</td><td className="mkt">{i.title ?? 'Unnamed instrument'}{i.outcome && <small className="t3"> {i.outcome.toUpperCase()}</small>}<small className="t3" style={{ display: 'block' }}>{venueName(i.venue)}{i.positionSizeBeforeExit != null ? ` · held ${num(i.positionSizeBeforeExit)} before exit` : ''}</small></td>
            <td className="r tnum">{num(i.quantity)}</td><td className="r">{native(i.executionNotional, asset)}<small className="t3" style={{ display: 'block' }}>{BASIS[i.notionalBasis] ?? i.notionalBasis}</small></td>
            <td className="r">{i.averageEntryExecutionPrice == null ? <span className="t3">Unknown</span> : native(i.averageEntryExecutionPrice, asset)}{i.costBasis != null && <small className="t3" style={{ display: 'block' }}>basis {native(i.costBasis, asset)} incl. fees</small>}</td>
            <td className="r">{i.fee == null ? <span className="t3">not reported</span> : native(i.fee, asset)}</td>
            <td className="r">{i.grossRealized == null ? <span className="t3">Unavailable</span> : native(i.grossRealized, asset)}</td>
            <td className="r">{i.realized == null ? <span className="t3">Unavailable</span> : <>{native(i.realized, asset)}{i.realizedReturn && <small className="t3" style={{ display: 'block' }}>{pct(i.realizedReturn)}</small>}</>}</td></tr>)}</tbody>
        </table></div>
        <div className="foot"><span>{count(r.total, 'exit fill')}, page {page + 1} of {pages}</span>
          <span className="row"><Button size="sm" variant="ghost" disabled={page === 0 || !cur} onClick={() => setPage((p) => p - 1)}>Previous</Button><Button size="sm" variant="ghost" disabled={page >= pages - 1 || !cur} onClick={() => setPage((p) => p + 1)}>Next</Button></span></div>
      </>}
    </Card>
  )
}

/** All assets together in the reporting currency, using the backend's FX references (never an assumed rate). */
export function ReportingPerformanceCard({ portfolioId, asOf, from, currency }: { portfolioId: string; asOf: string; from: string | null; currency: string }) {
  const key = JSON.stringify([portfolioId, asOf, from, currency])
  const { cur, retry } = useRead<ReportingPerformance>(key, () => readReportingPerformance(portfolioId, { from: from!, asOf, currency }))
  const r = cur?.v
  return (
    <Card id="reporting">
      <CardHeader title={`All assets in ${currency}`} sub="Consolidated with the backend’s currency references; each asset’s own results are above." />
      <div className="card-b">
        {!from ? <p className="unavailable">Consolidated results need an eligible period opening.</p> : <>
          {!cur && <div className="skeleton" style={{ height: 80 }} />}
          {cur?.error && <Callout tone="warn" icon="alert">Consolidated results couldn’t be loaded. {cur.error} <button type="button" className="link" onClick={retry}>Try again</button></Callout>}
          {r && <div className="tiles">
            <Tile label="Opening value" value={reporting(num(r.openingValue), r.currency)} />
            <Tile label="Ending value" value={reporting(num(r.endingValue), r.currency)} />
            <Tile label="Time-weighted return" value={r.twr == null ? 'Unavailable' : pct(r.twr)} foot={r.twr == null ? reasonText(r.twrUnavailableReason) : `${count(r.native.length, 'asset')} combined`} />
          </div>}
        </>}
      </div>
    </Card>
  )
}
