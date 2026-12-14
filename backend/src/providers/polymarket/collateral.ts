import { z } from 'zod'
import { ProviderAdapterError } from '../adapter.js'
import { normalizedRecordSchema } from '../../domain/model.js'

export const polygonPusd = '0xc011a7e12a19f7b1f670d46f03b03f3342e82dfb'
// CTF Exchange V2 deployments documented by Polymarket. Other exchange generations use different events.
export const polygonCtfV2 = new Set(['0xe111180000d2663c0091e4f400237545b87b996b', '0xe2222d279d744050d28e00520010520000310f59'])
const orderFilled = '0xd543adfd945773f1a62f74f0ee55a5e3b9b1a28262980ba90b1a89f2ea84d8ee'
// CTF Exchange V1 and NegRisk CTF Exchange V1 (USDC.e collateral), documented by Polymarket, and their
// `OrderFilled(bytes32 indexed orderHash, address indexed maker, address indexed taker, uint256 makerAssetId,
// uint256 takerAssetId, uint256 makerAmountFilled, uint256 takerAmountFilled, uint256 fee)` event.
export const polygonCtfV1 = new Set(['0x4bfb41d5b3570defd03c39a9a4d8de6bd8b8982e', '0xc5d563a36ae78145c45a50134d48a1215220f80a'])
const orderFilledV1 = '0xd0a08e8c493f9c94f29311604c9de1b4e8c8d4c06bd0c789af57f2d65bfec0f6'
const indexedAddress = /^0x0{24}[0-9a-f]{40}$/i
const word = z.string().regex(/^0x[0-9a-f]{64}$/i)
const quantity = z.string().regex(/^0x[0-9a-f]{1,16}$/i)
const address = /^0x[0-9a-f]{40}$/i

/* Public RPC endpoints throttle bursts. Requests to one endpoint run a few at a time and start a little apart, and a
   throttled answer (429) waits and tries again, bounded and abort-aware. */
const RPC_CONCURRENCY = 4
const RPC_SPACING_MS = 60
const RPC_THROTTLE_RETRIES = 3

const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) { reject(new ProviderAdapterError('polymarket_polygon_transport_failed', true)); return }
  const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve() }, ms)
  const stop = () => { clearTimeout(timer); reject(new ProviderAdapterError('polymarket_polygon_transport_failed', true)) }
  signal.addEventListener('abort', stop, { once: true })
})

class EndpointPacer {
  private active = 0
  private nextStart = 0
  private readonly waiting: (() => void)[] = []

  async run<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
    if (this.active >= RPC_CONCURRENCY) {
      await new Promise<void>((resolve, reject) => {
        const entry = () => { signal.removeEventListener('abort', stop); resolve() }
        const stop = () => { const index = this.waiting.indexOf(entry); if (index >= 0) this.waiting.splice(index, 1)
          reject(new ProviderAdapterError('polymarket_polygon_transport_failed', true)) }
        this.waiting.push(entry)
        signal.addEventListener('abort', stop, { once: true })
      })
    } else this.active += 1
    try {
      const now = Date.now()
      const wait = Math.max(0, this.nextStart - now)
      this.nextStart = Math.max(now, this.nextStart) + RPC_SPACING_MS
      if (wait) await pause(wait, signal)
      return await task()
    } finally {
      const next = this.waiting.shift()
      if (next) next(); else this.active -= 1
    }
  }
}
const pacers = new Map<string, EndpointPacer>()

export class PolymarketCollateralReader {
  private readonly pacer: EndpointPacer

  constructor(private readonly endpoint: URL, private readonly transport: typeof fetch = fetch) {
    this.pacer = pacers.get(endpoint.origin) ?? new EndpointPacer()
    pacers.set(endpoint.origin, this.pacer)
  }

