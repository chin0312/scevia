/* Add account: the one way to bring a real account into Scevia, from the start state, an empty portfolio or
   Portfolio › Accounts.
   Select platform → identify the account → confirm → read its records → view the portfolio. Automatic, read-only
   tracking where this environment authorizes it, then a CSV file, then records entered by hand.
   - Identification resolves what the person knows (a Polymarket username, profile link or address; a Hyperliquid
     address) to the public trading account that holds positions, through the backend's lookup. Several matches are
     listed for the person to choose; none is picked for them. A lookup never proves ownership and never asks for a
     key, seed phrase or signature.
   - Nothing is saved before "Add account". A new portfolio is created then, once: a retry reuses it, and registering
     an account that is already in the portfolio returns the existing one.
   - Reading records is bounded. Its outcome is stated as it is (synchronized, initial portfolio with history
     continuing, still reading, no activity found, interrupted with a retry). A retry re-reads; it never registers
     again. The dialog can be closed at any point: Portfolio › Accounts shows the same status. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { FAILURE_TEXT, failureKind, BackendError } from '../data/liveWorkspace'
import { VENUE_OF } from '../data/live/marketCatalog'
import { WALLET_NAME, accountEvidence, accountSync, lookupAccount, readPortfolioValuation, registerWallet, syncAccount, validAddress, type AccountCandidate, type AccountEvidence, type AccountSync, type RegisteredWallet, type SyncResult, type WalletVenue } from '../data/live/sources'
import type { WorkspaceSummary } from '../data/workspace'
import { useActiveWorkspace } from '../lib/workspaceContext'
import { RECORDS_CHANGED } from './AddTransaction'
import { Icon } from './Icon'
import { Modal, useToast } from './overlays'
import { PlatformBadge } from './PlatformLogo'
import { Button, Callout, cx } from './ui'

type Method = { kind: 'wallet'; venue: WalletVenue } | { kind: 'csv'; venue: 'kalshi' | null } | { kind: 'manual' }
type Destination = { kind: 'existing'; id: string } | { kind: 'new'; name: string }
type Phase =
  | { at: 'platform' }
  | { at: 'identify'; method: Extract<Method, { kind: 'wallet' }> }
  | { at: 'confirm'; method: Method; account?: AccountCandidate }
  | { at: 'working'; method: Extract<Method, { kind: 'wallet' }>; account: AccountCandidate; stage: 'adding' | 'reading'; added?: RegisteredWallet; portfolioId?: string }
  | { at: 'result'; method: Extract<Method, { kind: 'wallet' }>; account: AccountCandidate; added: RegisteredWallet; portfolioId: string } & ReadOutcome

/** What one read produced: the run's own answer, then the backend's authoritative account state and accounting. */
export interface ReadOutcome { result: SyncResult | null; error: string | null
  /** The backend's synchronization status; null when it couldn't be read (`statusFailed`). */
  sync: AccountSync | null; statusFailed?: boolean
  /** What accounting made of the records; null when the valuation couldn't be read (`evidenceFailed`). */
  evidence: AccountEvidence | null; evidenceFailed?: boolean }

const DEFAULT_NAME = 'My portfolio'
const METHOD_TEXT: Record<WalletVenue, string> = {
  polymarket: 'Username, profile link or wallet address. Positions, trades and history are read automatically.',
  hyperliquid: 'Trading account address. Outcome-market positions and recent fills.',
  jupiter: 'Solana wallet address. Jupiter prediction-market positions, fills and payouts.',
}
const ENTRY_LABEL: Record<WalletVenue, string> = { polymarket: 'Username, profile link or address', hyperliquid: 'Trading account address', jupiter: 'Solana wallet address' }
const short = (a: string) => a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a
const LOOKUP: Partial<Record<WalletVenue, 'polymarket' | 'hyperliquid'>> = { polymarket: 'polymarket', hyperliquid: 'hyperliquid' }

/** How the entered value relates to the account Scevia will track. */
function roleNote(venue: WalletVenue, c: AccountCandidate): string | null {
  if (c.entered === 'login_wallet') return `You entered the login wallet ${short(c.enteredAddress ?? '')}. Positions are held by its trading account, which is what Scevia tracks.`
  if (c.entered === 'agent_wallet') return `You entered an API (agent) wallet ${short(c.enteredAddress ?? '')}. It holds nothing itself; Scevia tracks the account it trades for.`
  if (c.entered === 'subaccount') return `A subaccount${c.masterAddress ? ` of ${short(c.masterAddress)}` : ''}. Only this subaccount is tracked; add the main account separately if you want it too.`
  if (c.entered === 'unknown' && venue === 'polymarket') return 'No public Polymarket profile uses this address. If it’s your login wallet, add the address shown on your profile instead.'
  return null
}

