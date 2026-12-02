// pwa-kit: vault/functions/vault.ts v1
/**
 * Encryption at rest for one person's data. The app asks a Vault to seal and
 * open values and never handles a key itself.
 *
 *   - Each person (or each store: a Durable Object, a set of rows) has a random
 *     data key (DEK). It never touches storage in the clear: only a copy wrapped
 *     under the person's key is stored, in a VaultRecord.
 *   - The person's key comes from finereli-login (login-key.ts): HKDF of the
 *     login service's master secret, the app's origin and their Google id. The
 *     app holds it only while a request of theirs runs, so a leaked database or
 *     a look inside Cloudflare shows nothing readable.
 *   - A second copy of the DEK is wrapped to the offline recovery key
 *     (recovery.ts), so losing the master secret loses nothing.
 *   - Values are sealed with AES-256-GCM, each under a label naming its column,
 *     so a sealed value can't be moved to another column. `sealLookup` is
 *     deterministic (the nonce is a MAC of the value) so `WHERE col = ?` and
 *     UNIQUE still work; that reveals only which rows hold the same value.
 *
 * Synchronous on purpose (node:crypto, so the Worker needs `nodejs_compat`):
 * an app seals and opens inside SQL row loops and transactionSync.
 *
 * What this does not protect against, and apps using it must say so: whoever
 * runs the login service can derive keys, an operator who deploys modified
 * code can read what passes through, and the server handles plaintext while
 * it works. It is encryption at rest, not end-to-end.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { recoveryWrap, type RecoveryWrap } from './recovery'

const FORMAT = 1
const NONCE = 12
const TAG = 16
/** Bytes a sealed value adds to its plaintext: format byte, nonce, tag. Odd, so a sealed vector (n*4 + 29) is told from a plain one by length. */
export const SEAL_OVERHEAD = 1 + NONCE + TAG

