/* Benchmarks in the Performance report: the portfolio's time-weighted return against the price return of up to four
   CoinGecko-listed assets, on the report's own dates. The backend aligns the series and computes every figure
   (benchmarks/compare.ts); this file only selects assets, draws the backend's series and lists its statistics.
   An asset is shown as compared only after the backend has established its history over the comparison period. */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Modal, InfoTip } from '../../components/overlays'
import { Button, Chip, cx } from '../../components/ui'
import type { TimeSeries } from '../../components/TimeChart'
import { benchmarksOffered, readBenchmarkComparison, searchBenchmarks, type BenchmarkComparison, type BenchmarkHit, type BenchmarkRow } from '../../data/live/benchmarks'
import { FAILURE_TEXT, failureKind } from '../../data/liveWorkspace'
import { day, useRead } from './common'

/** Series colors for benchmarks, in selection order. The portfolio keeps the primary text color. */
const BENCHMARK_COLORS = ['var(--color-data-1)', 'var(--color-data-4)', 'var(--color-data-3)', 'var(--color-data-5)']
const spct = (v: number, d = 2) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(d)}%`
const pp = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(2)} pp`
const nextDay = (t: string) => new Date(Date.parse(t.slice(0, 10) + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10)

export interface BenchmarkView {
  /** Selection control for the chart toolbar. */
  control: ReactNode
  /** Compared benchmarks' return series (backend values), for the Return chart. */
  series: TimeSeries[]
  /** Statistics and notices under the chart; null when nothing is selected. */
  details: ReactNode
  /** Benchmark returns at an instant, for the chart readout. */
  readout: (t: string) => ReactNode
  /** Number of selected assets (changes when one is added). */
  selected: number
}

/** Selection and comparison for the whole-portfolio report. Nothing is requested until an asset is selected. */
export function useBenchmarks({ portfolioId, from, to, currency, whole, onRange, onWhole }: {
  portfolioId: string; from: string | null; to: string; currency: string; whole: boolean
  onRange: (from: string, to: string) => void; onWhole: () => void
}): BenchmarkView | null {
  const [offer, setOffer] = useState<{ enabled: boolean; maxAssets: number } | null>(null)
  useEffect(() => { let on = true; void benchmarksOffered().then((o) => on && setOffer(o)); return () => { on = false } }, [])
  const [ids, setIds] = useState<string[]>([])
  const [names, setNames] = useState<Record<string, BenchmarkHit>>({})
  const [picking, setPicking] = useState(false)
  const key = whole && from && ids.length ? JSON.stringify(['bench', portfolioId, from, to, currency, ids]) : null
  const r = useRead(key, () => readBenchmarkComparison(portfolioId, { from: from!, asOf: to, currency, ids }))
  const c = r.value
  const rowOf = (id: string) => c?.rows.find((x) => x.id === id) ?? null
  if (!offer?.enabled) return null
  const max = offer.maxAssets
  const remove = (id: string) => setIds((xs) => xs.filter((x) => x !== id))
  const add = (h: BenchmarkHit) => { setNames((n) => ({ ...n, [h.id]: h })); setIds((xs) => (xs.includes(h.id) || xs.length >= max ? xs : [...xs, h.id])); setPicking(false) }
  const compared = ids.filter((id) => rowOf(id)?.status === 'compared' && c?.status === 'compared')
  const colorOf = (id: string) => BENCHMARK_COLORS[ids.indexOf(id) % BENCHMARK_COLORS.length]!
  const label = (id: string) => { const a = rowOf(id)?.asset ?? names[id]; return a ? `${a.name} (${a.symbol})` : id }
  const series: TimeSeries[] = compared.map((id) => ({ id: 'bm-' + id, label: `${label(id)} price return`, color: colorOf(id), width: 1.4,
    points: rowOf(id)!.points.map((p) => ({ t: p.t, v: p.value })) }))

  const chips = ids.map((id) => {
    const row = r.loading && !rowOf(id) ? null : rowOf(id)
    const state = r.error && !row ? 'error' : !row ? 'checking' : row.status === 'compared' && c?.status === 'compared' ? 'compared' : 'unsupported'
    return (
      <span key={id} className={cx('bm-chip', state)}>
        {state === 'compared' ? <i style={{ background: colorOf(id) }} aria-hidden="true" /> : null}
        <span>{label(id)}</span>
        {state === 'checking' && <small className="t3" aria-live="polite">Checking history…</small>}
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
      {ids.length > 1 && <button type="button" className="link" onClick={() => setIds([])}>Clear</button>}
      {picking && <BenchmarkPicker selected={ids} max={max} onPick={add} onClose={() => setPicking(false)} />}
    </span>

  const unsupported = c ? ids.map(rowOf).filter((x): x is BenchmarkRow => !!x && x.status !== 'compared') : []
  const details = !whole || !ids.length ? null : (
    <div className="bm-details" aria-live="polite">
      {r.error && <p className="unavailable" role="status">Benchmark prices couldn’t be loaded. {r.error} <button type="button" className="link" onClick={r.retry}>Try again</button></p>}
      {c?.status === 'portfolio_return_unavailable' && <p className="unavailable" role="status">The portfolio’s time-weighted return isn’t available from the start of this period, so it can’t be compared. Choose another period.</p>}
      {unsupported.map((x) => (
        <p key={x.id} className="bm-note" role="status">
          <b>{label(x.id)}</b>{' '}
          {x.status === 'insufficient_history' && x.firstObservation
            ? <>has prices from {day(x.firstObservation, { month: 'short', day: 'numeric', year: 'numeric' })}, after this period starts. <button type="button" className="link" onClick={() => onRange(nextDay(x.firstObservation!), to.slice(0, 10))}>Compare from {day(nextDay(x.firstObservation) + 'T00:00:00Z', { month: 'short', day: 'numeric' })}</button> or </>
            : x.status === 'not_listed' ? <>isn’t listed by CoinGecko. </> : <>has no prices for this period. </>}
          <button type="button" className="link" onClick={() => remove(x.id)}>remove it</button>{x.status === 'insufficient_history' ? '.' : ' and choose another asset.'}
        </p>))}
      {c?.status === 'compared' && compared.length > 0 && <BenchmarkTable c={c} ids={compared} label={label} colorOf={colorOf} />}
    </div>)

  const readout = (t: string) => (compared.length ? <dl className="tip-kv">{compared.map((id) => {
    const v = rowOf(id)!.points.find((p) => p.t === t)?.value
    return <Fragment key={id}><dt>{rowOf(id)?.asset?.symbol ?? id}</dt><dd>{v == null ? 'No price' : spct(v)}</dd></Fragment>
  })}</dl> : null)
  return { control, series, details, readout, selected: ids.length }
}

function BenchmarkTable({ c, ids, label, colorOf }: { c: BenchmarkComparison; ids: string[]; label: (id: string) => string; colorOf: (id: string) => string }) {
  const rows = ids.map((id) => c.rows.find((x) => x.id === id)!)
  const showVol = c.portfolio.volatility != null && rows.every((x) => x.volatility != null)
  const showDd = c.portfolio.maxDrawdown != null
  const range = c.start && c.end ? `${day(c.start, { month: 'short', day: 'numeric', year: 'numeric' })} – ${day(c.end, { month: 'short', day: 'numeric', year: 'numeric' })}` : ''
  return (
    <div className="dt-wrap">
      <table className="dt compact bm-table" aria-label={`Portfolio and benchmarks, ${range}`}>
        <caption className="t3">{range}, in {c.currency} <InfoTip label="About benchmark comparison" text="Portfolio: time-weighted return, so deposits and withdrawals don’t count as performance. Benchmarks: CoinGecko price return (no dividends or yield), using the latest hourly price at or before each date of the report. Excess return is the portfolio’s return minus the benchmark’s, in percentage points." /></caption>
        <thead><tr><th scope="col">Series</th><th scope="col" className="r">Return</th><th scope="col" className="r">Portfolio excess</th>{showDd && <th scope="col" className="r">Max drawdown</th>}{showVol && <th scope="col" className="r">Volatility (ann.)</th>}</tr></thead>
        <tbody>
          <tr><td><span className="bm-key"><i style={{ background: 'var(--color-text-primary)' }} aria-hidden="true" /><b>Portfolio</b></span></td>
            <td className={cx('r', (c.portfolio.ret ?? 0) > 0 && 'gain', (c.portfolio.ret ?? 0) < 0 && 'loss')}>{c.portfolio.ret == null ? '—' : spct(c.portfolio.ret)}</td><td className="r t3">—</td>
            {showDd && <td className="r">{c.portfolio.maxDrawdown! < 0 ? spct(c.portfolio.maxDrawdown!) : 'None'}</td>}{showVol && <td className="r">{spct(c.portfolio.volatility!, 1).replace('+', '')}</td>}</tr>
          {rows.map((x) => (
            <tr key={x.id}><td><span className="bm-key"><i style={{ background: colorOf(x.id) }} aria-hidden="true" />{label(x.id)}{x.asset?.tokenized.length ? <Chip tone="info">{x.asset.tokenized.includes('Tokenized Stocks') ? 'Tokenized stock' : 'Tokenized asset'}</Chip> : null}</span></td>
              <td className={cx('r', (x.ret ?? 0) > 0 && 'gain', (x.ret ?? 0) < 0 && 'loss')}>{x.ret == null ? '—' : spct(x.ret)}</td>
              <td className={cx('r', (x.excess ?? 0) > 0 && 'gain', (x.excess ?? 0) < 0 && 'loss')}>{x.excess == null ? '—' : pp(x.excess)}</td>
              {showDd && <td className="r">{x.maxDrawdown == null ? <span className="t3" title="Some dates have no price">—</span> : x.maxDrawdown < 0 ? spct(x.maxDrawdown) : 'None'}</td>}
              {showVol && <td className="r">{spct(x.volatility!, 1).replace('+', '')}</td>}</tr>))}
        </tbody>
      </table>
      {!showVol && <p className="t3">Volatility is shown for periods with at least {c.minimumIntervals} full days.</p>}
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
