/* Add holding / Record transaction: one user-declared financial record, entered once and reviewed before it is saved.
   Both intents write to the same authoritative record system (never a separate holdings store):
   - Add holding: "I hold this now". Market and outcome, quantity, and the total cost if known; saved as the backend's
     opening-position record (known basis or unknown basis). No purchase, date or cost is invented.
   - Record transaction: a specific event (buy, sell, deposit, withdrawal, fee) at its actual time.

   Account: an imported/manual account on the market's venue. With none, a default manual account is created on save
   (named, shown in the review). With several, the user chooses; a choice is never silently replaced: if it stops being
   eligible (another venue, account gone) the form asks again. Connected accounts are corrected through review.

   Prices and amounts: typed decimal strings, kept exactly (up to 20 integer and 18 fractional digits). A buy or sell is
   entered by price, or by the actual amount paid/received (sent as the declared execution amount, so a price that
   doesn't terminate never changes it). The current reference is context only, never the price paid. A fee is entered
   (0 included), in the market's asset or another eligible asset, or marked unknown.

   Saving is bound to what was reviewed: the portfolio, account, instrument, asset and payload. A retry of the same
   reviewed payload reuses its operation id (the backend returns the same record); an edit gets a new one. An account
   created for an attempt is reused only for the same portfolio, venue and name, and after an unclear failure the
   accounts are read back before another is created. Switching portfolio blocks the draft rather than redirecting it. */
import { useEffect, useRef, useState } from 'react'
import { Modal, useToast } from './overlays'
import { Button, Callout, Chip, PlatformBadge, Seg, SideChip, Tabs } from './ui'
import { MarketLink, MarketSearch, type Pick } from './MarketPicker'
import type { InstrumentRef } from '../lib/finance'
import { fmtDate } from '../lib/finance'
import { assetLabel } from '../lib/fx'
import { sfmt } from '../lib/format'
import * as R from '../lib/records'
import * as D from '../lib/decimal'
import { useWorkspace, type Workspace } from '../lib/useWorkspace'
import { useActiveWorkspace } from '../lib/workspaceContext'
import { knownVenues, venueInfo, venueName } from '../data/venues'
import type { FinRecord, Outcome, RecordType } from '../data/sampleRecords'
import { addManualRecord, confirmManualRecord, createManualAccount, listAccounts, operationId, previewManualRecord, type FinancialAccount, type ManualEvent, type ManualPreview } from '../data/live/records'
import { providerCode, VENUE_OF } from '../data/live/marketCatalog'
import { BackendError, FAILURE_TEXT, failureKind } from '../data/liveWorkspace'

export type TxType = 'buy' | 'sell' | 'deposit' | 'withdrawal' | 'fee'
export type Intent = 'holding' | 'transaction'
export interface TxPreset { intent?: Intent; type?: TxType; accountId?: string; instrument?: InstrumentRef | null; find?: 'Search markets' | 'Paste link' }
const TYPES: TxType[] = ['buy', 'sell', 'deposit', 'withdrawal', 'fee']
/** Why the backend refused a paper trade: its own rules, stated plainly. */
const PAPER_REFUSAL: Record<string, string> = {
  paper_transactions_must_be_chronological: 'Paper trades are recorded in order: this time is before the portfolio’s latest paper record or its funding.',
  paper_trading_window_unavailable: 'This market wasn’t open for trading at that time, so a paper trade can’t be placed then.',
  paper_funding_or_inventory_unavailable: 'The paper funding bucket doesn’t have enough cash, or enough shares to sell, at that time.',
  invalid_paper_transaction: 'Paper trades use the portfolio’s virtual funding bucket for this venue and asset, after its inception.',
  paper_workflow_requires_virtual_records: 'A paper portfolio takes paper trades only; imports and adjustments aren’t available.',
}
const LABEL: Record<TxType, string> = { buy: 'Buy', sell: 'Sell', deposit: 'Deposit', withdrawal: 'Withdrawal', fee: 'Fee' }
export const RECORDS_CHANGED = 'scevia-records-changed'
const DEC_ERR = { 'too-precise': 'has too many decimal places', 'too-large': 'is too large', format: 'isn’t a number' } as const

/** Whether transactions can be added to the selected portfolio, and why not. */
export function useTransactionEntry(): { ok: true } | { ok: false; reason: string } {
  const { snapshot } = useActiveWorkspace()
  const m = snapshot.summary.mode
  if (m === 'demo') return { ok: false, reason: 'Demo records are curated hypothetical records' }
  if (snapshot.live && m !== 'actual' && m !== 'paper') return { ok: false, reason: 'Not available for this portfolio' }
  return { ok: true }
}
/** Whether a current holding can be added (backend actual portfolios: an opening-position record). */
export function useHoldingEntry(): { ok: true } | { ok: false; reason: string } {
  const tx = useTransactionEntry()
  const { snapshot } = useActiveWorkspace()
  if (!tx.ok) return tx
  if (!snapshot.live) return { ok: false, reason: 'The Sample’s records are a fixed transaction history' }
  if (snapshot.summary.mode === 'paper') return { ok: false, reason: 'A paper portfolio starts from its funding; positions come from paper trades' }
  return { ok: true }
}

/** A local date-time input value (no zone) for an instant, in this browser's time zone. */
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
const ZONE = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return 'local time' } })()