  /** One paced POST to the endpoint; a throttled answer is retried after its `Retry-After` (or a short backoff). */
  private async post(body: string, signal: AbortSignal): Promise<Response> {
    for (let attempt = 0; ; attempt += 1) {
      let response: Response
      try {
        response = await this.pacer.run(signal, () => this.transport(this.endpoint, { method: 'POST', redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), headers: { 'Content-Type': 'application/json' }, body }))
      } catch {
        throw new ProviderAdapterError('polymarket_polygon_transport_failed', true)
      }
      if (response.status !== 429 || attempt >= RPC_THROTTLE_RETRIES) return response
      void response.body?.cancel().catch(() => {})
      const after = Number(response.headers.get('retry-after'))
      await pause(Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 5000) : 400 * 2 ** attempt, signal)
    }
  }

  /** One bounded JSON-RPC read against the configured Polygon endpoint (read methods only). */
  async read(method: 'eth_chainId' | 'eth_getBlockByNumber' | 'eth_getTransactionReceipt' | 'eth_call' | 'eth_getLogs', params: unknown[], signal: AbortSignal,
    maxBytes = 64_000) {
    const response = await this.post(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal)
    if (!response.ok || !response.body) {
      void response.body?.cancel().catch(() => {})
      throw new ProviderAdapterError('polymarket_polygon_response_unavailable', response.status === 429 || response.status >= 500)
    }
    const reader = response.body.getReader()
    try {
      const chunks: Uint8Array[] = []
      let size = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > maxBytes) throw new Error('response size')
        chunks.push(value)
      }
      const body = JSON.parse(Buffer.concat(chunks, size).toString('utf8')) as unknown
      const failure = z.object({ error: z.object({ code: z.number(), message: z.string() }).passthrough() }).safeParse(body)
      // A reverted call is an answer (the function or contract didn't exist at that block), unlike other errors.
      if (method === 'eth_call' && failure.success && (failure.data.error.code === 3 || /revert/i.test(failure.data.error.message))) {
        throw new ProviderAdapterError('polymarket_polygon_call_reverted', false)
      }
      return z.object({ jsonrpc: z.literal('2.0'), id: z.literal(1), result: z.unknown(), error: z.never().optional() }).parse(body).result
    } catch (error) {
      if (error instanceof ProviderAdapterError) throw error
      throw new ProviderAdapterError('polymarket_polygon_invalid_response', false)
    } finally {
      void reader.cancel().catch(() => {})
    }
  }

  async transferEvidence(wallet: string, transaction: string, signal: AbortSignal) {
    if (!address.test(wallet) || !word.safeParse(transaction).success) {
      throw new ProviderAdapterError('polymarket_polygon_invalid_evidence_scope', false)
    }
    const blockSchema = z.object({ hash: word, number: quantity, timestamp: quantity })
    const chain = quantity.safeParse(await this.read('eth_chainId', [], signal))
    if (!chain.success || BigInt(chain.data) !== 137n) throw new ProviderAdapterError('polymarket_polygon_chain_mismatch', false)
    const finalized = blockSchema.parse(await this.read('eth_getBlockByNumber', ['finalized', false], signal))
    const receipt = z.object({ transactionHash: word, blockNumber: quantity, blockHash: word, status: quantity,
      logs: z.array(z.object({ address: z.string(), topics: z.array(word).max(4), data: z.string(),
        logIndex: quantity, removed: z.boolean().optional() })).max(400),
    }).parse(await this.read('eth_getTransactionReceipt', [transaction], signal))
    if (receipt.transactionHash.toLowerCase() !== transaction.toLowerCase() || BigInt(receipt.blockNumber) > BigInt(finalized.number)
      || BigInt(receipt.status) !== 1n) throw new ProviderAdapterError('polymarket_polygon_receipt_unverified', false)
    const canonical = blockSchema.parse(await this.read('eth_getBlockByNumber', [receipt.blockNumber, false], signal))
    if (canonical.hash.toLowerCase() !== receipt.blockHash.toLowerCase() || BigInt(canonical.number) !== BigInt(receipt.blockNumber)) {
      throw new ProviderAdapterError('polymarket_polygon_receipt_unverified', false)
    }
    const blockReference = { blockHash: canonical.hash, requireCanonical: true }
    const decimals = word.parse(await this.read('eth_call', [{ to: polygonPusd, data: '0x313ce567' }, blockReference], signal))
    if (BigInt(decimals) !== 6n) throw new ProviderAdapterError('polymarket_pusd_decimals_mismatch', false)
    const normalizedWallet = wallet.toLowerCase()
    const transferEvent = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
    const observedAt = blockTime(canonical.timestamp)
    const items = receipt.logs.flatMap((log) => {
      if (log.removed || log.address.toLowerCase() !== polygonPusd || log.topics.length !== 3
        || log.topics[0]?.toLowerCase() !== transferEvent || !word.safeParse(log.data).success) return []
      if (!indexedAddress.test(log.topics[1]!) || !indexedAddress.test(log.topics[2]!)) return []
      const from = '0x' + log.topics[1]!.slice(-40).toLowerCase()
      const to = '0x' + log.topics[2]!.slice(-40).toLowerCase()
      if (from !== normalizedWallet && to !== normalizedWallet) return []
      const logIndex = BigInt(log.logIndex).toString()
      return [{ id: ['137', polygonPusd, receipt.transactionHash.toLowerCase(), logIndex].join(':'),
        logIndex, from, to, amount: pusdAmount(BigInt(log.data)), asset: 'PUSD' as const, classification: 'unresolved_transfer' as const }]
    })
    const fills = receipt.logs.flatMap((log) => {
      const exchange = log.address.toLowerCase()
      if (log.removed || !polygonCtfV2.has(exchange) || log.topics.length !== 4 || log.topics[0]?.toLowerCase() !== orderFilled
        || !indexedAddress.test(log.topics[2]!) || '0x' + log.topics[2]!.slice(-40).toLowerCase() !== normalizedWallet
        || !/^0x[0-9a-f]{448}$/i.test(log.data)) return []
      const words = log.data.slice(2).match(/.{64}/g)!.map((value) => BigInt('0x' + value))
      const [side, token, makerAmount, takerAmount, fee] = words as [bigint, bigint, bigint, bigint, bigint]
      if ((side !== 0n && side !== 1n) || token === 0n || makerAmount === 0n || takerAmount === 0n) return []
      const buy = side === 0n
      const gross = buy ? makerAmount : takerAmount
      if (!buy && fee > gross) return []
      const logIndex = BigInt(log.logIndex).toString()
      return [{ id: ['137', exchange, receipt.transactionHash.toLowerCase(), logIndex].join(':'),
        exchange, logIndex, orderHash: log.topics[1]!, instrument: token.toString(), side: buy ? 'buy' as const : 'sell' as const,
        grossCollateral: pusdAmount(gross), quantity: pusdAmount(buy ? takerAmount : makerAmount),
        fee: pusdAmount(fee), asset: 'PUSD' as const, classification: 'ctf_v2_order_fill' as const }]
    })
    const ids = [...items, ...fills].map((item) => item.id)
    if (new Set(ids).size !== ids.length) {
      throw new ProviderAdapterError('polymarket_polygon_duplicate_log', false)
    }
    return { chainId: 137, wallet: normalizedWallet, contract: polygonPusd,
      transactionHash: receipt.transactionHash, blockHash: canonical.hash, blockNumber: canonical.number, observedAt, items, fills }
  }

  /** The latest finalized Polygon block, after confirming the endpoint serves chain 137. */
  async finalizedBlock(signal: AbortSignal) {
    const chain = quantity.safeParse(await this.read('eth_chainId', [], signal))
    if (!chain.success || BigInt(chain.data) !== 137n) throw new ProviderAdapterError('polymarket_polygon_chain_mismatch', false)
    const block = z.object({ hash: word, number: quantity }).parse(await this.read('eth_getBlockByNumber', ['finalized', false], signal))
    return { hash: block.hash.toLowerCase(), number: BigInt(block.number) }
  }

  /**
   * The wallet's own order fills in one transaction, from its receipt in a finalized, canonical block: every
   * `OrderFilled` log of a documented CTF exchange (V1 or V2) whose maker is the wallet. That is the wallet's side of
   * each of its orders, whether it was the resting or the taking order. Amounts are in collateral and share base units
   * (6 decimals). `not_finalized` means a later read can still verify it; `failed` means the transaction can't be.
   */
  async orderFillEvidence(wallet: string, transaction: string, finalized: { number: bigint }, signal: AbortSignal): Promise<OrderFillEvidence> {
    checkScope(wallet, [transaction])
    const receipt = decodeOrderFills(wallet, transaction, await this.read('eth_getTransactionReceipt', [transaction], signal, 2_000_000), finalized)
    if (receipt.status !== 'pending_block') return receipt
    const block = blockSchema.parse(await this.read('eth_getBlockByNumber', [receipt.blockNumber, false], signal))
    return confirmBlock(receipt, block.hash)
  }

  /** `orderFillEvidence` for many transactions in two JSON-RPC batch requests (receipts, then their blocks). Throws
   *  when the endpoint doesn't answer the batch in full, so the caller can read them one at a time instead. */
  async orderFillEvidenceBatch(wallet: string, transactions: string[], finalized: { number: bigint }, signal: AbortSignal) {
    checkScope(wallet, transactions)
    const receipts = await this.readBatch(transactions.map((hash) => ['eth_getTransactionReceipt', [hash]] as const), signal)
    const decoded = transactions.map((hash, index) => decodeOrderFills(wallet, hash, receipts[index], finalized))
    const blocks = [...new Set(decoded.flatMap((item) => item.status === 'pending_block' ? [item.blockNumber] : []))]
    const hashes = new Map((blocks.length ? await this.readBatch(blocks.map((number) => ['eth_getBlockByNumber', [number, false]] as const), signal) : [])
      .map((raw, index) => [blocks[index]!, blockSchema.parse(raw).hash] as const))
    return new Map(transactions.map((hash, index) => {
      const item = decoded[index]!
      return [hash, item.status === 'pending_block' ? confirmBlock(item, hashes.get(item.blockNumber)!) : item] as const
    }))
  }

  private async readBatch(calls: readonly (readonly ['eth_getTransactionReceipt' | 'eth_getBlockByNumber', unknown[]])[], signal: AbortSignal) {
    const response = await this.post(JSON.stringify(calls.map(([method, params], index) => ({ jsonrpc: '2.0', id: index + 1, method, params }))), signal)
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      throw new ProviderAdapterError('polymarket_polygon_batch_unavailable', true)
    }
    const text = await response.text()
    if (text.length > 8_000_000) throw new ProviderAdapterError('polymarket_polygon_invalid_response', false)
    const parsed = z.array(z.object({ jsonrpc: z.literal('2.0'), id: z.number().int(), result: z.unknown(), error: z.never().optional() }))
      .safeParse((() => { try { return JSON.parse(text) } catch { return null } })())
    const byId = new Map(parsed.success ? parsed.data.map((item) => [item.id, item.result] as const) : [])
    if (!parsed.success || byId.size !== calls.length || calls.some((_, index) => !byId.has(index + 1))) {
      throw new ProviderAdapterError('polymarket_polygon_batch_unavailable', true)
    }
    return calls.map((_, index) => byId.get(index + 1))
  }

  async standardCtfResolution(condition: string, positions: readonly string[], signal: AbortSignal) {
    if (!word.safeParse(condition).success || positions.length !== 2 || new Set(positions).size !== 2
      || positions.some((token) => !/^\d{1,78}$/.test(token))) return null
    const chain = quantity.parse(await this.read('eth_chainId', [], signal))
    if (BigInt(chain) !== 137n) throw new ProviderAdapterError('polymarket_polygon_chain_mismatch', false)
    const block = z.object({ hash: word, number: quantity, timestamp: quantity })
      .parse(await this.read('eth_getBlockByNumber', ['finalized', false], signal))
    const ctf = '0x4d97dcd97ec945f40cf65f87097ace5ea0476045'
    const legacyCollateral = '2791bca1f2de4661ed88a30c99a7a9449aa84174'
    const arg = condition.slice(2)
    const uint = (value: number) => value.toString(16).padStart(64, '0')
    const call = async (data: string) => word.parse(await this.read('eth_call',
      [{ to: ctf, data: '0x' + data }, { blockHash: block.hash, requireCanonical: true }], signal))
    const [slots, denominator] = await Promise.all([call('d42dc0c2' + arg), call('dd34de67' + arg)])
    if (BigInt(slots) !== 2n || BigInt(denominator) <= 0n) return null
    const [first, second] = await Promise.all([call('0504c814' + arg + uint(0)), call('0504c814' + arg + uint(1))])
    const payout = BigInt(denominator)
    const winningIndex = BigInt(first) === payout && BigInt(second) === 0n ? 0 : BigInt(first) === 0n && BigInt(second) === payout ? 1 : -1
    if (winningIndex < 0) return null
    const ids = await Promise.all([1, 2].map(async (indexSet) => {
      const collection = await call('856296f7' + uint(0) + arg + uint(indexSet))
      return BigInt(await call('39dd7530' + legacyCollateral.padStart(64, '0') + collection.slice(2))).toString()
    }))
    if (ids.some((id, index) => id !== positions[index])) return null
    return { knownAt: new Date().toISOString(), winningInstrument: ids[winningIndex]!, unitPayout: '1' as const,
      source: 'polygon_ctf' as const, finalizedBlockHash: block.hash, finalizedBlockAt: blockTime(block.timestamp), settlementTime: null }
  }

  async balance(wallet: string, signal: AbortSignal) {
    if (!address.test(wallet)) throw new ProviderAdapterError('invalid_polymarket_wallet_address', false)
    const chain = quantity.safeParse(await this.read('eth_chainId', [], signal))
    if (!chain.success || BigInt(chain.data) !== 137n) throw new ProviderAdapterError('polymarket_polygon_chain_mismatch', false)
    const block = z.object({ hash: word, number: quantity, timestamp: quantity }).parse(
      await this.read('eth_getBlockByNumber', ['finalized', false], signal))
    const blockReference = { blockHash: block.hash, requireCanonical: true }
    const call = (data: string) => this.read('eth_call', [{ to: polygonPusd, data }, blockReference], signal)
    const [decimals, amount] = await Promise.all([call('0x313ce567'), call('0x70a08231' + wallet.slice(2).toLowerCase().padStart(64, '0'))])
    if (BigInt(word.parse(decimals)) !== 6n) throw new ProviderAdapterError('polymarket_pusd_decimals_mismatch', false)
    const units = BigInt(word.parse(amount))
    const value = pusdAmount(units)
    const observedAt = blockTime(block.timestamp)
    return normalizedRecordSchema.parse({ kind: 'cash_balance', externalId: 'polygon:' + polygonPusd, observedAt,
      balance: value, assetCode: 'PUSD', rawPayload: { chainId: 137, contract: polygonPusd, blockHash: block.hash,
        blockNumber: block.number, wallet: wallet.toLowerCase(), units: units.toString(), finality: 'finalized' } })
  }
}

