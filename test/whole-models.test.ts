import { SELF, env, runInDurableObject } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';

const newKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
// SKILLS_ALLOW in vitest.config.ts names skill-0 to skill-19; nobody else can keep a model whole.
let next = 0;
const user = () => `skill-${next++}`;
const stub = (u: string) => env.MEMORY_DO.get(env.MEMORY_DO.idFromName(u));
const tick = () => new Promise(r => setTimeout(r, 5));

async function rpc(u: string, method: string, params: object = {}, headers: Record<string, string> = {}): Promise<{ result?: any; error?: { message: string } }> {
  const res = await SELF.fetch('https://example.com/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user-id': u, ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return res.json();
}
const call = async (u: string, name: string, args: object = {}, headers: Record<string, string> = {}): Promise<string> =>
  (await rpc(u, 'tools/call', { name, arguments: args }, headers)).result.content[0].text;
const note = async (u: string, text: string) => { expect(await call(u, 'record_observation', { text, models: ['baking'] })).toContain('Recorded'); await tick(); };
const load = (u: string, since?: string) => call(u, 'load_model', { name: 'baking', ...(since ? { since } : {}) });
const stamp = (view: string) => /_As of (\S+): pass/.exec(view)![1]!;
const rewrite = (u: string, text: string, as_of: string) => call(u, 'rewrite_model', { name: 'baking', text, as_of });
async function whole(): Promise<string> {
  const u = user();
  await call(u, 'create_model', { name: 'baking', description: 'How we bake bread' });
  expect(await call(u, 'set_summaries', { name: 'baking', summaries: false })).toContain('kept whole');
  return u;
}

describe('models kept whole', () => {
  it('shows every note word for word and never summarizes them; switching back summarizes again', async () => {
    const u = await whole();
    const s = stub(u);
    await s.enableStubSynthesis();
    for (let i = 0; i < 25; i++) await s.addObservation(`Loaf ${i} lesson: ${crypto.randomUUID()}`, ['baking']);
    const m = (await s.getModel('baking'))!;
    expect(await s.advancePyramid(m.id)).toEqual({ tier0: 0, rollups: 0, remaining: false });
    await s.advanceAll();
    expect(await s.listSummariesForModel(m.id)).toHaveLength(0);
    const view = await load(u);
    for (let i = 0; i < 25; i++) expect(view).toContain(`Loaf ${i} lesson`);
    expect(view.indexOf('Loaf 0 ')).toBeLessThan(view.indexOf('Loaf 24 '));
    expect(view).not.toContain('rewrite_model');

    expect(await call(u, 'set_summaries', { name: 'baking', summaries: true })).toContain('summarized again');
    await s.advancePyramid(m.id);
    expect((await s.listSummariesForModel(m.id)).length).toBeGreaterThan(0);
    expect(await load(u)).not.toContain('Kept whole');
  });

  it('a rewrite takes the place of what was loaded, and nothing else', async () => {
    const u = await whole();
    await note(u, 'Rest the dough for an hour.');
    await note(u, 'Flour costs 3 euros at the market.');
    const asOf = stamp(await load(u));
    await tick();
    await note(u, 'Another conversation: two hours is better.');
    const said = await rewrite(u, 'Rest the dough.', asOf);
    expect(said).toContain('in place of 2 notes');
    expect(said).toContain('1 note recorded after you loaded it is still in view');
    const view = await load(u);
    expect(view).toContain('Rest the dough.');
    expect(view).toContain('two hours is better');
    expect(view).not.toContain('3 euros');
    expect(view.indexOf('Rest the dough.')).toBeLessThan(view.indexOf('two hours'));
    // The old notes are still there, and the rewrite doesn't crowd the recent notes.
    const s = stub(u);
    expect((await s.listObservationsForModel((await s.getModel('baking'))!.id)).map(o => o.text)).toContain('Flour costs 3 euros at the market.');
    expect((await call(u, 'load_memory')).split('# Recent notes')[1]).not.toContain('Rest the dough.\n');
  });

  it('refuses a rewrite of an outdated view, and other mistakes', async () => {
    const u = await whole();
    await note(u, 'Weigh the flour.');
    const old = stamp(await load(u));
    await tick();
    await rewrite(u, 'First rewrite.', old);
    expect(await rewrite(u, 'Second rewrite.', old)).toContain('rewritten after you loaded it');
    expect(await load(u)).toContain('First rewrite.');
    await tick();
    // The same opening words as the last one is fine for a rewrite.
    expect(await rewrite(u, 'First rewrite.', stamp(await load(u)))).toContain('Rewrote');
    expect(await rewrite(u, 'x', 'yesterday')).toContain('as_of');
    expect(await rewrite(u, 'x', '2999-01-01T00:00:00Z')).toContain('as_of');
    expect(await rewrite(u, '', old)).toContain('text');
    expect(await rewrite(u, 'z'.repeat(16_001), new Date().toISOString())).toContain('Nothing was changed');
    expect(await call(u, 'set_summaries', { name: 'self', summaries: false })).toContain('edit_self');
    expect(await call(u, 'set_summaries', { name: 'bakin', summaries: false })).toContain('Closest by name: baking');
    expect(await call(u, 'set_summaries', { name: 'baking' })).toContain('true or false');
    expect(await call(u, 'rewrite_model', { name: 'user', text: 'x', as_of: old })).toContain('is summarized');
  });

  it('asks for a rewrite when it gets long, and never drops notes silently', async () => {
    const u = await whole();
    const s = stub(u);
    for (let i = 0; i < 9; i++) await s.addObservation(`Long ${i} ${crypto.randomUUID()} ${'x'.repeat(2_000)}`, ['baking']);
    expect(await load(u)).toMatch(/grown to 18,\d{3} characters.*rewrite_model/);
    for (let i = 9; i < 30; i++) await s.addObservation(`Long ${i} ${crypto.randomUUID()} ${'x'.repeat(2_000)}`, ['baking']);
    const view = await load(u);
    expect(view.length).toBeLessThan(52_000);
    expect(view).toMatch(/Only the newest \d+ of 30 notes fit here/);
    expect(view).toContain('Long 29 ');
    expect(await rewrite(u, 'Short now.', stamp(view))).toContain('in place of 30 notes');
    expect(await load(u)).not.toContain('rewrite_model');
  });

  it('load_model(since) gives new notes, or the whole view once it was rewritten', async () => {
    const u = await whole();
    await note(u, 'Weigh the flour.');
    const since = stamp(await load(u));
    expect(await load(u, since)).toMatch(/^No changes/);
    await tick();
    await note(u, 'Rest the dough.');
    const delta = await load(u, since);
    expect(delta).toContain('Rest the dough.');
    expect(delta).not.toContain('Weigh the flour.');
    await rewrite(u, 'Weigh, then rest.', stamp(delta));
    expect(await load(u, since)).toMatch(/was rewritten since[^]*Weigh, then rest\./);
  });

  it('works sealed, and comes back from a backup', async () => {
    const u = user(), s = stub(u), headers = { 'x-pyramid-key': newKey() };
    await call(u, 'create_model', { name: 'baking', description: 'Bread' }, headers);
    await call(u, 'set_summaries', { name: 'baking', summaries: false }, headers);
    await call(u, 'record_observation', { text: 'An old note.', models: ['baking'] }, headers);
    const view = await call(u, 'load_model', { name: 'baking' }, headers);
    await call(u, 'rewrite_model', { name: 'baking', text: "It's rewritten; twice.", as_of: stamp(view) }, headers);
    expect(await s.plainValueCount()).toBe(0);
    const { url } = await s.createExport(false);
    const dump = await (await SELF.fetch(`https://example.com${new URL(url).pathname}`)).text();
    const v = user(), t = stub(v), other = { 'x-pyramid-key': newKey() };
    await t.unlock(other['x-pyramid-key']);
    expect((await t.importDump(dump)).ok).toBe(true);
    await t.finishImport();
    expect(await t.plainValueCount()).toBe(0);
    const back = await call(v, 'load_model', { name: 'baking' }, other);
    expect(back).toContain("It's rewritten; twice.");
    expect(back).not.toContain('An old note.');
  });

  it('a rebuild of all summaries leaves it alone', async () => {
    const u = await whole();
    const s = stub(u);
    await s.enableStubSynthesis();
    for (let i = 0; i < 25; i++) await s.addObservation(`Note ${i} ${crypto.randomUUID()}`, ['baking', 'user']);
    await s.startRebuild();
    await s.advanceAll();
    expect(await s.listSummariesForModel((await s.getModel('baking'))!.id)).toHaveLength(0);
    expect((await s.listSummariesForModel((await s.getModel('user'))!.id)).length).toBeGreaterThan(0);
    expect(await load(u)).toContain('Note 0 ');
  });

  it('skill pages become first rewrites, once, with the notes written since still in view', async () => {
    const u = user(), s = stub(u), headers = { 'x-pyramid-key': newKey() };
    await s.unlock(headers['x-pyramid-key']);
    await s.createModel('baking', 'Bread');
    await s.createModel('soup', 'Soup');
    await s.addObservation('Before the page.', ['baking']);
    await tick();
    await (runInDurableObject as any)(s, (o: any, state: any) => {
      const seal = (t: string) => (t ? o.seal(t, 'skill.text') : '');
      state.storage.sql.exec('CREATE TABLE skill_pages (id INTEGER PRIMARY KEY AUTOINCREMENT, model_id TEXT, text TEXT, why TEXT, agent TEXT, created_at INTEGER)');
      const add = (id: string, t: string) => state.storage.sql.exec('INSERT INTO skill_pages (model_id, text, why, agent, created_at) VALUES (?, ?, ?, ?, ?)', id, seal(t), seal('w'), 'coder', Date.now());
      add(o.getModel('baking').id, 'Page one.'); add(o.getModel('baking').id, 'Page two.');
      add(o.getModel('soup').id, 'Soup page.'); add(o.getModel('soup').id, ''); // removed
    });
    await tick();
    await s.addObservation('After the page.', ['baking']);
    const view = await call(u, 'load_model', { name: 'baking' }, headers);
    expect(view).toContain('Page two.');
    expect(view).toContain('After the page.');
    expect(view).not.toMatch(/Page one|Before the page/);
    expect(await call(u, 'load_model', { name: 'soup' }, headers)).not.toContain('Kept whole');
    await call(u, 'set_summaries', { name: 'baking', summaries: true }, headers);
    expect(await call(u, 'load_model', { name: 'baking' }, headers)).not.toContain('Kept whole');
    expect(await s.plainValueCount()).toBe(0);
  });

  it('for anyone else there is no sign of it', async () => {
    const on = user(), off = 'other-' + crypto.randomUUID();
    const names = async (u: string) => (await rpc(u, 'tools/list')).result.tools.map((t: { name: string }) => t.name);
    const added = (await names(on)).filter((n: string) => n === 'set_summaries' || n === 'rewrite_model');
    expect(added).toHaveLength(2);
    expect(await names(off)).toEqual((await names(on)).filter((n: string) => !added.includes(n)));
    expect((await rpc(on, 'initialize')).result.instructions).toContain('rewrite_model');
    expect((await rpc(off, 'initialize')).result.instructions).not.toMatch(/rewrite_model|kept whole/);
    for (const name of added) expect((await rpc(off, 'tools/call', { name, arguments: {} })).error?.message).toBe(`Unknown tool: ${name}`);
  });
});
