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
import { WALLET_NAME, lookupAccount, registerWallet, syncAccount, validAddress, type AccountCandidate, type RegisteredWallet, type SyncResult, type WalletVenue } from '../data/live/sources'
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
  | { at: 'working'; method: Extract<Method, { kind: 'wallet' }>; account: AccountCandidate; stage: 'adding' | 'reading'; added?: RegisteredWallet }
  | { at: 'result'; method: Extract<Method, { kind: 'wallet' }>; account: AccountCandidate; added: RegisteredWallet; result: SyncResult | null; error: string | null }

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
  // The portfolio created by this dialog, kept so a retry never creates a second one.
  const created = useRef<WorkspaceSummary | null>(null)
  const added = useRef<string[]>([])
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const working = phase.at === 'working'
  const portfolioOf = async (): Promise<WorkspaceSummary> => {
    if (dest.kind === 'existing') return actual.find((x) => x.id === dest.id) ?? { id: dest.id, name: 'Portfolio', mode: 'actual', blurb: '', accountCount: null }
    if (created.current) return created.current
    if (!create) throw new BackendError('read_only', 'read_only_demo')
    created.current = await create(dest.name.trim() || DEFAULT_NAME, { open: false })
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

  const read = async (p: Extract<Phase, { at: 'working' }>, account: RegisteredWallet) => {
    setPhase({ ...p, stage: 'reading', added: account })
    let result: SyncResult | null = null, error: string | null = null
    try {
      // A bounded read resumes from its checkpoint; a first read that ran out of time before storing anything is
      // continued automatically (twice at most) rather than asking for repeated clicks.
      for (let attempt = 0; attempt < 3; attempt++) {
        result = await syncAccount(account.id)
        if (!alive.current || !(result.continues && result.persisted + result.known === 0)) break
      }
      if (result?.status === 'failed') error = 'The venue didn’t return this account’s records.'
    } catch (e) { error = FAILURE_TEXT[failureKind(e)] }
    window.dispatchEvent(new Event(RECORDS_CHANGED))
    if (dest.kind === 'existing' && dest.id === current?.id) void refresh()
    if (alive.current) setPhase({ at: 'result', method: p.method, account: p.account, added: account, result, error })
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
      await read(p, registered)
    } catch (e) {
      if (alive.current) setPhase({ at: 'confirm', method, account })
      setFailure(FAILURE_TEXT[failureKind(e)])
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
              : <ResultActions phase={phase} retry={() => void read({ at: 'working', method: phase.method, account: phase.account, stage: 'reading' }, phase.added)}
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

/** Resolves the entered value to the trading account. Jupiter has no public directory: its address is checked locally. */
function IdentifyStep({ venue, confirm }: { venue: WalletVenue; confirm: (a: AccountCandidate) => void }) {
  const [text, setText] = useState('')
  const [state, setState] = useState<{ at: 'idle' } | { at: 'looking' } | { at: 'found'; items: AccountCandidate[]; chosen: string | null } | { at: 'error'; text: string; fallback: boolean }>({ at: 'idle' })
  const lookup = LOOKUP[venue]
  const value = text.trim()
  const address = validAddress(venue, value)
  const keyLike = /^(0x)?[0-9a-fA-F]{64}$/.test(value) || value.split(/\s+/).length >= 12
  const asEntered = (): AccountCandidate => ({ address: venue === 'jupiter' ? value : value.toLowerCase(), displayName: null, entered: 'unknown', enteredAddress: null, profile: 'none' })
  const submit = async () => {
    if (state.at === 'looking' || !value || keyLike) return
    if (state.at === 'found' && state.chosen) { confirm(state.items.find((c) => c.address === state.chosen)!); return }
    if (!lookup) { if (address) confirm({ ...asEntered(), entered: 'trading_account' }); return }
    if (venue === 'hyperliquid' && !address) return
    setState({ at: 'looking' })
    try {
      const items = await lookupAccount(lookup, value)
      const blocked = venue === 'hyperliquid' && items[0]?.entered === 'unknown'
      if (blocked) { setState({ at: 'error', text: 'Hyperliquid has no account at this address. Check it, or enter the main account’s address.', fallback: false }); return }
      setState({ at: 'found', items, chosen: items.length === 1 && items[0].exact !== false ? items[0].address : null })
    } catch (e) {
      const code = e instanceof BackendError ? e.code : ''
      setState({ at: 'error', fallback: address,
        text: code === 'vault_not_supported' ? 'This is a Hyperliquid vault, not a personal account.'
          : code === 'invalid_profile_url' ? 'That link isn’t a Polymarket profile. Copy it from your profile page, or enter the address.'
            : code === 'invalid_account_input' ? 'Enter a username, a polymarket.com profile link, or a 0x address.'
              : `${WALLET_NAME[venue]}’s public directory didn’t answer.${address ? ' You can add the address as entered.' : ' Try again, or enter the address from your profile.'}` })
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
        {state.fallback && <> <button type="button" className="link" onClick={() => confirm(asEntered())}>Use the address as entered</button></>}</Callout>}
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

type Outcome = { tone: 'ok' | 'info' | 'warn'; title: string; text: string; retry: boolean; ready: boolean; /** The whole history has been read. */ complete: boolean }
export function syncOutcome(venue: WalletVenue, r: SyncResult | null, error: string | null): Outcome {
  if (error || !r) return { tone: 'warn', title: 'Synchronization interrupted', text: `${error ?? ''} The account is added and keeps its place in Portfolio › Accounts; nothing is lost by trying again.`.trim(), retry: true, ready: false, complete: false }
  const n = r.persisted + r.known
  const counted = `${n} record${n === 1 ? '' : 's'} read${r.unresolved ? `, ${r.unresolved} to review in Imports & reconciliation` : ''}.`
  if (n > 0 && r.status === 'complete') return { tone: 'ok', title: 'Account synchronized', text: counted, retry: false, ready: true, complete: true }
  if (n > 0) return { tone: 'info', title: 'Initial portfolio available', text: `${counted} Older history is still being read in the background; figures update as it arrives.`, retry: !r.continues, ready: true, complete: false }
  if (r.continues) return { tone: 'info', title: 'Reading investment history', text: 'This account has a long history. Scevia keeps reading it in the background; you can close this and check Portfolio › Accounts.', retry: false, ready: false, complete: false }
  if (r.status === 'complete') return { tone: 'info', title: 'No investment activity found', text: venue === 'hyperliquid'
    ? 'No outcome-market positions or recent fills on this account. Scevia keeps tracking it for new activity.'
    : 'This account has no positions or trades yet. Scevia keeps tracking it for new activity.', retry: false, ready: false, complete: true }
  return { tone: 'warn', title: 'Synchronization interrupted', text: 'Some of this account’s records couldn’t be read. The account is added; try again, or check Portfolio › Accounts later.', retry: true, ready: false, complete: false }
}

function Progress({ phase }: { phase: Extract<Phase, { at: 'working' | 'result' }> }) {
  const venue = phase.method.venue
  const outcome = phase.at === 'result' ? syncOutcome(venue, phase.result, phase.error) : null
  const stages: [string, 'done' | 'now' | 'todo' | 'warn'][] = [
    ['Account added', phase.at === 'working' && phase.stage === 'adding' ? 'now' : 'done'],
    ['Reading investment history', phase.at === 'working' ? (phase.stage === 'reading' ? 'now' : 'todo') : outcome!.retry ? 'warn' : outcome!.complete ? 'done' : 'now'],
    ['Portfolio ready', outcome?.ready ? 'done' : 'todo'],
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
  const o = syncOutcome(phase.method.venue, phase.result, phase.error)
  return <>
    <Button variant="ghost" onClick={again}>Add another account</Button>
    {o.retry && <Button icon="reset" onClick={retry}>Try again</Button>}
    {o.ready ? <Button variant="primary" onClick={view}>View portfolio</Button> : <Button variant="primary" onClick={close}>Done</Button>}
  </>
}
