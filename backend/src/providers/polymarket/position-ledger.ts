import { Decimal } from 'decimal.js'
import { z } from 'zod'
import { ProviderAdapterError } from '../adapter.js'
import type { PolymarketCollateralReader } from './collateral.js'

/* Polymarket's outcome-token ledgers on Polygon, read from finalized blocks only:
   - legacy Conditional Tokens (CTF), whose positions are keyed by a hashed collection and collateral;
   - Protocol V2 PositionManager, whose position ID encodes module, condition and outcome
     (`moduleId` bits 248–255, condition = ID with bits 0–7 cleared, `outcomeIndex` bits 0–7).
   Resolution is the ledger's own stored result: CTF `payoutNumerators / payoutDenominator`, or the V2 module's
   `getResult` in parts per million. Nothing here trusts a provider's reported outcome, price or amount. */

export const polygonConditionalTokens = '0x4d97dcd97ec945f40cf65f87097ace5ea0476045'
export const polygonPositionManager = '0x006f54f7f9a22e0000cc2ab60031000000ae9fef'
/** V2 modules that own binary and negative-risk conditions (module IDs 1 and 2). Combinatorial positions aren't read. */
const v2Modules = new Map<bigint, string>([[1n, '0x1000008dd9001b968442c1000017eae6e0da00ba'], [2n, '0x200000900045e3b6259600682756002200028933']])
/** Legacy CTF collateral: USDC.e for standard markets and the negative-risk adapter's wrapped collateral. */
const legacyCollaterals = ['0x2791bca1f2de4661ed88a30c99a7a9449aa84174', '0x3a3bd7bb9528e159577f7c2e685cc81a765002e2']
/** Collateral that reaches a wallet on redemption or leaves it on a split: Polymarket USD and legacy USDC.e (6 decimals). */
export const polygonCollateral = new Map([['0xc011a7e12a19f7b1f670d46f03b03f3342e82dfb', 'PUSD'], ['0x2791bca1f2de4661ed88a30c99a7a9449aa84174', 'USDC.e']])

const topics = {
  transfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
  transferSingle: '0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62',
  transferBatch: '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb',
}
const selectors = {
  hasResult: '8b005065', getResult: 'e4939c77', balanceOf: '00fdd58e',
  slots: 'd42dc0c2', denominator: 'dd34de67', numerator: '0504c814', collection: '856296f7', position: '39dd7530',
}
/** Blocks searched back from the finalized head for the block a result was first stored in (about four years). */
const RESOLUTION_SEARCH_SPAN = 1n << 26n
const V2_DENOMINATOR = 1_000_000n
const RESOLUTION_PROBES = 6
const CACHE_LIMIT = 10_000
// Result events, used only to locate the block a result was first stored in (the block is then confirmed by reading
// the result just before and at it): CTF `ConditionResolution(bytes32 indexed,address indexed,bytes32 indexed,uint256,uint256[])`
// and the V2 modules' `ConditionResolved(bytes31 indexed,uint256[])`.
const ctfResolutionTopic = '0xb44d84d3289691f71497564b85d4233648d9dbae8cbdbb4329f301c3a0185894'
const moduleResolutionTopic = '0xe560c1a2847d4cf2e66de11fe592605556989449f38cc3ab96e2e287daa68caa'

const word = z.string().regex(/^0x[0-9a-f]{64}$/i)
const quantity = z.string().regex(/^0x[0-9a-f]{1,16}$/i)
const indexedAddress = /^0x0{24}[0-9a-f]{40}$/i
const uint = (value: bigint) => value.toString(16).padStart(64, '0')

export type PositionLedger = 'ctf' | 'pm'
export interface LedgerMovement { ledger: PositionLedger; token: string; /** Signed base units (6 decimals): in is positive. */ units: string }
export interface CollateralMovement { asset: 'PUSD' | 'USDC.e'; contract: string; units: string }
export type PositionMovements =
  | { status: 'verified'; transactionHash: string; blockNumber: string; blockHash: string; occurredAt: string
      tokens: LedgerMovement[]; collateral: CollateralMovement[] }
  | { status: 'not_finalized' | 'failed'; reason: string }