const blockSchema = z.object({ hash: word, number: quantity })

function checkScope(wallet: string, transactions: string[]) {
  if (!address.test(wallet) || transactions.some((hash) => !word.safeParse(hash).success)) {
    throw new ProviderAdapterError('polymarket_polygon_invalid_evidence_scope', false)
  }
}

type DecodedReceipt = OrderFillEvidence | { status: 'pending_block'; blockNumber: string; blockHash: string; fills: OrderFillEvidenceFill[] }

/**
 * The wallet's own order fills in one transaction's receipt: every `OrderFilled` log of a documented CTF exchange (V1
 * or V2) whose maker is the wallet, which is the wallet's side of each of its orders, resting or taking. Amounts are
 * share and collateral base units (6 decimals). A receipt in a finalized block still needs its block confirmed
 * canonical (`pending_block`). `not_finalized` can verify later; `failed` can't.
 */
function decodeOrderFills(wallet: string, transaction: string, raw: unknown, finalized: { number: bigint }): DecodedReceipt {
  if (raw === null || raw === undefined) return { status: 'not_finalized', reason: 'polygon_receipt_not_found' }
  const receipt = z.object({ transactionHash: word, blockNumber: quantity, blockHash: word, status: quantity,
    logs: z.array(z.object({ address: z.string(), topics: z.array(word).max(4), data: z.string(),
      logIndex: quantity, removed: z.boolean().optional() })).max(5000),
  }).safeParse(raw)
  if (!receipt.success || receipt.data.transactionHash.toLowerCase() !== transaction.toLowerCase()) {
    return { status: 'failed', reason: 'polygon_receipt_invalid' }
  }
  if (BigInt(receipt.data.status) !== 1n) return { status: 'failed', reason: 'polygon_transaction_reverted' }
  if (BigInt(receipt.data.blockNumber) > finalized.number) return { status: 'not_finalized', reason: 'polygon_block_not_finalized' }
  const maker = '0x' + '0'.repeat(24) + wallet.slice(2).toLowerCase()
  const fills: OrderFillEvidenceFill[] = []
  for (const log of receipt.data.logs) {
    const exchange = log.address.toLowerCase()
    if (log.removed || log.topics.length !== 4 || log.topics[2]!.toLowerCase() !== maker) continue
    const v2 = polygonCtfV2.has(exchange) && log.topics[0]!.toLowerCase() === orderFilled
    const v1 = polygonCtfV1.has(exchange) && log.topics[0]!.toLowerCase() === orderFilledV1
    if (!v1 && !v2) continue
    if (!(v2 ? /^0x[0-9a-f]{448}$/i : /^0x[0-9a-f]{320}$/i).test(log.data)) return { status: 'failed', reason: 'polygon_order_fill_log_invalid' }
    const words = log.data.slice(2).match(/.{64}/g)!.map((value) => BigInt('0x' + value))
    let buy: boolean, token: bigint, shares: bigint, collateral: bigint
    const fee = words[4]!
    if (v2) {
      const [side, id, makerAmount, takerAmount] = words as [bigint, bigint, bigint, bigint]
      if (side !== 0n && side !== 1n) return { status: 'failed', reason: 'polygon_order_fill_log_invalid' }
      buy = side === 0n; token = id; shares = buy ? takerAmount : makerAmount; collateral = buy ? makerAmount : takerAmount
    } else {
      const [makerAsset, takerAsset, makerAmount, takerAmount] = words as [bigint, bigint, bigint, bigint]
      // One side of a V1 order is always collateral (asset id 0).
      if ((makerAsset === 0n) === (takerAsset === 0n)) return { status: 'failed', reason: 'polygon_order_fill_log_invalid' }
      buy = makerAsset === 0n; token = buy ? takerAsset : makerAsset; shares = buy ? takerAmount : makerAmount; collateral = buy ? makerAmount : takerAmount
    }
    if (token === 0n || shares === 0n || collateral === 0n) return { status: 'failed', reason: 'polygon_order_fill_log_invalid' }
    fills.push({ generation: v2 ? 'v2' : 'v1', exchange, logIndex: BigInt(log.logIndex).toString(), instrument: token.toString(),
      side: buy ? 'BUY' : 'SELL', quantity: pusdAmount(shares), grossCollateral: pusdAmount(collateral), fee: pusdAmount(fee) })
  }
  return { status: 'pending_block', blockNumber: receipt.data.blockNumber, blockHash: receipt.data.blockHash.toLowerCase(), fills }
}

