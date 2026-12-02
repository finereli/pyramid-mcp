import { SELF, env } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import { splitStatements, importable, literal } from '../src/dump.js';

const newKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fresh = () => { const name = 'bak-' + crypto.randomUUID(); return { name, u: env.MEMORY_DO.get(env.MEMORY_DO.idFromName(name)) }; };

async function seed(u: ReturnType<typeof fresh>['u']) {
  await u.enableStubSynthesis();
  await u.createModel('yael', "The marriage; it's complicated");
  for (let i = 0; i < 12; i++) await u.addObservation(`Note ${i} about Tivon; a 'quoted' word,\nand a second line. ${crypto.randomUUID()}`, ['yael', 'user'], 'direct', Array.from({ length: 1024 }, () => Math.random() - 0.5));
  await u.saveSelfPortrait('I keep notes for Eli.', 'start', 'coder');
  await u.setTimezone('Europe/Skopje');
  const m = await u.getModel('yael');
  await u.advancePyramid(m!.id);
}

describe('backup: export by link, import into an empty pyramid', () => {
  it('splits statements on semicolons outside quotes, and imports only memory inserts', () => {
    const sql = `-- a comment; with a semicolon\nCREATE TABLE x (a);\nINSERT INTO observations (id, text) VALUES ('1', 'a; b ''c''\nd');\nINSERT INTO config (key, value) VALUES ('vault', '{}');\nINSERT INTO config (key, value) VALUES ('timezone', 'UTC');\nDROP TABLE models;`;
    const st = splitStatements(sql);
    expect(st).toHaveLength(5);
    expect(st[1]).toBe(`INSERT INTO observations (id, text) VALUES ('1', 'a; b ''c''\nd')`);
    expect(st.filter(importable)).toEqual([st[1], st[3]]);
    expect(literal(new Uint8Array([1, 255]))).toBe("X'01ff'");
  });

  it('a sealed pyramid exports through a one-use link, plain and whole, and restores into a fresh one', async () => {
    const { u } = fresh();
    const key = newKey();
    await u.unlock(key);
    await seed(u);
    const { url, expires } = await u.createExport(true);
    expect(expires).toBeGreaterThan(Date.now());
    expect(url).toMatch(/\/export\/[0-9a-f]{64}\/[A-Za-z0-9_-]{43}$/);
    expect(await u.plainValueCount()).toBe(0); // nothing plain stored for the link

    const path = new URL(url).pathname;
    const res = await SELF.fetch(`https://example.com${path}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toMatch(/pyramid-\d{4}-\d{2}-\d{2}\.sql/);
    const dump = await res.text();
    expect(dump).toContain("The marriage; it''s complicated");
    expect(dump).toContain('INSERT INTO summaries');
    expect(dump).toContain('I keep notes for Eli.');
    expect(dump).toContain("'Europe/Skopje'");
    expect(dump).not.toContain("'vault'");
    expect(dump).toMatch(/X'[0-9a-f]{8192}'/); // a plain 1024-float vector
    expect((await SELF.fetch(`https://example.com${path}`)).status).toBe(404); // once only

    // Restore into a new, sealed pyramid.
    const { u: v } = fresh();
    await v.unlock(newKey());
    const r = await v.importDump(dump);
    expect(r.ok).toBe(true);
    expect(await v.plainValueCount()).toBe(0);
    const yael = await v.getModel('yael');
    expect(yael?.description).toBe("The marriage; it's complicated");
    const notes = await v.listObservationsForModel(yael!.id);
    expect(notes).toHaveLength(12);
    expect(notes.some(n => n.text.includes("a 'quoted' word,\nand a second line"))).toBe(true);
    expect((await v.listSummariesForModel(yael!.id)).length).toBeGreaterThan(0);
    expect((await v.getSelfPortrait('coder'))?.text).toBe('I keep notes for Eli.');
    expect(await v.getTimezone()).toBe('Europe/Skopje');
    expect((await v.searchObservations(Array.from({ length: 1024 }, () => Math.random()), 3)).length).toBe(3);
    // A second import is refused: the pyramid isn't empty any more.
    expect((await v.importDump(dump)).ok).toBe(false);
    await v.finishImport();
    expect((await v.importDump(dump, { append: true })).ok).toBe(false); // no import open
  });

  it('restores a big dump through /admin/import in batches', async () => {
    const { u } = fresh();
    await seed(u);
    const { url } = await u.createExport(true);
    const dump = await (await SELF.fetch(`https://example.com${new URL(url).pathname}`)).text();
    const { adminHandler } = await import('../src/dev-handler.js');
    const target = 'bak-' + crypto.randomUUID();
    const res = await adminHandler(new Request('https://example.com/admin/import', { method: 'POST', headers: { 'x-admin-token': 'adm' }, body: JSON.stringify({ userId: target, sql: dump, batchBytes: 20_000 }) }), { ...(env as never as object), ADMIN_TOKEN: 'adm' } as never);
    const out = (await res.json()) as { ok: boolean; batches: number };
    expect(out.ok).toBe(true);
    expect(out.batches).toBeGreaterThan(3);
    const v = env.MEMORY_DO.get(env.MEMORY_DO.idFromName(target));
    expect(await v.listObservationsForModel((await v.getModel('yael'))!.id)).toHaveLength(12);
  });

  it('refuses expired, unknown and malformed links', async () => {
    const { u } = fresh();
    await seed(u);
    const { url } = await u.createExport(false);
    const path = new URL(url).pathname;
    expect((await SELF.fetch(`https://example.com${path.slice(0, -1)}${path.endsWith('A') ? 'B' : 'A'}`)).status).toBe(404);
    expect(await (await SELF.fetch('https://example.com/export/zz/abc')).text()).not.toContain('INSERT'); // falls through to the plain landing text
    const dump = await (await SELF.fetch(`https://example.com${path}`)).text();
    expect(dump).not.toMatch(/X'[0-9a-f]{8192}'/); // vectors: false
  });

  it('is offered as a tool that answers with the link', async () => {
    const name = 'bak-' + crypto.randomUUID();
    const res = await SELF.fetch('https://example.com/mcp', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-user-id': name },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'export_memory', arguments: {} } }),
    });
    const text = ((await res.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text;
    expect(text).toMatch(/https:\/\/example\.com\/export\/[0-9a-f]{64}\//);
    expect(text).toContain('curl -o');
  });
});
