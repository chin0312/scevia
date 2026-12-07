/* Save as paper portfolio: the review of what converting a scenario would create. A paper portfolio tracks a
   hypothetical portfolio forward from its inception; it is not a scenario (which compares against a frozen start) and
   never touches an actual portfolio. The review keeps two dates apart:
   - the scenario's frozen marks (as of the scenario's start), shown for context and never called current prices;
   - the proposed inception, whose entry prices are the references read when the paper portfolio is created.
   Every holding the scenario ends with is listed, including one without a mark (its entry value is unknown, never
   dropped). Cash is per venue and never negative: an underfunded scenario can't be converted until it is funded.
   Amounts in different settlement assets are never added together. Fees are unknown, not 0.
   Creating it needs the backend paper ledger (portfolio mode, virtual funding and hypothetical records). Until that
   contract exists the confirm action is disabled and says why; nothing is stored in the browser instead. */
import { useState } from 'react'
import { Modal } from '../../components/overlays'
import { Button, Callout, Chip, PlatformBadge } from '../../components/ui'
import { fmt, fmtPx, qty } from '../../lib/format'
import { fmtDate, type Simulation } from '../../lib/finance'
import { PLATFORM_NAME } from '../../data/labels'
import { assetDisplay, venueInfo } from '../../data/venues'
import { joinList } from '../../lib/text'

export const PAPER_UNAVAILABLE = 'Creating a paper portfolio needs the paper portfolio ledger, which isn’t available yet'
/** A venue's settlement asset when it has exactly one; otherwise the venue's cash stays its own group. */
const assetOf = (p: string) => { const a = venueInfo(p).settlementAssets; return a.length === 1 ? a[0] : null }

export function SaveAsPaper({ name, sim, today, asOf, onClose }: { name: string; sim: Simulation; today: string; asOf: string; onClose: () => void }) {
  const [title, setTitle] = useState(`${name} (paper)`)
  const held = Object.values(sim.holdings).filter((h) => h.shares > 0)
  const missing = held.filter((h) => h.mark == null)
  const short = Object.entries(sim.shortfall).filter(([, v]) => v > 0.005)
  // Per settlement asset: known marked positions and non-negative cash. A venue with an unestablished asset is its own group.
  const groups = new Map<string, { label: string; positions: number; cash: number; unknown: number }>()
  const group = (p: string) => { const a = assetOf(p), k = a ?? 'venue:' + p; const g = groups.get(k) ?? { label: a ? assetDisplay(a) : `${PLATFORM_NAME[p as keyof typeof PLATFORM_NAME] ?? p} (asset not established)`, positions: 0, cash: 0, unknown: 0 }; groups.set(k, g); return g }
  for (const h of held) { const g = group(h.platform); if (h.mark == null) g.unknown++; else g.positions += h.shares * h.mark }
  const cash = Object.entries(sim.cash).filter(([, v]) => Math.abs(v) >= 0.005)
  for (const [p, v] of cash) group(p).cash += Math.max(0, v)
  const feesKnown = sim.feesUnavailable.length === 0
  const blocked = short.length > 0
  return (
    <Modal title="Save as paper portfolio" sub="Review what the paper portfolio would start with" onClose={onClose} width={680}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled title={blocked ? 'Fund the scenario first' : PAPER_UNAVAILABLE}>Create paper portfolio</Button></>}>
      <div className="paper-review">
        <label className="add-field"><span className="l">Name</span><input className="text-input" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} /></label>
        <dl className="kv">
          <dt>Scenario marks</dt><dd>Frozen as of {fmtDate(asOf)}, the scenario’s start. Shown for context; they aren’t current prices.</dd>
          <dt>Proposed inception</dt><dd>{fmtDate(today)}. Entry prices would be the references read at creation: the market’s prices, not fills and not a forecast.</dd>
          <dt>Fees</dt><dd>{feesKnown ? `Scenario fees ${fmt(sim.fees, 2)}. ` : 'Some scenario fees are unknown. '}No fee is recorded for the conversion itself (unknown, not 0).</dd>
          <dt>Virtual capital</dt><dd>{[...groups.values()].length === 0 ? 'None' : [...groups.values()].map((g) => (
            <span key={g.label} className="tnum" style={{ display: 'block' }}>{g.label}: {g.unknown ? <>at least {fmt(g.positions + g.cash, 2)} <small className="t3">({g.unknown} holding{g.unknown === 1 ? '' : 's'} without a mark)</small></> : fmt(g.positions + g.cash, 2)} <small className="t3">positions {fmt(g.positions, 2)} + cash {fmt(g.cash, 2)}</small></span>))}
            {groups.size > 1 && <small className="t3">Different assets are kept separate, not added together.</small>}</dd>
        </dl>
        {blocked && <Callout tone="warn" icon="alert">This scenario buys more than its cash on {joinList(short.map(([p]) => PLATFORM_NAME[p as keyof typeof PLATFORM_NAME] ?? p))}{short.length === 1 ? ` (short ${fmt(short[0][1], 2)})` : ''}. A paper portfolio can’t start with negative cash, so add funding to the scenario before converting it.</Callout>}
        {missing.length > 0 && <Callout icon="info">{missing.length === 1 ? 'One holding has' : `${missing.length} holdings have`} no mark in the scenario. {missing.length === 1 ? 'It stays' : 'They stay'} in the paper portfolio with an unknown entry value until a reference is available.</Callout>}
        <div className="dt-wrap"><table className="dt">
          <thead><tr><th scope="col">Holding</th><th scope="col" className="r">Shares</th><th scope="col" className="r">Scenario mark</th><th scope="col" className="r">Value at that mark</th></tr></thead>
          <tbody>
            {held.length === 0 && <tr><td colSpan={4}><div className="empty"><p>This scenario ends with no holdings.</p></div></td></tr>}
            {held.map((h) => <tr key={h.id}>
              <td className="mkt"><div className="mk"><PlatformBadge p={h.platform} /><div><b>{h.title}</b><small>{h.side}, {PLATFORM_NAME[h.platform]}</small></div></div></td>
              <td className="r">{qty(h.shares)}</td>
              <td className="r">{h.mark == null ? <Chip tone="warn">No mark</Chip> : fmtPx(h.mark)}</td>
              <td className="r">{h.mark == null ? 'Unknown' : fmt(h.shares * h.mark, 2)}</td>
            </tr>)}
            {cash.map(([p, v]) => <tr key={p}><td><span className="row"><PlatformBadge p={p} size={16} />Virtual cash on {PLATFORM_NAME[p as keyof typeof PLATFORM_NAME]}</span></td><td /><td /><td className="r">{v < 0 ? <span className="t3">0.00 <small>(short {fmt(-v, 2)})</small></span> : fmt(v, 2)}</td></tr>)}
          </tbody>
        </table></div>
        <small className="t3">The scenario stays as it is. A paper portfolio is hypothetical and is kept apart from actual portfolios; it never changes Overview, Analytics or Risk of an actual portfolio.</small>
        <Callout icon="info">{PAPER_UNAVAILABLE}. You can review the conversion now; nothing is created.</Callout>
      </div>
    </Modal>
  )
}
