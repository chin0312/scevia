import { describe, expect, it, vi } from 'vitest'
import { HyperliquidOutcomes } from '../src/providers/hyperliquid/outcomes.js'

describe('Hyperliquid outcome sources', () => {
  it('binds book and completed candles to a USDC BTC touch contract', async () => {
    const now = Date.now()
    const start = Math.floor(now / 3_600_000) * 3_600_000
    const deadline = new Date(now + 7 * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '') + '-0000'
    const outcome = { outcome: 120, name: 'template:priceTouch', venue: 'out', quoteToken: 'USDC',
      sideSpecs: [{ name: 'template:Yes' }, { name: 'template:No' }],
      description: 'perp:BTC|priceDescription:BTC-USDC perp mark|seconds:3|target:70000|time:' + deadline }
    const book = (coin: string, time: number) => ({ coin, time, levels: [[{ px: '0.2', sz: '1' }], [{ px: '0.3', sz: '2' }]] })
    const candle = { s: '#1200', i: '1h', t: start - 3_600_000, T: start - 1, c: '0.17', n: 2 }
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ outcomes: [outcome, { ...outcome, outcome: 121, quoteToken: 'OTHER' }] }))
      .mockResolvedValueOnce(Response.json(book('#1200', now - 500)))
      .mockResolvedValueOnce(Response.json(book('#1201', now - 130_000)))
      .mockResolvedValueOnce(Response.json([candle, { ...candle, t: start, T: start + 3_599_999 }]))
    const api = new HyperliquidOutcomes(transport)
    const signal = AbortSignal.timeout(1000)
    expect(await api.lookup('120', signal)).toMatchObject({ id: '120',
      quotes: [{ id: '#1200', price: '0.25', observedAt: new Date(now - 500), asset: 'USDC' }] })
    expect(await api.history('#1200', start - 7_200_000, now, signal)).toEqual([{ at: new Date(start - 1).toISOString(), price: '0.17' }])
    expect(transport).toHaveBeenCalledTimes(4)
  })
})

