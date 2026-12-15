/* Popovers, menus, modal, drawer, toast and the ⓘ InfoTip.
   Keyboard: Esc closes, Tab is trapped inside modal layers, focus returns to the trigger on close. */
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
const focusables = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0 && (el.offsetParent !== null || el === document.activeElement))

/** Trap Tab inside `ref`, focus the first field (or [data-autofocus]) on open, restore focus on close. */
export function useFocusTrap(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = ref.current
    if (!root) return
    const previous = document.activeElement as HTMLElement | null
    const first = root.querySelector<HTMLElement>('[data-autofocus]') ?? focusables(root)[0] ?? root
    first.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return
      const els = focusables(root)
      if (!els.length) { e.preventDefault(); return }
      const i = els.indexOf(document.activeElement as HTMLElement)
      if (e.shiftKey && (i <= 0)) { e.preventDefault(); els[els.length - 1].focus() }
      else if (!e.shiftKey && i === els.length - 1) { e.preventDefault(); els[0].focus() }
    }
    root.addEventListener('keydown', onKey)
    // Return focus to where the user was, if that element still exists (it may have been re-rendered away).
    return () => { root.removeEventListener('keydown', onKey); if (previous?.isConnected) previous.focus() }
  }, [ref])
}

/* ── Layer stack ──────────────────────────────────────────────
   Every modal layer (modal, drawer, palette) registers here, in opening order. One listener sends Esc to the
   topmost layer only; layers underneath are made inert so focus and clicks can't reach them; the page's scroll
   is locked once while any layer is open and restored when the last one closes. */
interface LayerEntry { id: number; el: HTMLElement; close: () => void }
const layers: LayerEntry[] = []
let savedOverflow: string | null = null
let nextLayerId = 1
function syncLayers() {
  layers.forEach((l, i) => { if (i === layers.length - 1) l.el.removeAttribute('inert'); else l.el.setAttribute('inert', '') })
}
function onLayerKey(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !layers.length) return
  e.preventDefault(); e.stopPropagation()
  layers[layers.length - 1].close()
}
function pushLayer(entry: LayerEntry) {
  // A tip open beneath the new layer would be inert and unreachable; it closes so Escape reaches the layer.
  closeOpenTip?.()
  if (!layers.length) {
    savedOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    document.addEventListener('keydown', onLayerKey, true)
  }
  layers.push(entry); syncLayers()
}
function removeLayer(id: number) {
  const i = layers.findIndex((l) => l.id === id)
  if (i >= 0) layers.splice(i, 1)
  syncLayers()
  if (!layers.length) {
    document.body.style.overflow = savedOverflow ?? ''
    savedOverflow = null
    document.removeEventListener('keydown', onLayerKey, true)
  }
}
/** Number of open modal layers (for tests and diagnostics). */
export const openLayerCount = () => layers.length
/** Move focus to the topmost layer (e.g. after its content was replaced). */
export function focusTopLayer() {
  const top = layers[layers.length - 1]?.el.querySelector<HTMLElement>('.layer-inner')
  top?.focus({ preventScroll: true })
}

