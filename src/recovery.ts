/**
 * The recovery key: a second way into every sealed pyramid, kept offline.
 *
 * Each pyramid's data key (DEK, vault.ts) is normally wrapped only under the
 * person's key from finereli-login, which is derived from the login service's
 * master secret. Lose that secret and every pyramid is gone. So the DEK is
 * also wrapped to a recovery PUBLIC key (X25519): the server holds only the
 * public half (RECOVERY_PUBLIC_KEY), which can lock but never unlock. The
 * private half exists only offline, written in a form a person can copy by
 * hand. Either secret alone opens a pyramid.
 *
 * It grants no access the operator lacks already (whoever holds the login
 * master secret can derive every key); it removes a single point of loss.
 *
 * Pure WebCrypto, no node: the Worker and the offline scripts (scripts/
 * recovery-key.ts, scripts/check-keys.ts) share this file, so what one seals
 * the other opens.
 */

// ---------- the hand-copyable form ----------

/** Crockford base32: no I, L, O or U, so nothing is easily misread. Decoding forgives case, O for 0, and I or L for 1. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function base32(bytes: Uint8Array): string {
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function unbase32(s: string, bytes: number): Uint8Array | null {
  const out = new Uint8Array(bytes);
  let bits = 0, value = 0, i = 0;
  for (const ch of s) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) return null;
    value = (value << 5) | v; bits += 5;
    if (bits >= 8) { if (i < bytes) out[i++] = (value >>> (bits - 8)) & 255; bits -= 8; }
  }
  return i === bytes ? out : null;
}

async function sha256(data: Uint8Array | string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : data));
}

/** 32 bytes as 52 base32 characters plus a 4-character checksum, in 14 groups of 4: easy to copy, and a typo is caught. */
export async function encodeRecoveryKey(raw: Uint8Array): Promise<string> {
  const body = base32(raw);
  const check = base32(await sha256(raw)).slice(0, 4);
  return (body + check).match(/.{1,4}/g)!.join('-');
}

/** The 32 bytes back from a hand-typed key, or null if the checksum doesn't match (a typo). */
export async function decodeRecoveryKey(typed: string): Promise<Uint8Array | null> {
  const s = typed.toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');
  if (s.length !== 56) return null;
  const raw = unbase32(s.slice(0, 52), 32);
  if (!raw) return null;
  return base32(await sha256(raw)).slice(0, 4) === s.slice(52) ? raw : null;
}

// ---------- X25519 ----------

const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

/** The fixed PKCS#8 wrapper for a raw X25519 private key (WebCrypto won't import a raw private key). */
const PKCS8_X25519 = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20]);
const X25519 = { name: 'X25519' } as const;

/** A new recovery key pair: the private half to copy by hand, the public half for RECOVERY_PUBLIC_KEY. */
export async function generateRecoveryKey(): Promise<{ privateKey: string; publicKey: string }> {
  const pair = (await crypto.subtle.generateKey(X25519, true, ['deriveBits'])) as CryptoKeyPair;
  const pkcs8 = new Uint8Array((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer);
  const raw = pkcs8.slice(pkcs8.length - 32);
  const pub = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  return { privateKey: await encodeRecoveryKey(raw), publicKey: b64u(pub) };
}

/** A short name for a public key, stored with each wrap, so a pyramid knows which recovery key it is wrapped to. */
export async function recoveryKeyId(publicKey: string): Promise<string> {
  return b64u((await sha256(unb64u(publicKey))).slice(0, 6));
}

async function kekFrom(shared: ArrayBuffer, ephPub: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: ephPub, info: new TextEncoder().encode('pyramid-recovery-v1') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** The DEK wrapped to a recovery public key. */
export interface RecoveryWrap { id: string; eph: string; wrapped: string }

/** Wrap a DEK to the recovery public key (ECIES: an ephemeral X25519 key, HKDF, AES-GCM). */
export async function recoveryWrap(dek: Uint8Array, publicKey: string): Promise<RecoveryWrap> {
  const pub = await crypto.subtle.importKey('raw', unb64u(publicKey), X25519, false, []);
  const eph = (await crypto.subtle.generateKey(X25519, true, ['deriveBits'])) as CryptoKeyPair;
  const ephPub = new Uint8Array((await crypto.subtle.exportKey('raw', eph.publicKey)) as ArrayBuffer);
  const shared = await crypto.subtle.deriveBits({ name: 'X25519', public: pub } as unknown as Parameters<SubtleCrypto["deriveBits"]>[0], eph.privateKey, 256);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await kekFrom(shared, ephPub), dek));
  return { id: await recoveryKeyId(publicKey), eph: b64u(ephPub), wrapped: b64u(new Uint8Array([...iv, ...ct])) };
}

/** The DEK back from a wrap and the hand-typed private key, or null if the key is wrong. */
export async function recoveryUnwrap(wrap: RecoveryWrap, typedPrivateKey: string): Promise<Uint8Array | null> {
  const raw = await decodeRecoveryKey(typedPrivateKey);
  if (!raw) return null;
  try {
    const priv = await crypto.subtle.importKey('pkcs8', new Uint8Array([...PKCS8_X25519, ...raw]), X25519, false, ['deriveBits']);
    const ephPub = unb64u(wrap.eph);
    const eph = await crypto.subtle.importKey('raw', ephPub, X25519, false, []);
    const shared = await crypto.subtle.deriveBits({ name: 'X25519', public: eph } as unknown as Parameters<SubtleCrypto["deriveBits"]>[0], priv, 256);
    const blob = unb64u(wrap.wrapped);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.slice(0, 12) }, await kekFrom(shared, ephPub), blob.slice(12)));
  } catch { return null; }
}

// ---------- checking keys offline (scripts/check-keys.ts) ----------

/** finereli-login's appKey: the person's key for an app, from the master secret. Must match finereli-login src/keys.ts exactly. */
export async function appKeyFrom(secret: string, aud: string, sub: string, version = 2): Promise<string> {
  const base = await crypto.subtle.importKey('raw', unb64(secret), 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode(aud), info: new TextEncoder().encode(`finereli-login:key:v${version}:${sub}`) },
    base, 256);
  return b64u(new Uint8Array(bits));
}

/** Open one of vault.ts's sealed values ([format 1][nonce 12][ciphertext][tag 16]) with WebCrypto. Null if the key is wrong. */
export async function openSealed(key: Uint8Array, sealedB64: string, aad: string): Promise<Uint8Array | null> {
  const blob = unb64(sealedB64);
  if (blob[0] !== 1) return null;
  try {
    const k = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.slice(1, 13), additionalData: new TextEncoder().encode(aad) }, k, blob.slice(13)));
  } catch { return null; }
}

/** Whether a DEK is this pyramid's: it opens the record's check value. */
export async function dekOpensCheck(dek: Uint8Array, checkB64: string): Promise<boolean> {
  const hk = await crypto.subtle.importKey('raw', dek, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const data = new Uint8Array(await crypto.subtle.sign('HMAC', hk, new TextEncoder().encode('pyramid:data')));
  const out = await openSealed(data, checkB64, 'check');
  return !!out && new TextDecoder().decode(out) === 'pyramid';
}

export const toB64u = b64u;
export const fromB64u = unb64u;
export const toB64 = b64;
