import { env } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import { apiHandler, type Verify } from '../src/api.js';
import type { Env } from '../src/index.js';
import type { LoginClaims } from '../src/verify-login.js';

const claims = (sub: string, aud: string): LoginClaims => ({ iss: 'https://login.finereli.com', sub, aud, exp: 0, email: '', email_verified: true, name: '', picture: '' });
const as = (c: LoginClaims | null): Verify => async () => c;

async function rpc(verify: Verify, method: string, params: object = {}, headers: Record<string, string> = {}) {
  const req = new Request('https://pyramid/api', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer t', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return apiHandler(req, env as unknown as Env, verify);
}
const text = async (r: Response) => ((await r.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text;

describe('the API (finereli-login tokens, audience names the agent)', () => {
  it('refuses a missing token and an app that is not an agent', async () => {
    expect((await rpc(as(null), 'tools/list')).status).toBe(401);
    expect((await rpc(as(claims('u', 'https://showme.finereli.com')), 'tools/list')).status).toBe(401);
  });

  it('speaks the same JSON-RPC as /mcp: initialize carries the instructions, tools/list the tools', async () => {
    const reader = as(claims('api-' + crypto.randomUUID(), 'https://read.finereli.com'));
    const init = (await (await rpc(reader, 'initialize')).json()) as { result: { instructions: string } };
    expect(init.result.instructions).toContain('long-term memory');
    const list = (await (await rpc(reader, 'tools/list')).json()) as { result: { tools: Array<{ name: string }> } };
    expect(list.result.tools.map(t => t.name)).toContain('record_observation');
  });

  it('a Slow Reader token is the reader agent, in the same pyramid as the person\'s MCP clients', async () => {
    const sub = 'api-' + crypto.randomUUID();
    const reader = as(claims(sub, 'https://read.finereli.com'));
    // A client can't pick its agent by sending the header itself.
    expect(await text(await rpc(reader, 'tools/call', { name: 'edit_self', arguments: { old_text: '', new_text: 'I read with Eli.', why: 'first' } }, { 'x-pyramid-agent': 'coder' }))).toMatch(/^Saved/);
    await rpc(reader, 'tools/call', { name: 'record_observation', arguments: { text: 'Eli finished Altneuland and liked the ending.', models: ['user'] } });

    const stub = env.MEMORY_DO.get(env.MEMORY_DO.idFromName(sub));
    expect((await stub.getSelfPortrait('reader'))?.text).toBe('I read with Eli.');
    expect(await stub.getSelfPortrait('coder')).toBeUndefined();
    const recent = await stub.recentObservations(5, 'coder');
    expect(recent.map(o => o.text)).toContain('Eli finished Altneuland and liked the ending.');
  });
});