const MENU_EDGE = 8, MENU_GAP = 8
/* Dropdown menu anchored to a trigger. Arrow keys move between items; Esc closes and refocuses the trigger. */
export interface TriggerProps { 'aria-expanded': boolean; 'aria-haspopup': 'menu'; 'aria-controls': string; onClick: () => void; ref: React.RefObject<HTMLButtonElement | null> }
export function Menu({ trigger, children, align = 'right', width = 260, label }: { trigger: (p: TriggerProps) => ReactNode; children: (close: () => void) => ReactNode; align?: 'left' | 'right'; width?: number; label: string }) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null), menu = useRef<HTMLDivElement>(null), btn = useRef<HTMLButtonElement>(null)
  const id = useId()
  const close = useCallback((refocus = true) => { setOpen(false); if (refocus) btn.current?.focus({ preventScroll: true }) }, [])
  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled]), [role="menuitemradio"]:not([disabled])') ?? [])]
  /** Esc closes and refocuses the trigger, Tab closes, arrows move between items. */
  const onKey = (e: { key: string; preventDefault: () => void }) => {
    if (e.key === 'Escape') { e.preventDefault(); close() }
    if (e.key === 'Tab') close(false)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const els = items(), i = els.indexOf(document.activeElement as HTMLElement)
      els[(i + (e.key === 'ArrowDown' ? 1 : -1) + els.length) % els.length]?.focus()
    }
  }
  useEffect(() => {
    if (!open) return
    items()[0]?.focus({ preventScroll: true }) // opening a menu never scrolls the page away from its trigger
    const onDown = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node) && !menu.current?.contains(e.target as Node)) close(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open, close]) // eslint-disable-line react-hooks/exhaustive-deps
  // Placement inside the viewport: below the trigger, or above it when there is more room there; the height is
  // capped to the room available (the menu scrolls) and a menu that would cross a side edge is shifted back in.
  // The side is chosen once when the menu opens: scrolling or resizing re-caps the height on that side but never
  // flips the menu, so an item never jumps away from the pointer (or from a scroll that brings it into view).
  // A trigger inside a table's scroll wrapper (`.dt-wrap`) would have its menu clipped by that wrapper (the last rows'
  // menus could not be seen or reached), so that menu is portalled to its layer (or the page) and placed against the
  // trigger with fixed coordinates. Every other menu stays anchored in place.
  const [place, setPlace] = useState<{ up: boolean; maxH: number; dx: number; fixed?: { left: number; top: number | null; bottom: number | null } } | null>(null)
  const [floatHost, setFloatHost] = useState<HTMLElement | null>(null)
  const toggle = () => {
    if (!open) {
      const b = btn.current
      setFloatHost(b?.closest('.dt-wrap') ? b.closest<HTMLElement>('.layer') ?? document.body : null)
      setPlace(null)
    }
    setOpen((o) => !o)
  }
  useLayoutEffect(() => {
    if (!open) return
    let side: boolean | null = null
    const fit = () => {
      const t = btn.current?.getBoundingClientRect(), m = menu.current
      if (!t || !m) return
      const vh = window.innerHeight, vw = window.innerWidth
      if (floatHost) {
        const below = vh - t.bottom - MENU_GAP - MENU_EDGE, above = t.top - MENU_GAP - MENU_EDGE
        const up = side ??= m.scrollHeight > below && above > below
        const width = m.offsetWidth
        const left = Math.min(Math.max(MENU_EDGE, align === 'right' ? t.right - width : t.left), vw - MENU_EDGE - width)
        setPlace({ up, maxH: Math.max(120, Math.floor(up ? above : below)), dx: 0,
          fixed: { left, top: up ? null : t.bottom + MENU_GAP, bottom: up ? vh - t.top + MENU_GAP : null } })
        return
      }
      const r = m.getBoundingClientRect()
      // A menu anchored to its trigger may open upwards; one anchored elsewhere (the top bar's on phones) only
      // shortens, measured from where it actually starts.
      const anchored = m.offsetParent === wrap.current, isUp = m.style.top === 'auto'
      const below = anchored && isUp ? vh - t.bottom - MENU_GAP - MENU_EDGE : vh - r.top - MENU_EDGE, above = t.top - MENU_GAP - MENU_EDGE
      const up = side ??= anchored && m.scrollHeight > below && above > below
      // Measured from layout (offsets), not the painted box: the opening animation scales the menu, and the shift
      // below is applied with the independent `translate` property so the animation's `transform` never overrides it.
      const parent = m.offsetParent instanceof HTMLElement ? m.offsetParent.getBoundingClientRect().left : 0
      const left = parent + m.offsetLeft, width = m.offsetWidth
      const dx = left < MENU_EDGE ? MENU_EDGE - left : left + width > vw - MENU_EDGE ? vw - MENU_EDGE - (left + width) : 0
      setPlace({ up, maxH: Math.max(120, Math.floor(up ? above : below)), dx })
    }
    fit()
    window.addEventListener('resize', fit)
    window.addEventListener('scroll', fit, true)
    return () => { window.removeEventListener('resize', fit); window.removeEventListener('scroll', fit, true) }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="menu-wrap" ref={wrap}>
      {trigger({ 'aria-expanded': open, 'aria-haspopup': 'menu', 'aria-controls': id, onClick: toggle, ref: btn })}
      {open && !floatHost && <div className="menu" id={id} role="menu" aria-label={label} ref={menu}
        style={{ [align]: 0, width: `min(${width}px, calc(100vw - 16px))`, ...(place ? { maxHeight: place.maxH, translate: place.dx ? `${place.dx}px 0` : undefined, ...(place.up ? { top: 'auto', bottom: 'calc(100% + var(--space-2))' } : {}) } : {}) }}>{children(() => close())}</div>}
      {open && floatHost && createPortal(<div className="menu menu-float" id={id} role="menu" aria-label={label} ref={menu}
        onKeyDown={(e) => { e.stopPropagation(); onKey(e) }}
        style={{ width: `min(${width}px, calc(100vw - 16px))`, ...(place?.fixed ? { maxHeight: place.maxH, left: place.fixed.left, top: place.fixed.top ?? 'auto', bottom: place.fixed.bottom ?? 'auto' } : { left: 0, top: 0, opacity: 0 }) }}>{children(() => close())}</div>, floatHost)}
    </div>
  )
}

