/* Zoomable hierarchical treemap. Rectangle area is the node's eligible value at the current level; clicking a group
   zooms into it, the breadcrumb returns to earlier levels, and a leaf opens its detail. Laid out with the squarified
   algorithm in HTML (buttons), so every rectangle is keyboard reachable and labels truncate instead of overlapping.
   Weights are stated two ways: share of the parent shown and share of the root total. */
import { useMemo, useState } from 'react'
import { useWidth } from '../charts'
import { cx } from '../ui'

export interface TreeNode { key: string; label: string; value: number; children?: TreeNode[]; color?: string; sub?: string; leafId?: string }
interface Rect { x: number; y: number; w: number; h: number }

/** Squarified layout of nonnegative values into a rectangle (Bruls, Huizing, van Wijk). Zero values get no area. */
export function squarify(values: number[], box: Rect): Rect[] {
  const idx = values.map((v, i) => ({ v: Math.max(0, v), i })).filter((x) => x.v > 0).sort((a, b) => b.v - a.v)
  const out: Rect[] = values.map(() => ({ x: box.x, y: box.y, w: 0, h: 0 }))
  const total = idx.reduce((a, x) => a + x.v, 0)
  if (!total || box.w <= 0 || box.h <= 0) return out
  const scale = (box.w * box.h) / total
  let rest = idx.map((x) => ({ ...x, a: x.v * scale })), r = { ...box }
  const worst = (row: { a: number }[], side: number) => {
    const s = row.reduce((a, x) => a + x.a, 0), mx = Math.max(...row.map((x) => x.a)), mn = Math.min(...row.map((x) => x.a))
    return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn))
  }
  while (rest.length) {
    const side = Math.min(r.w, r.h)
    let row = [rest[0]], k = 1
    while (k < rest.length && worst([...row, rest[k]], side) <= worst(row, side)) { row = [...row, rest[k]]; k++ }
    const s = row.reduce((a, x) => a + x.a, 0)
    if (r.w >= r.h) { // column on the left
      const cw = s / r.h; let y = r.y
      for (const x of row) { const hh = x.a / cw; out[x.i] = { x: r.x, y, w: cw, h: hh }; y += hh }
      r = { x: r.x + cw, y: r.y, w: r.w - cw, h: r.h }
    } else { // row on top
      const rh = s / r.w; let x0 = r.x
      for (const x of row) { const ww = x.a / rh; out[x.i] = { x: x0, y: r.y, w: ww, h: rh }; x0 += ww }
      r = { x: r.x, y: r.y + rh, w: r.w, h: r.h - rh }
    }
    rest = rest.slice(k)
  }
  return out
}

const PALETTE = ['var(--color-data-1)', 'var(--color-data-2)', 'var(--color-data-3)', 'var(--color-data-4)', 'var(--color-data-5)', 'var(--color-data-6)']
export const colorAt = (i: number) => PALETTE[i % PALETTE.length]

export function Treemap({ root, fmt, onLeaf, height = 360, label = 'Treemap' }: { root: TreeNode; fmt: (v: number) => string; onLeaf?: (n: TreeNode) => void; height?: number; label?: string }) {
  const [ref, w] = useWidth<HTMLDivElement>(720)
  const [path, setPath] = useState<string[]>([])
  const [hot, setHot] = useState<string | null>(null)
  // Resolve the zoom path against the current tree; a path that no longer exists falls back to the deepest valid level.
  const trail = useMemo(() => { const t: TreeNode[] = [root]; for (const k of path) { const n = t.at(-1)!.children?.find((c) => c.key === k); if (!n) break; t.push(n) } return t }, [root, path])
  const node = trail.at(-1)!
  const kids = (node.children ?? []).filter((c) => c.value > 0)
  // Colors stay with the top-level group so zooming in keeps the same hue.
  const topColor = new Map((root.children ?? []).map((c, i) => [c.key, c.color ?? colorAt(i)]))
  const hue = (c: TreeNode, i: number) => (trail.length > 1 ? topColor.get(trail[1].key) ?? colorAt(i) : topColor.get(c.key) ?? colorAt(i))
  const rects = squarify(kids.map((k) => k.value), { x: 0, y: 0, w, h: height })
  const parentTotal = kids.reduce((a, k) => a + k.value, 0)
  const hotNode = kids.find((k) => k.key === hot)
  return (
    <div className="tm">
      <nav className="tm-crumbs" aria-label="Treemap level">
        {trail.map((t, i) => <span key={t.key}>{i > 0 && <span className="t3" aria-hidden="true"> / </span>}
          {i === trail.length - 1 ? <b aria-current="location">{t.label}</b> : <button type="button" className="link" onClick={() => setPath(path.slice(0, i))}>{t.label}</button>}</span>)}
        {trail.length > 1 && <button type="button" className="link tm-reset" onClick={() => setPath([])}>Reset</button>}
      </nav>
      <div ref={ref} className="tm-plot" style={{ height }} role="group" aria-label={`${label}: ${node.label}`}>
        {kids.map((k, i) => {
          const r = rects[i], big = r.w > 64 && r.h > 34, leaf = !k.children?.length
          const share = parentTotal ? k.value / parentTotal : null, rootShare = root.value ? k.value / root.value : null
          return (
            <button key={k.key} type="button" className={cx('tm-cell', hot === k.key && 'hot', leaf && 'leaf')}
              style={{ left: r.x, top: r.y, width: Math.max(0, r.w - 2), height: Math.max(0, r.h - 2), background: hue(k, i) }}
              onPointerEnter={() => setHot(k.key)} onPointerLeave={() => setHot(null)} onFocus={() => setHot(k.key)} onBlur={() => setHot(null)}
              onClick={() => (leaf ? onLeaf?.(k) : setPath([...trail.slice(1).map((t) => t.key), k.key]))}
              aria-label={`${k.label}: ${fmt(k.value)}, ${share == null ? '' : `${(share * 100).toFixed(1)}% of ${node.label}`}${trail.length > 1 && rootShare != null ? `, ${(rootShare * 100).toFixed(1)}% of ${root.label}` : ''}. ${leaf ? 'Open details' : 'Zoom in'}`}>
              {big && <span className="tm-l"><b>{k.label}</b><small>{fmt(k.value)}{share == null ? '' : `, ${(share * 100).toFixed(1)}%`}</small></span>}
            </button>
          )
        })}
        {kids.length === 0 && <p className="unavailable tm-empty">Nothing with a known value at this level.</p>}
      </div>
      <div className="tm-readout t3" aria-live="polite">{hotNode ? <><b className="t1">{hotNode.label}</b> {fmt(hotNode.value)}, {parentTotal ? ((hotNode.value / parentTotal) * 100).toFixed(1) : '0'}% of {node.label}{trail.length > 1 && root.value ? `, ${((hotNode.value / root.value) * 100).toFixed(1)}% of ${root.label}` : ''}{hotNode.sub ? `. ${hotNode.sub}` : ''}</> : `${node.label}: ${fmt(node.value)}. Select a group to zoom in.`}</div>
    </div>
  )
}
