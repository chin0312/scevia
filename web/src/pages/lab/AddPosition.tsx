/* Add markets to a scenario: pick several instruments from your holdings, market search or a supported link, review
   the selection, then add them together. Each pick is one explicit outcome of one market; nothing is added for a
   whole event. Nothing is traded or stored as a holding: the result is hypothetical rows in the scenario. */
import { useState } from 'react'
import { Modal } from '../../components/overlays'
import { Button, PlatformBadge, SideChip, Tabs, cx } from '../../components/ui'
import { EvidenceBadges, MarketLink, MarketSearch } from '../../components/MarketPicker'
import { PLATFORM_NAME } from '../../data/labels'
import { instrumentKey, type Adjustment, type Baseline, type InstrumentRef, type Position, type Finance } from '../../lib/finance'
import { qty } from '../../lib/format'
import { accountName } from '../../lib/useWorkspace'
import { useFinance } from '../../lib/financeContext'

type Source = 'Your holdings' | 'Search markets' | 'Paste link'
/** One pick: an instrument, and the actual holding it refers to when picked from your holdings (account-specific). */
interface Pick { key: string; i: InstrumentRef; held: Position | null }

/** Turn a pick into a scenario row. A pick from your holdings refers to that account's position: in a current-portfolio
 *  scenario it starts at its current size (no trade); from scratch it starts from zero with no quantity. A searched
 *  instrument that exactly one account holds maps to that holding; when several accounts hold it, it is added as a
 *  new purchase (choose the account under "Your holdings" to change an existing one). Nothing is pre-filled for new
 *  instruments. */
export function rowFor(F: { holdingsOfInstrument: Finance['holdingsOfInstrument']; instrumentOfPosition: Finance['instrumentOfPosition'] }, i: InstrumentRef, baseline: Baseline, held?: Position | null): Adjustment {
  const hs = held ? [held] : F.holdingsOfInstrument(i)
  const p = hs.length === 1 ? hs[0] : null
  if (p && baseline === 'portfolio') return { id: p.id, to: p.shares, price: p.mark, instrument: F.instrumentOfPosition(p) }
  return { id: p ? p.id : instrumentKey(i), to: null, price: null, instrument: i }
}

export function AddPositionModal({ baseline, present, onAdd, onClose }: { baseline: Baseline; present: Set<string>; onAdd: (a: Adjustment[]) => void; onClose: () => void }) {
  const Fin = useFinance()
  const [tab, setTab] = useState<Source>(baseline === 'scratch' ? 'Search markets' : 'Your holdings')
  const [picked, setPicked] = useState<Pick[]>([])
  const idOf = (p: Pick) => rowFor(Fin, p.i, baseline, p.held).id
  const inScenario = (p: Pick) => present.has(idOf(p))
  // The same scenario row can be reached from your holdings or from search: it is one selection either way.
  const same = (x: Pick, p: Pick) => x.key === p.key || idOf(x) === idOf(p)
  const isPicked = (p: Pick) => picked.some((x) => same(x, p))
  const toggle = (p: Pick) => setPicked((xs) => (xs.some((x) => same(x, p)) ? xs.filter((x) => !same(x, p)) : [...xs, p]))
  const add = () => { onAdd(picked.filter((p) => !inScenario(p)).map((p) => rowFor(Fin, p.i, baseline, p.held))); onClose() }
  return (
    <Modal title="Add markets" sub="Pick one or more outcomes, then add them together." onClose={onClose} width={720}
      footer={<div className="addpos-foot">
        <div className="addpos-basket" aria-live="polite">
          {picked.length === 0 ? <span className="t3">Nothing selected yet</span> : picked.map((p) => (
            <span key={p.key} className="basket-chip"><PlatformBadge p={p.i.provider} size={16} /><span className="bc-t">{p.i.marketTitle}</span><SideChip side={p.i.outcome} />
              <button type="button" className="icon-btn" aria-label={`Remove ${p.i.marketTitle} ${p.i.outcome} from selection`} onClick={() => toggle(p)}>×</button></span>
          ))}
        </div>
        <div className="row"><Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={picked.length === 0} onClick={add}>{picked.length ? `Add ${picked.length} position${picked.length > 1 ? 's' : ''}` : 'Add positions'}</Button></div>
      </div>}>
      <Tabs label="Add from" options={['Your holdings', 'Search markets', 'Paste link'] as const} value={tab} onChange={setTab} />
      <div className="addpos">
        {tab === 'Your holdings' && <Holdings baseline={baseline} inScenario={inScenario} isPicked={isPicked} toggle={toggle} />}
        {tab === 'Search markets' && <MarketSearch blocked={(p) => (inScenario(p as Pick) ? 'in scenario' : null)} isPicked={(p) => isPicked(p as Pick)} toggle={(p) => toggle(p as Pick)} />}
        {tab === 'Paste link' && <MarketLink blocked={(p) => (inScenario(p as Pick) ? 'in scenario' : null)} isPicked={(p) => isPicked(p as Pick)} toggle={(p) => toggle(p as Pick)} />}
      </div>
    </Modal>
  )
}

interface PickProps { inScenario: (p: Pick) => boolean; isPicked: (p: Pick) => boolean; toggle: (p: Pick) => void }
export { EvidenceBadges }

function Holdings({ baseline, inScenario, isPicked, toggle }: PickProps & { baseline: Baseline }) {
  const { POSITIONS, instrumentOfPosition } = useFinance()
  const [q, setQ] = useState('')
  const list = POSITIONS.filter((p) => !q.trim() || p.market.toLowerCase().includes(q.trim().toLowerCase()))
  const picks = list.map((p): Pick => ({ key: `held:${p.id}`, i: instrumentOfPosition(p), held: p }))
  const free = picks.filter((p) => !inScenario(p))
  const allOn = free.length > 0 && free.every((p) => isPicked(p))
  return (<>
    <div className="row" style={{ flexWrap: 'wrap' }}>
      <input data-autofocus autoFocus className="text-input" style={{ flex: 1, minWidth: 200 }} type="search" placeholder="Filter your holdings" aria-label="Filter your holdings" value={q} onChange={(e) => setQ(e.target.value)} />
      <button type="button" className="link" disabled={!free.length} onClick={() => free.forEach((p) => { if (isPicked(p) === allOn) toggle(p) })}>{allOn ? 'Clear these' : `Select all ${free.length}`}</button>
    </div>
    {baseline === 'scratch' && <p className="t3 note">Holdings are added from zero. Your actual quantities aren’t copied.</p>}
    <div className="addpos-list" role="list">
      {list.length === 0 && <div className="empty"><p>No holdings match “{q}”.</p></div>}
      {picks.map((pk) => {
        const p = pk.held!, already = inScenario(pk), on = isPicked(pk)
        return (
          <label className={cx('addpos-item', 'pickable', on && 'on', already && 'is-disabled')} role="listitem" key={pk.key}>
            <input type="checkbox" checked={already || on} disabled={already} onChange={() => toggle(pk)} aria-label={`Select ${p.market} ${p.side}`} />
            <PlatformBadge p={p.platform} />
            <span className="addpos-t"><b>{p.market}</b><small className="t3"><SideChip side={p.side} /> {qty(p.shares)} shares at {p.mark.toFixed(2)}, {accountName(p.accountId)} on {PLATFORM_NAME[p.platform]}</small></span>
            <small className="t3">{already ? 'In scenario' : ''}</small>
          </label>
        )
      })}
    </div>
  </>)
}