/* ⓘ InfoTip: a short definition anchored to its trigger.
   The popup is portalled out of the trigger's containers, so a clipping ancestor (a flush card, a report, a scrolling
   drawer) can't cut it off. It renders into the trigger's own overlay layer (inside a drawer or modal) or into the
   page, and stays under any open layer it doesn't belong to. Position: centred on the trigger, above it when there is
   room and below otherwise, kept inside the viewport with an edge margin; recomputed on scroll (any container) and
   resize. Hover (with a grace period to reach the popup), focus and tap open it; Esc, tapping elsewhere, blur or
   leaving close it. Only one is open at a time. */
const TIP_EDGE = 8, TIP_GAP = 6, TIP_W = 280
let closeOpenTip: (() => void) | null = null
type TipPos = { left: number; top: number; width: number; side: 'above' | 'below' }
/** Viewport placement for a popup of `w` × `h` next to `r`, inside a `vw` × `vh` viewport (exported for tests). */
export function placeTip(r: { left: number; top: number; bottom: number; width: number }, w: number, h: number, vw: number, vh: number): TipPos {
  const width = Math.min(w, vw - TIP_EDGE * 2)
  const left = Math.min(Math.max(r.left + r.width / 2 - width / 2, TIP_EDGE), vw - TIP_EDGE - width)
  const above = r.top - TIP_GAP - h >= TIP_EDGE, below = r.bottom + TIP_GAP + h <= vh - TIP_EDGE
  const side = above || !below && r.top > vh - r.bottom ? 'above' : 'below'
  const top = side === 'above' ? Math.max(TIP_EDGE, r.top - TIP_GAP - h) : Math.min(r.bottom + TIP_GAP, Math.max(TIP_EDGE, vh - TIP_EDGE - h))
  return { left, top, width, side }
}
export function InfoTip({ text, label }: { text: string; label?: string }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<TipPos | null>(null)
  const [name, setName] = useState(label ?? 'More information')
  const id = useId()
  const btn = useRef<HTMLButtonElement>(null), pop = useRef<HTMLSpanElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const host = useRef<HTMLElement | null>(null)
  const refocused = useRef(false) // focus returned by Escape: don't reopen until the next real focus
  const cancel = () => window.clearTimeout(timer.current)
  const hide = useCallback(() => { window.clearTimeout(timer.current); setOpen(false) }, [])
  const show = () => {
    cancel()
    if (closeOpenTip && closeOpenTip !== hide) closeOpenTip()
    closeOpenTip = hide
    host.current = btn.current?.closest<HTMLElement>('.layer') ?? document.body
    setOpen(true)
  }
  const later = () => { cancel(); timer.current = window.setTimeout(hide, 160) }
  // A contextual name ("About Settlement outcomes") from the heading or label the icon sits in. Read after every render,
  // so a heading whose text changes (e.g. with a Group by control) renames its tip.
  useLayoutEffect(() => {
    if (label) { setName(label); return }
    const h = btn.current?.closest('h1, h2, h3, h4, h5, h6, label, .l, .seg-label, dt, th')?.cloneNode(true) as HTMLElement | undefined
    h?.querySelectorAll('.itip-wrap, small, .chip').forEach((n) => n.remove())
    const t = h?.textContent?.replace(/\s+/g, ' ').trim()
    if (t) setName(`About ${t}`)
  })
  useEffect(() => () => { window.clearTimeout(timer.current); if (closeOpenTip === hide) closeOpenTip = null }, [hide])
  useLayoutEffect(() => {
    if (!open) { setPos(null); return }
    let frame = 0
    const place = () => {
      const b = btn.current, p = pop.current
      if (!b || !p) return
      const r = b.getBoundingClientRect()
      if (!b.isConnected || (!r.width && !r.height)) { hide(); return } // the trigger was removed or hidden
      // The trigger scrolled out of a clipping container (a drawer body, a scrolling table): the tip would float free.
      for (let a = b.parentElement; a && a !== document.body; a = a.parentElement) {
        if (getComputedStyle(a).overflow === 'visible') continue
        const c = a.getBoundingClientRect()
        if (r.bottom <= c.top || r.top >= c.bottom || r.right <= c.left || r.left >= c.right) { hide(); return }
      }
      setPos(placeTip(r, TIP_W, p.offsetHeight, window.innerWidth, document.documentElement.clientHeight))
    }
    const queue = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place) }
    place(); queue() // once now, once after the width is applied (the height depends on it)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || btn.current?.closest('[inert]')) return // an inert trigger's tip never takes Escape from the layer above
      e.preventDefault(); e.stopPropagation(); hide()
      if (document.activeElement !== btn.current) { refocused.current = true; btn.current?.focus() }
    }
    const onDown = (e: PointerEvent) => { const t = e.target as Node; if (!btn.current?.contains(t) && !pop.current?.contains(t)) hide() }
    window.addEventListener('scroll', queue, true)
    window.addEventListener('resize', queue)
    window.addEventListener('keydown', onKey, true) // before the layer stack's Esc: close the tip, not the drawer
    document.addEventListener('pointerdown', onDown, true)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', queue, true); window.removeEventListener('resize', queue)
      window.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', onDown, true)
    }
  }, [open, hide])
  return (
    <span className="itip-wrap" onMouseEnter={show} onMouseLeave={later}>
      <button ref={btn} type="button" className="itip" aria-label={name} aria-describedby={open ? id : undefined} aria-expanded={open}
        onClick={show} onFocus={() => { if (refocused.current) refocused.current = false; else show() }} onBlur={() => { refocused.current = false; later() }}>i</button>
      {open && host.current && createPortal(
        <span ref={pop} className={`itip-pop ${pos?.side ?? ''}`} role="tooltip" id={id} onMouseEnter={cancel} onMouseLeave={later}
          style={pos ? { left: pos.left, top: pos.top, width: pos.width } : { left: 0, top: 0, width: `min(${TIP_W}px, calc(100vw - ${TIP_EDGE * 2}px))`, visibility: 'hidden' }}>{text}</span>,
        host.current)}
    </span>
  )
}