export type PositionResolution =
  | { status: 'resolved'; ledger: PositionLedger; token: string; condition: string; outcomeIndex: number
      numerator: string; denominator: string; resolvedBlock: string; resolvedBlockHash: string; resolvedAt: string }
  | { status: 'unresolved' }
  | { status: 'failed'; reason: string }

interface ConditionResult { numerators: bigint[]; denominator: bigint; block: bigint; blockHash: string; resolvedAt: string }

export class PolygonPositionLedger {
  /** Resolutions are immutable once stored in a finalized block, so one read serves every later page. */
  private readonly results = new Map<string, Promise<ConditionResult | null>>()
  // Pure on-chain derivations (a legacy position's outcome index) and result-event blocks don't change: kept so a page
  // that is read again resumes where the last attempt stopped.
  private readonly derived = new Map<string, number>()
  private readonly hints = new Map<string, bigint>()

  constructor(private readonly rpc: Pick<PolymarketCollateralReader, 'read' | 'finalizedBlock'>) {}

  finalized(signal: AbortSignal) { return this.rpc.finalizedBlock(signal) }

  /** The wallet's own outcome-token and collateral movements in one transaction of a finalized, canonical block. */
  async movements(wallet: string, transaction: string, finalized: { number: bigint }, signal: AbortSignal): Promise<PositionMovements> {
    const self = wallet.toLowerCase()
    const raw = await this.read('eth_getTransactionReceipt', [transaction], signal, 2_000_000)
    if (raw === null || raw === undefined) return { status: 'not_finalized', reason: 'polygon_receipt_not_found' }
    const receipt = z.object({ transactionHash: word, blockNumber: quantity, blockHash: word, status: quantity,
      logs: z.array(z.object({ address: z.string(), topics: z.array(word).max(4), data: z.string().max(200_000),
        removed: z.boolean().optional() })).max(5000) }).safeParse(raw)
    if (!receipt.success || receipt.data.transactionHash.toLowerCase() !== transaction.toLowerCase()) return { status: 'failed', reason: 'polygon_receipt_invalid' }
    if (BigInt(receipt.data.status) !== 1n) return { status: 'failed', reason: 'polygon_transaction_reverted' }
    if (BigInt(receipt.data.blockNumber) > finalized.number) return { status: 'not_finalized', reason: 'polygon_block_not_finalized' }
    const block = z.object({ hash: word, number: quantity, timestamp: quantity })
      .safeParse(await this.read('eth_getBlockByNumber', [receipt.data.blockNumber, false], signal))
    if (!block.success || block.data.hash.toLowerCase() !== receipt.data.blockHash.toLowerCase()) return { status: 'failed', reason: 'polygon_block_not_canonical' }
    const tokens = new Map<string, bigint>()
    const collateral = new Map<string, bigint>()
    const add = (map: Map<string, bigint>, key: string, units: bigint) => map.set(key, (map.get(key) ?? 0n) + units)
    for (const log of receipt.data.logs) {
      if (log.removed) continue
      const contract = log.address.toLowerCase()
      const [topic, , second, third] = log.topics.map((value) => value.toLowerCase())
      if (polygonCollateral.has(contract) && topic === topics.transfer && log.topics.length === 3) {
        if (!indexedAddress.test(log.topics[1]!) || !indexedAddress.test(log.topics[2]!) || !word.safeParse(log.data).success) return { status: 'failed', reason: 'polygon_collateral_log_invalid' }
        const from = '0x' + log.topics[1]!.slice(-40).toLowerCase()
        const to = '0x' + log.topics[2]!.slice(-40).toLowerCase()
        const units = BigInt(log.data)
        if (from === to) continue
        if (to === self) add(collateral, contract, units)
        if (from === self) add(collateral, contract, -units)
        continue
      }
      const ledger: PositionLedger | null = contract === polygonConditionalTokens ? 'ctf' : contract === polygonPositionManager ? 'pm' : null
      if (!ledger || (topic !== topics.transferSingle && topic !== topics.transferBatch)) continue
      if (log.topics.length !== 4 || !indexedAddress.test(second!) || !indexedAddress.test(third!)) return { status: 'failed', reason: 'polygon_position_log_invalid' }
      const from = '0x' + second!.slice(-40)
      const to = '0x' + third!.slice(-40)
      if (from === to || (from !== self && to !== self)) continue
      const pairs = topic === topics.transferSingle ? decodeSingle(log.data) : decodeBatch(log.data)
      if (!pairs) return { status: 'failed', reason: 'polygon_position_log_invalid' }
      for (const [id, units] of pairs) {
        if (units === 0n) continue
        add(tokens, ledger + ':' + id.toString(), to === self ? units : -units)
      }
    }
    return {
      status: 'verified', transactionHash: receipt.data.transactionHash.toLowerCase(), blockNumber: BigInt(block.data.number).toString(),
      blockHash: block.data.hash.toLowerCase(), occurredAt: blockTime(block.data.timestamp),
      tokens: [...tokens].filter(([, units]) => units !== 0n).map(([key, units]) => {
        const [ledger, token] = key.split(':') as [PositionLedger, string]
        return { ledger, token, units: units.toString() }
      }),
      collateral: [...collateral].filter(([, units]) => units !== 0n)
        .map(([contract, units]) => ({ asset: polygonCollateral.get(contract) as 'PUSD' | 'USDC.e', contract, units: units.toString() })),
    }
  }

