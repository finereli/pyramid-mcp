/**
 * Everything that touches keys. MemoryDO asks a Vault to seal and open values
 * and never sees a key itself. The same model as whatsapp-mcp's vault.ts:
 *
 *   - Each pyramid has a random data key (DEK). It never touches storage in
 *     the clear: only a copy wrapped under the person's key is stored.
 *   - The person's key comes from finereli-login: HKDF of the login service's
 *     master secret, this app's origin and their Google id. Pyramid holds it
 *     only while a request of theirs is running: inside the OAuth grant (which
 *     workers-oauth-provider keeps sealed under the token) or fetched through
 *     the KeyApi binding for Slow Reader.
 *   - With the DEK, every memory text, model name and description, portrait
 *     and embedding is sealed with AES-256-GCM. Model names are sealed
 *     deterministically (the nonce is a MAC of the name), so a name can still
 *     be looked up by equality; that reveals only which rows share a name.
 *
 * A second copy of the DEK is wrapped to an offline recovery key (recovery.ts),
 * so losing the login service's master secret doesn't lose every pyramid.
 *
 * What this does not protect against: whoever runs the login service can
 * derive keys, an operator who deploys modified code can read what passes
 * through, and the server handles plaintext while it works (synthesis sends
 * it to Workers AI). It is encryption at rest, not end-to-end.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { recoveryWrap, type RecoveryWrap } from './recovery.js';

const FORMAT = 1;
const NONCE = 12;
const TAG = 16;
/** Bytes a sealed value adds to its plaintext: format byte, nonce, tag. */
export const SEAL_OVERHEAD = 1 + NONCE + TAG;

const hmac = (key: Buffer, label: string | Buffer) => createHmac('sha256', key).update(label).digest();
/** What SqlStorage wants for a BLOB: a bare ArrayBuffer, not a view into a larger one. */
const toBlob = (b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const fromBlob = (x: ArrayBuffer | Uint8Array): Buffer => (x instanceof Uint8Array ? Buffer.from(x.buffer, x.byteOffset, x.byteLength) : Buffer.from(x));

function sealBytes(key: Buffer, plain: Buffer, aad: string, nonce: Buffer = randomBytes(NONCE)): Buffer {
  const c = createCipheriv('aes-256-gcm', key, nonce);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([Buffer.from([FORMAT]), nonce, body, c.getAuthTag()]);
}

function openBytes(key: Buffer, blob: Buffer, aad: string): Buffer {
  if (blob.length < SEAL_OVERHEAD || blob[0] !== FORMAT) throw new Error('unrecognised ciphertext');
  const d = createDecipheriv('aes-256-gcm', key, blob.subarray(1, 1 + NONCE));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(blob.subarray(blob.length - TAG));
  return Buffer.concat([d.update(blob.subarray(1 + NONCE, blob.length - TAG)), d.final()]);
}

/** What a pyramid stores about its key: the DEK, wrapped. Useless without the person's key. */
export interface VaultRecord {
  v: 1;
  wrapped: string; // base64, the DEK sealed under the person's key
  created: number;
  /** base64, "pyramid" sealed under the DEK's data subkey: proves a DEK is this pyramid's (scripts/check-keys.ts, rekey). */
  check?: string;
  /** The DEK wrapped to the offline recovery key, when RECOVERY_PUBLIC_KEY is set. */
  recovery?: RecoveryWrap;
}

/** The person's key from finereli-login (32 bytes, base64url) as raw bytes, or null if it isn't one. */
export function personKey(b64url: string | null | undefined): Buffer | null {
  if (!b64url) return null;
  const raw = Buffer.from(b64url, 'base64url');
  return raw.length === 32 ? raw : null;
}

export function createVault(key: Buffer): { record: VaultRecord; vault: Vault } {
  const vault = new Vault(randomBytes(32));
  return { record: { v: 1, wrapped: vault.wrapFor(key), created: Date.now(), check: vault.check() }, vault };
}

/** The vault if `key` is the one this pyramid was made with, otherwise null. */
export function openVault(key: Buffer, record: VaultRecord): Vault | null {
  try { return new Vault(openBytes(key, Buffer.from(record.wrapped, 'base64'), 'pyramid-dek')); } catch { return null; }
}

/** A vault from a DEK recovered offline, if it is this pyramid's (it opens the record's check). */
export function vaultFromDek(dek: Buffer, record: VaultRecord): Vault | null {
  if (dek.length !== 32 || !record.check) return null;
  const v = new Vault(dek);
  try { return openBytes(v.dataKey(), Buffer.from(record.check, 'base64'), 'check').toString() === 'pyramid' ? v : null; } catch { return null; }
}

/** Seal a small value so only the holder of `token` can open it (export links carry the person's key this way). */
export function sealForToken(token: string, plain: string): string {
  return sealBytes(hmac(Buffer.from(token), 'pyramid-token'), Buffer.from(plain, 'utf8'), 'token').toString('base64');
}
export function openForToken(token: string, sealed: string): string | null {
  try { return openBytes(hmac(Buffer.from(token), 'pyramid-token'), Buffer.from(sealed, 'base64'), 'token').toString('utf8'); } catch { return null; }
}

/** Column labels, bound into each seal so a value can't be moved to another column. */
export type Field = 'obs.text' | 'sum.text' | 'model.desc' | 'portrait.text' | 'portrait.why' | 'obs.vec' | 'sum.vec';

export class Vault {
  private readonly data: Buffer;
  private readonly names: Buffer;
  private readonly nameNonces: Buffer;

  constructor(private readonly dek: Buffer) {
    // Independent subkeys, so the deterministic name scheme never shares a key with the random-nonce one.
    this.data = hmac(dek, 'pyramid:data');
    this.names = hmac(dek, 'pyramid:names');
    this.nameNonces = hmac(dek, 'pyramid:name-nonces');
  }

  /** The DEK wrapped under a person's key, for the record. */
  wrapFor(key: Buffer): string {
    return sealBytes(key, this.dek, 'pyramid-dek').toString('base64');
  }
  /** The DEK wrapped to the offline recovery public key. */
  wrapForRecovery(publicKey: string): Promise<RecoveryWrap> {
    return recoveryWrap(new Uint8Array(this.dek), publicKey);
  }
  /** The record's check value. */
  check(): string {
    return sealBytes(this.data, Buffer.from('pyramid'), 'check').toString('base64');
  }
  dataKey(): Buffer {
    return this.data;
  }

  sealText(text: string, field: Field): ArrayBuffer {
    return toBlob(sealBytes(this.data, Buffer.from(text, 'utf8'), field));
  }
  openText(blob: ArrayBuffer | Uint8Array, field: Field): string {
    return openBytes(this.data, fromBlob(blob), field).toString('utf8');
  }

  sealBytes(bytes: ArrayBuffer | Uint8Array, field: Field): ArrayBuffer {
    return toBlob(sealBytes(this.data, fromBlob(bytes), field));
  }
  openBytes(blob: ArrayBuffer | Uint8Array, field: Field): ArrayBuffer {
    return toBlob(openBytes(this.data, fromBlob(blob), field));
  }

  /** The same name always seals to the same bytes, so `WHERE name = ?` and UNIQUE keep working. */
  sealName(name: string): ArrayBuffer {
    const nonce = hmac(this.nameNonces, name).subarray(0, NONCE);
    return toBlob(sealBytes(this.names, Buffer.from(name, 'utf8'), 'model.name', nonce));
  }
  openName(blob: ArrayBuffer | Uint8Array): string {
    return openBytes(this.names, fromBlob(blob), 'model.name').toString('utf8');
  }
}