export function AddAccount({ wallets, current, onClose, onManual }: {
  /** Venues this environment can track automatically (`useConnectableWallets`). */
  wallets: WalletVenue[]
  /** The selected Actual portfolio, when there is one: the default destination. */
  current?: WorkspaceSummary | null
  onClose: () => void
  /** Opens manual entry for the current portfolio, when the caller can. */
  onManual?: () => void
}) {
  const nav = useNavigate()
  const toast = useToast()
  const { list, create, select, refresh } = useActiveWorkspace()
  const actual = useMemo(() => list.filter((x) => x.mode === 'actual' && !x.archivedAt), [list])
  const [phase, setPhase] = useState<Phase>({ at: 'platform' })
  const [dest, setDest] = useState<Destination>(() => current && current.mode === 'actual' && !current.archivedAt ? { kind: 'existing', id: current.id }
    : actual[0] ? { kind: 'existing', id: actual[0].id } : { kind: 'new', name: DEFAULT_NAME })
  // The portfolio created by this dialog, kept so a retry never creates a second one. Its id is chosen up front and
  // sent with the request, so a retry after a lost response returns the same portfolio rather than a new one.
  const created = useRef<WorkspaceSummary | null>(null)
  const newId = useRef<string>(crypto.randomUUID())
  const added = useRef<string[]>([])
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const working = phase.at === 'working'
  const portfolioOf = async (): Promise<WorkspaceSummary> => {
    if (dest.kind === 'existing') return actual.find((x) => x.id === dest.id) ?? { id: dest.id, name: 'Portfolio', mode: 'actual', blurb: '', accountCount: null }
    if (created.current) return created.current
    if (!create) throw new BackendError('read_only', 'read_only_demo')
    created.current = await create(dest.name.trim() || DEFAULT_NAME, { open: false, id: newId.current })
    return created.current
  }
  const close = () => {
    if (working) return
    // Land on the portfolio the account went into, when it isn't the one already open.
    const target = created.current?.id ?? (added.current.length && dest.kind === 'existing' && dest.id !== current?.id ? dest.id : null)
    if (added.current.length) toast(added.current.length === 1 ? `Added ${added.current[0]}` : `Added ${added.current.length} accounts`)
    if (target) select(target)
    onClose()
  }

  const read = async (p: Extract<Phase, { at: 'working' }>, account: RegisteredWallet, portfolioId: string) => {
    setPhase({ ...p, stage: 'reading', added: account, portfolioId })
    let result: SyncResult | null = null, error: string | null = null, sync: AccountSync | null = null, evidence: AccountEvidence | null = null
    let statusFailed = false, evidenceFailed = false
    try {
      // A bounded read resumes from its checkpoint; a first read that ran out of time before storing anything is
      // continued automatically (twice at most) rather than asking for repeated clicks.
      for (let attempt = 0; attempt < 3; attempt++) {
        result = await syncAccount(account.id)
        if (!alive.current || !(result.continues && result.persisted + result.known === 0)) break
      }
      if (result?.status === 'failed') error = 'The venue didn’t return this account’s records.'
    } catch (e) { error = FAILURE_TEXT[failureKind(e)] }
    // What is usable is decided by the backend: the account's stream checkpoints and its reconstructed holdings, never
    // by how many rows the run stored.
    // Each read is judged on its own: a failed one is said as such, never taken as "nothing there".
    const [syncs, valuation] = await Promise.allSettled([accountSync(portfolioId), readPortfolioValuation(portfolioId)])
    if (syncs.status === 'fulfilled') sync = syncs.value.get(account.id) ?? null
    else statusFailed = true
    if (valuation.status === 'fulfilled') evidence = accountEvidence(valuation.value, account.id)
    else evidenceFailed = true
    window.dispatchEvent(new Event(RECORDS_CHANGED))
    if (dest.kind === 'existing' && dest.id === current?.id) void refresh()
    if (alive.current) setPhase({ at: 'result', method: p.method, account: p.account, added: account, portfolioId, result, error, sync, evidence, statusFailed, evidenceFailed })
  }
  const add = async (method: Extract<Method, { kind: 'wallet' }>, account: AccountCandidate) => {
    if (working) return
    const p: Extract<Phase, { at: 'working' }> = { at: 'working', method, account, stage: 'adding' }
    setPhase(p)
    try {
      const portfolio = await portfolioOf()
      const label = account.displayName ? `${WALLET_NAME[method.venue]} · ${account.displayName}`.slice(0, 100) : undefined
      const registered = await registerWallet(portfolio.id, method.venue, account.address, label)
      if (!added.current.includes(registered.label)) added.current.push(registered.label)
      window.dispatchEvent(new Event(RECORDS_CHANGED))
      await read(p, registered, portfolio.id)
    } catch (e) {
      if (alive.current) setPhase({ at: 'confirm', method, account })
      setFailure(identityRefusal(e, method.venue) ?? (e instanceof BackendError && e.code === 'identity_verification_unavailable'
        ? `${WALLET_NAME[method.venue]} couldn’t confirm this account just now. Try again.` : FAILURE_TEXT[failureKind(e)]))
    }
  }
  const [failure, setFailure] = useState<string | null>(null)
  const records = async (method: Exclude<Method, { kind: 'wallet' }>) => {
    if (working) return
    setFailure(null)
    try {
      const portfolio = await portfolioOf()
      const same = portfolio.id === current?.id
      if (method.kind === 'manual' && same && onManual) { onClose(); onManual(); return }
      if (!same) select(portfolio.id)
      onClose()
      nav(method.kind === 'csv' ? '/portfolio/imports' : '/portfolio/transactions', { state: method.kind === 'manual' ? { add: 'holding' } : undefined })
    } catch (e) { setFailure(FAILURE_TEXT[failureKind(e)]) }
  }

  const title = phase.at === 'platform' ? 'Add account' : phase.at === 'identify' ? `Add a ${WALLET_NAME[phase.method.venue]} account`
    : phase.at === 'confirm' ? 'Confirm account' : phase.at === 'working' ? 'Adding account' : 'Account added'
  const back = (to: Phase) => <Button variant="ghost" disabled={working} onClick={() => { setFailure(null); setPhase(to) }}>Back</Button>

  return (
    <Modal title={title} onClose={close} width={520}
      footer={phase.at === 'platform' ? <Button variant="ghost" onClick={close}>Cancel</Button>
        : phase.at === 'identify' ? <>{back({ at: 'platform' })}<Button variant="primary" type="submit" onClick={() => document.getElementById('aa-identify-submit')?.click()}>Continue</Button></>
          : phase.at === 'confirm' ? <>{back(phase.method.kind === 'wallet' ? { at: 'identify', method: phase.method } : { at: 'platform' })}
            <Button variant="primary" onClick={() => phase.method.kind === 'wallet' ? void add(phase.method, phase.account!) : void records(phase.method)}>
              {phase.method.kind === 'wallet' ? 'Add account' : phase.method.kind === 'csv' ? 'Continue to import' : 'Continue'}</Button></>
            : phase.at === 'working' ? <Button variant="ghost" disabled>Close</Button>
              : <ResultActions phase={phase} retry={() => void read({ at: 'working', method: phase.method, account: phase.account, stage: 'reading' }, phase.added, phase.portfolioId)}
                again={() => { setFailure(null); setPhase({ at: 'platform' }) }} view={() => { close(); nav('/overview') }} close={close} />}>
      {phase.at === 'platform' && <PlatformStep wallets={wallets} pick={(m) => setPhase(m.kind === 'wallet' ? { at: 'identify', method: m } : { at: 'confirm', method: m })} />}
      {phase.at === 'identify' && <IdentifyStep venue={phase.method.venue} confirm={(account) => setPhase({ at: 'confirm', method: phase.method, account })} />}
      {phase.at === 'confirm' && <div className="aa-step">
        {phase.method.kind === 'wallet' && phase.account && <AccountSummary venue={phase.method.venue} account={phase.account} confirming />}
        {phase.method.kind === 'csv' && <p className="t2">{phase.method.venue === 'kalshi'
          ? 'Kalshi accounts are added from an activity export. You’ll choose the file, map its columns, and review every row before anything is saved.'
          : 'Import a CSV file in Scevia’s format (the template is on the import page). You’ll review every row before anything is saved.'}</p>}
        {phase.method.kind === 'manual' && <p className="t2">Enter a holding or a transaction yourself. Each one is reviewed before it’s saved.</p>}
        <DestinationField actual={actual} dest={dest} setDest={setDest} locked={!!created.current} />
        {failure && <Callout tone="warn" icon="alert">Nothing was added. {failure}</Callout>}
      </div>}
      {(phase.at === 'working' || phase.at === 'result') && <Progress phase={phase} />}
    </Modal>
  )
}

