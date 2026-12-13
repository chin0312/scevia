/* Benchmarks in the Performance report: the portfolio's time-weighted return against the price return of up to four
   CoinGecko-listed assets, on the report's own dates. The backend aligns the series and computes every figure
   (benchmarks/compare.ts); this file only selects assets, draws the backend's series and lists its statistics.
   An asset is shown as compared only after the backend has established its history over the comparison period. */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Modal, InfoTip } from '../../components/overlays'
import { Button, Chip, cx } from '../../components/ui'
import type { TimeSeries } from '../../components/TimeChart'
import type { TimePoint } from '../../lib/timescale'
import { readStored, writeStored } from '../../lib/storage'
import { benchmarksOffered, readBenchmarkComparison, searchBenchmarks, type BenchmarkComparison, type BenchmarkHit, type BenchmarkRow, type StatReason } from '../../data/live/benchmarks'
import { FAILURE_TEXT, failureKind } from '../../data/liveWorkspace'
import { day, instant, useRead } from './common'

/** Series colors by slot. A benchmark keeps its slot (and color) while selected; a new one takes the lowest free slot.
 *  The portfolio keeps the primary text color and the widest line. */
const BENCHMARK_COLORS = ['var(--color-data-1)', 'var(--color-data-4)', 'var(--color-data-3)', 'var(--color-data-5)']
const spct = (v: number, d = 2) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(d)}%`
const pp = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(2)} pp`
const longDay = (t: string) => day(t, { month: 'short', day: 'numeric', year: 'numeric' })
const shortDay = (t: string) => day(t, { month: 'short', day: 'numeric' })

/** A selected benchmark: its CoinGecko id, color slot and the listing it was picked from (for labels while loading). */
interface Selected { id: string; slot: number; name: string; symbol: string }
const ID = /^[a-z0-9][a-z0-9._-]{0,99}$/
const storeKey = (portfolioId: string) => `scevia-benchmarks:${portfolioId}`
/** The stored selection of one portfolio, validated: unknown shapes, duplicate ids or slots are dropped. */
function loadSelection(portfolioId: string, max = BENCHMARK_COLORS.length): Selected[] {
  return readStored<Selected[]>(storeKey(portfolioId), [], (raw) => {
    if (!Array.isArray(raw)) return null
    const out: Selected[] = []
    for (const x of raw) {
      if (!x || typeof x !== 'object') continue
      const { id, slot, name, symbol } = x as Record<string, unknown>
      if (typeof id !== 'string' || !ID.test(id) || typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0 || slot >= BENCHMARK_COLORS.length) continue
      if (out.some((o) => o.id === id || o.slot === slot) || out.length >= max) continue
      out.push({ id, slot, name: typeof name === 'string' ? name.slice(0, 120) : id, symbol: typeof symbol === 'string' ? symbol.slice(0, 24) : '' })
    }
    return out
  })
}
const freeSlot = (xs: Selected[]) => { for (let i = 0; i < BENCHMARK_COLORS.length; i++) if (!xs.some((x) => x.slot === i)) return i; return -1 }

const REASON_SHORT: Record<Exclude<StatReason, null>, string> = { observation_gaps: 'Price gaps', insufficient_duration: 'Too short', complete_loss: 'After total loss' }
const reasonLong = (r: StatReason, min: number) => (r === 'observation_gaps' ? 'Some dates of the period have no price, so this would be incomplete.'
  : r === 'insufficient_duration' ? `Needs at least ${min} consecutive full days.` : r === 'complete_loss' ? 'Daily returns after a level of zero are undefined.' : '')

export interface BenchmarkView {
  /** Selection control for the chart toolbar. */
  control: ReactNode
  /** Compared benchmarks' return series (backend values), for the Return chart. */
  series: TimeSeries[]
  /** The portfolio's return series of the same comparison (backend values over the effective interval), when at
   *  least one benchmark is compared. The Return chart and its readout use it in place of the report's series. */
  portfolio: TimePoint[] | null
  /** Statistics and notices under the chart; null when nothing is selected. */
  details: ReactNode
  /** Benchmark returns at an instant, for the chart readout. */
  readout: (t: string) => ReactNode
  /** Number of selected assets (changes when one is added). */
  selected: number
}

