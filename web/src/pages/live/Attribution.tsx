/* The Fixture's Attribution card for a backend portfolio: the net P&L bridge of the period (realized before fees, fees on
   closed positions, change in unrealized, net P&L, from the backend's tracked results at the period's first and last
   points) and realized results grouped by category, platform, market, side or account (the backend's trade research
   in the reporting currency). A group opens its exits. Fees per group aren't reported in the reporting currency, so the
   table shows exits and realized results. */
import { useState } from 'react'
import { Card, CardHeader, Seg, cx } from '../../components/ui'
import { Drawer } from '../../components/overlays'
import { Waterfall } from '../../components/Waterfall'
import { HELP } from '../../lib/help'
import { count } from '../../lib/text'
import { readTradeResearch, type ExitFill, type ResearchGroup } from '../../data/live/research'
import { change, type ReportPoint } from './Report'
import { day, marketTitle, num, useRead, venueName } from './common'

const BY = ['Category', 'Platform', 'Market', 'Side', 'Account'] as const
type By = (typeof BY)[number]
const GROUP: Record<By, ResearchGroup> = { Category: 'category', Platform: 'venue', Market: 'market', Side: 'outcome', Account: 'account' }
const keyOf = (by: By, f: ExitFill) => (by === 'Category' ? f.category : by === 'Platform' ? f.venue : by === 'Market' ? f.market : by === 'Side' ? f.outcome : f.account)

