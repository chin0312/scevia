import { z } from 'zod'
import { token2022Program } from './market-data.js'

const mainnetGenesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
const splToken = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
export const solanaUsdcMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const address = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)
const mintAccount = z.object({ context: z.object({ slot: z.number().int().positive() }),
  value: z.object({ owner: address, executable: z.literal(false), data: z.object({
    parsed: z.object({ type: z.literal('mint'), info: z.object({ decimals: z.literal(6), isInitialized: z.literal(true) }) }),
  }) }).nullable() })

export class HeliusMintVerifier {
  constructor(private readonly key: string, private readonly transport = fetch) {}

  private async call(method: 'getGenesisHash' | 'getAccountInfo', params: unknown[], signal: AbortSignal) {
    try {
      const response = await this.transport('https://mainnet.helius-rpc.com/?' + new URLSearchParams({ 'api-key': this.key }), {
        method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
      if (!response.ok || !response.body) throw new Error('invalid_response')
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let bytes = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          bytes += value.byteLength
          if (bytes > 16_000) throw new Error('response_size')
          chunks.push(value)
        }
      } finally { void reader.cancel().catch(() => undefined) }
      return z.object({ jsonrpc: z.literal('2.0'), id: z.literal(1), result: z.unknown() })
        .parse(JSON.parse(Buffer.concat(chunks).toString('utf8'))).result
    } catch { throw new Error('helius_read_unavailable') }
  }

  async verify(outcomeMints: readonly string[], signal: AbortSignal) {
    if (outcomeMints.length > 2 || new Set(outcomeMints).size !== outcomeMints.length
      || outcomeMints.some((mint) => mint === solanaUsdcMint || !address.safeParse(mint).success)) throw new Error('solana_mint_scope')
    if (await this.call('getGenesisHash', [], signal) !== mainnetGenesis) throw new Error('solana_mainnet_unverified')
    const verified = []
    for (const mint of [solanaUsdcMint, ...outcomeMints]) {
      const raw = await this.call('getAccountInfo', [mint, { commitment: 'finalized', encoding: 'jsonParsed' }], signal)
      const { context, value } = mintAccount.parse(raw)
      const expected = mint === solanaUsdcMint ? splToken : token2022Program
      if (value?.owner !== expected) throw new Error('solana_mint_unverified')
      verified.push({ mint, program: value.owner, decimals: value.data.parsed.info.decimals, finalizedSlot: context.slot })
    }
    return verified
  }
}