/** Selection and comparison for the whole-portfolio report. Nothing is requested until an asset is selected. The
 *  selection is kept per portfolio for the browser session, so it survives period changes and revisits. */
export function useBenchmarks({ portfolioId, from, to, currency, whole, revision, onRange, onWhole }: {
  portfolioId: string; from: string | null; to: string; currency: string; whole: boolean; revision?: string
  onRange: (from: string, to: string) => void; onWhole: () => void
}): BenchmarkView | null {
  const [offer, setOffer] = useState<{ enabled: boolean; maxAssets: number } | null>(null)
  useEffect(() => { let on = true; void benchmarksOffered().then((o) => on && setOffer(o)); return () => { on = false } }, [])
  const [state, setState] = useState(() => ({ portfolioId, sel: loadSelection(portfolioId) }))
  // Another portfolio: its own selection (never the previous portfolio's).
  if (state.portfolioId !== portfolioId) setState({ portfolioId, sel: loadSelection(portfolioId) })
  const sel = state.portfolioId === portfolioId ? state.sel : []
  const update = (f: (xs: Selected[]) => Selected[]) => setState((s) => { const next = f(s.sel); writeStored(storeKey(s.portfolioId), next); return { ...s, sel: next } })
  const ids = sel.map((x) => x.id)
  const [picking, setPicking] = useState(false)
  // Nothing is requested until the capability is confirmed, even with a selection restored from this session.
  const key = offer?.enabled === true && currency !== 'USDC' && whole && from && ids.length ? JSON.stringify(['bench', portfolioId, revision, from, to, currency, ids]) : null
  const r = useRead(key, () => readBenchmarkComparison(portfolioId, { from: from!, asOf: to, currency, ids }))
  const c = r.value
  if (!offer?.enabled || currency === 'USDC') return null
  const max = Math.min(offer.maxAssets, BENCHMARK_COLORS.length)
  const rowOf = (id: string) => c?.rows.find((x) => x.id === id) ?? null
  const remove = (id: string) => update((xs) => xs.filter((x) => x.id !== id))
  const add = (h: BenchmarkHit) => {
    update((xs) => { const slot = freeSlot(xs); return xs.some((x) => x.id === h.id) || xs.length >= max || slot < 0 ? xs : [...xs, { id: h.id, slot, name: h.name, symbol: h.symbol }] })
    setPicking(false)
  }
  const ok = c?.status === 'compared'
  const compared = ok ? ids.filter((id) => rowOf(id)?.status === 'compared') : []
  const colorOf = (id: string) => BENCHMARK_COLORS[sel.find((x) => x.id === id)?.slot ?? 0]!
  const label = (id: string) => { const a = rowOf(id)?.asset ?? sel.find((x) => x.id === id); return a && a.symbol ? `${a.name} (${a.symbol.toUpperCase()})` : a?.name ?? id }
  const series: TimeSeries[] = compared.map((id) => ({ id: 'bm-' + id, label: `${label(id)} price return`, color: colorOf(id), width: 1.4,
    points: rowOf(id)!.points.map((p) => ({ t: p.t, v: p.value })) }))
  const portfolio = c && compared.length ? c.portfolio.points.map((p) => ({ t: p.t, v: p.value })) : null

  const chips = sel.map(({ id }) => {
    const row = rowOf(id)
    const state = r.loading ? 'checking' : r.error || row?.status === 'error' ? 'error' : row?.status === 'compared' && ok ? 'compared' : row ? 'unsupported' : 'idle'
    return (
      <span key={id} className={cx('bm-chip', state)}>
        <i style={{ background: state === 'compared' ? colorOf(id) : 'transparent', borderColor: colorOf(id) }} aria-hidden="true" />
        <span>{label(id)}</span>
        {state === 'checking' && <small className="t3" aria-live="polite">Checking history…</small>}
        {state === 'unsupported' && <small className="t3">Not compared</small>}
        {state === 'error' && <small className="t3">Couldn’t load</small>}
        {row?.asset?.tokenized.length ? <Chip tone="info">Tokenized</Chip> : null}
        <button type="button" className="icon-btn" aria-label={`Remove ${label(id)} benchmark`} onClick={() => remove(id)}>×</button>
      </span>)
  })
  const control = !whole
    ? <span className="bm-bar"><Button size="sm" variant="ghost" icon="compare" disabled title="Benchmarks compare the whole portfolio">Compare with an asset</Button>
      <button type="button" className="link" onClick={onWhole}>Show all platforms to compare</button></span>
    : <span className="bm-bar">
      {chips}
      <Button size="sm" variant="ghost" icon="compare" disabled={ids.length >= max} title={ids.length >= max ? `Up to ${max} benchmarks at a time` : undefined} onClick={() => setPicking(true)}>
        {ids.length ? 'Add benchmark' : 'Compare with an asset'}</Button>
      {ids.length > 1 && <button type="button" className="link" onClick={() => update(() => [])}>Clear</button>}
      {picking && <BenchmarkPicker selected={ids} max={max} onPick={add} onClose={() => setPicking(false)} />}
    </span>

  const notCompared = ok ? ids.map(rowOf).filter((x): x is BenchmarkRow => !!x && x.status !== 'compared') : c ? ids.map(rowOf).filter((x): x is BenchmarkRow => !!x && (x.status === 'error' || x.status === 'not_listed')) : []
  // A candidate interval from the assets' recovery hints: the latest suggested start and the earliest suggested end,
  // offered only when the start precedes the end. It isn't a guarantee: each hint was established against the current
  // period, so the backend checks every selected asset at both ends of the new interval again.
  const recoverFrom = notCompared.filter((x) => x.status === 'missing_opening' && x.suggestedFrom).map((x) => x.suggestedFrom!).sort().at(-1) ?? null
  const recoverTo = notCompared.filter((x) => x.status === 'missing_ending' && x.suggestedThrough).map((x) => x.suggestedThrough!.slice(0, 10)).sort()[0] ?? null
  const fromDay = recoverFrom ?? from?.slice(0, 10) ?? null, toDay = recoverTo ?? to.slice(0, 10)
  const recover = (recoverFrom || recoverTo) && fromDay && fromDay < toDay ? { from: fromDay, to: toDay } : null
  const note = (x: BenchmarkRow): ReactNode => {
    switch (x.status) {
      case 'missing_opening': return x.firstObservation ? <>has no price at the start of this period; its first price in the period is {instant(x.firstObservation)}.{x.suggestedFrom ? '' : ' No later start in this period has prices through its end.'} </> : <>has no price at the start of this period. </>
      case 'missing_ending': return <>has no price at the end of this period{x.lastObservation ? <>; its last price is {instant(x.lastObservation)}</> : null}.{x.suggestedThrough ? '' : ' No shorter interval has prices at both ends.'} </>
      case 'no_observations': return <>has no prices in this period. </>
      case 'not_listed': return <>isn’t listed by CoinGecko. </>
      case 'error': return <>couldn’t be loaded from CoinGecko. {x.retryable ? <><button type="button" className="link" onClick={r.retry}>Try again</button>{c?.retryAfterSeconds && c.retryAfterSeconds > 5 ? ` in about ${Math.ceil(c.retryAfterSeconds)} seconds` : ''}. </> : null}</>
      default: return null
    }
  }
  const portfolioReason = c?.portfolioReason === 'nonpositive_opening_index' ? 'The portfolio’s return index isn’t positive at the start of this period, so returns from it are undefined.'
    : c?.portfolioReason === 'no_eligible_point_after_opening' ? 'The portfolio’s time-weighted return has no eligible point after the start of this period.'
      : 'The portfolio’s time-weighted return isn’t available from the start of this period.'
  const details = !whole || !ids.length ? null : (
    <div className="bm-details" aria-live="polite">
      {r.loading && <p className="t3" role="status">Checking prices over this period…</p>}
      {r.error && <p className="unavailable" role="status">Benchmark prices couldn’t be loaded. {r.error} <button type="button" className="link" onClick={r.retry}>Try again</button></p>}
      {c?.status === 'portfolio_return_unavailable' && <p className="unavailable" role="status">{portfolioReason} It can’t be compared. Choose another period.</p>}
      {ok && c.end && c.requestedEnd && c.end < c.requestedEnd && <p className="t3" role="status">
        Compared through {instant(c.end)}, the latest point with an eligible portfolio return. The period runs to {instant(c.requestedEnd)}.</p>}
      {notCompared.map((x) => (
        <p key={x.id} className="bm-note" role="status">
          <b>{label(x.id)}</b> {note(x)}<button type="button" className="link" onClick={() => remove(x.id)}>Remove it</button>
        </p>))}
      {recover && <p className="bm-note"><button type="button" className="link" onClick={() => onRange(recover.from, recover.to)}>
        Try {shortDay(recover.from + 'T00:00:00Z')} – {shortDay(recover.to + 'T00:00:00Z')}</button>
        <span className="t3">: a comparison period suggested by {notCompared.filter((x) => (x.status === 'missing_opening' && x.suggestedFrom) || (x.status === 'missing_ending' && x.suggestedThrough)).length > 1 ? 'these assets’' : 'this asset’s'} prices. Every selected asset is checked again for it.</span></p>}
      {ok && compared.length > 0 && <BenchmarkTable c={c} ids={compared} label={label} colorOf={colorOf} />}
    </div>)

  const readout = (t: string) => (compared.length ? <dl className="tip-kv">{compared.map((id) => {
    const v = rowOf(id)!.points.find((p) => p.t === t)
    const text = v ? (v.value == null ? 'No price' : spct(v.value)) : c?.end && t > c.end ? 'After comparison end' : 'No price'
    return <Fragment key={id}><dt>{rowOf(id)?.asset?.symbol ?? id}</dt><dd>{text}</dd></Fragment>
  })}</dl> : null)
  return { control, series, portfolio, details, readout, selected: ids.length }
}

