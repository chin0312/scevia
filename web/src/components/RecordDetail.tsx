/* The detail drawer of one managed record (Sample record management): its values beside any correction, its
   membership, identity and duplicate decisions, each reversible. Shared by Portfolio › Transactions and the
   Overview's Transaction history. */
import { useState } from 'react'
import { Drawer } from './overlays'
import { Button, cx } from './ui'
import { PLATFORM_NAME } from '../data/labels'
import { fmt, qty, sfmt } from '../lib/format'
import { parseMoney, parsePrice, parseShares } from '../lib/inputs'
import * as R from '../lib/records'
import type { Workspace } from '../lib/useWorkspace'
import { count } from '../lib/text'

export const SOURCE_LABEL = { api: 'API sync', csv: 'CSV import', manual: 'Manual' } as const
export const when = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
export const acctName = (ws: Workspace, id: string) => { const a = ws.accounts.find((x) => x.id === id); return a ? `${a.label} on ${PLATFORM_NAME[a.venue] ?? a.venue}` : 'Unknown account' }

export function RecordDetail({ r, ws, dups, onClose, onChange }: { r: R.ManagedRecord; ws: Workspace; dups: string[]; onClose: () => void; onChange: (label: string, records: R.ManagedRecord[]) => void }) {
  const e = R.effective(r), st = R.statusOf(r, ws.records)
  const [edit, setEdit] = useState<{ quantity: string; price: string; fee: string; unknownFee: boolean } | null>(null)
  const [dupTarget, setDupTarget] = useState(() => dups.find((k) => { const t = ws.records.find((x) => x.key === k); return t && !t.duplicateOf && R.statusOf(t, ws.records) === 'included' }) ?? '')
  const editable = r.source !== 'api', trade = e.type === 'buy' || e.type === 'sell'
  const parsed = edit && { q: parseShares(edit.quantity), p: parsePrice(edit.price), f: parseMoney(edit.fee) }
  const okEdit = parsed && (!trade || (parsed.q.state === 'ok' && parsed.p.state === 'ok')) && (edit!.unknownFee || parsed.f.state === 'ok')
  const cands = dups.map((k) => ws.records.find((x) => x.key === k)!).filter(Boolean)
  const run = (a: R.Action, label: string) => onChange(label, R.apply(ws.records, [r.key], a))
  return (
    <Drawer title={`${R.TYPE_LABEL[e.type]}: ${e.instrument ?? acctName(ws, r.accountId)}`} sub={`${r.key} from ${SOURCE_LABEL[r.source]}${r.batchId ? `, batch ${r.batchId}` : ''}`} onClose={onClose}>
      <dl className="kv">
        <dt>Account</dt><dd>{acctName(ws, r.accountId)}</dd>
        <dt>Status</dt><dd>{R.STATUS_LABEL[st]}{st === 'review' && r.duplicateOf ? `, ${linkProblem(r, ws.records)}` : ''}</dd>
        <dt>Membership</dt><dd>{r.membership ? `${r.membership === 'include' ? 'Included' : 'Excluded'} by you` : 'As delivered'}</dd>
        <dt>Identity</dt><dd>{r.identity === 'distinct' ? 'Accepted as a separate transaction' : r.duplicateOf ? `Duplicate of ${r.duplicateOf}` : '—'}</dd>
        <dt>Source reference</dt><dd className="mono-s">{r.sourceRef}</dd>
        <dt>Time</dt><dd>{when(e.time)}</dd>
        {e.instrument && <><dt>Market</dt><dd>{e.instrument} {e.side}{e.marketId ? '' : ' (not matched to a catalog market)'}</dd></>}
        {e.quantity != null && <><dt>Quantity</dt><dd>{qty(e.quantity)}{r.correction?.quantity !== undefined && <small className="t3">, originally {r.quantity == null ? '—' : qty(r.quantity)}</small>}</dd></>}
        {e.price != null && <><dt>Price</dt><dd>{e.price.toFixed(3)}{r.correction?.price !== undefined && <small className="t3">, originally {r.price?.toFixed(3)}</small>}</dd></>}
        {e.amount != null && <><dt>Amount</dt><dd>{fmt(e.amount, 2)}</dd></>}
        {trade && <><dt>Fee</dt><dd>{e.fee == null ? 'Not reported (unknown, not $0)' : fmt(e.fee, 2)}{r.correction && 'fee' in r.correction && <small className="t3">, originally {r.fee == null ? 'not reported' : fmt(r.fee, 2)}</small>}</dd></>}
        <dt>Cash effect</dt><dd>{R.cashEffect(e) == null ? 'Unknown' : sfmt(R.cashEffect(e)!, 2)}{e.type === 'settlement' ? '. Cash arrives when it’s redeemed' : ''}</dd>
      </dl>
      {cands.length > 0 && !r.duplicateOf && r.identity !== 'distinct' && (
        <fieldset className="setup-f drawer-sec"><legend className="l">Possible duplicate of {cands.length > 1 ? `${count(cands.length, 'record')}` : 'another record'}</legend>
          <small className="t3">Same account, type and terms. It may be one transaction recorded twice, or two real identical trades.</small>
          {cands.map((c) => { const ce = R.effective(c), eligible = R.statusOf(c, ws.records) === 'included' && !c.duplicateOf; return (
            <label key={c.key} className={cx('choice', dupTarget === c.key && 'on')} style={eligible ? undefined : { opacity: 0.6 }} title={eligible ? undefined : 'Only an included record can be the original'}><input type="radio" name="dup" disabled={!eligible} checked={dupTarget === c.key} onChange={() => setDupTarget(c.key)} />
              <span>{c.key}, {SOURCE_LABEL[c.source]}{c.batchId ? `, batch ${c.batchId}` : ''}<small>{when(ce.time)}, {ce.quantity != null ? `${qty(ce.quantity)} @ ${ce.price?.toFixed(2)}` : ce.amount != null ? fmt(ce.amount, 2) : '—'}, {R.STATUS_LABEL[R.statusOf(c, ws.records)]}</small></span></label>
          ) })}
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <Button size="sm" disabled={!dupTarget} onClick={() => { const n = R.markDuplicate(ws.records, r.key, dupTarget); if (n) onChange(`Marked ${r.key} as a duplicate of ${dupTarget}`, n) }}>Duplicate of {dupTarget || '…'}</Button>
            <Button size="sm" onClick={() => run('distinct', `Kept ${r.key} as a separate transaction`)}>Separate transactions</Button>
          </div>
        </fieldset>
      )}
      <div className="drawer-actions" style={{ justifyContent: 'flex-start' }}>
        {st !== 'excluded' && <Button size="sm" onClick={() => run('exclude', `Excluded ${r.key}`)}>Exclude</Button>}
        {(st === 'excluded' || st === 'review') && <Button size="sm" onClick={() => run('include', `Included ${r.key}`)}>Include</Button>}
        {r.membership && <Button size="sm" variant="ghost" onClick={() => run('restore', `Restored membership of ${r.key}`)}>Restore membership</Button>}
        {r.duplicateOf && <Button size="sm" variant="ghost" onClick={() => run('reset_duplicate', `Removed duplicate link on ${r.key}`)}>Reset duplicate link</Button>}
        {r.identity && <Button size="sm" variant="ghost" onClick={() => run('reset_identity', `Reset identity decision on ${r.key}`)}>Reset identity decision</Button>}
        {editable && !edit && <Button size="sm" variant="ghost" icon="edit" onClick={() => setEdit({ quantity: e.quantity == null ? '' : String(e.quantity), price: e.price == null ? '' : String(e.price), fee: e.fee == null ? '' : String(e.fee), unknownFee: e.fee == null })}>Correct values…</Button>}
        {r.correction && <Button size="sm" variant="ghost" onClick={() => run('reset_correction', `Reset correction on ${r.key}`)}>Reset correction</Button>}
      </div>
      {!editable && <small className="t3">Provider records can’t be edited: exclude them, or add a manual record to the same account.</small>}
      {edit && parsed && (
        <fieldset className="setup-f drawer-sec"><legend className="l">Correct this record <span className="t3">(original values are kept)</span></legend>
          {trade && <label className="add-field"><span className="l">Quantity</span><input className="num-input" inputMode="decimal" value={edit.quantity} aria-invalid={parsed.q.state === 'invalid'} onChange={(ev) => setEdit({ ...edit, quantity: ev.target.value })} aria-label="Corrected quantity" /></label>}
          {trade && <label className="add-field"><span className="l">Price</span><input className="num-input" inputMode="decimal" value={edit.price} aria-invalid={parsed.p.state === 'invalid'} onChange={(ev) => setEdit({ ...edit, price: ev.target.value })} aria-label="Corrected price" /></label>}
          {trade && <><label className="check"><input type="checkbox" checked={edit.unknownFee} onChange={(ev) => setEdit({ ...edit, unknownFee: ev.target.checked })} />Fee unknown</label>
            {!edit.unknownFee && <label className="add-field"><span className="l">Fee</span><input className="num-input" inputMode="decimal" value={edit.fee} aria-invalid={parsed.f.state === 'invalid'} onChange={(ev) => setEdit({ ...edit, fee: ev.target.value })} aria-label="Corrected fee" /></label>}</>}
          <div className="row"><Button size="sm" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button>
            <Button size="sm" variant="primary" disabled={!okEdit} onClick={() => {
              const v = (x: ReturnType<typeof parseShares>) => (x.state === 'ok' ? x.value : null)
              onChange(`Corrected ${r.key}`, R.correct(ws.records, r.key, trade ? { quantity: v(parsed.q), price: v(parsed.p), fee: edit.unknownFee ? null : v(parsed.f) } : {})); setEdit(null)
            }}>Save correction</Button></div>
        </fieldset>
      )}
    </Drawer>
  )
}

/** Why a duplicate link doesn't hold (shown on a record that needs review). */
export function linkProblem(r: R.ManagedRecord, all: R.ManagedRecord[]) {
  const t = all.find((x) => x.key === r.duplicateOf)
  if (!t) return `its original (${r.duplicateOf}) no longer exists`
  if (t.duplicateOf) return `its original (${t.key}) is itself marked as a duplicate`
  const st = R.statusOf(t, all)
  if (st !== 'included') return `its original (${t.key}) is ${R.STATUS_LABEL[st].toLowerCase()}`
  return `its original (${t.key}) has changed since you linked it`
}
