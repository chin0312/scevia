/* Paper Portfolio creation (PR #11): POST /portfolios/paper { name, clientId, inception, funding: [{ venue, asset, cash }] }.
   Virtual native funding per venue and asset, as exact decimal strings (never converted or rounded here). The backend
   validates venue and asset pairs, chronology and inventory; the client sends one `clientId` per reviewed form so a
   retry after an unclear failure can't create a second portfolio. Paper records carry `hypothetical_paper` scope. */
import { backendRequest, BackendError } from '../liveWorkspace'
import type { WorkspaceSummary } from '../workspace'

/** Funding pairs the backend accepts (accounting/paper.ts). */
export const PAPER_FUNDING: Record<string, string[]> = { polymarket: ['USDC', 'PUSD'], kalshi: ['USD'], jupiter: ['USDC', 'JUPUSD'], hyperliquid: ['USDC'] }
export const PAPER_CASH = /^\d{1,20}(?:\.\d{1,18})?$/
export interface PaperFunding { venue: string; asset: string; cash: string }
export interface PaperInput { name: string; clientId: string; inception: string; funding: PaperFunding[] }

/** Problems with a draft before it's sent; the backend remains the authority. */
export function paperIssues(i: PaperInput): string[] {
  const out: string[] = []
  if (!i.name.trim()) out.push('Name the portfolio.')
  if (!Number.isFinite(Date.parse(i.inception))) out.push('Choose a valid inception date.')
  else if (Date.parse(i.inception) > Date.now()) out.push('Inception can’t be in the future.')
  if (!i.funding.length) out.push('Add at least one funding bucket.')
  if (i.funding.length > 6) out.push('At most six funding buckets.')
  for (const f of i.funding) {
    if (!PAPER_FUNDING[f.venue]?.includes(f.asset)) out.push(`${f.venue} doesn’t settle in ${f.asset}.`)
    if (!PAPER_CASH.test(f.cash)) out.push(`Enter ${f.asset} cash as a plain amount, e.g. 1000 or 250.50.`)
  }
  if (new Set(i.funding.map((f) => f.venue + ':' + f.asset)).size !== i.funding.length) out.push('Each venue and asset appears once.')
  return out
}

export async function createPaperPortfolio(i: PaperInput, t: typeof fetch = fetch): Promise<WorkspaceSummary> {
  const r = await backendRequest('portfolios/paper', { name: i.name.trim(), clientId: i.clientId, inception: new Date(i.inception).toISOString(), funding: i.funding }, t) as { id?: unknown; name?: unknown; mode?: unknown; inception?: unknown }
  if (typeof r?.id !== 'string' || typeof r.name !== 'string' || r.mode !== 'paper') throw new BackendError('invalid_response', 'invalid_paper_portfolio')
  return { id: r.id, name: r.name, mode: 'paper', blurb: 'Virtual capital', accountCount: i.funding.length, archivedAt: null,
    paper: { inceptionAt: typeof r.inception === 'string' ? r.inception : i.inception, funding: i.funding.map((f) => ({ venue: f.venue, asset: f.asset, amount: f.cash })), sourceScenario: null } }
}