function PlatformStep({ wallets, pick }: { wallets: WalletVenue[]; pick: (m: Method) => void }) {
  const option = (key: string, badge: string | null, name: string, text: string, m: Method, tag?: string) => (
    <li key={key}><button type="button" className="aa-option" onClick={() => pick(m)}>
      {badge ? <PlatformBadge p={badge} size={22} /> : <span className="aa-ic"><Icon name={m.kind === 'manual' ? 'edit' : 'download'} size={16} /></span>}
      <span className="aa-option-t"><b>{name}{tag && <small className="aa-tag">{tag}</small>}</b><small className="t3">{text}</small></span>
    </button></li>
  )
  return (
    <div className="aa-step">
      <p className="t2">Scevia only reads public records. It never asks for a private key, seed phrase or signature, and can’t trade or move funds.</p>
      <ul className="aa-options" aria-label="Platform">
        {wallets.map((v) => option(v, VENUE_OF[v] ?? v, WALLET_NAME[v], METHOD_TEXT[v], { kind: 'wallet', venue: v }, 'Automatic'))}
        {option('kalshi', VENUE_OF.kalshi, 'Kalshi', 'Import an activity export (CSV).', { kind: 'csv', venue: 'kalshi' })}
        {option('csv', null, 'Another venue', 'Import a CSV file using Scevia’s template.', { kind: 'csv', venue: null })}
        {option('manual', null, 'Enter holdings yourself', 'Add positions and transactions by hand.', { kind: 'manual' })}
      </ul>
    </div>
  )
}