/* Modal + Drawer + palette share a portal, scrim, Esc handling and focus trap. */
export function Layer({ onClose, children, kind, label }: { onClose: () => void; children: ReactNode; kind: 'modal' | 'drawer' | 'palette'; label: string }) {
  const ref = useRef<HTMLDivElement>(null), outer = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  useEffect(() => { closeRef.current = onClose })
  useEffect(() => {
    const id = nextLayerId++
    pushLayer({ id, el: outer.current!, close: () => closeRef.current() })
    return () => removeLayer(id)
  }, [])
  useFocusTrap(ref)
  return createPortal(
    <div ref={outer} className={`layer layer-${kind}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} className="layer-inner">{children}</div>
    </div>,
    document.body,
  )
}

export function Modal({ title, sub, onClose, children, footer, width = 520 }: { title: string; sub?: string; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number }) {
  return (
    <Layer onClose={onClose} kind="modal" label={title}>
      <div className="modal" style={{ width }}>
        <div className="modal-h"><div><h3>{title}</h3>{sub && <p>{sub}</p>}</div><button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="x" size={16} /></button></div>
        <div className="modal-b">{children}</div>
        {footer && <div className="modal-f">{footer}</div>}
      </div>
    </Layer>
  )
}

/** Side panel on the shared layer stack. Every detail panel (positions, events, groups, trades, records, sources) uses
 *  the wide `research` size (about 680 to 1040px on desktop, wider on large screens, full width on phones) so its
 *  content is laid out across the width rather than scrolled; `standard` is kept for short forms such as scenario
 *  assumptions. `actions` sits in the identity header beside the title (e.g. the official link). */
export function Drawer({ title, sub, onClose, children, size = 'research', actions }: { title: string; sub?: string; onClose: () => void; children: ReactNode; size?: 'standard' | 'research'; actions?: ReactNode }) {
  return (
    <Layer onClose={onClose} kind="drawer" label={title}>
      <aside className={size === 'research' ? 'drawer drawer-research' : 'drawer'}>
        <div className="modal-h"><div className="drawer-id"><h3 title={title}>{title}</h3>{sub && <p>{sub}</p>}{actions && <div className="drawer-actions-h">{actions}</div>}</div><button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="x" size={16} /></button></div>
        <div className="drawer-b">{children}</div>
      </aside>
    </Layer>
  )
}

/* Toasts (announced politely to screen readers) */
interface Toast { id: number; text: string; tone: 'ok' | 'info' }
const ToastCtx = createContext<(text: string, tone?: 'ok' | 'info') => void>(() => {})
export const useToast = () => useContext(ToastCtx)
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([])
  const push = useCallback((text: string, tone: 'ok' | 'info' = 'ok') => {
    const id = Date.now() + Math.random()
    setItems((t) => [...t, { id, text, tone }])
    setTimeout(() => setItems((t) => t.filter((x) => x.id !== id)), 4000)
  }, [])
  return (
    <ToastCtx.Provider value={push}>
      {children}
      {createPortal(
        <div className="toasts" role="status" aria-live="polite">
          {items.map((t) => <div key={t.id} className="toast"><Icon name={t.tone === 'ok' ? 'check' : 'info'} size={15} />{t.text}</div>)}
        </div>, document.body)}
    </ToastCtx.Provider>
  )
}
