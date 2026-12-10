/* Mirrors backend `providers/solana/public-key.ts`, so an address the backend would refuse is caught before anything
   (a first portfolio) is created.
   A Solana wallet address is the base58 encoding of a 32-byte ed25519 public key. Program-derived addresses (token
   accounts, program state) are deliberately off the curve and can't own a wallet's positions, so a tracked wallet must
   decode to exactly 32 bytes that decompress to a point on the curve. No dependency: base58 and the curve check
   (RFC 8032 §5.1.3) are small. */
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const P = 2n ** 255n - 19n
const D = (-121665n * inverse(121666n)) % P + P

function pow(base: bigint, exp: bigint): bigint {
  let result = 1n, b = ((base % P) + P) % P, e = exp
  while (e > 0n) { if (e & 1n) result = result * b % P; b = b * b % P; e >>= 1n }
  return result
}
function inverse(x: bigint) { return pow(x, P - 2n) }

/** The decoded bytes, or null when the text isn't base58. */
export function base58Decode(text: string): Uint8Array | null {
  if (!text || text.length > 64) return null
  let value = 0n
  for (const char of text) {
    const digit = ALPHABET.indexOf(char)
    if (digit < 0) return null
    value = value * 58n + BigInt(digit)
  }
  const bytes: number[] = []
  while (value > 0n) { bytes.unshift(Number(value & 0xffn)); value >>= 8n }
  for (const char of text) { if (char !== '1') break; bytes.unshift(0) }
  return Uint8Array.from(bytes)
}

/** Whether 32 bytes are a valid compressed ed25519 point (a key a wallet can sign with). */
export function onCurve(bytes: Uint8Array): boolean {
  if (bytes.length !== 32) return false
  let y = 0n
  for (let i = 31; i >= 0; i -= 1) y = (y << 8n) | BigInt(bytes[i]! & (i === 31 ? 0x7f : 0xff))
  if (y >= P) return false
  const sign = (bytes[31]! >> 7) & 1
  const y2 = y * y % P
  const u = (y2 - 1n + P) % P, v = (D * y2 + 1n) % P
  // x = u v^3 (u v^7)^((p-5)/8); then x² v must equal ±u.
  let x = u * pow(v, 3n) % P * pow(u * pow(v, 7n), (P - 5n) / 8n) % P
  const vx2 = v * x % P * x % P
  if (vx2 !== u) {
    if (vx2 !== (P - u) % P) return false
    x = x * pow(2n, (P - 1n) / 4n) % P
  }
  return !(x === 0n && sign === 1)
}

/** A Solana wallet (an on-curve public key), not a program-derived or malformed address. */
export function isSolanaWallet(address: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return false
  const bytes = base58Decode(address)
  return bytes !== null && bytes.length === 32 && onCurve(bytes)
}
