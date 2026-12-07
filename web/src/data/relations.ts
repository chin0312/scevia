/* Event relationship labels. Relationships describe SETTLEMENT LOGIC between events, not statistical correlation:
   - Equivalent: settle the same way (a verified fact from settlement rules / reviewed source data).
   - Complementary: exactly one resolves YES (a verified fact).
   - Mutually exclusive: can't both resolve YES (a verified fact, or a scenario's hypothetical constraint).
   - Implication (directional): if A resolves YES, B resolves YES. B resolving YES says nothing about A.
   - Related: share drivers; every combination stays possible; nothing is netted.
   - Unknown / unclassified: no constraint; NOT an assumption of independence.
   The rules live in lib/finance.ts. Source relationships come with the portfolio data; hypothetical constraints
   belong to a single scenario and never change Risk or other scenarios. */
import type { RelClass, RelProvenance } from './types'

export type { RelClass, RelProvenance }
export const REL_TEXT: Record<RelClass, { label: string; short: string; tone: 'yes' | 'info' | 'warn' | 'accent'; help?: string }> = {
  equivalent: { label: 'Equivalent settlement', short: 'Equivalent', tone: 'yes', help: 'Both settle the same way: YES on one means YES on the other.' },
  complementary: { label: 'Complementary, exactly one YES', short: 'Complementary', tone: 'yes', help: 'Exactly one of the two resolves YES.' },
  mutex: { label: 'Mutually exclusive outcomes', short: 'Mutually exclusive', tone: 'accent', help: 'At most one of the two resolves YES; both may resolve NO.' },
  implies: { label: 'Implication, one direction', short: 'Implies', tone: 'accent', help: 'One direction only.' },
  related: { label: 'Related, no constraint', short: 'Related', tone: 'info', help: 'Related subjects. This removes no outcome combination.' },
  unknown: { label: 'Unknown', short: 'Unknown', tone: 'warn', help: 'The relationship hasn’t been established. It isn’t independence.' },
}
export const PROVENANCE_TEXT: Record<RelProvenance, string> = {
  verified: 'verified',
  annotation: 'note',
  hypothetical: 'this scenario only',
}