function StatCell({ value, reason, min, fmt }: { value: number | null; reason: StatReason; min: number; fmt: (v: number) => string }) {
  if (value != null) return <td className="r">{fmt(value)}</td>
  return <td className="r t3" title={reasonLong(reason, min)}>{reason ? REASON_SHORT[reason] : '—'}<span className="sr-only">. {reasonLong(reason, min)}</span></td>
}

function BenchmarkTable({ c, ids, label, colorOf }: { c: BenchmarkComparison; ids: string[]; label: (id: string) => string; colorOf: (id: string) => string }) {
  const rows = ids.map((id) => c.rows.find((x) => x.id === id)!)
  const all = [c.portfolio, ...rows]
  // Volatility needs 30 full days for every series; when none qualifies for the same reason, one note replaces the column.
  const anyVol = all.some((x) => x.volatility != null)
  const shared = !anyVol && all.every((x) => x.volatilityReason === all[0]!.volatilityReason) ? all[0]!.volatilityReason : null
  const showVol = anyVol || !shared
  const dd = (v: number) => (v < 0 ? spct(v) : 'None')
  const vol = (v: number) => spct(v, 1).replace('+', '')
  const range = c.start && c.end ? `${longDay(c.start)} – ${longDay(c.end)}` : ''
  return (
    <div className="dt-wrap">
      <table className="dt compact bm-table" aria-label={`Portfolio and benchmarks, ${range}`}>
        <caption className="t3">{range}, in {c.currency} <InfoTip label="About benchmark comparison" text="Portfolio: time-weighted return, so deposits and withdrawals don’t count as performance. Benchmarks: CoinGecko price return (no dividends, distributions or yield; a tokenized stock is the token, not the underlying share), using the latest hourly price at or before each date of the report, at most two hours earlier. Excess return is the portfolio’s return minus the benchmark’s, in percentage points. Volatility is annualized over 365 days from consecutive daily returns." /></caption>
        <thead><tr><th scope="col">Series</th><th scope="col" className="r">Return</th><th scope="col" className="r">Portfolio excess</th><th scope="col" className="r">Max drawdown</th>{showVol && <th scope="col" className="r">Volatility (ann.)</th>}</tr></thead>
        <tbody>
          <tr><td><span className="bm-key"><i style={{ background: 'var(--color-text-primary)' }} aria-hidden="true" /><b>Portfolio</b></span></td>
            <td className={cx('r', (c.portfolio.ret ?? 0) > 0 && 'gain', (c.portfolio.ret ?? 0) < 0 && 'loss')}>{c.portfolio.ret == null ? '—' : spct(c.portfolio.ret)}</td><td className="r t3">—</td>
            <StatCell value={c.portfolio.maxDrawdown} reason={c.portfolio.maxDrawdownReason} min={c.minimumIntervals} fmt={dd} />
            {showVol && <StatCell value={c.portfolio.volatility} reason={c.portfolio.volatilityReason} min={c.minimumIntervals} fmt={vol} />}</tr>
          {rows.map((x) => (
            <tr key={x.id}><td><span className="bm-key"><i style={{ background: colorOf(x.id) }} aria-hidden="true" />{label(x.id)}{x.asset?.tokenized.length ? <Chip tone="info">{x.asset.tokenized.includes('Tokenized Stocks') ? 'Tokenized stock' : 'Tokenized asset'}</Chip> : null}</span>
              {x.observed < x.scheduled && <small className="t3 bm-cov">Prices on {x.observed} of {x.scheduled} dates</small>}</td>
              <td className={cx('r', (x.ret ?? 0) > 0 && 'gain', (x.ret ?? 0) < 0 && 'loss')}>{x.ret == null ? '—' : spct(x.ret)}</td>
              <td className={cx('r', (x.excess ?? 0) > 0 && 'gain', (x.excess ?? 0) < 0 && 'loss')}>{x.excess == null ? '—' : pp(x.excess)}</td>
              <StatCell value={x.maxDrawdown} reason={x.maxDrawdownReason} min={c.minimumIntervals} fmt={dd} />
              {showVol && <StatCell value={x.volatility} reason={x.volatilityReason} min={c.minimumIntervals} fmt={vol} />}</tr>))}
        </tbody>
      </table>
      {!showVol && <p className="t3">Volatility: {reasonLong(shared, c.minimumIntervals)}</p>}
      <p className="t3 bm-attr">Data provided by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer">CoinGecko</a></p>
    </div>)
}

