/* Add transaction: one user-declared financial record, entered once and reviewed before it is saved. Reached from
   Portfolio › Transactions, the Overview sidebar (Add transaction, Add by market link) and a holding's actions.

   1. Market (trades): the shared market discovery — search, or a market link or id — to one exact outcome.
   2. Account: an account on that market's venue. On a backend portfolio only imported/manual accounts take manual
      records; a connected account is corrected through review in Transactions, never by adding a copy of its trade.
   3. Details: quantity, the price actually paid (never prefilled: the current reference is shown as context only),
      time, and the fee, which is either entered (0 included) or explicitly unknown.
   4. Review, then save: to the backend's manual-record route with a stable operation id (a retry or a second click
      can't post twice), or, on the Sample, to its labelled record-management sample.

   Resolving a market link proves nothing about ownership or execution: nothing is recorded until the user saves.
   Demo records are curated, and paper transactions need the paper ledger, so neither is offered here. */
import { useEffect, useRef, useState } from 'react'
import { Modal, useToast } from './overlays'
import { Button, Callout, Chip, PlatformBadge, Seg, SideChip, Tabs } from './ui'
import { MarketLink, MarketSearch, type Pick } from './MarketPicker'
import type { InstrumentRef } from '../lib/finance'
import { fmtDate } from '../lib/finance'
import { assetLabel } from '../lib/fx'
import { qty, sfmt } from '../lib/format'
import * as R from '../lib/records'
import { useWorkspace, type Workspace } from '../lib/useWorkspace'
import { useActiveWorkspace } from '../lib/workspaceContext'
import { knownVenues, venueInfo, venueName } from '../data/venues'
import type { FinRecord, Outcome, RecordType } from '../data/sampleRecords'
import { addManualRecord, createManualAccount, listAccounts, operationId, type FinancialAccount } from '../data/live/records'
import { providerCode, VENUE_OF } from '../data/live/marketCatalog'
import { FAILURE_TEXT, failureKind } from '../data/liveWorkspace'

export type TxType = 'buy' | 'sell' | 'deposit' | 'withdrawal' | 'fee'
export interface TxPreset { type?: TxType; accountId?: string; instrument?: InstrumentRef | null; find?: 'Search markets' | 'Paste link' }
const TYPES: TxType[] = ['buy', 'sell', 'deposit', 'withdrawal', 'fee']
const LABEL: Record<TxType, string> = { buy: 'Buy', sell: 'Sell', deposit: 'Deposit', withdrawal: 'Withdrawal', fee: 'Fee' }
export const RECORDS_CHANGED = 'scevia-records-changed'

/** A typed decimal: digits with an optional fraction of at most `dp` places, kept as the exact string. */
function decimal(text: string, dp: number): { ok: true; text: string; value: number } | { ok: false; empty: boolean } {
  const t = text.trim().replace(/,(?=\d{3}(\D|$))/g, '')
  if (!t) return { ok: false, empty: true }
  if (!new RegExp(`^\\d+(\\.\\d{1,${dp}})?$`).test(t)) return { ok: false, empty: false }
  return { ok: true, text: t.replace(/^0+(?=\d)/, ''), value: Number(t) }
}

/** Whether transactions can be added to the selected portfolio, and why not. */
export function useTransactionEntry(): { ok: true } | { ok: false; reason: string } {
  const { snapshot } = useActiveWorkspace()
  const m = snapshot.summary.mode
  if (m === 'demo') return { ok: false, reason: 'Demo records are curated hypothetical records' }
  if (m === 'paper') return { ok: false, reason: 'Paper transactions need the paper portfolio ledger' }
  if (snapshot.live && m !== 'actual') return { ok: false, reason: 'Not available for this portfolio' }
  return { ok: true }
}

