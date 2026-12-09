import { expect, it } from 'vitest'
import type { LiveScope } from '../../data/liveWorkspace'
import { platformCounts } from './common'

const row = (venue: string, lifecycle: string) => ({ venue, lifecycle })
const scope = (rows: { venue: string; lifecycle: string }[] | null) =>
  ({ exposure: rows ? { ok: true, value: { instruments: rows } } : { ok: false, kind: 'unavailable', code: 'x' } }) as unknown as LiveScope

it('counts open positions per platform from the whole portfolio until a platform is selected', () => {
  const whole = [scope([row('polymarket', 'open'), row('hyperliquid', 'open'), row('hyperliquid', 'closed')]), scope([row('kalshi', 'open')])]
  const deferred = { scopes: [scope(null)], venue: '' }
  const live = { scopes: whole, venues: ['polymarket', 'hyperliquid', 'kalshi'].map((venue) => ({ ...deferred, venue })) }
  expect(platformCounts(live as never, ['polymarket', 'kalshi', 'hyperliquid'])).toEqual({ All: 3, Polymarket: 1, Kalshi: 1, Hyperliquid: 1 })
})

it('prefers a loaded platform\'s own scopes, and leaves an unknown count unknown rather than zero', () => {
  const live = { scopes: [scope(null)], venues: [{ venue: 'kalshi', scopes: [scope([row('kalshi', 'open'), row('kalshi', 'open')])] }, { venue: 'polymarket', scopes: [scope(null)] }] }
  expect(platformCounts(live as never, ['polymarket', 'kalshi'])).toEqual({ All: undefined, Polymarket: undefined, Kalshi: 2 })
})
