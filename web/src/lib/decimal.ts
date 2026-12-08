/* Exact decimal strings for user-entered financial inputs. Values a user types (quantity, price, amount, fee) are kept
   as the exact strings they entered and validated against the backend's accepted range (up to 20 integer digits and
   18 fractional digits, non-negative). The few derived previews shown before saving (quantity × price, amount ÷
   quantity) use scaled integers, never floating point. They are previews only: the backend computes every committed
   financial effect. */

export const MAX_INT = 20, MAX_DP = 18
const SCALE = 10n ** BigInt(MAX_DP)

export type Parsed = { ok: true; text: string } | { ok: false; empty: boolean; reason?: 'format' | 'too-precise' | 'too-large' }

/** A typed non-negative decimal. Thousands separators are accepted; leading zeros are removed; the fraction is kept
 *  exactly as typed (no rounding). */
export function parseDecimal(raw: string, dp = MAX_DP, intDigits = MAX_INT): Parsed {
  const t = raw.trim().replace(/,(?=\d{3}(\D|$))/g, '')
  if (!t) return { ok: false, empty: true }
  const m = /^(\d+)(?:\.(\d+))?$/.exec(t) ?? /^()\.(\d+)$/.exec(t)
  if (!m) return { ok: false, empty: false, reason: 'format' }
  const int = (m[1] || '0').replace(/^0+(?=\d)/, ''), frac = m[2] ?? ''
  if (frac.length > dp) return { ok: false, empty: false, reason: 'too-precise' }
  if (int.length > intDigits) return { ok: false, empty: false, reason: 'too-large' }
  return { ok: true, text: frac ? `${int}.${frac}` : int }
}

/** Scaled integer (× 10^18) of a canonical decimal string. */
export function toScaled(text: string): bigint {
  const negative = text.startsWith('-')
  const [i, f = ''] = (negative ? text.slice(1) : text).split('.')
  const magnitude = BigInt(i || '0') * SCALE + BigInt(f.padEnd(MAX_DP, '0').slice(0, MAX_DP))
  return negative ? -magnitude : magnitude
}
/** Canonical decimal string of a scaled integer, trailing zeros removed. */
export function fromScaled(v: bigint): string {
  const neg = v < 0n, a = neg ? -v : v
  const i = a / SCALE, f = (a % SCALE).toString().padStart(MAX_DP, '0').replace(/0+$/, '')
  return `${neg ? '-' : ''}${i}${f ? '.' + f : ''}`
}
export const isZero = (t: string) => toScaled(t) === 0n
export const cmp = (a: string, b: string) => { const x = toScaled(a), y = toScaled(b); return x < y ? -1 : x > y ? 1 : 0 }
/** a × b, rounded half-even to 18 places (exact for ordinary entries). */
/** Exact sum of two decimal strings. */
export const add = (a: string, b: string) => fromScaled(toScaled(a) + toScaled(b))
export function mul(a: string, b: string): string { return fromScaled(divRound(toScaled(a) * toScaled(b), SCALE)) }
/** a ÷ b, rounded half-even to 18 places; null when b is zero. */
export function div(a: string, b: string): string | null { const d = toScaled(b); return d === 0n ? null : fromScaled(divRound(toScaled(a) * SCALE, d)) }
function divRound(n: bigint, d: bigint): bigint {
  const q = n / d, r = n % d, twice = 2n * (r < 0n ? -r : r)
  if (twice < d) return q
  if (twice > d || q % 2n !== 0n) return q + (n < 0n !== d < 0n ? -1n : 1n)
  return q
}
/** Whether a ÷ b terminates within 18 places (so a price derived from an amount reproduces it exactly). */
export function divides(a: string, b: string): boolean { const d = toScaled(b); return d !== 0n && (toScaled(a) * SCALE) % d === 0n }
