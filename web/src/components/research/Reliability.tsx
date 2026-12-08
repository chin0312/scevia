/* Reliability diagram and band table, shared by every portfolio mode. Each band is the average reference price
   (an acquisition or market reference, never a fee-inclusive basis) against how often the selected outcome occurred.
   Values are computed upstream (finance.ts for the Sample portfolio, the backend otherwise); a band with no
   observations is shown as empty, never as zero, and a band under the minimum sample is marked limited. */
import { Chip, cx } from '../ui'
import { count } from '../../lib/text'

export interface ReliabilityBin { key: string; label: string; side?: string; n: number; avgEntry: number | null; observed: number | null; gap: number | null; limited: boolean; onOpen?: () => void }

const pct0 = (v: number) => `${(v * 100).toFixed(0)}%`
export function ReliabilityChart({ bins, label, xLabel, yLabel, unit, showSide, bandLabel = 'Band', nLabel = 'Observations', plotLabel }: { bins: ReliabilityBin[]; label: string; xLabel: string; yLabel: string; unit: string; showSide?: boolean; bandLabel?: string; nLabel?: string; plotLabel?: string }) {
  const pts = bins.filter((b) => b.n > 0 && b.avgEntry != null && b.observed != null)
  const W = 260, P = 28
  const sx = (v: number) => P + v * (W - 2 * P), sy = (v: number) => W - P - v * (W - 2 * P)
  const total = bins.reduce((a, b) => a + b.n, 0)
  return (
    <div className="calib">
      <svg viewBox={`0 0 ${W} ${W}`} role="img" aria-label={plotLabel ?? `${xLabel} against ${yLabel}, ${count(total, unit)}`} className="calib-plot">
        <line x1={sx(0)} y1={sy(0)} x2={sx(1)} y2={sy(1)} className="calib-diag" />
        <line x1={sx(0)} y1={sy(0)} x2={sx(1)} y2={sy(0)} className="calib-axis" /><line x1={sx(0)} y1={sy(0)} x2={sx(0)} y2={sy(1)} className="calib-axis" />
        {[0, 0.5, 1].map((v) => <g key={v}><text x={sx(v)} y={W - 8} textAnchor="middle" className="calib-t">{v.toFixed(1)}</text><text x={8} y={sy(v) + 3} className="calib-t">{v.toFixed(1)}</text></g>)}
        {pts.map((b) => <circle key={b.key} cx={sx(b.avgEntry!)} cy={sy(b.observed!)} r={Math.max(3, Math.min(10, Math.sqrt(b.n) * 2))} className={cx('calib-pt', b.side === 'NO' && 'no', b.limited && 'limited')}><title>{`${b.side && b.side !== 'All' ? b.side + ' ' : ''}${b.label}: ${xLabel} ${b.avgEntry!.toFixed(2)}, ${yLabel} ${pct0(b.observed!)}, ${count(b.n, unit)}`}</title></circle>)}
      </svg>
      <div className="dt-wrap"><table className="dt compact" aria-label={label}><thead><tr>{showSide && <th scope="col">Side</th>}<th scope="col">{bandLabel}</th><th scope="col" className="r">{nLabel}</th><th scope="col" className="r">{xLabel}</th><th scope="col" className="r">{yLabel}</th><th scope="col" className="r">Gap</th></tr></thead>
        <tbody>{bins.map((b) => <tr key={b.key} className={b.n && b.onOpen ? 'clickable' : undefined} tabIndex={b.n && b.onOpen ? 0 : undefined} onClick={b.n ? b.onOpen : undefined}
          onKeyDown={b.n && b.onOpen ? (e) => { if (e.key === 'Enter') b.onOpen!() } : undefined}>
          {showSide && <td>{b.side}</td>}<td>{b.label}</td><td className="r tnum">{b.n}{b.n > 0 && b.limited && <> <Chip>limited</Chip></>}</td>
          <td className="r tnum">{b.avgEntry == null ? '—' : b.avgEntry.toFixed(2)}</td><td className="r tnum">{b.observed == null ? '—' : pct0(b.observed)}</td>
          <td className="r tnum">{b.gap == null ? '—' : `${b.gap >= 0 ? '+' : '−'}${Math.abs(b.gap * 100).toFixed(0)} pts`}</td></tr>)}</tbody></table></div>
    </div>
  )
}