type Account = { id: string; venue: string; label: string; manual: boolean }
type Reviewed = { portfolioId: string | null; account: { id: string } | { create: { venue: string; label: string } }; instrumentId: string | null; event: ManualEvent; digest: string; summary: string; startsEmpty: boolean }

export function AddTransaction({ preset = {}, onClose, onSaved }: { preset?: TxPreset; onClose: () => void; onSaved?: (label: string) => void }) {
  const { snapshot, refresh } = useActiveWorkspace()
  // A paper portfolio records hypothetical trades against its virtual funding buckets through the same preview and
  // confirm; the backend enforces chronology, funding, the market's trading window and explicit fees.
  const paper = snapshot.summary.mode === 'paper'
  const live = snapshot.live && (snapshot.summary.mode === 'actual' || paper) ? snapshot.live : null
  // The draft belongs to the portfolio it was opened in; a later switch blocks it instead of redirecting it.
  const [bound] = useState(() => ({ id: snapshot.summary.id, name: snapshot.summary.name, portfolioId: live?.portfolioId ?? null }))
  const moved = snapshot.summary.id !== bound.id
  const [ws, setWs] = useWorkspace()
  const toast = useToast()
  const holdingOk = useHoldingEntry().ok
  const [intent, setIntent] = useState<Intent>(preset.intent === 'holding' && holdingOk ? 'holding' : 'transaction')
  const [type, setType] = useState<TxType>(preset.type ?? 'buy')
  // A deposit into a new manual account can declare the account's opening state: zero cash and no positions before it.
  // Without that declaration the backend can't know the balance (it stays unavailable, never zero).
  const [startsEmpty, setStartsEmpty] = useState(false)
  const holding = intent === 'holding'
  const trade = holding || type === 'buy' || type === 'sell'
  const [pick, setPick] = useState<InstrumentRef | null>(preset.instrument ?? null)
  const [find, setFind] = useState<'Search markets' | 'Paste link'>(preset.find ?? 'Search markets')
  const venue = trade ? pick?.provider ?? null : null

  // Accounts: the Sample's record accounts, or the backend portfolio's financial accounts (loaded for this draft's portfolio).
  const [remote, setRemote] = useState<{ accounts: FinancialAccount[] } | { error: string } | null>(null)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    if (!bound.portfolioId) return
    let on = true
    listAccounts(bound.portfolioId).then((accounts) => on && setRemote({ accounts }), (e) => on && setRemote({ error: FAILURE_TEXT[failureKind(e)] }))
    return () => { on = false }
  }, [bound.portfolioId, reload])
  const accounts: Account[] = bound.portfolioId
    ? (remote && 'accounts' in remote ? remote.accounts.map((a) => ({ id: a.id, venue: VENUE_OF[a.venue] ?? a.venue, label: a.label, manual: a.manual })) : [])
    : ws.accounts.map((a) => ({ id: a.id, venue: a.venue, label: a.label, manual: true }))
  const venues = knownVenues().filter((v) => v.accountMethods.some((m) => m.kind === 'manual' && m.status === 'available') && !v.fixture)
  const [cashVenue, setCashVenue] = useState<string>(venues[0]?.id ?? 'pm')
  const scopeVenue = venue ?? (trade ? null : cashVenue)
  const eligible = accounts.filter((a) => a.manual && (!scopeVenue || a.venue === scopeVenue))
  const connectedOnVenue = bound.portfolioId ? accounts.filter((a) => !a.manual && scopeVenue && a.venue === scopeVenue) : []
  // '' = not chosen yet. One eligible account (or none: a new default one) is used by default; several need a choice.
  // An explicit choice (an account, or "new") stays as chosen; if it stops being eligible the form asks again.
  const [acct, setAcct] = useState<string>(preset.accountId ?? '')
  const loading = !!bound.portfolioId && remote == null
  const choice: { kind: 'account'; a: Account } | { kind: 'new' } | { kind: 'choose' } | { kind: 'invalid' } =
    acct === 'new' ? { kind: 'new' }
    : acct ? (eligible.find((a) => a.id === acct) ? { kind: 'account', a: eligible.find((a) => a.id === acct)! } : { kind: 'invalid' })
    : eligible.length === 1 ? { kind: 'account', a: eligible[0] } : eligible.length === 0 ? (paper ? { kind: 'invalid' } : { kind: 'new' }) : { kind: 'choose' }
  const accountVenue = scopeVenue ?? (choice.kind === 'account' ? choice.a.venue : cashVenue)
  const [newLabel, setNewLabel] = useState('')
  const label = newLabel.trim() || `Manual ${venueName(accountVenue)}`
  const assets = venueInfo(accountVenue).settlementAssets
  const [cashAsset, setCashAsset] = useState('')
  const asset = trade ? pick?.denomination ?? null : (assets.includes(cashAsset) ? cashAsset : assets[0] ?? null)

  const [by, setBy] = useState<'price' | 'amount'>('price')
  // Holding cost: the execution amount and fees separately (or an average execution price), a total including fees,
  // or unknown. The execution amount is never derived from a total.
  const [basis, setBasis] = useState<'components' | 'price' | 'total' | 'unknown'>('components')
  const [q, setQ] = useState(''), [p, setP] = useState(''), [amt, setAmt] = useState(''), [fee, setFee] = useState(''), [feeUnknown, setFeeUnknown] = useState(false)
  const [feeAsset, setFeeAsset] = useState('')
  const [when, setWhen] = useState(() => localInput(new Date()))
  // "Now" for validation moves with the clock (a time entered after opening the form is still valid); the review
  // checks again against the actual time.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t) }, [])
  const dp = bound.portfolioId ? D.MAX_DP : 6
  const pq = D.parseDecimal(q, dp), pp = D.parseDecimal(p, dp), pa = D.parseDecimal(amt, dp), pf = D.parseDecimal(fee, dp)
  const at = when && !Number.isNaN(new Date(when).getTime()) ? new Date(when).toISOString() : null
  const feeAssets = [...new Set([asset, ...assets].filter((x): x is string => !!x))]
  const fAsset = feeAssets.includes(feeAsset) ? feeAsset : asset

  // Derived values for the payload, from exact strings.
  const usesAmount = trade && !holding && by === 'amount'
  const price = !trade ? null : holding ? null : usesAmount ? (pq.ok && pa.ok && !D.isZero(pq.text) ? D.div(pa.text, pq.text) : null) : pp.ok ? pp.text : null
  const holdingNotional = holding ? (basis === 'components' ? (pa.ok ? pa.text : null) : basis === 'price' && pq.ok && pp.ok ? D.mul(pq.text, pp.text) : null) : null
  const holdingFees = holding && (basis === 'components' || basis === 'price') && !feeUnknown && pf.ok ? pf.text : null
  const holdingTotal = holding && basis === 'total' && pa.ok ? pa.text : null
  /** Fee-inclusive basis for display: the total as entered, or execution amount + fees when both are known. */
  const holdingBasis = holdingTotal ?? (holdingNotional && holdingFees ? D.add(holdingNotional, holdingFees) : null)
  const holdingFeeRow = holding && (basis === 'components' || basis === 'price')
  const bad = (x: D.Parsed, what: string) => (!x.ok && !x.empty && x.reason ? `The ${what} ${DEC_ERR[x.reason]}` : '')
  const errs = [
    moved ? 'The selected portfolio changed' : '',
    !at ? 'Enter a date and time' : '',
    trade && !pick ? 'Choose a market and outcome' : '',
    trade && pick && bound.portfolioId && !pick.canonicalOutcomeId ? 'This market isn’t identified yet' : '',
    trade && pick && bound.portfolioId && !pick.denomination ? 'This market’s settlement asset isn’t established' : '',
    !asset ? 'Choose the asset' : '',
    loading ? 'Loading accounts…' : '',
    choice.kind === 'choose' ? 'Choose an account' : choice.kind === 'invalid' ? `Choose an account on ${venueName(accountVenue)}` : '',
    bad(pq, 'quantity'), bad(pp, 'price'), bad(pa, holding ? 'cost' : 'amount'), bad(pf, 'fee'),
    trade && (!pq.ok || (D.isZero(pq.text) && !holding)) ? 'Enter the quantity' : '',
    trade && !holding && by === 'price' && (!pp.ok || D.isZero(pp.text) || D.cmp(pp.text, '1') > 0) ? 'Enter the price paid, between 0 and 1' : '',
    usesAmount && (!pa.ok || D.isZero(pa.text)) ? `Enter the amount ${type === 'sell' ? 'received' : 'paid'}` : '',
    usesAmount && pa.ok && pq.ok && D.cmp(pa.text, pq.text) > 0 ? 'The amount can’t exceed 1 per contract' : '',
    holding && basis === 'total' && !pa.ok ? 'Enter the total cost, or choose Unknown' : '',
    holding && basis === 'components' && !pa.ok ? 'Enter the execution amount, or choose Unknown' : '',
    holdingFeeRow && !feeUnknown && !pf.ok ? 'Enter the fees (0 if none), or mark them unknown' : '',
    holding && basis === 'price' && (!pp.ok || D.cmp(pp.text, '1') > 0) ? 'Enter the average price, or choose Unknown' : '',
    !trade && (!pa.ok || D.isZero(pa.text)) ? 'Enter the amount' : '',
    trade && !holding && !feeUnknown && !pf.ok ? (paper ? 'Enter the paper fee (0 if none)' : 'Enter the fee (0 if none), or mark it unknown') : '',
    paper && !trade ? 'A paper portfolio’s cash comes from its funding; record buys and sells' : '',
    paper && choice.kind === 'invalid' && eligible.length === 0 ? 'This paper portfolio has no funding bucket on this venue and asset' : '',
    bound.portfolioId && remote && 'error' in remote ? 'Accounts couldn’t be loaded' : '',
  ].filter(Boolean)
  const [step, setStep] = useState<'edit' | 'review'>('edit')

  // Operation identity: one client id per reviewed payload (a retry of the same payload reuses it); accounts created
  // for this draft, keyed by portfolio, venue and name; and whether the last attempt ended unclearly.
  const ops = useRef({ ids: new Map<string, string>(), accounts: new Map<string, string>(), unclear: false, inFlight: false, known: null as Set<string> | null })
  const [reviewed, setReviewed] = useState<Reviewed | null>(null)
  // The backend's preview of the reviewed record (existing account on a backend portfolio); confirm is bound to it.
  const [pv, setPv] = useState<{ digest: string; v: ManualPreview } | { digest: string; error: string } | { digest: string; loading: true } | null>(null)
  const runPreview = (r: Reviewed) => {
    if (!r.portfolioId || !('id' in r.account)) { setPv(null); return }
    const clientId = ops.current.ids.get(r.digest) ?? operationId()
    ops.current.ids.set(r.digest, clientId)
    setPv({ digest: r.digest, loading: true })
    previewManualRecord(r.portfolioId, { accountId: r.account.id, clientId, ...(r.instrumentId ? { instrumentId: r.instrumentId } : {}), event: r.event })
      .then((v) => setPv((c) => (c && c.digest === r.digest ? { digest: r.digest, v } : c)),
        (e) => setPv((c) => (c && c.digest === r.digest ? { digest: r.digest, error: e instanceof BackendError && PAPER_REFUSAL[e.code] ? PAPER_REFUSAL[e.code] : e instanceof BackendError && e.status === 422 ? 'The backend didn’t accept these values for this market and account.' : FAILURE_TEXT[failureKind(e)] } : c)))
  }
  const preview0 = pv && reviewed && pv.digest === reviewed.digest && 'v' in pv ? pv.v : null
  const [saving, setSaving] = useState<'idle' | 'saving' | { error: string; conflict?: boolean; stale?: boolean }>('idle')

  const accountText = choice.kind === 'account' ? `${choice.a.label} on ${venueName(choice.a.venue)}` : `${label} on ${venueName(accountVenue)} (new manual account)`
  const toReview = (): Reviewed | null => {
    if (!at || errs.length) return null
    const now = new Date().toISOString()
    if (at > now) return null
    const event: ManualEvent = holding
      ? { type: 'opening_position', timestamp: at, asset: asset!, quantity: pq.ok ? pq.text : undefined, ...(holdingTotal ? { amount: holdingTotal } : {}),
        ...(holdingNotional ? { openingAcquisitionNotional: holdingNotional } : {}), ...(holdingFees ? { openingAcquisitionFees: holdingFees } : {}) }
      : trade
        ? { type: type as 'buy' | 'sell', timestamp: at, asset: asset!, quantity: pq.ok ? pq.text : undefined, price: price ?? undefined, ...(usesAmount && pa.ok ? { declaredNotional: pa.text } : {}),
          ...(feeUnknown || !pf.ok ? {} : { fee: pf.text, feeAsset: fAsset ?? asset! }) }
        : { type: type as 'deposit' | 'withdrawal' | 'fee', timestamp: at, asset: asset!, amount: pa.ok ? pa.text : undefined }
    const account = choice.kind === 'account' ? { id: choice.a.id } : { create: { venue: accountVenue, label } }
    const instrumentId = trade ? pick?.canonicalOutcomeId ?? null : null
    const declared = startsEmpty && type === 'deposit' && !holding && 'create' in account && !!bound.portfolioId
    const digest = JSON.stringify([bound.portfolioId, account, instrumentId, event, declared])
    const summary = holding ? `Holding ${pq.ok ? pq.text : ''} ${pick?.outcome ?? ''} in ${pick?.marketTitle ?? ''}` : trade ? `${LABEL[type]} ${pq.ok ? pq.text : ''} ${pick?.outcome ?? ''} in ${pick?.marketTitle ?? ''}` : `${LABEL[type]} ${pa.ok ? pa.text : ''} ${asset ? assetLabel(asset) : ''}`
    return { portfolioId: bound.portfolioId, account, instrumentId, event, digest, summary, startsEmpty: declared }
  }
  const future = !!at && at > new Date(now).toISOString()
  const review = () => { setNow(Date.now()); const r = toReview(); if (r) { setReviewed(r); setSaving('idle'); setStep('review'); runPreview(r) } }

  const saveSample = (r: Reviewed) => {
    const opId = ops.current.ids.get(r.digest) ?? operationId()
    ops.current.ids.set(r.digest, opId)
    const id = `manual-${opId.slice(0, 8)}`, accId = 'id' in r.account ? r.account.id : `acc-${opId.slice(9, 13)}`
    if (ws.records.some((x) => x.key === id)) return // already saved (repeated click)
    const accs: Workspace['accounts'] = 'create' in r.account ? [...ws.accounts, { id: accId, venue: r.account.create.venue, label: r.account.create.label, kind: 'manual', sources: ['manual'], openingDeclared: false, inAnalytics: false, lastObserved: null }]
      : ws.accounts.map((a) => (a.id === accId && !a.sources.includes('manual') ? { ...a, sources: [...a.sources, 'manual' as const] } : a))
    const e = r.event
    const rec: FinRecord = { key: id, accountId: accId, source: 'manual', batchId: null, sourceRef: id, time: e.timestamp, type: e.type as RecordType,
      instrument: trade ? pick!.marketTitle : null, marketId: trade ? pick!.marketId : null, side: trade ? (pick!.outcome as Outcome) : null,
      quantity: e.quantity ? Number(e.quantity) : null, price: e.price ? Number(e.price) : null, amount: e.amount ? Number(e.amount) : null,
      fee: trade ? (e.fee == null ? null : Number(e.fee)) : null }
    setWs({ ...ws, accounts: accs, records: [...ws.records, ...R.fromRecords([rec])] })
    const msg = `Added a ${LABEL[type].toLowerCase()} to ${'create' in r.account ? r.account.create.label : accounts.find((a) => a.id === accId)?.label}`
    toast(msg); onSaved?.(msg); onClose()
  }
  const saveLive = async (r: Reviewed) => {
    const o = ops.current
    if (!r.portfolioId || o.inFlight || moved) return
    o.inFlight = true; setSaving('saving')
    let stage: 'account' | 'record' = 'account'
    try {
      let accountId: string
      if ('id' in r.account) accountId = r.account.id
      else {
        const create = r.account.create
        const key = JSON.stringify([r.portfolioId, create.venue, create.label])
        let id = o.accounts.get(key)
        if (!id && o.unclear) {
          // The last attempt ended unclearly: an account may have been created. Read back before creating another.
          const now = await listAccounts(r.portfolioId)
          id = now.find((a) => a.manual && (VENUE_OF[a.venue] ?? a.venue) === create.venue && a.label === create.label && !o.known?.has(a.id))?.id
        }
        if (!id) {
          o.known ??= new Set(accounts.map((a) => a.id))
          id = (await createManualAccount(r.portfolioId, providerCode(create.venue), create.label)).id
        }
        o.accounts.set(key, id); accountId = id
      }
      stage = 'record'
      const clientId = o.ids.get(r.digest) ?? operationId()
      o.ids.set(r.digest, clientId)
      const body = { accountId, clientId, ...(r.instrumentId ? { instrumentId: r.instrumentId } : {}), ...(r.startsEmpty ? { startsEmpty: true } : {}), event: r.event }
      // An existing account confirms the exact preview it was shown; a new account has no preview to bind to.
      if ('id' in r.account) {
        if (!preview0) { o.inFlight = false; setSaving('idle'); return }
        await confirmManualRecord(r.portfolioId, { ...body, revision: preview0.revision })
      } else await addManualRecord(r.portfolioId, body)
      o.unclear = false
    } catch (e) {
      o.inFlight = false
      const conflict = e instanceof BackendError && e.status === 409
      const unclear = !(e instanceof BackendError) || e.kind === 'network' || e.kind === 'backend' || (e.status ?? 0) >= 500
      o.unclear = unclear
      const stale = conflict && 'id' in r.account
      setSaving({ conflict, stale,
        error: stale ? 'The account’s records changed after this preview, or this operation was already used for a different record. Nothing was saved. Preview again to see the current effect.'
          : conflict ? 'The backend already has a different record with this operation, or the portfolio reached its manual-record limit. Nothing new was saved.'
          : e instanceof BackendError && e.status === 422 ? (PAPER_REFUSAL[e.code] ?? (stage === 'record' ? 'The backend didn’t accept these values for this market and account.' : 'The backend didn’t accept this account.'))
          : unclear ? `${FAILURE_TEXT[failureKind(e)]} It may or may not have been saved. Trying again with the same details won’t add it twice.`
          : FAILURE_TEXT[failureKind(e)] })
      if (stage === 'record') setReload((x) => x + 1) // a newly created account appears in the list for any edit
      return
    }
    o.inFlight = false
    // The write succeeded. Read models refresh separately; a failed refresh is not a failed save.
    window.dispatchEvent(new Event(RECORDS_CHANGED))
    void refresh().catch(() => undefined)
    toast(`Saved: ${r.summary}`); onSaved?.(`Saved: ${r.summary}`); onClose()
  }
  const save = () => {
    if (!reviewed) return
    if (bound.portfolioId) void saveLive(reviewed)
    else saveSample(reviewed)
  }

  const ref = pick && pick.refPrice != null ? String(pick.refPrice) : null
  const unit = asset ? assetLabel(asset) : ''
  const preview = (() => {
    if (!trade || !pq.ok) return null
    const cost = holding ? holdingNotional : usesAmount ? (pa.ok ? pa.text : null) : pp.ok ? D.mul(pq.text, pp.text) : null
    const marked = ref ? D.mul(pq.text, ref) : null
    return { cost, marked }
  })()
  const needsPreview = !!reviewed?.portfolioId && 'id' in reviewed.account && !preview0
  const title = holding ? 'Add holding' : 'Record transaction'
  const footer = step === 'edit'
    ? <><small className="t3" style={{ marginRight: 'auto' }} role="status">{future ? 'The time can’t be in the future' : errs[0] ?? ''}</small><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={errs.length > 0 || future} onClick={review}>Review</Button></>
    : <><small className="t3" style={{ marginRight: 'auto' }}>Records what you hold or did. Nothing is traded.</small><Button variant="ghost" disabled={saving === 'saving'} onClick={() => setStep('edit')}>Back</Button>
      {typeof saving === 'object' && saving.stale && reviewed && <Button onClick={() => { setSaving('idle'); runPreview(reviewed) }}>Preview again</Button>}
      <Button variant="primary" disabled={saving === 'saving' || moved || (typeof saving === 'object' && saving.conflict) || needsPreview} onClick={save}>{saving === 'saving' ? 'Saving…' : typeof saving === 'object' && !saving.conflict ? 'Try again' : holding ? 'Save holding' : 'Save transaction'}</Button></>
  return (
    <Modal title={step === 'edit' ? title : `Review ${holding ? 'holding' : 'transaction'}`} sub={bound.name} onClose={onClose} width={720} footer={footer}>
      {moved && <Callout tone="warn" icon="alert">This draft belongs to {bound.name}. Switch back to save it there; it won’t be saved to another portfolio.</Callout>}
      {step === 'edit' ? <>
        <div className="row tx-head">
          <Seg label="What to add" options={['Holding', 'Transaction'] as const} value={holding ? 'Holding' : 'Transaction'} onChange={(v) => setIntent(v === 'Holding' ? 'holding' : 'transaction')}
            disabled={(o) => (o === 'Holding' && !holdingOk ? 'Adding a current holding needs a backend portfolio' : null)} />
          {!holding && <Seg label="Transaction type" options={(paper ? TYPES.filter((t) => t === 'buy' || t === 'sell') : TYPES).map((t) => LABEL[t])} value={LABEL[type]} onChange={(v) => setType(TYPES.find((t) => LABEL[t] === v)!)} />}
        </div>
        {trade && (pick ? (
          <div className="tx-pick" role="group" aria-label="Chosen market">
            <PlatformBadge p={pick.provider} size={18} /><span className="tx-pick-t"><b>{pick.marketTitle}</b>
              <small className="t3"><SideChip side={pick.outcome} /> {venueName(pick.provider)}{pick.denomination ? `, settles in ${assetLabel(pick.denomination)}` : ''}{ref ? `. Current reference ${ref}${pick.refAsOf ? ` (${fmtDate(pick.refAsOf.slice(0, 10))})` : ''}` : '. No current reference'}</small></span>
            <Button size="sm" variant="ghost" onClick={() => setPick(null)}>Change</Button>
          </div>
        ) : <div className="tx-find">
          <Tabs label="Find the market" options={['Search markets', 'Paste link'] as const} value={find} onChange={setFind} />
          <div className="addpos">
            {find === 'Search markets' ? <MarketSearch allowClosed isPicked={() => false} toggle={(x: Pick) => setPick(x.i)} /> : <MarketLink allowClosed isPicked={() => false} toggle={(x: Pick) => setPick(x.i)} />}
          </div>
        </div>)}
        <div className="row tx-fields">
          {trade ? <>
            <label className="add-field"><span className="l">Quantity (contracts)</span><input className="num-input" inputMode="decimal" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Quantity" aria-invalid={!pq.ok && !pq.empty} /></label>
            {holding ? <>
              <label className="add-field"><span className="l">Cost basis</span><select className="select" aria-label="Cost basis" value={basis} onChange={(e) => setBasis(e.target.value as typeof basis)}><option value="components">Execution amount and fees</option><option value="price">Average execution price and fees</option><option value="total">Total including fees</option><option value="unknown">Unknown</option></select></label>
              {basis === 'components' && <label className="add-field"><span className="l">Execution amount{unit ? ` (${unit})` : ''}</span><input className="num-input" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} aria-label="Execution amount" aria-invalid={!pa.ok && !pa.empty} /></label>}
              {basis === 'total' && <label className="add-field"><span className="l">Total cost incl. fees{unit ? ` (${unit})` : ''}</span><input className="num-input" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} aria-label="Total cost" aria-invalid={!pa.ok && !pa.empty} /></label>}
              {basis === 'price' && <label className="add-field"><span className="l">Average execution price</span><input className="num-input" inputMode="decimal" value={p} onChange={(e) => setP(e.target.value)} aria-label="Average price" aria-invalid={!pp.ok && !pp.empty} /></label>}
            </> : <>
              <label className="add-field"><span className="l">Entered by</span><select className="select" aria-label="Entered by" value={by} onChange={(e) => setBy(e.target.value as typeof by)}><option value="price">Price per contract</option><option value="amount">Total amount</option></select></label>
              {by === 'price'
                ? <label className="add-field"><span className="l">Price {type === 'sell' ? 'received' : 'paid'}</span><input className="num-input" inputMode="decimal" value={p} placeholder="0.00" onChange={(e) => setP(e.target.value)} aria-label="Execution price" aria-invalid={!pp.ok && !pp.empty} /></label>
                : <label className="add-field"><span className="l">Amount {type === 'sell' ? 'received' : 'paid'}{unit ? ` (${unit})` : ''}</span><input className="num-input" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} aria-label="Execution amount" aria-invalid={!pa.ok && !pa.empty} /></label>}
            </>}
          </> : <>
            {choice.kind === 'new' || choice.kind === 'choose' || choice.kind === 'invalid' ? <label className="add-field"><span className="l">Venue</span><select className="select" value={cashVenue} onChange={(e) => setCashVenue(e.target.value)} aria-label="Venue">{venues.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label> : null}
            {assets.length > 1 && <label className="add-field"><span className="l">Asset</span><select className="select" value={asset ?? ''} onChange={(e) => setCashAsset(e.target.value)} aria-label="Asset">{assets.map((a) => <option key={a} value={a}>{assetLabel(a)}</option>)}</select></label>}
            <label className="add-field"><span className="l">Amount{unit ? ` (${unit})` : ''}</span><input className="num-input" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} aria-label="Amount" aria-invalid={!pa.ok && !pa.empty} /></label>
          </>}
          <label className="add-field"><span className="l">{holding ? 'Held as of' : 'Date and time'}</span><input className="text-input" type="datetime-local" value={when} max={localInput(new Date(now))} onChange={(e) => setWhen(e.target.value)} aria-label="Date and time" /></label>
        </div>
        {trade && (!holding || holdingFeeRow) && <div className="row tx-fields">
          <label className="add-field"><span className="l">{holding ? 'Acquisition fees' : 'Fee'}</span><input className="num-input" inputMode="decimal" value={feeUnknown ? '' : fee} placeholder={feeUnknown ? 'Unknown' : '0'} disabled={feeUnknown} onChange={(e) => setFee(e.target.value)} aria-label="Fee" aria-invalid={!feeUnknown && !pf.ok && !pf.empty} /></label>
          {feeAssets.length > 1 && <label className="add-field"><span className="l">Fee asset</span><select className="select" aria-label="Fee asset" value={fAsset ?? ''} disabled={feeUnknown} onChange={(e) => setFeeAsset(e.target.value)}>{feeAssets.map((a) => <option key={a} value={a}>{assetLabel(a)}</option>)}</select></label>}
          {!paper && <label className="check"><input type="checkbox" checked={feeUnknown} onChange={(e) => setFeeUnknown(e.target.checked)} />{holding ? 'Fees unknown' : 'Fee unknown'}</label>}
        </div>}
        <div className="row tx-fields">
          <label className="add-field"><span className="l">Account</span>
            <select className="select" value={choice.kind === 'account' ? choice.a.id : choice.kind === 'new' ? 'new' : ''} onChange={(e) => setAcct(e.target.value)} aria-label="Account" disabled={loading || (trade && !pick)}>
              {(choice.kind === 'choose' || choice.kind === 'invalid') && <option value="" disabled>Choose an account…</option>}
              {eligible.map((a) => <option key={a.id} value={a.id}>{a.label} on {venueName(a.venue)}</option>)}
              {!paper && <option value="new">New manual account on {venueName(accountVenue)}…</option>}
            </select></label>
          {choice.kind === 'new' && <label className="add-field"><span className="l">New account name</span><input className="text-input" value={newLabel} placeholder={label} maxLength={60} onChange={(e) => setNewLabel(e.target.value)} aria-label="New account name" /></label>}
        </div>
        {!holding && type === 'deposit' && choice.kind === 'new' && !!bound.portfolioId && <label className="check tx-opening">
          <input type="checkbox" checked={startsEmpty} onChange={(e) => setStartsEmpty(e.target.checked)} />
          <span>This is the account’s first deposit: it had no cash and no positions before it.<small className="t3">Lets Scevia know the cash balance. Leave unticked if the account held anything earlier; its balance then stays unknown until the opening is recorded.</small></span></label>}
        {connectedOnVenue.length > 0 && <small className="t3 note">Connected accounts ({connectedOnVenue.map((a) => a.label).join(', ')}) get their records from the venue; correct them through review in Transactions.</small>}
        {bound.portfolioId && remote && 'error' in remote && <Callout tone="warn" icon="alert">Accounts couldn’t be loaded. {remote.error} <button type="button" className="link" onClick={() => { setRemote(null); setReload((x) => x + 1) }}>Try again</button></Callout>}
        <small className="t3">Times are in your time zone ({ZONE}).</small>
      </> : reviewed && <>
        <dl className="kv">
          <dt>Adding</dt><dd>{holding ? 'A current holding' : LABEL[type]}</dd>
          {trade && pick && <><dt>Market</dt><dd><span className="row"><PlatformBadge p={pick.provider} size={16} />{pick.marketTitle} <SideChip side={pick.outcome} /></span></dd></>}
          <dt>Account</dt><dd>{accountText}</dd>
          {reviewed.event.quantity && <><dt>Quantity</dt><dd className="tnum">{reviewed.event.quantity}</dd></>}
          {holding && <><dt>Execution amount</dt><dd className="tnum">{reviewed.event.openingAcquisitionNotional ? `${reviewed.event.openingAcquisitionNotional} ${unit}` : 'Unknown'}</dd>
            <dt>Acquisition fees</dt><dd className="tnum">{reviewed.event.openingAcquisitionFees ? `${reviewed.event.openingAcquisitionFees} ${unit}` : 'Unknown (not 0)'}</dd>
            <dt>Cost basis incl. fees</dt><dd className="tnum">{holdingBasis ? `${holdingBasis} ${unit}` : 'Unknown'}</dd></>}
          {!holding && trade && <><dt>{type === 'sell' ? 'Received' : 'Paid'}</dt><dd className="tnum">{reviewed.event.declaredNotional ? `${reviewed.event.declaredNotional} ${unit} (declared amount)` : `${reviewed.event.price} ${unit} per contract`}</dd></>}
          {!holding && trade && <><dt>Fee</dt><dd>{reviewed.event.fee == null ? 'Unknown (not 0)' : `${reviewed.event.fee} ${assetLabel(reviewed.event.feeAsset ?? asset ?? '')}`}</dd></>}
          {!trade && <><dt>Amount</dt><dd className="tnum">{reviewed.event.amount} {unit}</dd></>}
          {reviewed.startsEmpty && <><dt>Opening state</dt><dd>No cash or positions before this deposit</dd></>}
          <dt>{holding ? 'Held as of' : 'Time'}</dt><dd>{new Date(reviewed.event.timestamp).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })} <small className="t3">({reviewed.event.timestamp.slice(0, 16).replace('T', ' ')} UTC)</small></dd>
          {preview?.cost && !holding && <><dt>{type === 'sell' ? 'Proceeds before fees' : 'Cost before fees'}</dt><dd className="tnum">{preview.cost} {unit}</dd></>}
          {preview?.marked && <><dt>At the current reference</dt><dd className="tnum">{preview.marked} {unit} <small className="t3">({ref} per contract; the market’s price, not a forecast)</small></dd></>}
          {!bound.portfolioId && <><dt>Cash effect</dt><dd>{(() => { const c = R.cashEffect({ type: type as RecordType, quantity: pq.ok ? Number(pq.text) : null, price: price ? Number(price) : null, amount: pa.ok ? Number(pa.text) : null, fee: trade ? (feeUnknown || !pf.ok ? null : Number(pf.text)) : null } as FinRecord); return c == null ? 'Unknown until the fee is known' : sfmt(c, 2) })()}</dd></>}
        </dl>
        {reviewed.portfolioId && 'id' in reviewed.account && <BackendPreview pv={pv && pv.digest === reviewed.digest ? pv : null} accountId={reviewed.account.id} instrumentId={reviewed.instrumentId} asset={asset} unit={unit} retry={() => runPreview(reviewed)} />}
        {reviewed.portfolioId && 'create' in reviewed.account && <Callout icon="info">The account is created when you save, so the backend can’t preview this record first. Its effect appears in Transactions after saving.</Callout>}
        {!bound.portfolioId && <Callout icon="shield">Saved to the Sample’s record-management sample. It doesn’t change Overview, Analytics or Risk.</Callout>}
        {typeof saving === 'object' && <Callout tone="warn" icon="alert">{saving.error}</Callout>}
        {trade && pick && pick.source === 'sample' && <Chip tone="warn">Sample market data</Chip>}
      </>}
    </Modal>
  )
}