/** What the backend refused, in words, or null when the lookup only failed to answer (see backend `providers/identity.ts`). */
export function identityRefusal(e: unknown, venue: WalletVenue): string | null {
  const code = e instanceof BackendError ? e.code : ''
  switch (code) {
    case 'vault_not_supported': return 'This is a Hyperliquid vault, not a personal trading account. Vaults can’t be tracked.'
    case 'agent_wallet_not_trading_account': return 'This is an API (agent) wallet, which holds nothing itself. Enter the account it trades for.'
    case 'polymarket_login_wallet': return 'This is a login wallet. Enter the address shown on your Polymarket profile (its trading account).'
    case 'hyperliquid_account_missing': return 'Hyperliquid has no account at this address. Check it, or enter the main account’s address.'
    case 'invalid_profile_url': return 'That link isn’t a Polymarket profile. Copy it from your profile page, or enter the address.'
    case 'invalid_account_input': case 'invalid_wallet_address': return venue === 'polymarket' ? 'Enter a username, a polymarket.com profile link, or a 0x address.' : `Enter a ${venue === 'jupiter' ? 'Solana' : '0x'} public address.`
    default: return null
  }
}

/** Resolves the entered value to the trading account. Jupiter has no public directory: its address is checked locally. */
function IdentifyStep({ venue, confirm }: { venue: WalletVenue; confirm: (a: AccountCandidate) => void }) {
  const [text, setText] = useState('')
  const [state, setState] = useState<{ at: 'idle' } | { at: 'looking' } | { at: 'found'; items: AccountCandidate[]; chosen: string | null } | { at: 'error'; text: string; retry: boolean }>({ at: 'idle' })
  const lookup = LOOKUP[venue]
  const value = text.trim()
  const address = validAddress(venue, value)
  const keyLike = /^(0x)?[0-9a-fA-F]{64}$/.test(value) || value.split(/\s+/).length >= 12
  const submit = async () => {
    if (state.at === 'looking' || !value || keyLike) return
    if (state.at === 'found' && state.chosen) { confirm(state.items.find((c) => c.address === state.chosen)!); return }
    if (!lookup) { if (address) confirm({ address: value, displayName: null, entered: 'trading_account', enteredAddress: null, profile: 'none' }); return }
    if (venue === 'hyperliquid' && !address) return
    setState({ at: 'looking' })
    try {
      const items = await lookupAccount(lookup, value)
      setState({ at: 'found', items, chosen: items.length === 1 && items[0].exact !== false ? items[0].address : null })
    } catch (e) {
      // A refused input or account is final: it is never added as entered. Only a directory that didn't answer can
      // be retried; the address isn't registered unchecked, since it could be a login, agent or vault address.
      const refusal = identityRefusal(e, venue)
      setState({ at: 'error', text: refusal ?? `${WALLET_NAME[venue]}’s public directory didn’t answer, so the account couldn’t be confirmed. Nothing was added.`, retry: !refusal })
    }
  }
  const found = state.at === 'found' ? state : null
  return (
    <form className="aa-step" onSubmit={(e) => { e.preventDefault(); void submit() }}>
      <label className="add-field"><span className="l">{ENTRY_LABEL[venue]}</span>
        <input data-autofocus className={cx('text-input', venue !== 'polymarket' && 'mono')} autoComplete="off" spellCheck={false} maxLength={300} value={text}
          aria-invalid={keyLike || (!!value && !lookup && !address)} aria-label={ENTRY_LABEL[venue]} disabled={state.at === 'looking'}
          placeholder={venue === 'polymarket' ? '@username, polymarket.com/@username or 0x…' : venue === 'jupiter' ? 'Solana address' : '0x…'}
          onChange={(e) => { setText(e.target.value); setState({ at: 'idle' }) }} /></label>
      {keyLike ? <small className="loss" role="alert">That looks like a private key or seed phrase. Never share it: Scevia only needs a public address or username.</small>
        : !!value && venue !== 'polymarket' && !address ? <small className="loss">Enter a {venue === 'jupiter' ? 'Solana' : '0x'} public address.</small>
          : venue === 'polymarket' && state.at === 'idle' ? <small className="t3">On Polymarket, open your profile and copy its link or the address under your name.</small> : null}
      {state.at === 'looking' && <p className="t3" role="status" aria-busy="true">Looking up the account…</p>}
      {found && (found.items.length === 0
        ? <Callout tone="warn" icon="alert">No {WALLET_NAME[venue]} profile matched. Check the spelling, or paste the address shown on your profile.</Callout>
        : <fieldset className="aa-candidates"><legend className="t3">{found.items.some((c) => c.exact) || found.items.every((c) => c.exact === undefined)
            ? found.items.length === 1 ? 'Account found' : `${found.items.length} accounts match. Choose yours.`
            : 'No exact match. These are the closest public profiles; choose one only if it’s yours.'}</legend>
          {found.items.map((c) => <label key={c.address} className={cx('aa-candidate', found.chosen === c.address && 'on')}>
            <input type="radio" name="aa-candidate" checked={found.chosen === c.address} onChange={() => setState({ ...found, chosen: c.address })} />
            <span><b>{c.displayName ?? short(c.address)}</b><small className="t3 mono">{short(c.address)}{c.entered === 'login_wallet' ? ' · trading account of the wallet you entered' : ''}</small></span>
          </label>)}
        </fieldset>)}
      {state.at === 'error' && <Callout tone="warn" icon="alert">{state.text}
        {state.retry && <> <button type="button" className="link" onClick={() => void submit()}>Try again</button></>}</Callout>}
      <button id="aa-identify-submit" type="submit" hidden disabled={state.at === 'looking' || !value || keyLike || (found !== null && found.items.length > 0 && !found.chosen)} />
    </form>
  )
}