  /** The ledger's stored result for a position, and the first block it was stored in. A legacy CTF position ID doesn't
   *  encode its condition: it is recomputed on chain from each candidate condition, and only an exact match is used. */
  async resolution(ledger: PositionLedger, token: string, conditions: readonly string[], finalized: { number: bigint; hash: string }, signal: AbortSignal): Promise<PositionResolution> {
    if (!/^\d{1,78}$/.test(token)) return { status: 'failed', reason: 'polygon_position_id_invalid' }
    const id = BigInt(token)
    const at = { blockHash: finalized.hash, requireCanonical: true }
    if (ledger === 'pm') {
      const module = v2Modules.get(id >> 248n)
      if (!module) return { status: 'failed', reason: 'polygon_position_module_unsupported' }
      const condition31 = (id >> 8n).toString(16).padStart(62, '0') + '00'
      const outcomeIndex = Number(id & 0xffn)
      const result = await this.conditionResult('pm:' + module + ':' + condition31, finalized, signal, [module, moduleResolutionTopic, '0x' + condition31], async (block) => {
        const value = await this.call(module, selectors.hasResult + condition31, block, signal)
        return value !== null && BigInt(value) === 1n
      }, async () => {
        const stored = await this.call(module, selectors.hasResult + condition31, at, signal)
        if (stored === null || BigInt(stored) !== 1n) return null
        const raw = await this.callRaw(module, selectors.getResult + condition31, at, signal)
        const values = raw ? decodeUintArray(raw) : null
        return values && values.length >= 2 && values.length <= 256 ? { numerators: values, denominator: V2_DENOMINATOR } : null
      })
      return settle(result, 'pm', token, '0x' + (id & ~0xffn).toString(16).padStart(64, '0'), outcomeIndex)
    }
    let conditionWord: string | null = null
    let outcomeIndex = -1
    for (const condition of new Set(conditions.map((value) => value.toLowerCase()))) {
      if (!/^0x[0-9a-f]{64}$/.test(condition)) continue
      const index = await this.legacyOutcome(id, condition.slice(2), at, signal)
      if (index >= 0) { conditionWord = condition.slice(2); outcomeIndex = index; break }
    }
    if (conditionWord === null) return { status: 'failed', reason: 'polygon_position_id_unverified' }
    const condition = '0x' + conditionWord
    const result = await this.conditionResult('ctf:' + conditionWord, finalized, signal, [polygonConditionalTokens, ctfResolutionTopic, condition], async (block) => {
      const value = await this.call(polygonConditionalTokens, selectors.denominator + conditionWord, block, signal)
      return value !== null && BigInt(value) > 0n
    }, async () => {
      const [denominator, ...numerators] = await Promise.all([this.call(polygonConditionalTokens, selectors.denominator + conditionWord, at, signal),
        ...[0n, 1n].map((index) => this.call(polygonConditionalTokens, selectors.numerator + conditionWord + uint(index), at, signal))])
      if (denominator === null || BigInt(denominator) === 0n) return null
      return numerators.some((value) => value === null) ? null : { numerators: numerators.map((value) => BigInt(value!)), denominator: BigInt(denominator) }
    })
    return settle(result, 'ctf', token, condition, outcomeIndex)
  }

