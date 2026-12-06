import { and, eq, inArray } from 'drizzle-orm'
import { Decimal } from 'decimal.js'
import type { Database } from '../../db/client.js'
import { instruments, markets, positionSnapshots, sourceRecords } from '../../db/schema.js'
import type { ProviderCapabilities, NormalizedRecord } from '../../domain/model.js'
import { ProviderAdapterError, type ProviderAdapter, type FetchPageRequest, type ProviderPage } from '../adapter.js'
import { solanaUsdcMint, type HeliusMintVerifier } from './solana.js'
import { token2022Program } from './market-data.js'

export class JupiterInventoryAdapter implements ProviderAdapter {
  readonly capabilities: ProviderCapabilities

  constructor(private readonly db: Database, private readonly verifier: Pick<HeliusMintVerifier, 'inventory' | 'verify'>,
    private readonly venue: 'jupiter' | 'dflow' = 'jupiter') {
    this.capabilities = {
      providerCode: venue, displayName: venue === 'jupiter' ? 'Jupiter Forecast public wallet' : 'DFlow Solana public wallet',
      adapterKind: 'production', accountKinds: ['public_wallet'],
      operations: { positions: 'supported', markets: 'unsupported', prices: 'unsupported', fills: 'unsupported',
        activity: 'unsupported', cash_balances: 'unsupported', cash_movements: 'unsupported', settlements: 'unsupported' },
      streams: [{ name: 'positions', entities: ['positions'], strategy: 'provider_checkpoint',
        snapshotSemantics: { positions: 'incremental' } }],
      pagination: 'unsupported', incrementalSync: 'unsupported',
    }
  }

  async fetchPage(request: FetchPageRequest): Promise<ProviderPage> {
    if (request.streamName !== 'positions' || request.cursor || !request.providerAccountId) {
      throw new ProviderAdapterError('jupiter_inventory_scope_invalid', false)
    }
    try {
      const snapshot = await this.verifier.inventory(request.externalAccountId, request.signal)
      if (request.checkpoint !== null && (!/^\d+$/.test(request.checkpoint)
        || BigInt(request.checkpoint) > BigInt(snapshot.slot))) {
        throw new ProviderAdapterError('jupiter_inventory_slot_regressed', true)
      }
      const previous = await this.db.select({ mint: instruments.externalId, payload: sourceRecords.payload }).from(positionSnapshots)
        .innerJoin(instruments, eq(positionSnapshots.instrumentId, instruments.id))
        .innerJoin(sourceRecords, eq(positionSnapshots.sourceRecordId, sourceRecords.id))
        .where(and(eq(positionSnapshots.providerAccountId, request.providerAccountId), eq(positionSnapshots.isCurrent, true))).limit(513)
      if (previous.some((row) => typeof row.payload.finalizedSlot === 'number' && row.payload.finalizedSlot > snapshot.slot)) {
        throw new ProviderAdapterError('jupiter_inventory_slot_regressed', true)
      }
      if (previous.length > 512) throw new Error('jupiter_inventory_scope_limit')
      const candidates = [...new Set([...previous.map((row) => row.mint), ...snapshot.accounts.map((row) => row.mint)])]
      const known = candidates.length ? await this.db.select({ mint: instruments.externalId, market: markets.externalId })
        .from(instruments).innerJoin(markets, eq(instruments.marketId, markets.id))
        .where(and(eq(markets.providerCode, this.venue), eq(instruments.settlementAssetCode, 'USDC'),
          inArray(instruments.externalId, candidates))).limit(21) : []
      if (known.length > 20) throw new Error('jupiter_inventory_verification_limit')
      const precision = new Map<string, number>()
      for (let i = 0; i < known.length; i += 2) {
        const batch = known.slice(i, i + 2).map((row) => row.mint)
        const proofs = await this.verifier.verify(batch, request.signal, this.venue === 'jupiter' ? 'forecast' : 'tokenized_kalshi')
        if (proofs.some((proof) => proof.finalizedSlot < snapshot.slot)) throw new Error('solana_inventory_verification_slot')
        for (const mint of batch) {
          const proof = proofs.find((item) => item.mint === mint)
          if (!proof) throw new Error('solana_inventory_mint_unverified')
          precision.set(mint, proof.decimals)
        }
      }
      const records: NormalizedRecord[] = known.map(({ mint, market }) => {
        const held = snapshot.accounts.filter((item) => item.mint === mint)
        const decimals = precision.get(mint)!
        if (decimals > 18 || this.venue === 'jupiter' && decimals !== 6 || held.some((item) => item.tokenAmount.decimals !== decimals)) {
          throw new Error('solana_inventory_mint_precision')
        }
        const units = held.reduce((sum, item) => sum + BigInt(item.tokenAmount.amount), 0n)
        return { kind: 'position', externalId: mint, externalMarketId: market, externalInstrumentId: mint,
          observedAt: snapshot.retrievedAt, quantity: new Decimal(units.toString()).div(new Decimal(10).pow(decimals)).toFixed(),
          settlementAssetCode: 'USDC', origin: 'provider_reported', reconciliationStatus: 'not_started',
          averageCostPrice: null, markPrice: null, markAt: null,
          rawPayload: { chain: 'solana-mainnet', tokenProgram: token2022Program, collateralMint: solanaUsdcMint, finalizedSlot: snapshot.slot } }
      })
      return { payload: records, nextCursor: null, checkpoint: String(snapshot.slot), coverage: { positions: {
        status: 'partial', sourceAsOf: snapshot.retrievedAt, coverageStart: null, coverageEnd: null,
        reasonCode: this.venue === 'jupiter' ? 'registered_forecast_mints_only' : 'registered_dflow_usdc_mints_only',
      } } }
    } catch (error) {
      if (error instanceof ProviderAdapterError) throw error
      throw new ProviderAdapterError('jupiter_inventory_unavailable', true)
    }
  }

  normalizePage(page: ProviderPage): NormalizedRecord[] { return page.payload as NormalizedRecord[] }
}