/** Search CoinGecko-listed assets by name, symbol or id. Results show the id so assets sharing a symbol stay distinct. */
function BenchmarkPicker({ selected, max, onPick, onClose }: { selected: string[]; max: number; onPick: (h: BenchmarkHit) => void; onClose: () => void }) {
  const [q, setQ] = useState('')
  const [debounced, setDebounced] = useState('')
  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 300); return () => clearTimeout(t) }, [q])
  const [st, setSt] = useState<{ q: string; items: BenchmarkHit[] | null; error: string | null; tick: number }>({ q: '\u0000', items: null, error: null, tick: 0 })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (debounced.length > 50) return
    let on = true
    searchBenchmarks(debounced).then((items) => on && setSt({ q: debounced, items, error: null, tick }), (e: unknown) => on && setSt({ q: debounced, items: null, error: FAILURE_TEXT[failureKind(e)], tick }))
    return () => { on = false }
  }, [debounced, tick])
  const current = st.q === debounced && st.tick === tick
  const items = useMemo(() => (current ? st.items : null), [current, st.items])
  return (
    <Modal title="Compare with an asset" sub={`Choose up to ${max}.`} onClose={onClose} width={480}>
      <input data-autofocus autoFocus className="text-input bm-search" type="search" maxLength={50} placeholder="Search name, symbol or CoinGecko ID" aria-label="Search assets" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="bm-results" role="list" aria-busy={!current}>
        {!current && <div className="skeleton" style={{ height: 'var(--space-12)' }} aria-label="Searching" />}
        {current && st.error && <p className="unavailable" role="status">Search is unavailable. {st.error} <button type="button" className="link" onClick={() => setTick((t) => t + 1)}>Try again</button></p>}
        {current && items && !items.length && <div className="empty"><p>No listed asset matches “{debounced}”.</p></div>}
        {current && items && items.length > 0 && !debounced && <p className="t3">Largest by market capitalization</p>}
        {current && items?.map((h) => {
          const on = selected.includes(h.id)
          return (
            <button type="button" role="listitem" key={h.id} className={cx('bm-hit', on && 'on')} disabled={on} onClick={() => onPick(h)}
              aria-label={`${h.name}, ${h.symbol}, CoinGecko ID ${h.id}${on ? ', already selected' : ''}`}>
              <span><b>{h.name}</b> <span className="t2">{h.symbol}</span></span>
              <small className="t3">{h.id}{h.marketCapRank ? ` · #${h.marketCapRank}` : ''}{on ? ' · Selected' : ''}</small>
            </button>)
        })}
      </div>
      <p className="t3 bm-attr">Data provided by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer">CoinGecko</a></p>
    </Modal>)
}