describe('Hyperliquid outcome catalog', () => {
  const sides = [{ name: 'Yes' }, { name: 'No' }]
  const meta = {
    outcomes: [
      { outcome: 58379, name: 'template:priceTouch', venue: 'out', quoteToken: 'USDC', sideSpecs: [{ name: 'template:Yes' }, { name: 'template:No' }],
        description: 'perp:BTC|priceDescription:BTC-USDC perp mark|seconds:3|target:55000|time:20270101-0000' },
      { outcome: 11491, name: 'template fallback', venue: 'out', quoteToken: 'USDC', sideSpecs: sides, description: 'other' },
      { outcome: 11492, name: 'template:sportsTournamentParticipant', venue: 'out', quoteToken: 'USDC', sideSpecs: sides, description: 'participant:Oklahoma City Thunder' },
      { outcome: 11493, name: 'template:sportsTournamentParticipant', venue: 'out', quoteToken: 'USDC', sideSpecs: sides, description: 'participant:San Antonio Spurs' },
      { outcome: 11494, name: 'template:sportsTournamentParticipant', venue: 'out', quoteToken: 'USDC', sideSpecs: sides, description: 'participant:Boston Celtics' },
      { outcome: 19987, name: 'template fallback', venue: 'out', quoteToken: 'USDC', sideSpecs: sides, description: 'other' },
      { outcome: 19988, name: 'template:policyRateNoChange', venue: 'out', quoteToken: 'USDC', sideSpecs: sides, description: '' },
      { outcome: 19989, name: 'template:policyRateDecrease', venue: 'out', quoteToken: 'USDC', sideSpecs: sides, description: '' },
      { outcome: 70000, name: 'template:binaryPrice', venue: 'out', quoteToken: 'USDC', sideSpecs: sides, description: 'x' },
    ],
    questions: [
      { question: 430, name: 'template:sportsTournamentWinner', fallbackOutcome: 11491, namedOutcomes: [11492, 11493, 11494], settledNamedOutcomes: [11494],
        description: 'competition:NBA |officialSource:National Basketball Association|resolutionDeadline:20270630-2359|season:2026/2027|sport:Basketball' },
      { question: 545, name: 'template:policyRateDecision', fallbackOutcome: 19987, namedOutcomes: [19988, 19989],
        description: 'decisionDeadline:20270127-1900|decisionLabel:January 2027|institution:Federal Open Market Committee|officialSource:Federal Open Market Committee|policyMeasure:the upper bound|scheduledDecision:20270127-1900' },
    ],
  }

  it('lists questions as events with their named outcomes, and standalone touches as their own events', async () => {
    const { hyperliquidCatalog } = await import('../src/providers/hyperliquid/outcomes.js')
    const rows = hyperliquidCatalog(meta)
    const byId = new Map(rows.map((row) => [row.id, row]))
    // Fallbacks, settled outcomes and unsupported templates are not markets.
    expect([...byId.keys()].sort()).toEqual(['11492', '11493', '19988', '19989', '58379'])
    expect(byId.get('11492')).toMatchObject({ eventId: 'q430', eventName: '2026/2027 NBA winner', title: 'Oklahoma City Thunder',
      family: 'tournament_winner', resolvesAt: new Date('2027-06-30T23:59:00.000Z'),
      link: 'https://app.hyperliquid.xyz/outcomes/out:20262027-nba-winner-oklahoma-city-thunder-yes',
      eventLink: 'https://app.hyperliquid.xyz/outcomes/out:20262027-nba-winner-oklahoma-city-thunder-yes' })
    // Every named outcome of a question shares the event's rules, so registering one never rewrites another's.
    expect(byId.get('11493')?.rules).toBe(byId.get('11492')?.rules)
    expect(byId.get('11492')?.rules).not.toContain('participant:')
    expect(byId.get('11493')?.link).toBe('https://app.hyperliquid.xyz/outcomes/out:20262027-nba-winner-san-antonio-spurs-yes')
    expect(byId.get('19988')).toMatchObject({ eventId: 'q545', eventName: 'Federal Open Market Committee January 2027 rate decision', title: 'No change',
      link: 'https://app.hyperliquid.xyz/outcomes/out:federal-open-market-committee-january-2027-rate-decision-no-change-yes' })
    expect(byId.get('58379')).toMatchObject({ eventId: '58379', title: 'BTC touches 55,000 by Jan 1, 2027', underlying: 'BTC', threshold: '55000',
      // The rule identity is unchanged for an outcome registered before official names were used.
      rules: 'BTC-USDC perpetual mark touches 55000 for 3 seconds by 2027-01-01T00:00:00.000Z',
      link: 'https://app.hyperliquid.xyz/outcomes/out:btc-touches-55000-by-jan-1-at-1200-am-utc-yes' })
  })

  it('lists every account-held outcome, including settled, fallback and contest outcomes, with its named sides', async () => {
    const { hyperliquidAccountCatalog } = await import('../src/providers/hyperliquid/outcomes.js')
    const contest = { outcome: 80000, name: 'template:sportsContestWinner', venue: 'skew', quoteToken: 'USDC',
      sideSpecs: [{ name: 'template:{shortNameA}' }, { name: 'template:{shortNameB}' }],
      description: 'competition:NBA|participantA:New Orleans Pelicans|participantB:New York Knicks|resolutionDeadline:20270317-0100|shortNameA:NOP|shortNameB:NYK' }
    const rows = hyperliquidAccountCatalog({ ...meta, outcomes: [...meta.outcomes, contest] })
    const byId = new Map(rows.map((row) => [row.id, row]))
    // The reviewed markets are kept as they are; settled and fallback outcomes a wallet may still hold are added.
    expect(byId.get('11492')).toMatchObject({ eventId: 'q430', title: 'Oklahoma City Thunder' })
    expect(byId.get('11494')).toMatchObject({ eventId: 'q430', title: 'Boston Celtics' })
    expect(byId.get('11491')).toMatchObject({ eventId: 'q430', title: 'Other' })
    expect(byId.get('80000')).toMatchObject({ title: 'New Orleans Pelicans vs New York Knicks', sides: ['NOP', 'NYK'],
      outcomes: [{ id: '#800000', side: 'yes' }, { id: '#800001', side: 'no' }] })
    // A template it can't name stays out rather than getting a made-up title.
    expect(byId.has('70000')).toBe(false)
  })
})