export function LiveAttribution({ portfolioId, pts, asOf, from, currency, asset, venue, smoney, initial }: {
  portfolioId: string; pts: ReportPoint[]; asOf: string; from: string; currency: string; asset: string | null; venue?: string | null
  smoney: (n: number) => string; initial: 'Category' | 'Platform'
}) {
  const [by, setBy] = useState<By>(initial)
  const [all, setAll] = useState(false)
  const [open, setOpen] = useState<{ title: string; items: ExitFill[] } | null>(null)
  const q = { asset, currency: asset ? null : currency, ...(venue ? { venue } : {}), asOf, from, groupBy: GROUP[by], offset: 0, limit: 100 }
  const r = useRead(JSON.stringify(['attr', portfolioId, q]), () => readTradeResearch(portfolioId, q))
  const res = r.value
  const accounts = new Map<string, string>()
  const label = (id: string | null, items: ExitFill[]) => {
    if (id == null) return by === 'Category' ? 'No category recorded' : 'No group recorded'
    if (by === 'Platform') return venueName(id)
    if (by === 'Market') return marketTitle(items[0]?.title) ?? 'Unnamed market'
    if (by === 'Account') { const v = items[0]?.venue; const n = [...accounts.values()].filter((x) => x.startsWith(venueName(v ?? ''))).length; const name = accounts.get(id) ?? `${venueName(v ?? 'Account')}${n ? ` ${n + 1}` : ''}`; accounts.set(id, name); return name }
    return id
  }
  const net = (g: { knownNetRealized: string | null }) => num(g.knownNetRealized)
  const groups = (res?.groups ?? []).map((g) => { const items = (res?.items ?? []).filter((f) => keyOf(by, f) === g.id); return { ...g, items, label: label(g.id, items), sub: by === 'Market' ? venueName(items[0]?.venue ?? '') : null, net: net(g) } })
    .sort((a, b) => (by === 'Market' ? Math.abs(b.net ?? 0) - Math.abs(a.net ?? 0) : (b.net ?? -Infinity) - (a.net ?? -Infinity)))
  const measured = groups.filter((group) => group.net !== null)
  const shown = by === 'Market' && !all ? measured.slice(0, 12) : measured
  const maxAbs = Math.max(1e-9, ...shown.map((g) => Math.abs(g.net ?? 0)))
  const realized = change(pts, 'realized'), fees = change(pts, 'fees'), netPnl = change(pts, 'pnl')
  const unrealized = netPnl != null && realized != null ? netPnl - realized : null
  const steps = realized != null && fees != null && unrealized != null && netPnl != null ? [
    { key: 'realizedGross', label: 'Realized before fees', value: realized + fees },
    { key: 'closedFees', label: 'Fees on closed trades', value: -fees },
    { key: 'unrealized', label: 'Change in unrealized', value: unrealized },
    { key: 'net', label: 'Net P&L', value: netPnl, total: true },
  ] : null
  const total = res ? res.groups.reduce<number | null>((a, g) => (a == null || net(g) == null ? null : a + net(g)!), 0) : null
  // Exits are converted at each exit; the bridge's realized result also includes settlements and is converted at the
  // period's points, so the table reconciles to it with the difference shown on its own line.
  const other = total != null && realized != null && Math.abs(realized - total) >= 0.005 ? realized - total : null
  const axis = (v: number) => `${v < 0 ? '−' : ''}${Math.abs(v) >= 1000 ? `${(Math.abs(v) / 1000).toFixed(1)}k` : Math.abs(v).toFixed(Math.abs(v) < 10 ? 2 : 0)}`
  const openGroup = (g: (typeof groups)[number]) => g.items.length && setOpen({ title: `${g.label} exits`, items: g.items })
  return (
    <Card id="attribution" flush>
      <CardHeader title="Attribution" info={HELP.attribution} />
      {steps && <div className="card-b attr-bridge"><Waterfall label="Net P&L bridge" steps={steps} fmt={smoney} yFmt={axis} /></div>}
      <div className="attr-tools"><span className="t3">Exit results by</span><Seg label="Group by" options={BY} value={by} onChange={(b) => { setBy(b); setAll(false) }} /></div>
      {r.loading ? <div className="card-b"><div className="skeleton" style={{ height: 'var(--space-12)' }} aria-busy="true" aria-label="Loading attribution" /></div>
        : r.error ? <div className="card-b"><p className="unavailable" role="status">Attribution unavailable. {r.error} <button type="button" className="link" onClick={r.retry}>Try again</button></p></div>
        : measured.length === 0 ? <div className="card-b"><p className="t3">{groups.length ? 'Review the exit records in Trading research for results in their settlement assets.' : 'No positions were closed or reduced in this period.'}</p></div> : (
        <div className="dt-wrap"><table className="dt attr-t">
          <thead><tr><th scope="col">{by}</th><th scope="col" className="r">Exits</th><th scope="col" className="r">Realized</th><th scope="col" aria-label="Share" /></tr></thead>
          <tbody>
            {shown.map((g) => (
              <tr key={g.id ?? 'none'} className={cx(g.items.length > 0 && 'clickable')} tabIndex={g.items.length ? 0 : undefined} aria-label={`${g.label}: ${g.net == null ? 'unavailable' : smoney(g.net)} realized across ${count(g.sampleCount, 'exit')}. View exits`}
                onClick={() => openGroup(g)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); openGroup(g) } }}>
                <td className="mkt">{g.label}{g.sub && <small className="t3 cell-sub">{g.sub}</small>}</td><td className="r t2">{g.sampleCount}</td>
                <td className={cx('r', (g.net ?? 0) >= 0 ? 'gain' : 'loss')}>{g.net == null ? <span className="t3">Unavailable</span> : smoney(g.net)}</td>
                <td className="attr-bar"><i className={(g.net ?? 0) >= 0 ? 'pos' : 'neg'} style={{ width: `${(Math.abs(g.net ?? 0) / maxAbs) * 100}%` }} /></td>
              </tr>))}
            {by === 'Market' && measured.length > 12 && <tr><td colSpan={4}><button type="button" className="link" onClick={() => setAll((x) => !x)}>{all ? 'Show top 12' : `Show all ${measured.length} markets`}</button></td></tr>}
          </tbody>
          <tfoot>
            {total != null && <tr><th scope="row">Realized at exits</th><td className="r t2">{res?.sampleCount}</td><td className={cx('r', (total ?? 0) >= 0 ? 'gain' : 'loss')}>{total == null ? '—' : smoney(total)}</td><td /></tr>}
            {other != null && <tr><th scope="row">Other realized <small className="t3">settlements and conversion timing</small></th><td /><td className={cx('r', other >= 0 ? 'gain' : 'loss')}>{smoney(other)}</td><td /></tr>}
            {other != null && realized != null && <tr><th scope="row">Realized</th><td /><td className={cx('r', realized >= 0 ? 'gain' : 'loss')}>{smoney(realized)}</td><td /></tr>}
            {!steps && unrealized != null && <tr><th scope="row">Change in unrealized</th><td /><td className={cx('r', unrealized >= 0 ? 'gain' : 'loss')}>{smoney(unrealized)}</td><td /></tr>}
            {!steps && netPnl != null && <tr><th scope="row">Net P&amp;L</th><td /><td className={cx('r', netPnl >= 0 ? 'gain' : 'loss')}>{smoney(netPnl)}</td><td /></tr>}
          </tfoot>
        </table></div>)}
      {measured.length > 0 && groups.some((group) => group.excludedCount > 0) && <p className="card-b t3">Grouped amounts cover exits with results in {asset ?? currency}. Review the activity in Trading research for the underlying records.</p>}
      {open && (
        <Drawer title={open.title} sub={`${count(open.items.length, 'exit')}, worst first`} onClose={() => setOpen(null)}>
          {[...open.items].sort((a, b) => (num(a.reportingNet ?? a.realized) ?? 0) - (num(b.reportingNet ?? b.realized) ?? 0)).map((f) => {
            const n = num(f.reportingNet)
            return <div className="list-row" key={f.id}><span>{marketTitle(f.title) ?? 'Unnamed market'}{f.outcome ? ` ${f.outcome}` : ''}<small className="t3" style={{ display: 'block' }}>{venueName(f.venue)}, {day(f.at)}{f.quantity ? `, ${f.quantity} contracts` : ''}</small></span><span className={cx('r', (n ?? 0) >= 0 ? 'gain' : 'loss')}>{n == null ? '—' : smoney(n)}</span></div>
          })}
          <p className="t3">Realized after fees, converted to {currency} by the backend at each exit.</p>
        </Drawer>
      )}
    </Card>
  )
}
