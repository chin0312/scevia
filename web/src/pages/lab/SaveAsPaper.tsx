/* Save as paper portfolio: the review of what converting a scenario would create. A paper portfolio tracks a
   hypothetical portfolio forward from its inception; it is not a scenario (which compares against a frozen start) and
   never touches an actual portfolio. The review shows exactly what would be recorded:
   - each holding the scenario ends with, entered at its current reference price on the inception date (the market's
     price, not a forecast, and not a fill anyone received); a holding without a current price can't be converted;
   - the scenario's remaining cash on each venue, as virtual cash;
   - the virtual capital: the sum of both, which is the paper portfolio's starting value.
   Creating it needs the backend paper ledger (portfolio mode, virtual funding and hypothetical records). Until that
   contract exists the confirm action is disabled and says why; nothing is stored in the browser instead. */
import { useState } from 'react'
import { Modal } from '../../components/overlays'
import { Button, Callout, Chip, PlatformBadge } from '../../components/ui'
import { fmt, fmtPx, qty } from '../../lib/format'
import { fmtDate, type Simulation } from '../../lib/finance'
import { PLATFORM_NAME } from '../../data/labels'

export const PAPER_UNAVAILABLE = 'Creating a paper portfolio needs the paper portfolio ledger, which isn’t available yet'

export function SaveAsPaper({ name, sim, today, onClose }: { name: string; sim: Simulation; today: string; onClose: () => void }) {
  const [title, setTitle] = useState(`${name} (paper)`)
  const held = Object.values(sim.holdings).filter((h) => h.shares > 0)
  const priced = held.filter((h) => h.mark != null)
  const missing = held.length - priced.length
  const positions = priced.reduce((t, h) => t + h.shares * h.mark!, 0)
  const cash = Object.entries(sim.cash).filter(([, v]) => Math.abs(v) >= 0.005)
  const cashTotal = cash.reduce((t, [, v]) => t + v, 0)
  const short = Object.values(sim.shortfall).some((v) => v > 0.005)
  return (
    <Modal title="Save as paper portfolio" sub="Review what the paper portfolio would start with" onClose={onClose} width={640}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled title={PAPER_UNAVAILABLE}>Create paper portfolio</Button></>}>
      <div className="paper-review">
        <label className="add-field"><span className="l">Name</span><input className="text-input" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} /></label>
        <dl className="kv">
          <dt>Tracked from</dt><dd>{fmtDate(today)} (inception)</dd>
          <dt>Entry prices</dt><dd>Current reference prices on that date. They’re the market’s prices, not fills and not a forecast.</dd>
          <dt>Fees</dt><dd>Not recorded for the conversion (unknown, not 0)</dd>
          <dt>Virtual capital</dt><dd className="tnum">{fmt(positions + cashTotal, 2)} <small className="t3">positions {fmt(positions, 2)} + cash {fmt(cashTotal, 2)}</small></dd>
        </dl>
        {short && <Callout tone="warn" icon="alert">This scenario buys more than its cash on a venue. The paper portfolio would start with the positions as shown and the shortfall as negative virtual cash.</Callout>}
        {missing > 0 && <Callout tone="warn" icon="alert">{missing === 1 ? 'One holding has' : `${missing} holdings have`} no current price, so {missing === 1 ? 'it' : 'they'} can’t be entered and would be left out.</Callout>}
        <div className="dt-wrap"><table className="dt">
          <thead><tr><th scope="col">Holding</th><th scope="col" className="r">Shares</th><th scope="col" className="r">Entry (reference)</th><th scope="col" className="r">Value</th></tr></thead>
          <tbody>
            {held.length === 0 && <tr><td colSpan={4}><div className="empty"><p>This scenario ends with no holdings.</p></div></td></tr>}
            {held.map((h) => <tr key={h.id}>
              <td className="mkt"><div className="mk"><PlatformBadge p={h.platform} /><div><b>{h.title}</b><small>{h.side}, {PLATFORM_NAME[h.platform]}</small></div></div></td>
              <td className="r">{qty(h.shares)}</td>
              <td className="r">{h.mark == null ? <Chip tone="warn">No current price</Chip> : fmtPx(h.mark)}</td>
              <td className="r">{h.mark == null ? '—' : fmt(h.shares * h.mark, 2)}</td>
            </tr>)}
            {cash.map(([p, v]) => <tr key={p}><td><span className="row"><PlatformBadge p={p} size={16} />Virtual cash on {PLATFORM_NAME[p]}</span></td><td /><td /><td className="r">{fmt(v, 2)}</td></tr>)}
          </tbody>
        </table></div>
        <small className="t3">The scenario stays as it is. A paper portfolio is hypothetical and is kept apart from actual portfolios; it never changes Overview, Analytics or Risk of an actual portfolio.</small>
        <Callout icon="info">{PAPER_UNAVAILABLE}. You can review the conversion now; nothing is created.</Callout>
      </div>
    </Modal>
  )
}
