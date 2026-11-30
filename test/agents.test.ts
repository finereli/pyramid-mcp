import { SELF, env } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import { agentForClient, DEFAULT_AGENT } from '../src/agents.js';

async function call(userId: string, agent: string | null, name: string, args: object): Promise<string> {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-user-id': userId };
  if (agent) headers['x-pyramid-agent'] = agent;
  const res = await SELF.fetch('https://example.com/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const json = (await res.json()) as { result: { content: Array<{ text: string }> } };
  return json.result.content[0]!.text;
}

const user = () => 'agents-' + crypto.randomUUID();

describe('agentForClient', () => {
  it('maps registered client names to agents', () => {
    expect(agentForClient('Claude Code')).toBe('coder');
    expect(agentForClient('Claude Code (pyramid)')).toBe('coder');
    expect(agentForClient('claude-code')).toBe('coder');
    expect(agentForClient('Glopus')).toBe('glopus');
    expect(agentForClient('Claude')).toBe('coder');
    expect(agentForClient('claude.ai')).toBe('coder');
    expect(agentForClient('Claudette')).toBe('claudette');
    expect(agentForClient('My  Writer Agent!')).toBe('my-writer-agent');
    expect(agentForClient(undefined)).toBe(DEFAULT_AGENT);
    expect(agentForClient('  ')).toBe(DEFAULT_AGENT);
    expect(agentForClient('!!!')).toBe(DEFAULT_AGENT);
  });
});

describe('agents: one pyramid, a self each', () => {
  it('each agent writes and reads its own portrait and self notes', async () => {
    const u = user();
    await call(u, 'coder', 'edit_self', { old_text: '', new_text: 'I am the coder.', why: 'first' });
    await call(u, 'reader', 'edit_self', { old_text: '', new_text: 'I am the reading companion.', why: 'first' });

    const coder = await call(u, 'coder', 'load_memory', {});
    expect(coder).toContain('I am the coder.');
    expect(coder).not.toContain('reading companion');
    const reader = await call(u, 'reader', 'load_memory', {});
    expect(reader).toContain('I am the reading companion.');
    expect(reader).not.toContain('I am the coder.');

    // load_model("self") is your own; the edit notes stay with it.
    const rself = await call(u, 'reader', 'load_model', { name: 'self' });
    expect(rself).toContain('## self');
    expect(rself).toContain('I am the reading companion.');
    expect(rself).not.toContain('coder');
  });

  it("other agents' selves are invisible: index, recall, recent notes, names", async () => {
    const u = user();
    const stub = env.MEMORY_DO.get(env.MEMORY_DO.idFromName(u));
    await call(u, 'coder', 'record_observation', { text: 'Private coder musing about zebras and debugging.', models: ['self'] });
    await call(u, 'coder', 'record_observation', { text: 'Eli likes zebras, a shared fact.', models: ['self', 'user'] });

    const idx = await call(u, 'reader', 'load_memory', {});
    expect(idx).not.toContain('self:coder');
    expect(idx).not.toContain('Private coder musing');
    expect(idx).toContain('Eli likes zebras'); // tagged to a shared model too
    expect(idx).toMatch(/- self:/); // its own self, shown as self

    const rec = await call(u, 'reader', 'recall', { query: 'zebras' });
    expect(rec).not.toContain('Private coder musing');
    expect(rec).toContain('Eli likes zebras');
    expect(await call(u, 'coder', 'recall', { query: 'zebras' })).toContain('Private coder musing');

    for (const name of ['self:coder', 'self-coder', 'selfcoder']) {
      expect(await call(u, 'reader', 'load_model', { name })).toContain('No model named');
      expect(await call(u, 'reader', 'record_observation', { text: `sneaky ${name}`, models: [name] })).toContain('Unknown model');
    }
    expect(await call(u, 'reader', 'create_model', { name: 'self:coder', description: 'x' })).toContain('reserved');
    expect(await call(u, 'reader', 'rename_model', { old_name: 'world', new_name: 'self:x' })).toContain('reserved');
    expect(await call(u, 'reader', 'fold', { source: 'world', into: 'self:coder', synthesis: 'x' })).toContain('No model named');
    expect(await call(u, 'reader', 'archive_model', { name: 'self' })).toContain('protected');

    // The store holds both selves; neither was touched by the reader.
    const names = (await stub.listModels()).map(m => m.name);
    expect(names).toContain('self:coder');
    expect(names).toContain('self:reader');
  });

  it('a call without an agent is the default agent', async () => {
    const u = user();
    await call(u, null, 'edit_self', { old_text: '', new_text: 'Pre-agent me.', why: 'first' });
    expect(await call(u, DEFAULT_AGENT, 'load_memory', {})).toContain('Pre-agent me.');
    expect(await call(u, 'reader', 'load_memory', {})).not.toContain('Pre-agent me.');
  });
});

describe('timestamped import', () => {
  it('keeps the original date, timezone and source, and can write into an agent\'s self', async () => {
    const u = user();
    const stub = env.MEMORY_DO.get(env.MEMORY_DO.idFromName(u));
    const when = Date.UTC(2026, 9, 3, 21, 30);
    await stub.bulkLoad([{ name: 'book-altneuland', description: 'Reading Altneuland' }, { name: 'self:reader', description: 'ignored' }], [
      { text: 'Eli read the opening of Altneuland.', timestamp: when, models: ['book-altneuland', 'user'], tz: 'Asia/Jerusalem', source: 'import' },
      { text: 'I found I like reading Herzl with him.', timestamp: when + 1, models: ['self:reader'], source: 'import' },
    ]);
    const [o] = await stub.recentObservations(1, 'coder');
    expect(o!.text).toBe('Eli read the opening of Altneuland.');
    expect(o!.timestamp).toBe(when);
    expect(o!.tz).toBe('Asia/Jerusalem');
    expect(o!.source).toBe('import');
    expect(await call(u, 'reader', 'load_model', { name: 'self' })).toContain('I like reading Herzl');
    expect((await stub.getModel('self:reader'))?.isSeed).toBe(true);
  });
});

describe('pyramid/changes', () => {
  it("returns what other agents recorded since, on the models asked about, and not the caller's own", async () => {
    const u = user();
    const rpc = async (agent: string, method: string, params: object) => {
      const res = await SELF.fetch('https://example.com/mcp', { method: 'POST', headers: { 'content-type': 'application/json', 'x-user-id': u, 'x-pyramid-agent': agent }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      return ((await res.json()) as { result: { changes: Array<{ model: string; total: number; observations: Array<{ text: string }> }> } }).result;
    };
    await call(u, 'reader', 'create_model', { name: 'book-altneuland', description: 'Reading Altneuland' });
    const since = Date.now();
    await call(u, 'reader', 'record_observation', { text: 'Reader note on Altneuland, the companion itself.', models: ['book-altneuland'] });
    await call(u, 'coder', 'record_observation', { text: 'Coder heard Eli talk about the Altneuland ending.', models: ['book-altneuland', 'user'] });
    await call(u, 'coder', 'record_observation', { text: 'Coder note on something else entirely.', models: ['world'] });
    const r = await rpc('reader', 'pyramid/changes', { since, models: ['book-altneuland', 'user', 'self'] });
    expect(r.changes.map(c => c.model).sort()).toEqual(['book-altneuland', 'user']);
    const book = r.changes.find(c => c.model === 'book-altneuland')!;
    expect(book.total).toBe(1);
    expect(book.observations[0]!.text).toContain('Coder heard Eli');
    // nothing new since now
    expect((await rpc('reader', 'pyramid/changes', { since: Date.now(), models: ['book-altneuland'] })).changes).toEqual([]);
  });
});

describe('load_model since, and conversations', () => {
  async function callIn(u: string, agent: string, conversation: string | null, name: string, args: object): Promise<string> {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-user-id': u, 'x-pyramid-agent': agent };
    if (conversation) headers['x-pyramid-conversation'] = conversation;
    const res = await SELF.fetch('https://example.com/mcp', { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    return ((await res.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text;
  }
  const stamp = (view: string) => /As of (\S+Z):/.exec(view)![1]!;

  it('every view is stamped; since gives what changed, leaving out the caller\'s own conversation', async () => {
    const u = user();
    await callIn(u, 'reader', 'book-1', 'create_model', { name: 'book-altneuland', description: 'Reading Altneuland' });
    const first = await callIn(u, 'reader', 'book-1', 'load_model', { name: 'book-altneuland' });
    const since = stamp(first);
    await new Promise(r => setTimeout(r, 1100));
    expect(await callIn(u, 'reader', 'book-1', 'load_model', { name: 'book-altneuland', since })).toContain('No changes in book-altneuland');
    await callIn(u, 'reader', 'book-1', 'record_observation', { text: 'The companion\'s own note, this conversation.', models: ['book-altneuland'] });
    await callIn(u, 'coder', 'session-x', 'record_observation', { text: 'Coder heard Eli on the Altneuland ending.', models: ['book-altneuland'] });
    await callIn(u, 'reader', 'book-2', 'record_observation', { text: 'Same companion, another conversation, about Altneuland.', models: ['book-altneuland'] });
    const delta = await callIn(u, 'reader', 'book-1', 'load_model', { name: 'book-altneuland', since });
    expect(delta).toContain('2 new notes');
    expect(delta).toContain('Coder heard Eli');
    expect(delta).toContain('another conversation');
    expect(delta).not.toContain("companion's own note");
    expect(delta).toMatch(/As of \S+Z:/);
  });

  it('past one summary batch, since gives the full view', async () => {
    const u = user();
    const since = stamp(await callIn(u, 'coder', 's1', 'load_model', { name: 'world' }));
    await new Promise(r => setTimeout(r, 1100));
    for (let i = 0; i < 10; i++) await callIn(u, 'coder', 's2', 'record_observation', { text: `World note ${i} ${crypto.randomUUID()}`, models: ['world'] });
    const r = await callIn(u, 'coder', 's1', 'load_model', { name: 'world', since });
    expect(r).toContain('10 new notes in world since');
    expect(r).toContain('# Loaded model');
  });

  it('initialize hands out a session id', async () => {
    const res = await SELF.fetch('https://example.com/mcp', { method: 'POST', headers: { 'content-type': 'application/json', 'x-user-id': user() }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) });
    expect(res.headers.get('mcp-session-id')).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('attribution', () => {
  it("labels another agent's notes by who wrote them, and the caller's own as by you", async () => {
    const u = user();
    await call(u, 'coder', 'record_observation', { text: 'I built the epub with pandoc for Eli.', models: ['user'] });
    await call(u, 'reader', 'record_observation', { text: 'Eli read the opening chapter with me.', models: ['user'] });
    const view = await call(u, 'reader', 'load_model', { name: 'user' });
    expect(view).toMatch(/by the coding agent\] I built the epub/);
    expect(view).toMatch(/by you\] Eli read the opening/);
    const rec = await call(u, 'reader', 'recall', { query: 'pandoc epub', recency: 0 });
    expect(rec).toContain('by the coding agent');
  });
});
