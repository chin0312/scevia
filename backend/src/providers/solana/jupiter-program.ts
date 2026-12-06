import { Decimal } from 'decimal.js'
import { z } from 'zod'
import { jupiterPredictionProgram, solanaJupUsdMint } from '../jupiter/prediction.js'

const key = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)
const tokenBalance = z.object({ accountIndex: z.number().int().min(0), mint: key, owner: key.optional(),
  uiTokenAmount: z.object({ amount: z.string().regex(/^\d{1,30}$/), decimals: z.number().int().min(0).max(18) }) })
const parsedInstruction = z.object({ programId: key, accounts: z.array(key).optional(),
  parsed: z.object({ type: z.string(), info: z.record(z.string(), z.unknown()) }).optional() }).passthrough()
export const finalizedTransaction = z.object({
  slot: z.number().int().safe().positive(), blockTime: z.number().int().positive().nullable(),
  meta: z.object({ err: z.unknown().nullable(), logMessages: z.array(z.string().max(4000)).max(2000),
    preTokenBalances: z.array(tokenBalance).max(500), postTokenBalances: z.array(tokenBalance).max(500),
    innerInstructions: z.array(z.object({ index: z.number().int().min(0), instructions: z.array(parsedInstruction).max(500) })).max(200) }),
  transaction: z.object({ signatures: z.array(z.string()).min(1).max(20), message: z.object({
    accountKeys: z.array(z.union([key, z.object({ pubkey: key })])).max(512),
    instructions: z.array(parsedInstruction).max(200) }) }),
})
/** Jupiter Prediction vault authority; owner of the JUPUSD vault token account every fill settles through. */
export const jupiterVaultAuthority = '2y9Ad2GD7gwiMkkMu4bBK5216Pv9YJsBkSHAGwN3rBuJ'

export type FinalizedTransaction = z.infer<typeof finalizedTransaction>

export type DecodedJupiterInstruction = {
  instructionIndex: number
  instruction: string
  kind: 'buy_fill' | 'sell_fill' | 'payout_claimed' | 'lost_position_closed' | 'unsupported'
  orderId: string | null
  owner: string | null
  positionAccount: string | null
  orderAccount: string | null
  marketHash: string | null
  side: 'yes' | 'no' | null
  contracts: string | null
  price: string | null
  notional: string | null
  fee: string | null
  integratorFee: string | null
  protocolFee: string | null
  settlementAmount: string | null
  settlementMint: string | null
  transferVerified: boolean
}

const micro = (value: string) => new Decimal(value).div(1_000_000).toFixed()
const fields = (text: string) => Object.fromEntries([...text.matchAll(/([A-Za-z ]+?):\s*(\d{1,24})/g)]
  .map(([, name, value]) => [name!.trim().toLowerCase(), value!]))
const pairs = (text: string) => Object.fromEntries([...text.matchAll(/(\w+)=([^,\s]+)/g)].map(([, name, value]) => [name!, value!]))

/**
 * Splits program logs into one ordered segment per top-level invocation of the Jupiter Prediction program,
 * so a settlement log is attributed to exactly one instruction.
 */
function invocationSegments(logs: string[]) {
  const segments: string[][] = []
  let depth = 0
  let current: string[] | null = null
  for (const line of logs) {
    const invoke = /^Program (\S+) invoke \[(\d+)\]$/.exec(line)
    if (invoke) {
      depth = Number(invoke[2])
      if (depth === 1 && invoke[1] === jupiterPredictionProgram) { current = []; segments.push(current) }
      else if (depth === 1) current = null
      continue
    }
    if (current && depth >= 1) current.push(line)
    const done = /^Program (\S+) (?:success|failed)/.exec(line)
    if (done) depth = Math.max(0, depth - 1)
  }
  return segments
}

/**
 * Decodes supported Jupiter Prediction program instructions from a finalized, successful transaction.
 * Program invocation alone is never treated as a trade. A fill or payout is recorded only from the program's
 * own settlement log, and its settlement amount is checked against an exact SPL transfer in the same
 * instruction. Execution prices use exact decimal arithmetic: notional divided by contracts.
 */
