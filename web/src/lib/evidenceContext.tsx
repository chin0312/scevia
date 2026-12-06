/* Market evidence for inspection panels: the current market reference (price, liquidity, clocks) and underlying-asset
   context of an instrument, looked up by its canonical instrument UUID. Provided by the app so the backend's
   market-reference service can supply it at integration. The default provides nothing, so panels show no reference
   section rather than an invented one. `fixture` marks integration-test fixture data, labelled wherever shown. */
import { createContext, useContext, type ReactNode } from 'react'
import type { ReferenceView } from './references'
import type { UnderlyingView } from './underlying'

export interface MarketEvidence { references: Record<string, ReferenceView>; underlying: Record<string, UnderlyingView>; fixture: boolean }
const NONE: MarketEvidence = { references: {}, underlying: {}, fixture: false }
const Ctx = createContext<MarketEvidence>(NONE)
export function MarketEvidenceProvider({ evidence, children }: { evidence?: MarketEvidence; children: ReactNode }) {
  return <Ctx.Provider value={evidence ?? NONE}>{children}</Ctx.Provider>
}
/** Evidence for one instrument, or nulls when it has no canonical id or the service has nothing for it. */
export function useInstrumentEvidence(instrumentId: string | undefined) {
  const e = useContext(Ctx)
  return { reference: instrumentId ? e.references[instrumentId] ?? null : null, underlying: instrumentId ? e.underlying[instrumentId] ?? null : null, fixture: e.fixture }
}
