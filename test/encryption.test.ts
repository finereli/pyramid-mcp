import { SELF, env } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import { adminHandler } from '../src/dev-handler.js';
import type { Env } from '../src/index.js';
import { appKeyFrom, dekOpensCheck, recoveryUnwrap, toB64u } from '../src/recovery.js';

/** The private half of the throwaway test RECOVERY_PUBLIC_KEY in vitest.config.ts. */
const TEST_RECOVERY_KEY = '02YN-HKYV-TVYV-Y511-RNMG-WKD4-C10P-SN32-Q474-T6GE-JR70-TY91-C120-HNB9';

/** A key like finereli-login's: 32 random bytes, base64url. */
const newKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const stubFor = (name: string) => env.MEMORY_DO.get(env.MEMORY_DO.idFromName(name));
const fresh = () => { const name = 'enc-' + crypto.randomUUID(); return { name, u: stubFor(name) }; };

async function call(userId: string, key: string | null, name: string, args: object): Promise<{ status: number; text: string }> {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-user-id': userId };
  if (key) headers['x-pyramid-key'] = key;
  const res = await SELF.fetch('https://example.com/mcp', {
    method: 'POST', headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  if (res.status !== 200) return { status: res.status, text: await res.text() };
  const body = (await res.json()) as { result?: { content: Array<{ text: string }> } };
  return { status: 200, text: body.result?.content[0]?.text ?? '' };
}

describe('encryption at rest', () => {
  it('seals a plain pyramid in place the first time a key arrives, and everything still reads', async () => {
    const { name, u } = fresh();
    await u.createModel('yael', 'The marriage');
    await u.addObservation('Eli and Yael talked about Tivon over dinner.', ['yael', 'user']);
    await u.saveSelfPortrait('I am the reading companion.', 'first');
    expect(await u.plainValueCount()).toBeGreaterThan(0);
    expect(await u.isEncrypted()).toBe(false);

    const key = newKey();
    expect(await u.unlock(key)).toBe('ok');
    expect(await u.isEncrypted()).toBe(true);
    expect(await u.plainValueCount()).toBe(0);

    const m = await u.getModel('yael');
    expect(m?.description).toBe('The marriage');
    expect((await u.listObservationsForModel(m!.id))[0]!.text).toContain('Tivon');
    expect((await u.listModels()).map(x => x.name)).toEqual(['memory', 'system', 'user', 'world', 'yael']);
    expect((await u.getSelfPortrait())?.text).toBe('I am the reading companion.');

    // And through the tools, with the key on the request.
    const view = await call(name, key, 'load_model', { name: 'yael' });
    expect(view.text).toContain('Tivon');
  });

  it('stores new writes sealed, including names, and finds models by name', async () => {
    const { name, u } = fresh();
    const key = newKey();
    await u.unlock(key);
    expect((await call(name, key, 'create_model', { name: 'inner-life', description: 'Somatic practice' })).text).not.toMatch(/error/i);
    expect((await call(name, key, 'record_observation', { text: 'A body scan before sleep helped.', models: ['inner-life'] })).text).toMatch(/Recorded/);
    expect(await u.plainValueCount()).toBe(0);
    const view = await call(name, key, 'load_model', { name: 'inner-life' });
    expect(view.text).toContain('body scan');
    expect((await u.resolveModelNames(['Inner Life'])).resolved).toEqual(['inner-life']);
  });

  it('refuses a request without the key once sealed, and a wrong key always', async () => {
    const { name, u } = fresh();
    const key = newKey();
    await u.unlock(key);
    await u.lock();
    const locked = await call(name, null, 'load_memory', {});
    expect(locked.status).toBe(401);
    expect(locked.text).toContain('locked');
    await expect(u.listModels()).rejects.toThrow(/encrypted/);
    expect(await u.unlock(newKey())).toBe('wrong-key');
    expect((await call(name, newKey(), 'load_memory', {})).status).toBe(403);
    expect(await u.unlock('not-a-key')).toBe('wrong-key');
    // The right key opens it again.
    expect((await call(name, key, 'load_memory', {})).status).toBe(200);
  });

  it('keeps summaries, portraits and the pyramid working sealed', async () => {
    const { name, u } = fresh();
    const key = newKey();
    await u.unlock(key);
    await u.enableStubSynthesis();
    await u.createModel('proj', 'A project');
    for (let i = 0; i < 12; i++) await u.addObservation(`Project note number ${i}, with enough words to be distinct from the others ${crypto.randomUUID()}`, ['proj']);
    const m = await u.getModel('proj');
    const r = await u.advancePyramid(m!.id);
    expect(r.tier0).toBeGreaterThan(0);
    expect(await u.plainValueCount()).toBe(0);
    const sums = await u.listSummariesForModel(m!.id);
    expect(sums.length).toBeGreaterThan(0);
    expect(sums[0]!.sourceChars).toBeGreaterThan(0);
    expect((await call(name, key, 'edit_self', { old_text: '', new_text: 'I keep notes for Eli.', why: 'start' })).text).toMatch(/^Saved/);
    expect((await call(name, key, 'load_memory', {})).text).toContain('I keep notes for Eli.');
  });

  it('recalls by meaning over sealed vectors, opening only the texts it returns', async () => {
    const { name, u } = fresh();
    const key = newKey();
    await u.unlock(key);
    await call(name, key, 'record_observation', { text: 'Eli moved from Nelson in Canada to Tivon in Israel.', models: ['user'] });
    await call(name, key, 'record_observation', { text: 'The Bulgarian course teaches reading through spaced repetition.', models: ['world'] });
    expect(await u.plainValueCount()).toBe(0);
    const out = await call(name, key, 'recall', { query: 'where did he relocate to?' });
    expect(out.text.indexOf('Tivon')).toBeGreaterThan(-1);
    expect(out.text.indexOf('Tivon')).toBeLessThan(out.text.indexOf('Bulgarian') === -1 ? Infinity : out.text.indexOf('Bulgarian'));
  });

  it('keeps the vault through a reset, so a sealed pyramid never goes back to plain', async () => {
    const { u } = fresh();
    await u.unlock(newKey());
    await u.resetMemory();
    expect(await u.isEncrypted()).toBe(true);
    expect(await u.plainValueCount()).toBe(0);
  });

  it('keeps the operator out: /admin refuses a sealed pyramid, except to say it is sealed', async () => {
    const { name, u } = fresh();
    await u.createModel('yael', 'The marriage');
    const admin = (path: string, body: object) => adminHandler(new Request(`https://example.com${path}`, { method: 'POST', headers: { 'x-admin-token': 'adm' }, body: JSON.stringify(body) }), { ...(env as unknown as Env), ADMIN_TOKEN: 'adm' });
    expect((await admin('/admin/model', { userId: name, model: 'yael' })).status).toBe(200);
    await u.unlock(newKey()); // a request of the owner's has it open right now
    expect((await admin('/admin/model', { userId: name, model: 'yael' })).status).toBe(409);
    expect((await admin('/admin/seed', { userId: name, models: [], observations: [] })).status).toBe(409);
    expect(await (await admin('/admin/sealed', { userId: name })).json()).toMatchObject({ encrypted: true, plainValues: 0 });
  });

  it('wraps every vault to the recovery key too, so losing the login secret loses nothing', async () => {
    const { u } = fresh();
    await u.createModel('yael', 'The marriage');
    const oldKey = newKey();
    await u.unlock(oldKey);
    const record = (await u.vaultRecord())!;
    expect(record.recovery?.id).toBeTruthy();
    // Offline: the hand-copied recovery key opens the DEK, and the DEK proves itself against the check value.
    const dek = await recoveryUnwrap(record.recovery!, TEST_RECOVERY_KEY.toLowerCase());
    expect(dek).not.toBeNull();
    expect(await dekOpensCheck(dek!, record.check!)).toBe(true);
    expect(await recoveryUnwrap(record.recovery!, TEST_RECOVERY_KEY.replace('02YN', '02YM'))).toBeNull();

    // The day the master secret is lost: rewrap the DEK under a key from the new secret.
    const replacement = newKey();
    expect(await u.rekey(toB64u(new Uint8Array(32)), replacement)).toMatchObject({ ok: false });
    expect(await u.rekey(toB64u(dek!), replacement)).toEqual({ ok: true });
    expect(await u.unlock(oldKey)).toBe('wrong-key');
    expect(await u.unlock(replacement)).toBe('ok');
    expect((await u.getModel('yael'))?.description).toBe('The marriage');
  });

  it("derives the person's key exactly as finereli-login does, so check-keys can test KEY_SECRET_2 offline", async () => {
    // A known answer from finereli-login's appKey (its test suite uses the same HKDF inputs).
    const secret = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
    const a = await appKeyFrom(secret, 'https://pyramid.finereli.com', 'g-1', 2);
    const b = await appKeyFrom(secret, 'https://read.finereli.com', 'g-1', 2);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(a).toBe('J9LZthR3MO9q7nTbK4PKAX6v3jcCj1Sqw0b-koiD44M'); // finereli-login appKey(secret, pyramid origin, 'g-1', 2)
  });
});