const hmac = (key: Buffer, label: string | Buffer) => createHmac('sha256', key).update(label).digest()
/** What SqlStorage and D1 want for a BLOB: a bare ArrayBuffer, not a view into a larger one. */
const toBlob = (b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const fromBlob = (x: ArrayBuffer | Uint8Array): Buffer => (x instanceof Uint8Array ? Buffer.from(x.buffer, x.byteOffset, x.byteLength) : Buffer.from(x))

function sealRaw(key: Buffer, plain: Buffer, aad: string, nonce: Buffer = randomBytes(NONCE)): Buffer {
  const c = createCipheriv('aes-256-gcm', key, nonce)
  c.setAAD(Buffer.from(aad))
  const body = Buffer.concat([c.update(plain), c.final()])
  return Buffer.concat([Buffer.from([FORMAT]), nonce, body, c.getAuthTag()])
}

function openRaw(key: Buffer, blob: Buffer, aad: string): Buffer {
  if (blob.length < SEAL_OVERHEAD || blob[0] !== FORMAT) throw new Error('unrecognised ciphertext')
  const d = createDecipheriv('aes-256-gcm', key, blob.subarray(1, 1 + NONCE))
  d.setAAD(Buffer.from(aad))
  d.setAuthTag(blob.subarray(blob.length - TAG))
  return Buffer.concat([d.update(blob.subarray(1 + NONCE, blob.length - TAG)), d.final()])
}

/** What the app stores about the key: the DEK, wrapped. Useless without the person's key or the recovery key. */
export interface VaultRecord {
  v: 1
  /** base64, the DEK sealed under the person's key */
  wrapped: string
  created: number
  /** base64, "vault" sealed under the DEK's data subkey: proves a DEK belongs to this record (check-keys, rekey). */
  check?: string
  /** The DEK wrapped to the offline recovery key, when the app has RECOVERY_PUBLIC_KEY. */
  recovery?: RecoveryWrap
}

/** A person's key from finereli-login (32 bytes, base64url) as raw bytes, or null if it isn't one. */
export function personKey(b64url: string | null | undefined): Buffer | null {
  if (!b64url) return null
  const raw = Buffer.from(b64url, 'base64url')
  return raw.length === 32 ? raw : null
}

/** A new vault and its record. Wrap to the recovery key too: `record.recovery = await vault.wrapForRecovery(pub)`. */
export function createVault(key: Buffer): { record: VaultRecord; vault: Vault } {
  const vault = new Vault(randomBytes(32))
  return { record: { v: 1, wrapped: vault.wrapFor(key), created: Date.now(), check: vault.check() }, vault }
}

/** The vault if `key` is the one the record was made with, otherwise null. */
export function openVault(key: Buffer, record: VaultRecord): Vault | null {
  try { return new Vault(openRaw(key, Buffer.from(record.wrapped, 'base64'), 'vault-dek')) } catch { return null }
}

/** A vault from a DEK recovered offline (recovery.ts), if it belongs to this record. The emergency rekey path. */
export function vaultFromDek(dek: Buffer, record: VaultRecord): Vault | null {
  if (dek.length !== 32 || !record.check) return null
  const v = new Vault(dek)
  try { return openRaw(v.dataKey(), Buffer.from(record.check, 'base64'), 'check').toString() === 'vault' ? v : null } catch { return null }
}

/**
 * Seal a small value so only the holder of `token` can open it. For links that
 * must act for the person after their request ends (a backup download, a share
 * accepted later): the link's token carries their key, and nothing plain is stored.
 */
export function sealForToken(token: string, plain: string): string {
  return sealRaw(hmac(Buffer.from(token), 'vault-token'), Buffer.from(plain, 'utf8'), 'token').toString('base64')
}
export function openForToken(token: string, sealed: string): string | null {
  try { return openRaw(hmac(Buffer.from(token), 'vault-token'), Buffer.from(sealed, 'base64'), 'token').toString('utf8') } catch { return null }
}

export class Vault {
  private readonly data: Buffer
  private readonly lookups: Buffer
  private readonly lookupNonces: Buffer

  constructor(private readonly dek: Buffer) {
    // Independent subkeys, so the deterministic scheme never shares a key with the random-nonce one.
    this.data = hmac(dek, 'vault:data')
    this.lookups = hmac(dek, 'vault:lookups')
    this.lookupNonces = hmac(dek, 'vault:lookup-nonces')
  }

  /** The DEK wrapped under a person's key: the record's `wrapped`, and the rekey path's new wrap. */
  wrapFor(key: Buffer): string {
    return sealRaw(key, this.dek, 'vault-dek').toString('base64')
  }
  /** The DEK wrapped to the offline recovery public key. */
  wrapForRecovery(publicKey: string): Promise<RecoveryWrap> {
    return recoveryWrap(new Uint8Array(this.dek), publicKey)
  }
  /** The record's check value. */
  check(): string {
    return sealRaw(this.data, Buffer.from('vault'), 'check').toString('base64')
  }
  dataKey(): Buffer {
    return this.data
  }

  /** `label` names the column ('notes.text'): the same label must open it. */
  sealText(text: string, label: string): ArrayBuffer {
    return toBlob(sealRaw(this.data, Buffer.from(text, 'utf8'), label))
  }
  openText(blob: ArrayBuffer | Uint8Array, label: string): string {
    return openRaw(this.data, fromBlob(blob), label).toString('utf8')
  }

  sealBytes(bytes: ArrayBuffer | Uint8Array, label: string): ArrayBuffer {
    return toBlob(sealRaw(this.data, fromBlob(bytes), label))
  }
  openBytes(blob: ArrayBuffer | Uint8Array, label: string): ArrayBuffer {
    return toBlob(openRaw(this.data, fromBlob(blob), label))
  }

  /** The same value always seals to the same bytes (per label), so equality lookups and UNIQUE keep working. */
  sealLookup(value: string, label: string): ArrayBuffer {
    const nonce = hmac(this.lookupNonces, `${label}\u0000${value}`).subarray(0, NONCE)
    return toBlob(sealRaw(this.lookups, Buffer.from(value, 'utf8'), label, nonce))
  }
  openLookup(blob: ArrayBuffer | Uint8Array, label: string): string {
    return openRaw(this.lookups, fromBlob(blob), label).toString('utf8')
  }
}
