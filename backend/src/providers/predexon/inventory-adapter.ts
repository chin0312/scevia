import { and, eq, inArray } from 'drizzle-orm'
import type { Database } from '../../db/client.js'
import { instruments, marketInstrumentMappings, markets } from '../../db/schema.js'
import type { NormalizedRecord, ProviderCapabilities } from '../../domain/model.js'
import { ProviderAdapterError, type FetchPageRequest, type ProviderAdapter, type ProviderPage } from '../adapter.js'
import type { PredexonClient } from './client.js'
import { predexonPositionEvidence, type ReviewedPolymarketPosition } from './wallet-evidence.js'

export class PredexonInventoryAdapter implements ProviderAdapter {
  readonly capabilities: ProviderCapabilities = {
    providerCode: 'polymarket', displayName: 'Polymarket reported inventory via Predexon', adapterKind: 'production',
    accountKinds: ['public_wallet'], operations: { positions: 'supported', markets: 'unsupported', prices: 'unsupported',
      fills: 'unsupported', activity: 'unsupported', cash_balances: 'unsupported', cash_movements: 'unsupported', settlements: 'unsupported' },
    streams: [{ name: 'predexon_positions', entities: ['positions'], strategy: 'full_refresh', snapshotSemantics: { positions: 'incremental' } }],
    pagination: 'supported', incrementalSync: 'unsupported',
  }

  constructor(private readonly db: Pick<Database, 'select'>, private readonly client: Pick<PredexonClient, 'walletPositions'>) {}

  async fetchPage(request: FetchPageRequest): Promise<ProviderPage> {
    if (request.streamName !== 'predexon_positions') throw new ProviderAdapterError('predexon_inventory_scope', false)
    const snapshot = await this.client.walletPositions(request.externalAccountId,
      { includeClosed: true, ...(request.cursor ? { cursor: request.cursor } : {}) }, request.signal)
    const tokens = [...new Set(snapshot.positions.map((item) => item.clobToken))]
    const rows = tokens.length ? await this.db.select({ conditionId: markets.externalId, nativePosition: instruments.externalId,
      clobToken: marketInstrumentMappings.subscriptionToken, asset: marketInstrumentMappings.asset })
      .from(marketInstrumentMappings).innerJoin(instruments, eq(instruments.id, marketInstrumentMappings.instrumentId))
      .innerJoin(markets, eq(markets.id, instruments.marketId))
      .where(and(eq(markets.providerCode, 'polymarket'), eq(marketInstrumentMappings.provider, 'polymarket'),
        eq(instruments.settlementAssetCode, marketInstrumentMappings.asset), eq(markets.settlementAssetCode, marketInstrumentMappings.asset),
        inArray(marketInstrumentMappings.subscriptionToken, tokens))) : []
    const reviewed = rows.filter((item): item is ReviewedPolymarketPosition => item.asset === 'USDC' || item.asset === 'PUSD')
    const evidence = predexonPositionEvidence(snapshot, reviewed)
    return { payload: evidence.records, nextCursor: evidence.nextCursor, checkpoint: null, coverage: { positions: {
      status: 'partial', sourceAsOf: snapshot.retrievedAt, coverageStart: null, coverageEnd: null,
      reasonCode: evidence.unmapped ? 'predexon_unmapped_inventory' : 'predexon_reported_inventory_only',
    } } }
  }

  normalizePage(page: ProviderPage): NormalizedRecord[] { return page.payload as NormalizedRecord[] }
}