function confirmBlock(receipt: Extract<DecodedReceipt, { status: 'pending_block' }>, canonicalHash: string): OrderFillEvidence {
  if (canonicalHash.toLowerCase() !== receipt.blockHash) return { status: 'failed', reason: 'polygon_block_not_canonical' }
  return { status: 'verified', blockNumber: BigInt(receipt.blockNumber).toString(), blockHash: receipt.blockHash, fills: receipt.fills }
}

export interface OrderFillEvidenceFill {
  generation: 'v1' | 'v2'
  exchange: string
  logIndex: string
  instrument: string
  side: 'BUY' | 'SELL'
  /** Shares, 6 decimals. */
  quantity: string
  /** Collateral exchanged before the fee, 6 decimals. */
  grossCollateral: string
  /** The event's fee field, in base units of the exchange's fee asset, 6 decimals. */
  fee: string
}
export type OrderFillEvidence =
  | { status: 'verified'; blockNumber: string; blockHash: string; fills: OrderFillEvidenceFill[] }
  | { status: 'not_finalized' | 'failed'; reason: string }

function pusdAmount(units: bigint) {
  return (units / 1_000_000n).toString() + '.' + (units % 1_000_000n).toString().padStart(6, '0')
}

function blockTime(value: string) {
  const seconds = BigInt(value)
  if (seconds <= 0n || seconds > BigInt(Math.floor(Date.now() / 1000))) {
    throw new ProviderAdapterError('polymarket_polygon_block_time_invalid', false)
  }
  return new Date(Number(seconds) * 1000).toISOString()
}