function AccountSummary({ venue, account, confirming = false, existing = false }: { venue: WalletVenue; account: AccountCandidate; confirming?: boolean; existing?: boolean }) {
  const note = roleNote(venue, account)
  return <>
    <div className="aa-summary"><PlatformBadge p={VENUE_OF[venue] ?? venue} size={26} />
      <div><b>{account.displayName ?? `${WALLET_NAME[venue]} account`}</b><small className="t3 mono">{account.address}</small></div></div>
    {confirming && note && <p className="t3">{note}</p>}
    {confirming && <p className="t3">Read-only. Looking an account up doesn’t verify who owns it; add only your own.</p>}
    {existing && <p className="t3">Already in this portfolio. Nothing was added twice.</p>}
  </>
}

function DestinationField({ actual, dest, setDest, locked }: { actual: WorkspaceSummary[]; dest: Destination; setDest: (d: Destination) => void; locked: boolean }) {
  const NEW = '__new__'
  return <div className="aa-dest">
    {actual.length > 0 && <label className="add-field"><span className="l">Add to</span>
      <select className="select" aria-label="Add to portfolio" disabled={locked} value={dest.kind === 'existing' ? dest.id : NEW}
        onChange={(e) => setDest(e.target.value === NEW ? { kind: 'new', name: DEFAULT_NAME } : { kind: 'existing', id: e.target.value })}>
        {actual.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        <option value={NEW}>New portfolio…</option>
      </select></label>}
    {dest.kind === 'new' && <label className="add-field"><span className="l">{actual.length ? 'New portfolio name' : 'Portfolio name'}</span>
      <input className="text-input" maxLength={120} value={dest.name} disabled={locked} aria-label="Portfolio name" onChange={(e) => setDest({ kind: 'new', name: e.target.value })} />
      <small className="t3">{actual.length ? 'Created when you continue.' : 'Your first portfolio. It’s created when you continue, and you can rename it later.'}</small></label>}
  </div>
}

type Outcome = { tone: 'ok' | 'info' | 'warn'; title: string; text: string; retry: boolean
  /** Useful analysis exists: reconstructed holdings or known cash. */ ready: boolean
  /** The venue's available history has been read. */ complete: boolean }
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`
/** The result of adding an account, from authoritative evidence: the backend's stream checkpoints say how far reading
 *  got and whether background tracking continues it; its accounting says what is usable. A stored record count is
 *  never readiness, a partial read is never a complete history, and "continuing" is said only when it is true. */
export function syncOutcome(venue: WalletVenue, o: ReadOutcome): Outcome {
  const { sync, evidence: e } = o
  // Without the backend's status or figures, the result can't be judged: say so, never "nothing there".
  if (o.statusFailed || o.evidenceFailed) {
    const read = !o.error && o.result != null && o.result.status !== 'failed'
    return { tone: 'warn', title: read ? 'Account added' : 'Synchronization interrupted', text: `${read ? 'Its records were read, but' : o.error ?? 'Reading this account’s records didn’t finish, and'} ${
      o.evidenceFailed ? 'the portfolio’s figures' : 'its synchronization status'} couldn’t be loaded just now. Try again; nothing is added twice.`, retry: true, ready: false, complete: false }
  }
  const state = sync?.state ?? (!o.error && o.result?.status === 'complete' ? 'complete' : 'interrupted')
  const reading = state === 'running' || state === 'continuing'
  // Supported analysis needs something valued: a priced open position, a closed position's result, or known cash.
  // Open positions without any current price are read, but their value isn't established.
  const valued = !!e && (e.priced > 0 || e.closed > 0 || e.cash === 'known')
  const held = e ? [e.open ? `${plural(e.open, 'open position')}${e.priced < e.open ? e.priced ? ` (${e.priced} with a current price; the rest are shown without a value)` : '' : ''}` : null,
    e.closed ? plural(e.closed, 'closed position') : null, e.cash === 'known' ? 'its cash balance' : null].filter(Boolean).join(', ') : ''
  const limits = [
    sync?.currentCoverage === 'partial' ? `${WALLET_NAME[venue]} lists only some current positions, so open positions also come from the account’s history.` : null,
    e?.cash === 'unknown' ? 'Its cash balance isn’t reported, so it stays unknown.' : null,
  ].filter(Boolean).join(' ')
  const tail = limits ? ' ' + limits : ''
  if (valued) {
    if (state === 'complete') return { tone: 'ok', title: 'Portfolio ready', text: `Read ${held}.${sync?.historyCoverage === 'bounded'
      ? ` ${WALLET_NAME[venue]} provides ${venue === 'hyperliquid' ? 'recent fills only' : 'a limited history'}, so performance covers that period.`
      : sync?.historyCoverage === 'partial' ? ' Part of the history isn’t covered yet, so performance covers what has been read.' : ''}${tail}`, retry: false, ready: true, complete: true }
    if (reading) return { tone: 'info', title: 'Current portfolio available', text: `Read ${held}. Older history is still being read in the background, so totals and performance cover what has been read so far.${tail}`, retry: false, ready: true, complete: false }
    return { tone: 'warn', title: 'Current portfolio available, history incomplete', text: `Read ${held}. Part of the history couldn’t be read, so totals and performance cover what has been read so far. Try again to continue; nothing is added twice.${tail}`, retry: true, ready: true, complete: false }
  }
  if (e && e.open > 0) {
    const unpriced = `Read ${plural(e.open, 'open position')}. None has a current price yet, so their value isn’t established; prices are checked automatically.`
    if (state === 'complete') return { tone: 'info', title: 'Account synchronized', text: unpriced + tail, retry: false, ready: false, complete: true }
    if (reading) return { tone: 'info', title: 'Reading investment history', text: `${unpriced} Older history is still being read in the background.`, retry: false, ready: false, complete: false }
  }
  if (reading) return { tone: 'info', title: 'Reading investment history', text: state === 'running'
    ? 'Scevia is reading this account now. You can close this; Portfolio › Accounts shows its progress.'
    : 'This account has a long history. Scevia keeps reading it in the background; you can close this and check Portfolio › Accounts.', retry: false, ready: false, complete: false }
  if (state === 'complete' && sync && sync.recordsStored > 0) return { tone: 'warn', title: 'Records read, nothing to value yet',
    text: `${plural(sync.recordsStored, 'record')} were read, but none matched a supported market and outcome, so there are no positions to show. They’re kept for review in Portfolio › Imports.`, retry: false, ready: false, complete: true }
  // "No activity" needs the backend's own word that every stream completed; the run's answer alone isn't enough.
  if (state === 'complete' && sync) return { tone: 'info', title: 'No investment activity found', text: venue === 'hyperliquid'
    ? 'No outcome-market positions or recent fills on this account. Scevia keeps tracking it for new activity.'
    : 'This account has no positions or trades yet. Scevia keeps tracking it for new activity.', retry: false, ready: false, complete: true }
  return { tone: 'warn', title: 'Synchronization interrupted', text: `${o.error ?? (state === 'needs_attention' ? 'The venue refused part of this account’s records.' : 'Reading this account’s records didn’t finish.')} The account is added and keeps its place in Portfolio › Accounts; try again, nothing is added twice.`, retry: true, ready: false, complete: false }
}

function Progress({ phase }: { phase: Extract<Phase, { at: 'working' | 'result' }> }) {
  const venue = phase.method.venue
  const outcome = phase.at === 'result' ? syncOutcome(venue, phase) : null
  const stages: [string, 'done' | 'now' | 'todo' | 'warn'][] = [
    ['Account added', phase.at === 'working' && phase.stage === 'adding' ? 'now' : 'done'],
    ['Reading investment history', phase.at === 'working' ? (phase.stage === 'reading' ? 'now' : 'todo') : outcome!.retry ? 'warn' : outcome!.complete ? 'done' : 'now'],
    // "Portfolio ready" only once the available history is read; before that, only the current portfolio is.
    [outcome?.ready && !outcome.complete ? 'Current portfolio available' : 'Portfolio ready', outcome?.ready ? 'done' : 'todo'],
  ]
  return <div className="aa-step">
    <AccountSummary venue={venue} account={phase.account} existing={phase.at === 'result' && phase.added.alreadyRegistered} />
    <ol className="aa-stages" aria-label="Progress">
      {stages.map(([label, s]) => <li key={label} className={cx('aa-stage', s)} aria-current={s === 'now' ? 'step' : undefined}>
        <span className="aa-dot">{s === 'done' ? <Icon name="check" size={12} /> : s === 'warn' ? <Icon name="alert" size={12} /> : null}</span>{label}</li>)}
    </ol>
    {phase.at === 'working' && <p className="t3" role="status" aria-busy="true">{phase.stage === 'adding' ? 'Adding the account…' : `Reading records from ${WALLET_NAME[venue]}. This can take up to a minute.`}</p>}
    {outcome && <Callout tone={outcome.tone === 'warn' ? 'warn' : 'info'} icon={outcome.tone === 'ok' ? 'check' : undefined}><b>{outcome.title}.</b> {outcome.text}</Callout>}
  </div>
}

function ResultActions({ phase, retry, again, view, close }: { phase: Extract<Phase, { at: 'result' }>; retry: () => void; again: () => void; view: () => void; close: () => void }) {
  const o = syncOutcome(phase.method.venue, phase)
  return <>
    <Button variant="ghost" onClick={again}>Add another account</Button>
    {o.retry && <Button icon="reset" onClick={retry}>Try again</Button>}
    {o.ready ? <Button variant="primary" onClick={view}>View portfolio</Button> : <Button variant="primary" onClick={close}>Done</Button>}
  </>
}
