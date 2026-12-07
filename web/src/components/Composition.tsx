/* Portfolio composition explorer, shared by the Sample and backend portfolios. The page supplies the rows for the chosen
   dimension and basis (from finance.ts for Sample, from the backend's exposure result for a backend portfolio); this
   component only lays them out. Weights are fractions of the stated denominator; a row without a known amount has no
   weight and is shown as unavailable, never as 0%. Selecting a row opens its positions without changing scope. */
import type { ReactNode } from 'react'
import { Card, CardHeader } from './ui'

export interface CompositionChoice { id: string; label: string; unavailable?: string | null }
export interface CompositionViewRow { key: string; label: string; amount: string | null; weight: number | null; sub?: string; count?: number; openable?: boolean }
export interface CompositionProps {
  id?: string; title?: string; sub?: string
  dims: CompositionChoice[]; dim: string; onDim: (id: string) => void
  bases: CompositionChoice[]; basis: string; onBasis: (id: string) => void
  rows: CompositionViewRow[] | null
  /** What the weights are a share of, e.g. "Known marked value of open positions, cash excluded: 7.87 USDC". */
  denominator: string | null
  concentration?: { largest: number | null; hhi: number | null; effective: number | null } | null
  note?: ReactNode
  unavailable?: ReactNode
  loading?: boolean
  onOpen?: (key: string) => void
}

const pct = (w: number | null) => (w == null ? 'Unavailable' : `${(w * 100).toFixed(1)}%`)

export function CompositionExplorer(p: CompositionProps) {
  const basis = p.bases.find((b) => b.id === p.basis)
  const controls = <span className="row comp-controls">
    <select className="select" aria-label="Group by" value={p.dim} onChange={(e) => p.onDim(e.target.value)}>
      {p.dims.map((d) => <option key={d.id} value={d.id} disabled={!!d.unavailable}>{d.label}{d.unavailable ? ' (unavailable)' : ''}</option>)}
    </select>
    <select className="select" aria-label="Basis" value={p.basis} onChange={(e) => p.onBasis(e.target.value)}>
      {p.bases.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
    </select>
  </span>
  return (
    <Card id={p.id ?? 'composition'}>
      <CardHeader title={p.title ?? 'Portfolio composition'} sub={p.sub} info="Each group’s share of the stated denominator. A position without a known amount is counted and excluded, never valued at zero." right={controls} />
      <div className="card-b">
        {p.loading ? <div className="skeleton" style={{ height: 120 }} />
          : basis?.unavailable ? <p className="unavailable">{basis.label} is unavailable: {basis.unavailable}</p>
          : p.unavailable ? p.unavailable
          : !p.rows || p.rows.length === 0 ? <p className="unavailable">No open positions to group.</p>
          : <>
            {p.denominator && <p className="t3 comp-denom">{p.denominator}</p>}
            {p.concentration && <dl className="conc-stats">
              <div><dt>Largest group</dt><dd>{pct(p.concentration.largest)}</dd></div>
              <div><dt>HHI</dt><dd>{pct(p.concentration.hhi)}</dd></div>
              <div><dt>Effective groups</dt><dd>{p.concentration.effective == null ? 'Unavailable' : p.concentration.effective.toFixed(1)}</dd></div>
            </dl>}
            <div role="list" aria-label="Composition">
              {p.rows.map((r) => {
                const body = <>
                  <span className="nm"><span title={r.label}>{r.label}{r.sub && <small className="t3" style={{ display: 'block' }}>{r.sub}</small>}</span></span>
                  <div className="cbar" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(1, r.weight ?? 0)) * 100}%` }} /></div>
                  <span className="r tnum">{r.amount ?? <span className="t3">Unavailable</span>}</span><span className="r t3 tnum">{pct(r.weight)}</span>
                </>
                return p.onOpen && r.openable !== false
                  ? <div role="listitem" key={r.key}><button type="button" className="conc conc-btn" onClick={() => p.onOpen!(r.key)} aria-label={`${r.label}: ${pct(r.weight)}${r.count ? `, ${r.count} positions` : ''}. Show positions`}>{body}</button></div>
                  : <div role="listitem" className="conc" key={r.key}>{body}</div>
              })}
            </div>
            {p.note && <div className="stale conc-note">{p.note}</div>}
          </>}
      </div>
    </Card>
  )
}
