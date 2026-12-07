/* Overlap and relationships (Risk). Levels are shown separately and never added together: the same holding can be an
   exact-instrument overlap, part of an event overlap and in a thematic group at once. Used by the Sample portfolio
   with figures from finance.ts `overlapOf`; the backend portfolio uses the same levels with the backend's values. */
import type { ReactNode } from 'react'
import { Card, CardHeader, Chip } from '../../components/ui'
import { InfoTip } from '../../components/overlays'

export interface OverlapLevel { id: string; title: string; help: string; empty: string; rows: { key: string; label: ReactNode; detail: ReactNode; amount?: ReactNode; onOpen?: () => void }[]; unavailable?: string | null }

export function OverlapCard({ levels, sub }: { levels: OverlapLevel[]; sub?: string }) {
  return (
    <Card id="overlap">
      <CardHeader title="Overlap and relationships" sub={sub} info="Each level answers a different question. A position can appear in several levels, so their amounts are never added together." />
      <div className="card-b overlap">
        {levels.map((l) => (
          <section key={l.id} className="report-sec" aria-labelledby={`ov-${l.id}`}>
            <div className="report-h"><h3 id={`ov-${l.id}`}>{l.title} <InfoTip text={l.help} label={`About ${l.title}`} /></h3>{!l.unavailable && <Chip>{l.rows.length}</Chip>}</div>
            {l.unavailable ? <p className="unavailable">{l.unavailable}</p> : l.rows.length === 0 ? <p className="t3">{l.empty}</p> : (
              <div role="list">
                {l.rows.map((r) => {
                  const body = <><span><b>{r.label}</b><small className="t3" style={{ display: 'block' }}>{r.detail}</small></span>{r.amount != null && <span className="r tnum">{r.amount}</span>}</>
                  return r.onOpen
                    ? <div role="listitem" key={r.key}><button type="button" className="list-btn list-row" onClick={r.onOpen}>{body}</button></div>
                    : <div role="listitem" className="list-row" key={r.key}>{body}</div>
                })}
              </div>
            )}
          </section>
        ))}
      </div>
    </Card>
  )
}
