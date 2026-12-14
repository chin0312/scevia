import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { and, eq, isNull } from 'drizzle-orm'
import type { Database } from '../../db/client.js'
import { portfolios, providerAccounts, providerCredentials } from '../../db/schema.js'
import { ProviderAdapterError } from '../adapter.js'

/* Read-only Kalshi API keys connected by their owner. The private key is sealed with the server's credential key
   (AES-256-GCM, a fresh nonce per seal) and bound to its account and source, so a sealed row copied to another account
   or source doesn't open. Plain key material exists only in memory while a request is signed; it is never logged,
   returned, or written anywhere else. */

export const CREDENTIAL_KEY_VERSION = 1
const MAX_KEY_BYTES = 16_384

function associated(accountId: string, sourceId: string, keyId: string) {
  return Buffer.from(['scevia-credential', String(CREDENTIAL_KEY_VERSION), accountId, sourceId, keyId].join('\u0000'))
}

export function sealCredential(key: Buffer, accountId: string, sourceId: string, keyId: string, material: Buffer) {
  if (key.length !== 32) throw new Error('credential key must be 32 bytes')
  if (material.length === 0 || material.length > MAX_KEY_BYTES) throw new ProviderAdapterError('kalshi_signing_key_unsupported', false)
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(associated(accountId, sourceId, keyId))
  const sealed = Buffer.concat([cipher.update(material), cipher.final()])
  return { keyVersion: CREDENTIAL_KEY_VERSION, nonce: nonce.toString('base64'), sealed: sealed.toString('base64'), tag: cipher.getAuthTag().toString('base64') }
}

export function openCredential(key: Buffer, accountId: string, sourceId: string, row: { keyId: string; keyVersion: number; nonce: string; sealed: string; tag: string }) {
  if (row.keyVersion !== CREDENTIAL_KEY_VERSION) throw new ProviderAdapterError('kalshi_credential_unavailable', false)
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(row.nonce, 'base64'))
    decipher.setAAD(associated(accountId, sourceId, row.keyId))
    decipher.setAuthTag(Buffer.from(row.tag, 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(row.sealed, 'base64')), decipher.final()])
  } catch {
    throw new ProviderAdapterError('kalshi_credential_unavailable', false)
  }
}

/** The sealed credential of an enabled, connected Kalshi account of a real (not demo or simulation) portfolio. */
export async function connectedCredential(database: Database, accountId: string, sourceId: string) {
  const [row] = await database.select({ keyId: providerCredentials.keyId, keyVersion: providerCredentials.keyVersion, nonce: providerCredentials.nonce,
    sealed: providerCredentials.sealed, tag: providerCredentials.tag })
    .from(providerCredentials)
    .innerJoin(providerAccounts, eq(providerAccounts.id, providerCredentials.accountId))
    .innerJoin(portfolios, eq(portfolios.id, providerAccounts.portfolioId))
    .where(and(eq(providerCredentials.accountId, accountId), eq(providerAccounts.providerCode, 'kalshi'), eq(providerAccounts.kind, 'authenticated_account'),
      eq(providerAccounts.externalAccountId, sourceId), isNull(providerAccounts.disabledAt), isNull(portfolios.demo), isNull(portfolios.archivedAt),
      eq(portfolios.simulationOnly, false)))
    .limit(1)
  return row ?? null
}