export function decodeJupiterPredictionTransaction(input: unknown): DecodedJupiterInstruction[] {
  const tx = finalizedTransaction.parse(input)
  if (tx.meta.err !== null) return []
  const keys = tx.transaction.message.accountKeys.map((entry) => typeof entry === 'string' ? entry : entry.pubkey)
  const mintOf = new Map<string, string>()
  const ownerOf = new Map<string, string>()
  for (const balance of [...tx.meta.preTokenBalances, ...tx.meta.postTokenBalances]) {
    const address = keys[balance.accountIndex]
    if (address) {
      mintOf.set(address, balance.mint)
      if (balance.owner) ownerOf.set(address, balance.owner)
    }
  }
  const programIndexes = tx.transaction.message.instructions.flatMap((instruction, index) =>
    instruction.programId === jupiterPredictionProgram ? [index] : [])
  const segments = invocationSegments(tx.meta.logMessages)
  if (segments.length !== programIndexes.length) return []
  return programIndexes.map((instructionIndex, position) => {
    const logs = segments[position]!
    const instruction = logs.map((line) => /^Program log: Instruction: (\w+)$/.exec(line)?.[1]).find(Boolean) ?? 'unknown'
    const accounts = tx.transaction.message.instructions[instructionIndex]!.accounts ?? []
    const transfers = (tx.meta.innerInstructions.find((entry) => entry.index === instructionIndex)?.instructions ?? []).flatMap((entry) => {
      const info = entry.parsed?.info
      if (entry.programId !== 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' || !info || !['transfer', 'transferChecked'].includes(entry.parsed!.type)) return []
      const amount = typeof info.amount === 'string' ? info.amount
        : typeof (info.tokenAmount as { amount?: unknown } | undefined)?.amount === 'string' ? (info.tokenAmount as { amount: string }).amount : null
      const source = typeof info.source === 'string' ? info.source : null
      const destination = typeof info.destination === 'string' ? info.destination : null
      const mint = typeof info.mint === 'string' ? info.mint : source && mintOf.get(source) || destination && mintOf.get(destination) || null
      return amount && mint && source && destination ? [{ amount, mint, source, destination, authority: info.authority }] : []
    })
    const verified = (amount: string | undefined, owner: string | null, incoming: boolean) => {
      const sender = incoming ? owner : jupiterVaultAuthority
      const receiver = incoming ? jupiterVaultAuthority : owner
      const matches = owner && amount ? transfers.filter((transfer) => transfer.amount === amount
        && accounts.includes(transfer.source) && accounts.includes(transfer.destination)
        && transfer.mint === solanaJupUsdMint && transfer.authority === sender
        && ownerOf.get(transfer.source) === sender && ownerOf.get(transfer.destination) === receiver
        && mintOf.get(transfer.source) === solanaJupUsdMint && mintOf.get(transfer.destination) === solanaJupUsdMint) : []
      const match = matches.length === 1 ? matches[0] : undefined
      return { transferVerified: Boolean(match), settlementMint: match?.mint ?? null }
    }
    const base: DecodedJupiterInstruction = { instructionIndex, instruction, kind: 'unsupported', orderId: null, owner: null,
      positionAccount: null, orderAccount: null, marketHash: null, side: null, contracts: null, price: null, notional: null, fee: null,
      integratorFee: null, protocolFee: null, settlementAmount: null, settlementMint: null, transferVerified: false }
    for (const line of logs) {
      const buy = /^Program log: Buy order settled(?: v\d+)?: (0x[0-9a-fA-F]{1,128}|\S+) - (.+)$/.exec(line)
      const sell = /^Program log: Sell order settled(?: v\d+)?: (0x[0-9a-fA-F]{1,128}|\S+) - (.+)$/.exec(line)
      if (buy || sell) {
        const values = fields((buy ?? sell)![2]!)
        const contracts = values.contracts
        if (!contracts || contracts === '0') return base
        // Fill accounts are [..., owner, vault authority, position, order, ...] in both instruction versions;
        // v1 has one extra leading account, so the fixed vault authority is the anchor.
        const anchor = accounts.indexOf(jupiterVaultAuthority)
        if (anchor < 1 || anchor + 2 >= accounts.length) return base
        const owner = accounts[anchor - 1]!
        const positionAccount = accounts[anchor + 1]!
        const orderAccount = accounts[anchor + 2]!
        if (buy) {
          const vault = values.vault
          const notional = values.base
          if (!vault || !notional) return base
          const integrator = values.integrator ?? '0'
          const protocol = values['protocol fee'] ?? '0'
          const venueFee = new Decimal(vault).minus(notional).minus(integrator).minus(protocol)
          return { ...base, kind: 'buy_fill', orderId: buy[1]!, owner, positionAccount, orderAccount, contracts: micro(contracts),
            notional: micro(notional), price: new Decimal(notional).div(contracts).toFixed(), settlementAmount: micro(vault),
            fee: venueFee.isNegative() ? null : micro(venueFee.toFixed()), integratorFee: micro(integrator), protocolFee: micro(protocol),
            ...verified(vault, orderAccount, true) }
        }
        const gross = values.gross
        const net = values.net
        if (!gross || !net) return base
        return { ...base, kind: 'sell_fill', orderId: sell![1]!, owner, positionAccount, orderAccount, contracts: micro(contracts),
          notional: micro(gross), price: new Decimal(gross).div(contracts).toFixed(), settlementAmount: micro(net),
          fee: values.fee ? micro(values.fee) : null, integratorFee: micro(values.integrator ?? '0'), protocolFee: null, ...verified(net, orderAccount, false) }
      }
      const payout = /^Program log: Payout claimed: (.+)$/.exec(line)
      if (payout) {
        const values = pairs(payout[1]!)
        const contracts = values.contracts
        const net = values.net_payout_usd
        if (!contracts || !net || !/^\d+$/.test(contracts) || !/^\d+$/.test(net)) return base
        return { ...base, kind: 'payout_claimed', owner: values.owner ?? null, positionAccount: values.position ?? null,
          marketHash: values.market_id ?? null, side: values.side === 'YES' ? 'yes' : values.side === 'NO' ? 'no' : null,
          contracts: micro(contracts), settlementAmount: micro(net), price: contracts === '0' ? null : new Decimal(net).div(contracts).toFixed(),
          fee: values.fee_usd && /^\d+$/.test(values.fee_usd) ? micro(values.fee_usd) : null, ...verified(net, values.owner ?? null, false) }
      }
      const lost = /^Program log: Lost position closed: (.+)$/.exec(line)
      if (lost) {
        const values = pairs(lost[1]!)
        return { ...base, kind: 'lost_position_closed', owner: values.owner ?? null, positionAccount: values.position ?? null,
          marketHash: values.market_id ?? null, settlementAmount: '0', transferVerified: transfers.length === 0 }
      }
    }
    return { ...base, instruction }
  })
}

/**
 * Forecast and DFlow wrappers use transferable outcome mints. A finalized execution is attributable only when
 * the same owner's registered outcome-mint balance and settlement-mint balance move in opposite directions.
 * Issuer program invocation alone, or one-sided movements, produce no execution.
 */
export function decodeOutcomeMintMovements(input: unknown, outcomeMints: ReadonlySet<string>, settlementMint: string) {
  const tx = finalizedTransaction.parse(input)
  if (tx.meta.err !== null) return []
  const delta = new Map<string, Decimal>()
  const decimals = new Map<string, number>()
  for (const [sign, rows] of [[-1, tx.meta.preTokenBalances], [1, tx.meta.postTokenBalances]] as const) {
    for (const row of rows) {
      if (!row.owner || !outcomeMints.has(row.mint) && row.mint !== settlementMint) continue
      const id = row.owner + ':' + row.mint
      decimals.set(row.mint, row.uiTokenAmount.decimals)
      delta.set(id, (delta.get(id) ?? new Decimal(0)).plus(new Decimal(row.uiTokenAmount.amount).mul(sign)))
    }
  }
  const owners = new Set([...delta.keys()].map((id) => id.split(':')[0]!))
  return [...owners].flatMap((owner) => [...outcomeMints].flatMap((mint) => {
    const outcome = delta.get(owner + ':' + mint)
    const cash = delta.get(owner + ':' + settlementMint)
    if (!outcome || !cash || outcome.isZero() || cash.isZero() || outcome.isPositive() === cash.isPositive()) return []
    const quantity = outcome.abs().div(new Decimal(10).pow(decimals.get(mint)!))
    const amount = cash.abs().div(new Decimal(10).pow(decimals.get(settlementMint)!))
    return [{ owner, mint, kind: outcome.isPositive() ? 'buy_fill' as const : 'sell_fill' as const, contracts: quantity.toFixed(),
      settlementAmount: amount.toFixed(), price: amount.div(quantity).toFixed(), settlementMint }]
  }))
}
