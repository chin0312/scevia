import { z } from 'zod'
import { jupiterForecastId, token2022Program } from './market-data.js'

const mainnetGenesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
const splToken = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
export const solanaUsdcMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const solanaAddress = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)
const mintAccount = z.object({ context: z.object({ slot: z.number().int().positive() }),
  value: z.object({ owner: solanaAddress, executable: z.literal(false), data: z.object({
    parsed: z.object({ type: z.literal('mint'), info: z.object({ decimals: z.number().int().min(0).max(255), isInitialized: z.literal(true) }) }),
  }) }).nullable() })

const archiveCursor = z.string().regex(/^\d{1,16}:\d{1,10}$/)
const archiveCandidate = z.object({
  signature: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/),
  slot: z.number().int().safe().positive(),
  blockTime: z.number().int().positive().max(4_102_444_800).nullable(),
  confirmationStatus: z.literal('finalized'),
})

export class HeliusMintVerifier {
  constructor(private readonly key: string, private readonly transport = fetch) {}

  private async call(method: 'getGenesisHash' | 'getAccountInfo' | 'getTokenAccountsByOwner' | 'getTransactionsForAddress', params: unknown[], signal: AbortSignal) {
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
          if (bytes > (method === 'getTokenAccountsByOwner' ? 512_000 : 16_000)) throw new Error('response_size')
          chunks.push(value)
        }
      } finally { void reader.cancel().catch(() => undefined) }
      return z.object({ jsonrpc: z.literal('2.0'), id: z.literal(1), result: z.unknown() })
        .parse(JSON.parse(Buffer.concat(chunks).toString('utf8'))).result
    } catch { throw new Error('helius_read_unavailable') }
  }

  async forecastArchive(eventId: string, from: Date, through: Date, cursor: string | undefined, signal: AbortSignal) {
    const gte = Math.ceil(from.getTime() / 1000)
    const lte = Math.floor(through.getTime() / 1000)
    if (!jupiterForecastId.test(eventId) || !Number.isSafeInteger(gte) || !Number.isSafeInteger(lte)
      || gte <= 0 || lte < gte || lte * 1000 > Date.now() || lte - gte > 7 * 86_400
      || cursor && !archiveCursor.safeParse(cursor).success) throw new Error('solana_archive_scope')
    if (await this.call('getGenesisHash', [], signal) !== mainnetGenesis) throw new Error('solana_mainnet_unverified')
    const address = eventId.slice('BISON-'.length)
    const limit = 10
    const response = z.object({ data: z.array(archiveCandidate).max(limit), paginationToken: archiveCursor.nullish() })
      .parse(await this.call('getTransactionsForAddress', [address, {
        commitment: 'finalized', transactionDetails: 'signatures', sortOrder: 'desc', limit,
        filters: { status: 'succeeded', blockTime: { gte, lte } }, ...(cursor ? { paginationToken: cursor } : {}),
      }], signal))
    if (cursor && cursor === response.paginationToken
      || new Set(response.data.map((row) => row.signature)).size !== response.data.length
      || response.data.some((row) => row.blockTime === null || row.blockTime < gte || row.blockTime > lte)) {
      throw new Error('solana_archive_invalid')
    }
    return { eventId, address, candidates: response.data, nextCursor: response.paginationToken ?? null,
      retrievedAt: new Date().toISOString(), source: 'helius_solana_finalized_address_history',
      evidence: 'transaction_candidates' as const, executionPrices: 'unavailable' as const }
  }

  async inventory(owner: string, signal: AbortSignal) {
    if (!solanaAddress.safeParse(owner).success || /^1+$/.test(owner)) throw new Error('solana_wallet_invalid')
    if (await this.call('getGenesisHash', [], signal) !== mainnetGenesis) throw new Error('solana_mainnet_unverified')
    const raw = await this.call('getTokenAccountsByOwner',
      [owner, { programId: token2022Program }, { commitment: 'finalized', encoding: 'jsonParsed' }], signal)
    const response = z.object({
      context: z.object({ slot: z.number().int().positive() }),
      value: z.array(z.object({ pubkey: solanaAddress, account: z.object({ owner: z.literal(token2022Program),
        executable: z.literal(false), data: z.object({ parsed: z.object({ type: z.literal('account'), info: z.object({
          owner: z.literal(owner), mint: solanaAddress, tokenAmount: z.object({
            amount: z.string().regex(/^\d{1,20}$/), decimals: z.number().int().min(0).max(255),
          }),
        }) }) }) }) })).max(512),
    }).parse(raw)
    if (new Set(response.value.map((item) => item.pubkey)).size !== response.value.length) throw new Error('solana_duplicate_token_account')
    return { slot: response.context.slot, retrievedAt: new Date().toISOString(),
      accounts: response.value.map((item) => item.account.data.parsed.info) }
  }

  async verify(outcomeMints: readonly string[], signal: AbortSignal, scope: 'forecast' | 'tokenized_kalshi' = 'forecast') {
    if (outcomeMints.length > 2 || new Set(outcomeMints).size !== outcomeMints.length
      || outcomeMints.some((mint) => mint === solanaUsdcMint || !solanaAddress.safeParse(mint).success)) throw new Error('solana_mint_scope')
    if (await this.call('getGenesisHash', [], signal) !== mainnetGenesis) throw new Error('solana_mainnet_unverified')
    const verified = []
    for (const mint of [solanaUsdcMint, ...outcomeMints]) {
      const raw = await this.call('getAccountInfo', [mint, { commitment: 'finalized', encoding: 'jsonParsed' }], signal)
      const { context, value } = mintAccount.parse(raw)
      const expected = mint === solanaUsdcMint ? splToken : token2022Program
      if (value?.owner !== expected || (scope === 'forecast' || mint === solanaUsdcMint)
        && value.data.parsed.info.decimals !== 6) throw new Error('solana_mint_unverified')
      verified.push({ mint, program: value.owner, decimals: value.data.parsed.info.decimals, finalizedSlot: context.slot })
    }
    return verified
  }
}