export function AddTransaction({ preset = {}, onClose, onSaved }: { preset?: TxPreset; onClose: () => void; onSaved?: (label: string) => void }) {
  const { snapshot, refresh } = useActiveWorkspace()
  const live = snapshot.live && snapshot.summary.mode === 'actual' ? snapshot.live : null
  const [ws, setWs] = useWorkspace()
  const toast = useToast()
  const [type, setType] = useState<TxType>(preset.type ?? 'buy')
  const trade = type === 'buy' || type === 'sell'
  const [pick, setPick] = useState<InstrumentRef | null>(preset.instrument ?? null)
  const [find, setFind] = useState<'Search markets' | 'Paste link'>(preset.find ?? 'Search markets')
  const venue = pick?.provider ?? null

  // Accounts: the Sample's record accounts, or the backend portfolio's financial accounts.
  const [remote, setRemote] = useState<{ accounts: FinancialAccount[] } | { error: string } | null>(null)
  useEffect(() => {
    if (!live) return
    let on = true
    listAccounts(live.portfolioId).then((accounts) => on && setRemote({ accounts }), (e) => on && setRemote({ error: FAILURE_TEXT[failureKind(e)] }))
    return () => { on = false }
  }, [live])
  const accounts = live
    ? (remote && 'accounts' in remote ? remote.accounts.map((a) => ({ id: a.id, venue: VENUE_OF[a.venue] ?? a.venue, label: a.label, manual: a.manual })) : [])
    : ws.accounts.map((a) => ({ id: a.id, venue: a.venue, label: a.label, manual: true }))
  const eligible = accounts.filter((a) => a.manual && (!venue || a.venue === venue))
  const connectedOnVenue = live ? accounts.filter((a) => !a.manual && (!venue || a.venue === venue)) : []
  const [acct, setAcct] = useState<string>(preset.accountId ?? '')
  const chosen = eligible.find((a) => a.id === acct) ? acct : eligible[0]?.id ?? 'new'
  const [newLabel, setNewLabel] = useState('Manual records')
  const venues = knownVenues().filter((v) => v.accountMethods.some((m) => m.kind === 'manual' && m.status === 'available') && !v.fixture)
  const [cashVenue, setCashVenue] = useState<string>(venues[0]?.id ?? 'pm')
  const accountVenue = venue ?? (chosen === 'new' ? cashVenue : accounts.find((a) => a.id === chosen)?.venue ?? cashVenue)
  const assets = venueInfo(accountVenue).settlementAssets
  const [cashAsset, setCashAsset] = useState('')
  const asset = trade ? pick?.denomination ?? null : (assets.includes(cashAsset) ? cashAsset : assets[0] ?? null)

  const [q, setQ] = useState(''), [p, setP] = useState(''), [amt, setAmt] = useState(''), [fee, setFee] = useState(''), [feeUnknown, setFeeUnknown] = useState(false)
  const [opened] = useState(() => new Date().toISOString())
  const [when, setWhen] = useState(() => opened.slice(0, 16))
  const dp = live ? 6 : 2
  const pq = decimal(q, dp), pp = decimal(p, live ? 6 : 3), pa = decimal(amt, live ? 6 : 2), pf = decimal(fee, live ? 6 : 2)
  const at = when && !Number.isNaN(Date.parse(`${when}:00Z`)) ? new Date(`${when}:00Z`).toISOString() : null
  const errs = [
    !at ? 'Enter a date and time' : at > opened ? 'The time can’t be in the future' : '',
    trade && !pick ? 'Choose a market and outcome' : '',
    trade && pick && live && !pick.canonicalOutcomeId ? 'This market isn’t identified yet' : '',
    trade && pick && live && !pick.denomination ? 'This market’s settlement asset isn’t established' : '',
    !asset ? 'Choose the asset' : '',
    chosen === 'new' && !newLabel.trim() ? 'Name the new account' : '',
    trade && !pq.ok ? 'Enter the quantity' : trade && pq.ok && pq.value <= 0 ? 'Enter a quantity above 0' : '',
    trade && !pp.ok ? 'Enter the price you paid' : trade && pp.ok && (pp.value <= 0 || pp.value >= 1) ? 'Enter a price between 0 and 1' : '',
    !trade && (!pa.ok || pa.value <= 0) ? 'Enter the amount' : '',
    trade && !feeUnknown && !pf.ok ? 'Enter the fee, or mark it unknown' : '',
    live && remote && 'error' in remote ? 'Accounts couldn’t be loaded' : '',
  ].filter(Boolean)
  const [step, setStep] = useState<'edit' | 'review'>('edit')
  // One operation id per entry, reused on every retry; an account created for it is reused too.
  const op = useRef({ record: operationId(), account: null as string | null }).current
  const [saving, setSaving] = useState<'idle' | 'saving' | { error: string }>('idle')
  const accountLabel = chosen === 'new' ? `${newLabel.trim()} (new) on ${venueName(accountVenue)}` : `${accounts.find((a) => a.id === chosen)?.label} on ${venueName(accountVenue)}`
  const summary = trade ? `${LABEL[type]} ${pq.ok ? qty(pq.value) : ''} ${pick?.outcome ?? ''} in ${pick?.marketTitle ?? ''}` : `${LABEL[type]} ${pa.ok ? pa.text : ''} ${asset ? assetLabel(asset) : ''}`

  const saveSample = () => {
    const id = `manual-${op.record.slice(0, 8)}`, accId = chosen === 'new' ? `acc-${op.record.slice(9, 13)}` : chosen
    const accs: Workspace['accounts'] = chosen === 'new' ? [...ws.accounts, { id: accId, venue: accountVenue, label: newLabel.trim(), kind: 'manual', sources: ['manual'], openingDeclared: false, inAnalytics: false, lastObserved: null }]
      : ws.accounts.map((a) => (a.id === chosen && !a.sources.includes('manual') ? { ...a, sources: [...a.sources, 'manual' as const] } : a))
    if (ws.records.some((r) => r.key === id)) return // already saved (repeated click)
    const rec: FinRecord = { key: id, accountId: accId, source: 'manual', batchId: null, sourceRef: id, time: at!, type: type as RecordType,
      instrument: trade ? pick!.marketTitle : null, marketId: trade ? pick!.marketId : null, side: trade ? (pick!.outcome as Outcome) : null,
      quantity: trade && pq.ok ? pq.value : null, price: trade && pp.ok ? pp.value : null, amount: !trade && pa.ok ? pa.value : null,
      fee: trade ? (feeUnknown || !pf.ok ? null : pf.value) : null }
    setWs({ ...ws, accounts: accs, records: [...ws.records, ...R.fromRecords([rec])] })
    const label = `Added a ${LABEL[type].toLowerCase()} to ${chosen === 'new' ? newLabel.trim() : accounts.find((a) => a.id === chosen)?.label}`
    toast(label); onSaved?.(label); onClose()
  }
  const saveLive = async () => {
    if (!live || saving === 'saving') return
    setSaving('saving')
    try {
      let accountId = chosen
      if (chosen === 'new') {
        op.account ??= (await createManualAccount(live.portfolioId, providerCode(accountVenue), newLabel.trim())).id
        accountId = op.account
      }
      await addManualRecord(live.portfolioId, { accountId, clientId: op.record, ...(trade ? { instrumentId: pick!.canonicalOutcomeId! } : {}), event: {
        type, timestamp: at!, asset: asset!,
        ...(trade ? { quantity: pq.ok ? pq.text : undefined, price: pp.ok ? pp.text : undefined, ...(feeUnknown || !pf.ok ? {} : { fee: pf.text, feeAsset: asset! }) } : { amount: pa.ok ? pa.text : undefined }),
      } })
      window.dispatchEvent(new Event(RECORDS_CHANGED))
      void refresh()
      toast(`Saved: ${summary}`); onSaved?.(`Saved: ${summary}`); onClose()
    } catch (e) {
      const k = failureKind(e)
      setSaving({ error: k === 'unavailable_evidence' ? 'The backend didn’t accept this record. Check the values, or the record may conflict with an existing one.' : FAILURE_TEXT[k] })
    }
  }
  const ref = pick && pick.refPrice != null ? `${pick.refPrice} ${pick.denomination ? assetLabel(pick.denomination) : ''}`.trim() : null
  const footer = step === 'edit'
    ? <><small className="t3" style={{ marginRight: 'auto' }} role="status">{errs[0] ?? ''}</small><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={errs.length > 0} onClick={() => setStep('review')}>Review</Button></>
    : <><small className="t3" style={{ marginRight: 'auto' }}>Records a transaction you made. Nothing is traded.</small><Button variant="ghost" disabled={saving === 'saving'} onClick={() => setStep('edit')}>Back</Button>
      <Button variant="primary" disabled={saving === 'saving'} onClick={() => (live ? void saveLive() : saveSample())}>{saving === 'saving' ? 'Saving…' : typeof saving === 'object' ? 'Try again' : 'Save transaction'}</Button></>
  return (
    <Modal title={step === 'edit' ? 'Add transaction' : 'Review transaction'} sub={snapshot.summary.name} onClose={onClose} width={720} footer={footer}>
      {step === 'edit' ? <>
        <Seg label="Transaction type" options={TYPES.map((t) => LABEL[t])} value={LABEL[type]} onChange={(v) => setType(TYPES.find((t) => LABEL[t] === v)!)} />
        {trade && (pick ? (
          <div className="tx-pick" role="group" aria-label="Chosen market">
            <PlatformBadge p={pick.provider} size={18} /><span className="tx-pick-t"><b>{pick.marketTitle}</b>
              <small className="t3"><SideChip side={pick.outcome} /> {venueName(pick.provider)}{pick.denomination ? `, settles in ${assetLabel(pick.denomination)}` : ''}{ref ? `. Current reference ${ref}${pick.refAsOf ? ` (${fmtDate(pick.refAsOf.slice(0, 10))})` : ''}` : ''}</small></span>
            <Button size="sm" variant="ghost" onClick={() => setPick(null)}>Change</Button>
          </div>
        ) : <div className="tx-find">
          <Tabs label="Find the market" options={['Search markets', 'Paste link'] as const} value={find} onChange={setFind} />
          <div className="addpos">
            {find === 'Search markets' ? <MarketSearch allowClosed isPicked={() => false} toggle={(x: Pick) => setPick(x.i)} /> : <MarketLink allowClosed isPicked={() => false} toggle={(x: Pick) => setPick(x.i)} />}
          </div>
        </div>)}
        <div className="row tx-fields">
          <label className="add-field"><span className="l">Account</span>
            <select className="select" value={chosen} onChange={(e) => setAcct(e.target.value)} aria-label="Account" disabled={live != null && remote == null}>
              {eligible.map((a) => <option key={a.id} value={a.id}>{a.label} on {venueName(a.venue)}</option>)}
              <option value="new">New manual account{venue ? ` on ${venueName(venue)}` : ''}…</option>
            </select></label>
          {chosen === 'new' && <label className="add-field"><span className="l">Account name</span><input className="text-input" value={newLabel} maxLength={60} onChange={(e) => setNewLabel(e.target.value)} aria-label="New account name" /></label>}
          {chosen === 'new' && !trade && <label className="add-field"><span className="l">Venue</span><select className="select" value={cashVenue} onChange={(e) => setCashVenue(e.target.value)} aria-label="Venue">{venues.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>}
          {!trade && assets.length > 1 && <label className="add-field"><span className="l">Asset</span><select className="select" value={asset ?? ''} onChange={(e) => setCashAsset(e.target.value)} aria-label="Asset">{assets.map((a) => <option key={a} value={a}>{assetLabel(a)}</option>)}</select></label>}
        </div>
        {connectedOnVenue.length > 0 && <small className="t3 note">Connected accounts ({connectedOnVenue.map((a) => a.label).join(', ')}) get their records from the venue. To fix one of them, review it in Transactions.</small>}
        {live && remote && 'error' in remote && <Callout tone="warn" icon="alert">Accounts couldn’t be loaded. {remote.error}</Callout>}
        <div className="row tx-fields">
          {trade ? <>
            <label className="add-field"><span className="l">Quantity</span><input className="num-input" inputMode="decimal" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Quantity" aria-invalid={!pq.ok && !pq.empty} /></label>
            <label className="add-field"><span className="l">Price paid</span><input className="num-input" inputMode="decimal" value={p} placeholder={ref ? undefined : '0.00'} onChange={(e) => setP(e.target.value)} aria-label="Execution price" aria-invalid={!pp.ok && !pp.empty} /></label>
            <label className="add-field"><span className="l">Fee{asset ? ` (${assetLabel(asset)})` : ''}</span><input className="num-input" inputMode="decimal" value={feeUnknown ? '' : fee} disabled={feeUnknown} onChange={(e) => setFee(e.target.value)} aria-label="Fee" aria-invalid={!feeUnknown && !pf.ok && !pf.empty} /></label>
          </> : <label className="add-field"><span className="l">Amount{asset ? ` (${assetLabel(asset)})` : ''}</span><input className="num-input" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} aria-label="Amount" aria-invalid={!pa.ok && !pa.empty} /></label>}
          <label className="add-field"><span className="l">Date and time (UTC)</span><input className="text-input" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} aria-label="Date and time" /></label>
        </div>
        {trade && <label className="check"><input type="checkbox" checked={feeUnknown} onChange={(e) => setFeeUnknown(e.target.checked)} />Fee unknown (kept as unknown, not 0)</label>}
      </> : <>
        <dl className="kv">
          <dt>Type</dt><dd>{LABEL[type]}</dd>
          {trade && pick && <><dt>Market</dt><dd><span className="row"><PlatformBadge p={pick.provider} size={16} />{pick.marketTitle} <SideChip side={pick.outcome} /></span></dd></>}
          <dt>Account</dt><dd>{accountLabel}</dd>
          {trade ? <>
            <dt>Quantity</dt><dd>{pq.ok ? pq.text : '—'}</dd>
            <dt>Price paid</dt><dd>{pp.ok ? `${pp.text} ${asset ? assetLabel(asset) : ''}` : '—'}{ref && <small className="t3">, current reference {ref}</small>}</dd>
            <dt>Fee</dt><dd>{feeUnknown ? 'Unknown (kept as unknown, not 0)' : pf.ok ? `${pf.text} ${asset ? assetLabel(asset) : ''}` : '—'}</dd>
          </> : <><dt>Amount</dt><dd>{pa.ok ? `${pa.text} ${asset ? assetLabel(asset) : ''}` : '—'}</dd></>}
          <dt>Time</dt><dd>{at?.replace('T', ' ').slice(0, 16)} UTC</dd>
          {!live && <><dt>Cash effect</dt><dd>{(() => { const c = R.cashEffect({ type: type as RecordType, quantity: pq.ok ? pq.value : null, price: pp.ok ? pp.value : null, amount: pa.ok ? pa.value : null, fee: trade ? (feeUnknown || !pf.ok ? null : pf.value) : null } as FinRecord); return c == null ? 'Unknown until the fee is known' : sfmt(c, 2) })()}</dd></>}
        </dl>
        {!live && <Callout icon="shield">Saved to the Sample’s record-management sample. It doesn’t change Overview, Analytics or Risk.</Callout>}
        {typeof saving === 'object' && <Callout tone="warn" icon="alert">Couldn’t save. {saving.error} Trying again won’t add it twice.</Callout>}
        {trade && pick && pick.source === 'sample' && <Chip tone="warn">Sample market data</Chip>}
      </>}
    </Modal>
  )
}