  /** A position's condition (32-byte form, as the Data API reports it) and outcome index, verified on chain. */
  async outcome(ledger: PositionLedger, token: string, conditions: readonly string[], finalized: { hash: string }, signal: AbortSignal) {
    if (!/^\d{1,78}$/.test(token)) return null
    const id = BigInt(token)
    if (ledger === 'pm') {
      return v2Modules.has(id >> 248n) ? { condition: '0x' + (id & ~0xffn).toString(16).padStart(64, '0'), outcomeIndex: Number(id & 0xffn) } : null
    }
    const at = { blockHash: finalized.hash, requireCanonical: true }
    for (const condition of new Set(conditions.map((value) => value.toLowerCase()))) {
      if (!/^0x[0-9a-f]{64}$/.test(condition)) continue
      const index = await this.legacyOutcome(id, condition.slice(2), at, signal)
      if (index >= 0) return { condition, outcomeIndex: index }
    }
    return null
  }

  /** The outcome index whose CTF position ID, with either legacy collateral, equals `id`; -1 when none does. */
  private async legacyOutcome(id: bigint, conditionWord: string, at: unknown, signal: AbortSignal) {
    const key = id.toString() + ':' + conditionWord
    const known = this.derived.get(key)
    if (known !== undefined) return known
    const index = await this.deriveLegacyOutcome(id, conditionWord, at, signal)
    if (this.derived.size >= CACHE_LIMIT) this.derived.clear()
    this.derived.set(key, index)
    return index
  }

  private async deriveLegacyOutcome(id: bigint, conditionWord: string, at: unknown, signal: AbortSignal) {
    const [slots, ...collections] = await Promise.all([this.call(polygonConditionalTokens, selectors.slots + conditionWord, at, signal),
      ...[1n, 2n].map((indexSet) => this.call(polygonConditionalTokens, selectors.collection + uint(0n) + conditionWord + uint(indexSet), at, signal))])
    if (slots === null || BigInt(slots) !== 2n || collections.some((value) => value === null)) return -1
    const positions = await Promise.all(collections.flatMap((collection) => legacyCollaterals.map((collateralToken) =>
      this.call(polygonConditionalTokens, selectors.position + collateralToken.slice(2).padStart(64, '0') + collection!.slice(2), at, signal))))
    const match = positions.findIndex((position) => position !== null && BigInt(position) === id)
    return match < 0 ? -1 : Math.floor(match / legacyCollaterals.length)
  }

  /** The wallet's balance of a position in a finalized block, in base units. */
  async balance(wallet: string, ledger: PositionLedger, token: string, finalized: { hash: string }, signal: AbortSignal) {
    const value = await this.call(ledger === 'ctf' ? polygonConditionalTokens : polygonPositionManager,
      selectors.balanceOf + wallet.slice(2).toLowerCase().padStart(64, '0') + uint(BigInt(token)), { blockHash: finalized.hash, requireCanonical: true }, signal)
    if (value === null) throw new Error('balance unreadable')
    return BigInt(value)
  }

