/* Consolidated reporting for the live Analytics page. Trade research is in TradeResearch.tsx. */
import { useEffect, useState } from 'react'
import { Callout, Card, CardHeader, Tile } from '../../components/ui'
import { count } from '../../lib/text'
import { FAILURE_TEXT, failureKind } from '../../data/liveWorkspace'
import { readReportingPerformance, type ReportingPerformance } from '../../data/live/research'
import { num, reasonText, reporting } from './common'

const pct = (d: string | null) => { const x = num(d); return x == null ? 'Unavailable' : `${(x * 100).toFixed(1)}%` }

function useRead<T>(key: string, read: () => Promise<T>) {
  const [st, setSt] = useState<{ key: string; v: T | null; error: string | null } | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => { let on = true; read().then((v) => on && setSt({ key: key + tick, v, error: null }), (e) => on && setSt({ key: key + tick, v: null, error: FAILURE_TEXT[failureKind(e)] })); return () => { on = false } }, [key, tick]) // eslint-disable-line react-hooks/exhaustive-deps
  return { cur: st && st.key === key + tick ? st : null, retry: () => setTick((t) => t + 1) }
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
