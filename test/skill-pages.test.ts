import { SELF, env } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';

const newKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
// SKILLS_ALLOW in vitest.config.ts names skill-0 to skill-19; anyone else has no skill pages.
let next = 0;
const user = () => `skill-${next++}`;
const stub = (u: string) => env.MEMORY_DO.get(env.MEMORY_DO.idFromName(u));

async function call(u: string, name: string, args: object, headers: Record<string, string> = {}): Promise<string> {
  const res = await SELF.fetch('https://example.com/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user-id': u, ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  return ((await res.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text;
}
const edit = (u: string, old_text: string, new_text: string, why = 'because', model = 'baking') => call(u, 'edit_skill', { model, old_text, new_text, why });
async function withModel(): Promise<string> {
  const u = user();
  await call(u, 'create_model', { name: 'baking', description: 'How we bake bread' });
  return u;
}

describe('skill pages (edit_skill)', () => {
  it('shows the page first and word for word, with the notes unchanged below it', async () => {
    const u = await withModel();
    await call(u, 'record_observation', { text: 'The rye loaf came out dense.', models: ['baking'] });
    expect(await call(u, 'load_model', { name: 'baking' })).not.toContain('# Skill:');
    expect(await call(u, 'load_memory', {})).not.toContain('[skill]');

    expect(await edit(u, '', '1. Weigh the flour.\n2. Rest the dough.', 'asked for a skill')).toMatch(/as version 1 /);
    const view = await call(u, 'load_model', { name: 'baking' });
    expect(view).toContain('# Skill: baking');
    expect(view).toContain('1. Weigh the flour.\n2. Rest the dough.');
    expect(view).toContain('asked for a skill');
    expect(view).toContain('[baking · 1 obs');
    expect(view.indexOf('# Skill: baking')).toBeLessThan(view.indexOf('The rye loaf'));
    expect(await call(u, 'load_memory', {})).toMatch(/- baking: How we bake bread \[skill\] \[1 obs/);
  });

  it('replaces one quoted passage, numbers versions per model, and refuses unclear edits', async () => {
    const u = await withModel();
    await call(u, 'create_model', { name: 'soup', description: 'Soup' });
    await edit(u, '', 'Salt it.', 'first', 'soup');
    expect(await edit(u, 'Weigh', 'x')).toContain('no skill page yet');
    await edit(u, '', 'Weigh the flour.\n\nSame.\nSame.');
    expect(await edit(u, 'Weigh the flour.', 'Weigh the flour twice.')).toMatch(/as version 2 /);
    expect(await call(u, 'load_model', { name: 'baking' })).toContain('Weigh the flour twice.\n\nSame.');
    expect(await edit(u, 'not there', 'x')).toContain("doesn't appear");
    expect(await edit(u, 'Same.', 'x')).toContain('appears 2 times');
    expect(await edit(u, '', 'z'.repeat(6_100))).toContain('over the 6000 cap');
    expect(await edit(u, 'Same.\nSame.', 'Same.\nSame.')).toContain('changes nothing');
    expect(await edit(u, '', 'x', '')).toContain('why');
    expect(await edit(u, '', 'x', 'w', 'bakin')).toContain('Closest by name: baking');
    expect(await edit(u, '', 'x', 'w', 'self')).toContain('edit_self');
  });

  it('an emptied page is gone from the views, and a new one can be written', async () => {
    const u = await withModel();
    await edit(u, '', 'Old way.');
    expect(await edit(u, 'Old way.', '')).toContain('Removed the skill page');
    expect(await call(u, 'load_model', { name: 'baking' })).not.toContain('# Skill:');
    expect(await call(u, 'load_memory', {})).not.toContain('[skill]');
    expect(await edit(u, '', 'New way.')).toMatch(/as version 3 /);
  });

  it('load_model(since) brings back an edited page even with no new notes', async () => {
    const u = await withModel();
    await edit(u, '', 'Old way.');
    await new Promise(r => setTimeout(r, 5));
    const since = new Date().toISOString();
    expect(await call(u, 'load_model', { name: 'baking', since })).toMatch(/^No changes/);
    await new Promise(r => setTimeout(r, 5));
    await edit(u, 'Old way.', 'New way.');
    expect(await call(u, 'load_model', { name: 'baking', since })).toContain('New way.');
    await edit(u, 'New way.', '', 'not needed');
    expect(await call(u, 'load_model', { name: 'baking', since })).toContain('was removed: not needed');
  });

  it('agents share the page, and the edits say who made them', async () => {
    const u = await withModel();
    await call(u, 'edit_skill', { model: 'baking', old_text: '', new_text: 'Rest the dough.', why: 'first' }, { 'x-pyramid-agent': 'coder' });
    const seen = await call(u, 'load_model', { name: 'baking' }, { 'x-pyramid-agent': 'reader' });
    expect(seen).toContain('Rest the dough.');
    expect(seen).toContain('by the coding agent] first');
  });

  it('survives a rename, and a fold hands the page back to carry over', async () => {
    const u = await withModel();
    await edit(u, '', 'Rest the dough.');
    await call(u, 'rename_model', { old_name: 'baking', new_name: 'bread' });
    expect(await call(u, 'load_model', { name: 'bread' })).toContain('# Skill: bread');
    await call(u, 'create_model', { name: 'cooking', description: 'Cooking' });
    const out = await call(u, 'fold', { source: 'bread', into: 'cooking', synthesis: 'We baked bread.' });
    expect(out).toContain('Folded');
    expect(out).toContain('Rest the dough.');
  });

  it('without the flag there is no sign of it: tools, instructions, views, even with a page in the store', async () => {
    const rpc = async (u: string, method: string, params: object = {}) => (await (await SELF.fetch('https://example.com/mcp', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-user-id': u }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })).json()) as { result?: any; error?: { message: string } };
    const on = user(), off = 'other-' + crypto.randomUUID();
    const names = async (u: string) => (await rpc(u, 'tools/list')).result.tools.map((t: { name: string }) => t.name);
    expect(await names(on)).toContain('edit_skill');
    expect(await names(off)).toEqual((await names(on)).filter((n: string) => n !== 'edit_skill'));
    expect((await rpc(on, 'initialize')).result.instructions).toContain('edit_skill');
    expect((await rpc(off, 'initialize')).result.instructions).not.toMatch(/skill/i);

    await call(off, 'create_model', { name: 'baking', description: 'Bread' });
    const refused = await rpc(off, 'tools/call', { name: 'edit_skill', arguments: { model: 'baking', old_text: '', new_text: 'x', why: 'w' } });
    expect(refused.error?.message).toBe('Unknown tool: edit_skill');
    const since = new Date(Date.now() - 1000).toISOString();
    const s = stub(off);
    await s.saveSkill((await s.getModel('baking'))!.id, 'A hidden page.', 'w');
    const seen = [
      await call(off, 'load_memory', {}),
      await call(off, 'load_model', { name: 'baking' }),
      await call(off, 'load_model', { name: 'baking', since }),
      await call(off, 'fold', { source: 'baking', into: 'world', synthesis: 'We baked.' }),
    ].join('\n');
    expect(seen).not.toMatch(/skill|hidden page/i);
  });

  it('is sealed at rest, sealed in place when a key first arrives, and restored from a backup', async () => {
    const u = stub(user());
    await u.createModel('baking', 'Bread');
    const m = (await u.getModel('baking'))!;
    await u.addObservation('A note.', ['baking']);
    await u.saveSkill(m.id, 'Written plain.', 'first');
    await u.unlock(newKey());
    expect(await u.plainValueCount()).toBe(0);
    expect((await u.getSkill(m.id))?.text).toBe('Written plain.');
    await u.saveSkill(m.id, "Written sealed; it's version two.", 'second');
    expect(await u.plainValueCount()).toBe(0);

    const { url } = await u.createExport(false);
    const dump = await (await SELF.fetch(`https://example.com${new URL(url).pathname}`)).text();
    const v = stub(user());
    await v.unlock(newKey());
    expect((await v.importDump(dump)).ok).toBe(true);
    await v.finishImport();
    expect(await v.plainValueCount()).toBe(0);
    const back = await v.getSkill((await v.getModel('baking'))!.id);
    expect(back).toMatchObject({ text: "Written sealed; it's version two.", version: 2 });
  });
});