  /** The block of the result event for one condition, if the endpoint answers a whole-history log query. A hint only. */
  private async located([address, topic, condition]: readonly [string, string, string], finalized: { number: bigint }, signal: AbortSignal) {
    const key = address + ':' + condition
    const known = this.hints.get(key)
    if (known !== undefined) return known
    const block = await this.locate(address, topic, condition, finalized, signal)
    if (block !== null) { if (this.hints.size >= CACHE_LIMIT) this.hints.clear(); this.hints.set(key, block) }
    return block
  }

  private async locate(address: string, topic: string, condition: string, finalized: { number: bigint }, signal: AbortSignal) {
    try {
      const logs = z.array(z.object({ blockNumber: quantity, removed: z.boolean().optional() }).passthrough())
        .parse(await this.rpc.read('eth_getLogs', [{ address, topics: [topic, condition], fromBlock: '0x0', toBlock: hex(finalized.number) }], signal, 256_000))
      const blocks = logs.filter((log) => !log.removed).map((log) => BigInt(log.blockNumber))
      return blocks.length ? blocks.reduce((first, block) => block < first ? block : first) : null
    } catch { return null }
  }

  private conditionResult(key: string, finalized: { number: bigint }, signal: AbortSignal, event: readonly [string, string, string],
    storedAt: (block: string) => Promise<boolean>, read: () => Promise<{ numerators: bigint[]; denominator: bigint } | null>) {
    let pending = this.results.get(key)
    if (!pending) {
      pending = (async (): Promise<ConditionResult | null> => {
        const stored = await read()
        if (!stored) return null
        const blockOf = async (number: bigint) => {
          const block = z.object({ hash: word, number: quantity, timestamp: quantity }).parse(await this.read('eth_getBlockByNumber', [hex(number), false], signal))
          return { ...stored, block: number, blockHash: block.hash.toLowerCase(), resolvedAt: blockTime(block.timestamp) }
        }
        // The result event names the block; it counts only once the ledger shows the result at that block and not before.
        const hint = await this.located(event, finalized, signal)
        if (hint !== null && hint > 0n && hint <= finalized.number) {
          const [before, at] = await Promise.all([storedAt(hex(hint - 1n)), storedAt(hex(hint))])
          if (!before && at) return blockOf(hint)
        }
        // Otherwise the first block holding the result is searched back from the finalized head.
        let low = finalized.number > RESOLUTION_SEARCH_SPAN ? finalized.number - RESOLUTION_SEARCH_SPAN : 0n
        let high = finalized.number
        if (await storedAt(hex(low))) throw new Error('resolution before search window')
        // A few probes per round in parallel: about nine rounds instead of 26 sequential reads.
        while (high - low > 1n) {
          const step = (high - low) / BigInt(RESOLUTION_PROBES + 1) || 1n
          const probes = [...Array(RESOLUTION_PROBES).keys()].map((index) => low + step * BigInt(index + 1)).filter((block) => block < high)
          if (!probes.length) break
          const found = await Promise.all(probes.map((block) => storedAt(hex(block))))
          const first = found.indexOf(true)
          if (first === 0) high = probes[0]!
          else if (first > 0) { low = probes[first - 1]!; high = probes[first]! }
          else low = probes.at(-1)!
        }
        return blockOf(high)
      })()
      this.results.set(key, pending)
      // A failed read is retried on a later page rather than remembered.
      pending.catch(() => this.results.delete(key))
    }
    return pending.then((value) => {
      if (value === null) this.results.delete(key)
      return value
    })
  }

