import { env } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import { listZip, conversationsFromZip } from '../src/import/unzip.js';
import { manifestLinks } from '../src/import/manifest.js';
import { importHandler, createSession, sessionCookie } from '../src/import/server.js';
import { connectResponse } from '../src/connect-page.js';
import type { Env } from '../src/index.js';

/** A zip with the given files, deflated, built by hand (the reader's mirror image). */
async function makeZip(files: Record<string, string>): Promise<Blob> {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [], dir: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = enc.encode(text);
    const data = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
    const n = enc.encode(name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(8, 8, true);
    local.setUint32(18, data.length, true); local.setUint32(22, raw.length, true); local.setUint16(26, n.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true); central.setUint16(10, 8, true);
    central.setUint32(20, data.length, true); central.setUint32(24, raw.length, true); central.setUint16(28, n.length, true); central.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), n, data);
    dir.push(new Uint8Array(central.buffer), n);
    offset += 30 + n.length + data.length;
  }
  const dirSize = dir.reduce((s, d) => s + d.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, Object.keys(files).length, true); end.setUint16(10, Object.keys(files).length, true);
  end.setUint32(12, dirSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...dir, new Uint8Array(end.buffer)]);
}

const claudeExport = JSON.stringify([{
  uuid: 'c1', name: 'Lisbon with Maya', created_at: '2026-09-01T10:00:00Z',
  chat_messages: [
    { sender: 'human', created_at: '2026-09-01T10:00:00Z', text: 'Planning Lisbon with Maya in April.' },
    { sender: 'assistant', created_at: '2026-09-01T10:01:00Z', text: 'Lovely. Any must-sees?' },
  ],
}]);

describe('import page: reading the export', () => {
  it('finds conversations.json in a zip and reads it', async () => {
    const zip = await makeZip({ 'users.json': '[]', 'conversations.json': claudeExport });
    expect((await listZip(zip)).map((e) => e.name)).toEqual(['users.json', 'conversations.json']);
    expect(await conversationsFromZip(zip)).toBe(claudeExport);
  });

  it('says so when the file is not a zip', async () => {
    await expect(listZip(new Blob(['hello']))).rejects.toThrow('not a zip');
  });

  it('picks the conversations link out of a Claude manifest', () => {
    const links = manifestLinks({ export_id: 'x', files: [
      { filename: 'projects-000.zip', url: 'https://claude.ai/export/abc/download/111' },
      { filename: 'conversations-000.zip', url: 'https://claude.ai/export/abc/download/222' },
      { filename: 'elsewhere', url: 'https://example.com/nope' },
    ] });
    expect(links).toEqual([
      { url: 'https://claude.ai/export/abc/download/222', name: 'conversations-000.zip', conversations: true },
      { url: 'https://claude.ai/export/abc/download/111', name: 'projects-000.zip', conversations: false },
    ]);
  });
});

describe('import page: routes', () => {
  const e = (extra: Partial<Env> = {}) => ({ ...(env as unknown as Env), ...extra });
  const conv = { id: 'c1', source: 'claude', title: 'Lisbon', startedAt: 0, endedAt: 0,
    messages: [{ role: 'user', text: 'Planning Lisbon with Maya.', at: Date.UTC(2026, 8, 1) }] };

  it('serves the page, unindexed, with its script inline', async () => {
    const r = (await importHandler(new Request('https://p.test/import'), e()))!;
    expect(r.status).toBe(200);
    expect(r.headers.get('x-robots-tag')).toBe('noindex');
    expect(await r.text()).toContain('id="app"');
  });

  it('leaves other paths alone', async () => {
    expect(await importHandler(new Request('https://p.test/important'), e())).toBeNull();
  });

  it('reports signed out without a session', async () => {
    const r = (await importHandler(new Request('https://p.test/import/api/status'), e()))!;
    expect(await r.json()).toMatchObject({ signedIn: false });
  });

  it('opens a session only with both halves', async () => {
    const sub = 'imp-' + crypto.randomUUID();
    const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const value = await createSession(e(), { sub, email: 'a@b.c', key });
    const status = async (v: string) => (await importHandler(new Request('https://p.test/import/api/status', { headers: { cookie: sessionCookie(v).split(';')[0]! } }), e()))!;
    expect(await (await status(value)).json()).toMatchObject({ signedIn: true, email: 'a@b.c', allowed: false, memory: { summaries: 0 }, import: { state: 'none' } });
    const wrongSecret = value.split('.')[0] + '.' + 'A'.repeat(43);
    expect(await (await status(wrongSecret)).json()).toMatchObject({ signedIn: false });
  });

  it('refuses to start until imports are open for this person, then stages it', async () => {
    const sub = 'imp-' + crypto.randomUUID();
    const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const cookie = sessionCookie(await createSession(e(), { sub, key })).split(';')[0]!;
    const start = (envx: Env, body: unknown) => importHandler(new Request('https://p.test/import/api/start', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) }), envx);
    expect((await start(e(), { conversations: [conv] }))!.status).toBe(403);
    const memory = env.MEMORY_DO.get(env.MEMORY_DO.idFromName(sub));
    await memory.enableStubSynthesis();
    const open = e({ IMPORT_ALLOW: `someone-else, ${sub}` });
    expect((await start(open, { conversations: [] }))!.status).toBe(400);
    const r = (await start(open, { conversations: [conv, { id: 'bad', source: 'other', messages: [] }] }))!;
    expect(await r.json()).toEqual({ ok: true, conversations: 1, windows: 1 });
  });

  it('allows by sign-in email too', async () => {
    const { mayImport } = await import('../src/import/server.js');
    expect(mayImport(e({ IMPORT_ALLOW: 'Someone@Example.com' }), { sub: '123', email: 'someone@example.com' })).toBe(true);
    expect(mayImport(e({ IMPORT_ALLOW: 'someone@example.com' }), { sub: '123' })).toBe(false);
  });
});

describe('connect guides', () => {
  it('serves /connect and /connect.txt from the kit guides, filled in for Pyramid', async () => {
    const page = connectResponse('/connect')!;
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('id="chatgpt"');
    expect(html).toContain('Name it Pyramid');
    const txt = await connectResponse('/connect.txt')!.text();
    expect(txt).toContain('claude mcp add --transport http pyramid https://pyramid.finereli.com/mcp');
    expect(txt).not.toMatch(/\{(name|key|mcp|signIn)\}/); // every placeholder filled
  });
});

describe('landing install tabs', () => {
  it('come from the kit guides and link to the full steps', async () => {
    const { CONTENT } = await import('../src/landing.js');
    const tabs = CONTENT.install!.tabs;
    expect(tabs.map((t) => t.tab)).toEqual(['Claude', 'ChatGPT', 'Gemini', 'Grok']);
    expect(tabs[2]!.how).toContain('Connected Apps');
    expect(tabs[2]!.how).toContain('sign in with Google');
    expect(tabs[1]!.more?.href).toBe('/connect#chatgpt');
    expect(tabs.every((t) => t.code === 'https://pyramid.finereli.com/mcp')).toBe(true);
  });
});
