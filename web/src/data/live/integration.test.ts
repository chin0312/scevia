/* Contract tests for the backend bindings added in the final integration pass: official links, market and event
   detail, aligned history, weighted overlap (nulls and cache), calibration bands, return windows, Paper, account
   connection and replays. Payload shapes follow PR #11's responses; these are contract tests, not integration runs. */
import { beforeEach, describe, expect, it } from 'vitest'
import { officialLink, validateOfficialUrl, venueHomeLink } from '../../lib/officialLink'
import { readEventDetail, readMarketDetail } from './marketDetail'
import { gridFloor, readAligned } from './aligned'
import { clearOverlapCache, readLiveOverlap, readOverlap } from './overlap'
import { readResolvedCalibration, readResolvedSummary } from './research'
import { readPerformance } from './contracts'
import { paperIssues } from './paper'
import { postPaperSettlements, setAccountConnection } from './records'
import { compareReplays, deleteReplay, listReplays, readReplayDetail, renameReplay } from './simulations'
import { confirmScenarioPaper, deleteScenario, duplicateScenario, evaluateDenominations, previewBaseline, readEvaluation, refreshScenarioReferences, renameScenario, saveBundle, previewScenarioPaper } from './scenarios'
import { ContractError } from './contracts'
import { classify } from '../liveWorkspace'
import * as fx from './fixtures'

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
function fake(routes: Record<string, unknown>, log: { method: string; path: string; body: unknown }[] = []): typeof fetch {
  return async (input, init) => {
    const path = String(input).replace('/scevia-local/v1/', '').split('?')[0]
    log.push({ method: init?.method ?? 'GET', path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const hit = routes[path]
    if (hit === undefined) return Response.json({ error: { code: 'not_found' } }, { status: 404 })
    if (hit instanceof Response) return hit
    return Response.json(hit)
  }
}

describe('official links', () => {
  it('accepts only https venue pages on the allowlisted host', () => {
    expect(validateOfficialUrl('https://polymarket.com/event/x', 'polymarket')?.hostname).toBe('polymarket.com')
    expect(validateOfficialUrl('http://polymarket.com/event/x', 'polymarket')).toBeNull()
    expect(validateOfficialUrl('https://user:pw@polymarket.com/', 'polymarket')).toBeNull()
    expect(validateOfficialUrl('https://polymarket.com.evil.test/', 'polymarket')).toBeNull()
    expect(validateOfficialUrl('https://kalshi.com/markets/x', 'polymarket')).toBeNull()
    expect(validateOfficialUrl('javascript:alert(1)', 'polymarket')).toBeNull()
  })
  it('labels a venue fallback as the venue, and states missing and invalid links', () => {
    const v = officialLink({ kind: 'venue', url: 'https://kalshi.com/' }, 'kalshi')
    expect(v.status).toBe('available')
    if (v.status === 'available') { expect(v.link.kind).toBe('venue'); expect(v.link.label).toMatch(/Kalshi/) }
    const m = officialLink({ kind: 'market', url: 'https://polymarket.com/event/abc' }, 'polymarket')
    expect(m.status === 'available' && m.link.label).toBe('View official market')
    expect(officialLink(null, 'kalshi').status).toBe('missing')
    expect(officialLink({ kind: 'market', url: 'https://example.com/x' }, 'kalshi').status).toBe('invalid')
  })
  it('a venue home link comes only from the venue’s fixed host and is labelled as the home page', () => {
    const h = venueHomeLink('polymarket')
    expect(h.status === 'available' && [h.link.kind, h.link.url]).toEqual(['venue', 'https://polymarket.com/'])
    expect(venueHomeLink('unknown-venue').status).toBe('missing')
  })
})

describe('market and event detail', () => {
  const market = {
    market: { id: U(1), providerCode: 'polymarket', title: 'Will it rain?', category: 'Weather', settlementRules: 'Resolves YES if…', settlementAssetCode: 'USDC' },
    event: { id: U(2), name: 'Rain', description: null, resolutionRules: null, resolvesAt: null },
    identity: { kind: 'sample_capture', nativeId: 'simulation:abc' }, canonicalMarketId: U(3), canonicalEventId: U(4),
    navigation: { kind: 'venue', url: 'https://polymarket.com/' },
    outcomes: [{ id: U(5), outcomeType: 'yes', canonicalInstrumentId: U(6) }],
    lifecycle: 'open', lifecycleEvidenceStatus: 'available',
    tradingWindow: { opensAt: { status: 'established', value: '2026-01-01T00:00:00Z' }, closesAt: { status: 'conflicting', value: '2026-02-01T00:00:00Z' } },
    resolution: null, relationships: [{ eventAId: U(2), eventBId: U(7), relationshipClass: 'mutually_exclusive', review: 'confirmed' }], asOf: '2026-12-06T16:17:00Z',
  }
  it('keeps the canonical instrument of a Sample capture alias and never fills a conflicting time', () => {
    const d = readMarketDetail(market)
    expect(d.identity.kind).toBe('sample_capture')
    expect(d.outcomes[0].canonicalInstrumentId).toBe(U(6))
    expect(d.opensAt.value).toBe('2026-01-01T00:00:00Z')
    expect(d.closesAt).toEqual({ value: null, status: 'conflicting' })
    expect(d.official.status === 'available' && d.official.link.kind).toBe('venue')
    expect(d.relationships[0]).toMatchObject({ cls: 'mutually_exclusive', review: 'confirmed' })
  })
  it('rejects a detail without identity', () => {
    expect(() => readMarketDetail({ ...market, identity: { kind: 'guess' } })).toThrow(ContractError)
    expect(() => readEventDetail({ event: { id: U(2) } })).toThrow(ContractError)
  })
})

describe('aligned history', () => {
  it('keeps missing coefficients and reasons, and rejects out-of-range coefficients', () => {
    const r = readAligned({ pairs: [{ left: U(1), right: U(2), coefficient: '0.42', pairedChanges: 12, coverage: 'complete_grid' }, { left: U(1), right: U(3), coefficient: null, pairedChanges: 1, reason: 'insufficient_paired_changes' }], items: [{ asOf: 'x', references: [{ instrumentId: U(1), observation: null }] }], total: 1 })
    expect(r.pairs[0].coefficient).toBeCloseTo(0.42)
    expect(r.pairs[1]).toMatchObject({ coefficient: null, reason: 'insufficient_paired_changes', coverage: 'missing_changes' })
    expect(r.samples[0].observed[U(1)]).toBe(false)
    expect(() => readAligned({ pairs: [{ left: U(1), right: U(2), coefficient: '1.5', pairedChanges: 3 }] })).toThrow(ContractError)
  })
  it('floors bounds to the backend grid', () => {
    expect(gridFloor('2026-12-06T16:17:00.077Z', 'daily')).toBe('2026-12-06T00:00:00.000Z')
    expect(gridFloor('2026-12-06T16:17:00.077Z', 'hourly')).toBe('2026-12-06T16:00:00.000Z')
  })
})

describe('weighted overlap', () => {
  beforeEach(() => clearOverlapCache())
  const payload = { coverage: 'comparable_known_subset', ratio: '0.25', asset: 'USDC', left: { markedDenominator: '93.2', unmarkedHoldings: 1, unmappedHoldings: 0, unmappedKnownValue: '0', unmatchedMappedWeight: '0.75' },
    right: { markedDenominator: '165.31', unmarkedHoldings: 0, unmappedHoldings: 2, unmappedKnownValue: '10', unmatchedMappedWeight: null }, rows: [{ id: 'e1', leftWeight: '0.25', rightWeight: '1', sharedWeight: '0.25' }, { id: 'e2', leftWeight: null, rightWeight: '0', sharedWeight: null }] }
  it('never turns a missing weight into zero', () => {
    const r = readOverlap(payload)
    expect(r.rows[1]).toEqual({ id: 'e2', left: null, right: 0, shared: null })
    expect(r.right.unmatched).toBeNull()
    expect(r.coverage).toBe('comparable_known_subset')
  })
  it('caches per portfolio, revision and query, so a new revision reads again', async () => {
    const log: { method: string; path: string; body: unknown }[] = []
    const t = fake({ [`portfolios/${U(9)}/analytics/overlap`]: payload }, log)
    const q = { asset: 'USDC', asOf: '2026-12-06T16:17:00Z', dimension: 'byEvent' as const, basis: 'marked_value' as const, left: { venue: 'polymarket' }, right: { portfolioId: U(8) } }
    await readLiveOverlap(U(9), q, t, 'rev-1'); await readLiveOverlap(U(9), q, t, 'rev-1')
    expect(log).toHaveLength(1)
    await readLiveOverlap(U(9), q, t, 'rev-2')
    expect(log).toHaveLength(2)
    expect(log[0].body).toMatchObject({ left: { venue: 'polymarket' }, right: { portfolioId: U(8) } })
  })
})

describe('calibration from resolved positions', () => {
  const bins = (n: number[]) => [[0, 0.1], [0.1, 0.2], [0.2, 0.4], [0.4, 0.6], [0.6, 0.8], [0.8, 0.9], [0.9, 1]].map(([lo, hi], i) => ({ lower: String(lo), upper: String(hi), upperInclusive: hi === 1, sampleCount: n[i], meanReference: n[i] ? String((lo + hi) / 2) : null, resolutionFrequency: n[i] ? '0.5' : null, gap: n[i] ? '0' : null }))
  const set = (n: number[]) => ({ bins: bins(n), sampleCount: n.reduce((a, b) => a + b, 0), brierScore: n.some(Boolean) ? '0.21' : null })
  it('reads seven bands, sides, matched markets and distinct forecasts without re-banding', () => {
    const c = readResolvedCalibration({ referenceMethod: 'weighted_gross_acquisition_price', weighting: 'one_sample_per_settlement_record', ...set([0, 1, 0, 2, 0, 0, 1]), excludedCount: 3,
      yes: set([0, 1, 0, 1, 0, 0, 0]), no: set([0, 0, 0, 1, 0, 0, 1]), matchedMarkets: { yes: set([0, 0, 0, 1, 0, 0, 0]), no: set([0, 0, 0, 1, 0, 0, 0]) }, distinctForecasts: { ...set([0, 1, 0, 1, 0, 0, 1]), repeatedPostingCount: 1 } })!
    expect(c.all.bins).toHaveLength(7)
    expect(c.all.bins[0]).toMatchObject({ n: 0, meanReference: null, frequency: null })
    expect(c.all.brier).toBeCloseTo(0.21)
    expect(c.matched?.yes.n).toBe(1)
    expect(c.distinct?.repeatedPostings).toBe(1)
    expect(c.excluded).toBe(3)
  })
  it('rejects bands whose counts don’t add up, and keeps the summary without calibration unchanged', () => {
    expect(() => readResolvedCalibration({ bins: bins([1, 0, 0, 0, 0, 0, 0]), sampleCount: 5 })).toThrow(ContractError)
    expect(readResolvedSummary({ sampleCount: 1, eligibleCount: 1, excludedCount: 0, wins: 1, resolutionWinRate: '1' })).not.toHaveProperty('calibration')
  })
})

describe('return windows and period comparison', () => {
  it('keeps an unavailable trailing window as null with its coverage reason', () => {
    const p = readPerformance({ ...fx.performance, trailingReturns: [{ windowDays: 7, from: null, through: fx.AS_OF, value: null, coverage: 'eligible_exact_daily_window_unavailable' }, { windowDays: 30, from: '2026-11-06T00:00:00Z', through: fx.AS_OF, value: '0.031', coverage: 'eligible_exact_daily_window' }],
      periodComparison: { current: { from: 'a', through: 'b', twr: { value: null, reason: 'valuation_incomplete' }, netInvestmentGain: { value: null } }, comparison: { from: 'c', through: 'a', twr: { value: '0.01' }, netInvestmentGain: { value: '2.5' } }, comparable: false, twrDifference: null, reason: 'unequal_duration_or_return_unavailable' } })
    expect(p.trailing[0]).toMatchObject({ days: 7, value: null, coverage: 'eligible_exact_daily_window_unavailable' })
    expect(p.trailing[1].value).toBeCloseTo(0.031)
    expect(p.comparison).toMatchObject({ comparable: false, difference: null, current: { twr: null, twrReason: 'valuation_incomplete' } })
    expect(readPerformance(fx.performance).comparison).toBeNull()
  })
})

describe('Paper portfolios', () => {
  it('validates funding against the backend’s venue and asset pairs', () => {
    const ok = { name: 'P', clientId: U(1), inception: '2026-01-01T00:00:00Z', funding: [{ venue: 'kalshi', asset: 'USD', cash: '1000' }] }
    expect(paperIssues(ok)).toEqual([])
    expect(paperIssues({ ...ok, funding: [{ venue: 'kalshi', asset: 'USDC', cash: '1e3' }] })).toHaveLength(2)
    expect(paperIssues({ ...ok, funding: [] })).toContain('Add at least one funding bucket.')
  })
  it('posts settlements and creates a paper portfolio from a scenario through preview then confirm', async () => {
    const log: { method: string; path: string; body: unknown }[] = []
    const P = U(1), S = U(2)
    const t = fake({ [`portfolios/${P}/accounting/paper-settlements`]: { posted: 2 },
      [`portfolios/${P}/scenarios/${S}/paper/preview`]: { previewDigest: 'd'.repeat(64), inception: '2026-12-06T00:00:00Z', methodology: 'eligible_frozen_reference', holdings: [{}], nativeTotals: [{ asset: 'USDC', cash: '10', positions: '5', value: '15' }] },
      [`portfolios/${P}/scenarios/${S}/paper/confirm`]: { id: U(3), name: 'From scenario', mode: 'paper' } }, log)
    expect(await postPaperSettlements(P, t)).toBe(2)
    const req = { name: 'From scenario', inception: '2026-12-06T00:00:00Z', clientId: U(4), revision: 3 }
    const R = { kind: 'portfolio' as const, id: P }
    const pv = await previewScenarioPaper(R, S, req, false, t)
    expect(pv).toMatchObject({ holdings: 1, totals: [{ asset: 'USDC', value: '15' }] })
    expect(await confirmScenarioPaper(R, S, { ...req, previewDigest: pv.digest }, false, t)).toEqual({ id: U(3), name: 'From scenario' })
    expect(log.at(-1)?.body).toMatchObject({ previewDigest: 'd'.repeat(64), revision: 3 })
  })
})

describe('scenario lab roots and lifecycle', () => {
  const C = U(7), S = U(8)
  const R = { kind: 'collection' as const, id: C }
  it('builds from scratch in the simulation collection and manages saved scenarios there', async () => {
    const log: { method: string; path: string; body: unknown }[] = []
    const saved = { id: S, name: 'Renamed', revision: 2, updatedAt: '2026-12-08T00:00:00Z', source: { mode: 'scratch' } }
    const t = fake({
      [`simulations/${C}/scenarios/baseline`]: { baselineToken: 'tok', asOf: '2026-12-08T00:00:00Z', asset: 'USDC', baselineSource: { mode: 'scratch' }, buckets: [{ id: 'v1', venue: 'polymarket', account: 'virtual-v1', cash: '1000', pending: '0' }], holdings: [], instruments: [{ id: U(9), mark: '0.4', venue: 'polymarket', outcome: 'Yes' }], rules: [{ id: U(10), yes: U(9), no: U(11) }] },
      [`simulations/${C}/scenarios/${S}`]: saved, [`simulations/${C}/scenarios/${S}/duplicate`]: { ...saved, id: U(12), name: 'Copy', revision: 1 },
      [`simulations/${C}/scenarios/${S}/delete`]: new Response(null, { status: 204 }), [`simulations/${C}/scenarios/${S}/refresh-references`]: { ...saved, revision: 3 },
    }, log)
    const b = await previewBaseline(R, { mode: 'scratch', asset: 'USDC', asOf: '2026-12-08T00:00:00Z', buckets: [{ id: 'v1', venue: 'polymarket', account: 'virtual-v1', cash: '1000' }], catalog: [U(9)] }, t)
    expect(b).toMatchObject({ token: 'tok', rules: [{ id: U(10), yes: U(9), no: U(11) }], instruments: [{ id: U(9), venue: 'polymarket' }] })
    expect(await renameScenario(R, S, 1, 'Renamed', t)).toMatchObject({ name: 'Renamed', revision: 2, mode: 'scratch' })
    expect(log.at(-1)).toMatchObject({ method: 'PATCH', body: { revision: 1, name: 'Renamed' } })
    expect(await duplicateScenario(R, S, 'Copy', t)).toMatchObject({ id: U(12), name: 'Copy' })
    expect(await refreshScenarioReferences(R, S, 2, '2026-12-08T01:00:00Z', t)).toMatchObject({ revision: 3 })
    await deleteScenario(R, S, 3, t)
    expect(log.at(-1)).toMatchObject({ method: 'POST', path: `simulations/${C}/scenarios/${S}/delete`, body: { revision: 3 } })
  })
  it('reads verified and conditional settlement payouts separately; an unbounded range stays unavailable', () => {
    const e = readEvaluation({ status: 'partial', asset: 'USDC', baselineAsOf: 'x', bridge: { startingValue: '1500', endingValue: null, fees: null },
      settlement: { verified: { authority: 'reviewed_rules', coverage: 'complete_selected_model', cashInclusive: null, result: { status: 'exact', worst: '0', best: '234.4' } },
        conditional: { authority: 'scenario_assumptions', result: { status: 'exact', worst: '100', best: '234.4' } } } })
    expect(e.bridge.endingValue).toBeNull()
    expect(e.settlement.verified).toMatchObject({ payoutWorst: '0', payoutBest: '234.4', worst: null, best: null })
    expect(e.settlement.conditional).toMatchObject({ authority: 'scenario_assumptions', payoutWorst: '100' })
  })
  it('combines assets through the backend and saves the exact preview', async () => {
    const P = U(13), log: { method: string; path: string; body: unknown }[] = []
    const ev = (asset: string) => ({ status: 'calculated', asset, bridge: { endingValue: '10' }, settlement: {} })
    const t = fake({ [`portfolios/${P}/scenarios/evaluate-denominations`]: { reporting: { currency: 'USD', startingValue: '20', endingValue: '19.99', investmentGain: '0', fees: '0', references: { USD: { rate: '1', availability: 'identity' }, USDC: { rate: '0.9999', availability: 'available' } } },
      components: [ev('USD'), ev('USDC')], jointSettlement: { status: 'unavailable', reason: 'cross_denomination_joint_settlement_unsupported' }, previewDigest: 'p' },
      [`portfolios/${P}/scenarios/denomination-scenarios`]: { id: U(14), name: 'Both', revision: 1 } }, log)
    const root = { kind: 'portfolio' as const, id: P }, comps = [{ baselineToken: 'a', input: { operations: [], funding: [], marks: [], rules: [], constraints: [], outcomes: [] } }]
    const d = await evaluateDenominations(root, comps, t)
    expect(d).toMatchObject({ currency: 'USD', endingValue: '19.99', jointSettlement: 'cross_denomination_joint_settlement_unsupported', rates: [{ asset: 'USD', rate: '1' }, { asset: 'USDC', rate: '0.9999' }] })
    expect(await saveBundle(root, 'Both', comps, d.digest!, t)).toMatchObject({ id: U(14) })
    expect(log.at(-1)?.body).toMatchObject({ name: 'Both', previewDigest: 'p' })
  })
})

describe('replay detail and lifecycle', () => {
  it('reads what was and wasn\u2019t constructed, keeping unknown values unavailable', () => {
    const d = readReplayDetail({ status: 'partial', effectiveRange: { from: '2026-11-20T00:00:00.000Z', through: '2026-12-07T00:00:00.000Z' },
      completeness: { missingOperations: [{ at: '2026-11-22T00:00:00.000Z', position: 'a', operation: 'entry:a', reason: 'missing_execution_reference' }], metrics: { starting: true, ending: false } },
      funding: { buckets: [{ id: 'pm', venue: 'polymarket', asset: 'USDC', capital: '500', closingCash: null, minimumKnownCash: '500', unknown: true }] },
      positions: [{ id: 'b', bucket: 'hl', identity: { instrumentId: U(1), provider: 'hyperliquid', outcome: 'yes' }, operations: [{ id: 'entry:b', type: 'buy', at: '2026-11-25T00:00:00.000Z', quantity: '100', price: '0.4', gross: '40', fee: null, feeAssumption: { mode: 'unknown' } }] }],
      history: [{ asOf: '2026-11-20T00:00:00.000Z', completeValue: '699.86', knownComponentsSubtotal: '699.86', drawdown: null }, { asOf: '2026-11-21T00:00:00.000Z', completeValue: null, knownComponentsSubtotal: '38.5' }],
      warnings: [{ code: 'unknown_hypothetical_fee', position: 'b', at: '2026-11-25T00:00:00.000Z' }] })
    expect(d.missing).toEqual([{ at: '2026-11-22T00:00:00.000Z', position: 'a', operation: 'entry:a', reason: 'missing_execution_reference' }])
    expect(d.metrics).toEqual({ starting: true, ending: false })
    expect(d.funding[0]).toMatchObject({ closingCash: null, minimumKnownCash: '500', unknown: true })
    expect(d.positions[0].operations[0]).toMatchObject({ fee: null, feeMode: 'unknown', gross: '40' })
    expect(d.history.map((h) => h.value)).toEqual([699.86, null])
  })
  it('renames with PATCH and deletes with DELETE at the confirmed revision', async () => {
    const C = U(20), R = U(21), log: { method: string; path: string; body: unknown }[] = []
    const t: typeof fetch = async (input, init) => {
      log.push({ method: init?.method ?? 'GET', path: String(input).replace('/scevia-local/v1/', ''), body: init?.body ? JSON.parse(String(init.body)) : undefined })
      return init?.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({ id: R, name: 'New', revision: 2, result: { summary: { currency: 'USD' } } })
    }
    expect(await renameReplay(C, R, 1, 'New', t)).toMatchObject({ name: 'New', revision: 2 })
    expect(log[0]).toMatchObject({ method: 'PATCH', body: { revision: 1, name: 'New' } })
    await deleteReplay(C, R, 2, t)
    expect(log[1]).toEqual({ method: 'DELETE', path: `simulations/${C}/replays/${R}?revision=2`, body: undefined })
  })
})

describe('source connection', () => {
  it('sends disconnect and reconnect as explicit actions', async () => {
    const log: { method: string; path: string; body: unknown }[] = []
    const t = fake({ [`portfolios/${U(1)}/tracking/accounts/${U(2)}`]: { status: 'disconnected' } }, log)
    expect(await setAccountConnection(U(1), U(2), 'disconnect', t)).toBe('disconnected')
    expect(log[0]).toMatchObject({ method: 'PATCH', body: { action: 'disconnect' } })
  })
})

describe('replays', () => {
  it('lists saved replays and keeps the backend’s comparability verdict', async () => {
    const C = U(1)
    const summary = { currency: 'USDC', starting: '100', ending: '110', investmentGain: '10', twr: '0.1', totalReturn: '0.1', maximumDrawdown: '0.02' }
    const t = fake({ [`simulations/${C}/replays`]: { items: [{ id: U(2), name: 'A', revision: 1, updatedAt: '2026-12-01T00:00:00Z' }] },
      [`simulations/${C}/replays/compare`]: { compatible: false, dimensions: { period: false, fees: true }, items: [{ id: U(2), name: 'A', summary, normalized: [] }, { id: U(3), name: 'B', summary, normalized: [] }] } })
    expect((await listReplays(C, t))[0]).toMatchObject({ name: 'A', revision: 1 })
    const c = await compareReplays(C, [U(2), U(3)], t)
    expect(c.compatible).toBe(false)
    expect(c.dimensions).toEqual({ period: false, fees: true })
    expect(c.items[0].summary.ending).toBe('110')
  })
})

describe('rate limits', () => {
  it('names a 429 as a rate limit, never as a calculation failure', () => {
    expect(classify(429, 'rate_limited')).toBe('rate_limited')
    expect(classify(500, 'internal')).toBe('backend')
  })
})
