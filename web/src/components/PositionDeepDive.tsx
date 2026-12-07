/* One position research experience for every portfolio mode. Each mode supplies a `DeepDiveModel` from its own data
   (finance.ts for the Sample portfolio, the backend's exposure and tracked performance otherwise); this component
   only lays it out, with the same tabs, facts and actions everywhere. A section the mode can't support is a concise
   unavailable line, never an empty panel. Opened inside the shared Drawer from Overview, Portfolio, Composition,
   Treemap, Overlap, Risk and scenario results. */
import { useState, type ReactNode } from 'react'
import { Tabs, cx } from './ui'

export const DEEP_DIVE_TABS = ['Summary', 'Performance', 'Transactions', 'Market and underlying', 'Exposure and relationships', 'Liquidity and settlement'] as const
export type DeepDiveTab = (typeof DEEP_DIVE_TABS)[number]
export interface Fact { label: string; value: ReactNode; tone?: 'gain' | 'loss'; foot?: ReactNode }
/** Each section is facts and/or free content, or a string saying why it's unavailable. */
export type Section = { facts?: Fact[]; body?: ReactNode } | string

export interface DeepDiveModel {
  /** Platform badge, outcome chip, quantity and the source's freshness. */
  header: ReactNode
  summary: Section
  performance: Section
  transactions: Section
  market: Section
  /** Classification and other positions on the same event, verified relationships. */
  exposure: Section
  settlement: Section
  actions?: ReactNode
}

export function FactGrid({ facts, cols = 2 }: { facts: Fact[]; cols?: 2 | 3 }) {
  return (
    <div className={cx('cov-grid', 'dd-facts', cols === 3 && 'dd-3')}>
      {facts.map((f) => <div key={f.label}><span className="t3">{f.label}</span><b className={f.tone}>{f.value}</b>{f.foot && <span className="t3">{f.foot}</span>}</div>)}
    </div>
  )
}

function SectionView({ s, cols }: { s: Section; cols?: 2 | 3 }) {
  if (typeof s === 'string') return <p className="unavailable">{s}</p>
  return <>{s.facts && s.facts.length > 0 && <FactGrid facts={s.facts} cols={cols} />}{s.body}</>
}

export function PositionDeepDive({ m, initial = 'Summary' }: { m: DeepDiveModel; initial?: DeepDiveTab }) {
  const [tab, setTab] = useState<DeepDiveTab>(initial)
  const section: Record<DeepDiveTab, Section> = { Summary: m.summary, Performance: m.performance, Transactions: m.transactions, 'Market and underlying': m.market, 'Exposure and relationships': m.exposure, 'Liquidity and settlement': m.settlement }
  return (<>
    <div className="row dd-head">{m.header}</div>
    <Tabs label="Position details" options={DEEP_DIVE_TABS} value={tab} onChange={setTab} />
    <div className="dd-body"><SectionView s={section[tab]} cols={tab === 'Summary' || tab === 'Performance' ? 3 : 2} /></div>
    {m.actions && <div className="drawer-actions">{m.actions}</div>}
  </>)
}