type PvState = { digest: string; v: ManualPreview } | { digest: string; error: string } | { digest: string; loading: true } | null
/** The backend's before/after for the chosen account: every figure is the backend's, shown as returned. */
function BackendPreview({ pv, accountId, instrumentId, asset, unit, retry }: { pv: PvState; accountId: string; instrumentId: string | null; asset: string | null; unit: string; retry: () => void }) {
  if (!pv || 'loading' in pv) return <div className="skeleton" style={{ height: 96 }} aria-label="Loading the backend preview" />
  if ('error' in pv) return <Callout tone="warn" icon="alert">The backend preview couldn’t be prepared. {pv.error} <button type="button" className="link" onClick={retry}>Try again</button></Callout>
  const v = pv.v
  const h = (side: ManualPreview['before']) => side.holdings.find((x) => x.account === accountId && x.instrument === instrumentId) ?? null
  const c = (side: ManualPreview['before']) => side.cash.find((x) => x.account === accountId && x.asset === asset) ?? null
  const b = h(v.before), a = h(v.after), cb = c(v.before), ca = c(v.after)
  const val = (x: string | null | undefined) => (x == null ? 'Unavailable' : `${x} ${unit}`)
  const ret = (x: string | null | undefined) => { const n = x == null ? null : Number(x); return n == null || !Number.isFinite(n) ? 'Unavailable' : `${n >= 0 ? '+' : '−'}${Math.abs(n * 100).toFixed(1)}%` }
  return (
    <div className="tx-preview" aria-label="Backend preview">
      <h4 className="perf-h">Effect on this account <small className="t3">backend preview</small></h4>
      <dl className="kv">
        {instrumentId && <><dt>Quantity</dt><dd className="tnum">{b?.quantity ?? '0'} → {a?.quantity ?? '0'}</dd>
          <dt>Execution amount</dt><dd className="tnum">{val(a?.grossBasis)}</dd>
          <dt>Cost basis incl. fees</dt><dd className="tnum">{val(a?.basis)}</dd>
          <dt>Value at the current reference</dt><dd className="tnum">{val(a?.marketValue)}{a?.mark && <small className="t3"> ({a.mark} per contract; a market price, not a forecast)</small>}</dd>
          <dt>Unrealized, before fees</dt><dd className="tnum">{val(a?.grossUnrealized)} <small className="t3">{ret(a?.grossReturn)}</small></dd>
          <dt>Unrealized, after fees</dt><dd className="tnum">{val(a?.netUnrealized)} <small className="t3">{ret(a?.netReturn)}</small></dd></>}
        <dt>Cash</dt><dd className="tnum">{cb || ca ? `${cb?.balance ?? 'Unavailable'} → ${ca?.balance ?? 'Unavailable'} ${unit}` : 'No cash record for this asset'}</dd>
      </dl>
      {v.discrepancies.length > 0 && <Callout tone="warn" icon="alert">This record would raise {v.discrepancies.length === 1 ? 'a discrepancy' : `${v.discrepancies.length} discrepancies`}: {v.discrepancies.map((d) => d.reason.replaceAll('_', ' ')).join(', ')}.</Callout>}
      <small className="t3">Saving confirms exactly this preview. If the account’s records change first, nothing is saved and you can preview again.</small>
    </div>
  )
}
