/* A holding's contextual actions, in one compact menu per row. Actions follow the account and the portfolio mode:
   - an imported or manual account records a purchase or sale through Add transaction (the authoritative entry);
   - a connected account's quantity and cost come from its source, so it offers record review instead of an edit;
   - a paper holding records hypothetical transactions only once the paper ledger exists;
   - Explore in Scenario Lab hands the position over through the Lab's confirmation and never changes a record. */
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from './Icon'
import { Menu } from './overlays'
import { AddTransaction, useTransactionEntry, type TxPreset } from './AddTransaction'
import { useDetails } from './details'
import { handoffPath } from '../lib/handoff'
import { useFinance } from '../lib/financeContext'
import type { InstrumentRef, PlatformFilter, Position } from '../lib/finance'
import { venueName } from '../data/venues'

export function HoldingActions({ p, scope }: { p: Position; scope: PlatformFilter }) {
  const nav = useNavigate()
  const details = useDetails()
  const { ACCOUNTS, instrumentOfPosition } = useFinance()
  const entry = useTransactionEntry()
  const [adding, setAdding] = useState<TxPreset | null>(null)
  const account = ACCOUNTS.find((a) => a.id === p.accountId)
  const connected = account?.kind === 'connected'
  const record = (type: 'buy' | 'sell') => setAdding({ intent: 'transaction', type, accountId: p.accountId, instrument: instrumentOfPosition(p) })
  const related = `/portfolio/transactions?${new URLSearchParams({ q: p.market, account: p.accountId })}`
  return (<>
    <Menu label={`Actions for ${p.market}`} width={260} trigger={(t) => <button type="button" className="icon-btn row-more" aria-label={`Actions for ${p.market}`} {...t}><Icon name="more" size={16} /></button>}>
      {(close) => <>
        <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); details.open({ kind: 'position', id: p.id, scope }) }}><Icon name="info" />View position details</button>
        {connected ? <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); nav(related) }}><Icon name="edit" />Review records<small className="t3" style={{ marginLeft: 'auto' }}>synced account</small></button> : <>
          <button type="button" role="menuitem" className="menu-i" disabled={!entry.ok} title={entry.ok ? undefined : entry.reason} onClick={() => { close(); record('buy') }}><Icon name="plus" />Record purchase</button>
          <button type="button" role="menuitem" className="menu-i" disabled={!entry.ok} title={entry.ok ? undefined : entry.reason} onClick={() => { close(); record('sell') }}><Icon name="download" />Record sale</button>
        </>}
        <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); nav(related) }}><Icon name="list" />View related transactions</button>
        <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); nav(handoffPath([p.id], `${p.market} on ${venueName(p.platform)}`)) }}><Icon name="flask" />Explore in Scenario Lab</button>
      </>}
    </Menu>
    {adding && <AddTransaction preset={adding} onClose={() => setAdding(null)} />}
  </>)
}

/** A backend holding's actions. Identity is the exact account + canonical instrument; titles are never matched. */
export interface LiveHolding { account: string; instrument: string; venue: string; asset: string; title: string | null; market: string | null; event: string | null; outcome: string | null; resolvesAt: string | null }
export function LiveHoldingActions({ h, manual }: { h: LiveHolding; manual: boolean }) {
  const nav = useNavigate()
  const entry = useTransactionEntry()
  const [adding, setAdding] = useState<TxPreset | null>(null)
  const label = h.title ?? 'this holding'
  const related = `/portfolio/transactions?${new URLSearchParams({ instrument: h.instrument, account: h.account })}`
  const outcome = h.outcome === 'YES' || h.outcome === 'NO' ? h.outcome : null
  const instrument: InstrumentRef | null = outcome && h.market ? {
    provider: h.venue as InstrumentRef['provider'], eventId: h.event ?? h.market, eventTitle: h.title ?? h.market, marketId: h.market, marketTitle: h.title ?? h.market,
    outcome, category: '', resolves: h.resolvesAt ?? '', refPrice: null, refAsOf: null, source: 'provider', canonicalOutcomeId: h.instrument, denomination: h.asset as InstrumentRef['denomination'],
  } : null
  const record = (type: 'buy' | 'sell') => setAdding({ intent: 'transaction', type, accountId: h.account, instrument })
  return (<>
    <Menu label={`Actions for ${label}`} width={260} trigger={(t) => <button type="button" className="icon-btn row-more" aria-label={`Actions for ${label}`} {...t}><Icon name="more" size={16} /></button>}>
      {(close) => <>
        <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); nav(related) }}><Icon name="list" />View related transactions</button>
        {manual ? <>
          <button type="button" role="menuitem" className="menu-i" disabled={!entry.ok || !instrument} title={!entry.ok ? entry.reason : !instrument ? 'This holding’s outcome isn’t identified' : undefined} onClick={() => { close(); record('buy') }}><Icon name="plus" />Record purchase</button>
          <button type="button" role="menuitem" className="menu-i" disabled={!entry.ok || !instrument} title={!entry.ok ? entry.reason : !instrument ? 'This holding’s outcome isn’t identified' : undefined} onClick={() => { close(); record('sell') }}><Icon name="download" />Record sale</button>
        </> : <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); nav(related) }}><Icon name="edit" />Review records<small className="t3" style={{ marginLeft: 'auto' }}>from its source</small></button>}
        <button type="button" role="menuitem" className="menu-i" onClick={() => { close(); nav(handoffPath([`instrument:${h.instrument}`], `${label} on ${venueName(h.venue)}`)) }}><Icon name="flask" />Explore in Scenario Lab</button>
      </>}
    </Menu>
    {adding && <AddTransaction preset={adding} onClose={() => setAdding(null)} />}
  </>)
}