  /** Public endpoints shed load: a few spaced attempts, then the failure propagates and the page is retried later. */
  private async read(...args: Parameters<PolymarketCollateralReader['read']>) {
    const signal = args[2]
    for (let attempt = 0; ; attempt += 1) {
      try { return await this.rpc.read(...args) }
      catch (error) {
        if (!(error instanceof ProviderAdapterError) || !error.retryable || attempt >= 2 || signal.aborted) throw error
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 300 * 2 ** attempt)
          signal.addEventListener('abort', () => { clearTimeout(timer); reject(error) }, { once: true })
        })
      }
    }
  }

  private async callRaw(to: string, data: string, block: unknown, signal: AbortSignal) {
    let value: unknown
    try { value = await this.read('eth_call', [{ to, data: '0x' + data }, block], signal, 64_000) }
    catch (error) {
      // A reverted call (the function didn't exist at that block) reads as absent.
      if (error instanceof ProviderAdapterError && error.code === 'polymarket_polygon_call_reverted') return null
      throw error
    }
    return typeof value === 'string' && /^0x([0-9a-f]{64})*$/i.test(value) ? value : null
  }

  /** One-word call result; an empty result (no contract at that block) reads as absent. */
  private async call(to: string, data: string, block: unknown, signal: AbortSignal) {
    const value = await this.callRaw(to, data, block, signal)
    return value && value.length === 66 ? value : null
  }
}

function settle(result: ConditionResult | null, ledger: PositionLedger, token: string, condition: string, outcomeIndex: number): PositionResolution {
  if (!result) return { status: 'unresolved' }
  const numerator = result.numerators[outcomeIndex]
  if (numerator === undefined || numerator > result.denominator) return { status: 'failed', reason: 'polygon_result_invalid' }
  return { status: 'resolved', ledger, token, condition, outcomeIndex, numerator: numerator.toString(), denominator: result.denominator.toString(),
    resolvedBlock: result.block.toString(), resolvedBlockHash: result.blockHash, resolvedAt: result.resolvedAt }
}

/** A resolution's payout per share as an exact decimal, or null when it has no finite decimal form. */
export function resolutionRate(resolution: Extract<PositionResolution, { status: 'resolved' }>) {
  const rate = new Decimal(resolution.numerator).div(resolution.denominator)
  return rate.mul(resolution.denominator).eq(resolution.numerator) ? rate.toFixed() : null
}

/** The collateral a ledger pays for `units` of a resolved position: exact, or null when it would round. */
export function resolutionPayout(resolution: Extract<PositionResolution, { status: 'resolved' }>, units: bigint) {
  const product = units * BigInt(resolution.numerator)
  const denominator = BigInt(resolution.denominator)
  return product % denominator === 0n ? product / denominator : null
}

export function baseUnits(units: bigint) {
  const sign = units < 0n ? '-' : ''
  const value = units < 0n ? -units : units
  return sign + (value / 1_000_000n).toString() + '.' + (value % 1_000_000n).toString().padStart(6, '0')
}

function decodeSingle(data: string): [bigint, bigint][] | null {
  if (!/^0x[0-9a-f]{128}$/i.test(data)) return null
  return [[BigInt('0x' + data.slice(2, 66)), BigInt('0x' + data.slice(66, 130))]]
}

function decodeBatch(data: string): [bigint, bigint][] | null {
  const ids = decodeArrayAt(data, 0)
  const values = decodeArrayAt(data, 1)
  if (!ids || !values || ids.length !== values.length) return null
  return ids.map((id, index) => [id, values[index]!])
}

function decodeUintArray(data: string) { return decodeArrayAt(data, 0) }

/** The `uint256[]` whose offset is ABI head word `slot`. */
function decodeArrayAt(data: string, slot: number): bigint[] | null {
  if (!/^0x([0-9a-f]{64})+$/i.test(data)) return null
  const words = data.slice(2).match(/.{64}/g)!.map((value) => BigInt('0x' + value))
  const offset = words[slot]
  if (offset === undefined || offset % 32n !== 0n) return null
  const start = Number(offset / 32n)
  const length = words[start]
  if (length === undefined || length > 1024n || start + 1 + Number(length) > words.length) return null
  return words.slice(start + 1, start + 1 + Number(length))
}

const hex = (value: bigint) => '0x' + value.toString(16)

function blockTime(value: string) {
  const seconds = BigInt(value)
  if (seconds <= 0n || seconds > BigInt(Math.floor(Date.now() / 1000))) throw new Error('block time invalid')
  return new Date(Number(seconds) * 1000).toISOString()
}
