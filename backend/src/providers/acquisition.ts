/* Account acquisition eligibility: which venues' public accounts Scevia may newly acquire and keep acquiring.
   One policy for every boundary that reads a venue's account data on an owner's behalf (account lookup, registration,
   interactive synchronization, background tracking enrollment), so a direct API request can't do what the product
   doesn't offer. It never governs reading records already stored: those stay available to their owner.

   - Accepted: venues whose populated-account acquisition has been verified end to end (Polymarket, Hyperliquid,
     Jupiter). Kalshi is connected with a read-only API key and isn't governed here.
   - Evaluation: venues a developer evaluates locally (`ACCOUNT_ACQUISITION_EVALUATION`, parsed only in local
     development). Never in a hosted environment, and never in place of the venue's own access configuration. */

export type AcquisitionVenue = 'polymarket' | 'hyperliquid' | 'jupiter'

/** Each venue is still offered only where its own access is configured (Polymarket: live data and a Polygon RPC for
 *  on-chain verification; Hyperliquid: account reads; Jupiter: Forecast data). */
export const ACCEPTED_ACCOUNT_ACQUISITION: readonly AcquisitionVenue[] = ['polymarket', 'hyperliquid', 'jupiter']

export interface AcquisitionPolicy {
  accepted: readonly AcquisitionVenue[]
  evaluation: readonly AcquisitionVenue[]
  /** Whether new and ongoing acquisition of this venue's public accounts is allowed here (the venue's own access
   *  configuration is checked separately). Venues outside this policy (Kalshi credentials, CSV, manual) aren't its concern. */
  allows(venue: string): boolean
}

export function acquisitionPolicy(input: { hosted: boolean; publicDemo: boolean; evaluation?: readonly AcquisitionVenue[] | undefined }): AcquisitionPolicy {
  const evaluation = input.hosted || input.publicDemo ? [] : [...(input.evaluation ?? [])]
  return {
    accepted: ACCEPTED_ACCOUNT_ACQUISITION,
    evaluation,
    allows: (venue) => !input.publicDemo && (ACCEPTED_ACCOUNT_ACQUISITION as readonly string[]).includes(venue)
      || (evaluation as readonly string[]).includes(venue),
  }
}

/** Public-account venues this policy governs. */
export function governedVenue(venue: string): venue is AcquisitionVenue {
  return venue === 'polymarket' || venue === 'hyperliquid' || venue === 'jupiter'
}
