import { env } from 'cloudflare:test';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { loginAuthHandler, mcpApiHandler } from '../src/oauth.js';
import type { Env } from '../src/index.js';

const ORIGIN = 'https://pyramid.finereli.com';
const newKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The real DO and KV, with the OAuth provider's helpers stubbed. */
function setup() {
  const completed: Array<{ userId: string; props: Record<string, unknown> }> = [];
  const provider = {
    parseAuthRequest: async () => ({ clientId: 'client-1', redirectUri: 'https://claude.ai/cb', scope: ['memory'], state: 's' }),
    lookupClient: async () => ({ clientName: 'Claude Code' }),
    completeAuthorization: async (o: { userId: string; props: Record<string, unknown> }) => { completed.push(o); return { redirectTo: 'https://claude.ai/cb?code=x' }; },
  };
  const e = { ...(env as unknown as Env), OAUTH_PROVIDER: provider as unknown as Env['OAUTH_PROVIDER'] };
  return { e, completed };
}

afterEach(() => vi.unstubAllGlobals());

describe('sign-in through finereli-login', () => {
  it('sends the browser to the login service and back, trades the code for the key, seals the pyramid, and puts the key in the grant', async () => {
    const { e, completed } = setup();
    const start = await loginAuthHandler.fetch(new Request(`${ORIGIN}/authorize?client_id=client-1`), e);
    expect(start.status).toBe(302);
    const login = new URL(start.headers.get('location')!);
    expect(login.origin + login.pathname).toBe('https://login.finereli.com/start');
    const back = new URL(login.searchParams.get('return')!);
    expect(back.origin + back.pathname).toBe(`${ORIGIN}/callback`);
    const p = back.searchParams.get('p')!;
    const cookie = start.headers.get('set-cookie')!.split(';')[0]!;

    const sub = 'g-' + crypto.randomUUID();
    const key = newKey();
    const seen: unknown[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      seen.push({ url, body: JSON.parse(String(init.body)) });
      return Response.json({ token: 't', user: { sub, email: 'e@x.com' }, key, keyVersion: 2 });
    });
    back.searchParams.set('finereli_code', 'code-1');
    const cb = await loginAuthHandler.fetch(new Request(back.toString(), { headers: { cookie } }), e);
    expect(cb.status).toBe(302);
    expect(cb.headers.get('location')).toBe('https://claude.ai/cb?code=x');
    expect(seen).toEqual([{ url: 'https://login.finereli.com/exchange', body: { code: 'code-1', key: true, keyVersion: 2 } }]);
    expect(completed[0]).toMatchObject({ userId: sub, props: { userId: sub, agent: 'coder', key } });

    const stub = env.MEMORY_DO.get(env.MEMORY_DO.idFromName(sub));
    expect(await stub.isEncrypted()).toBe(true);
    expect(await stub.plainValueCount()).toBe(0);

    // The way back works once, and only from the browser that started it.
    expect((await loginAuthHandler.fetch(new Request(back.toString(), { headers: { cookie } }), e)).status).toBe(400);
  });

  it("refuses a callback from another browser, and a key that doesn't fit the pyramid", async () => {
    const { e, completed } = setup();
    const start = await loginAuthHandler.fetch(new Request(`${ORIGIN}/authorize`), e);
    const back = new URL(new URL(start.headers.get('location')!).searchParams.get('return')!);
    back.searchParams.set('finereli_code', 'c');
    expect((await loginAuthHandler.fetch(new Request(back.toString(), { headers: { cookie: 'pyramid_login=someone-else' } }), e)).status).toBe(400);

    const sub = 'g-' + crypto.randomUUID();
    await env.MEMORY_DO.get(env.MEMORY_DO.idFromName(sub)).unlock(newKey());
    const again = await loginAuthHandler.fetch(new Request(`${ORIGIN}/authorize`), e);
    const back2 = new URL(new URL(again.headers.get('location')!).searchParams.get('return')!);
    back2.searchParams.set('finereli_code', 'c');
    vi.stubGlobal('fetch', async () => Response.json({ user: { sub }, key: newKey() }));
    const cb = await loginAuthHandler.fetch(new Request(back2.toString(), { headers: { cookie: again.headers.get('set-cookie')!.split(';')[0]! } }), e);
    expect(cb.status).toBe(403);
    expect(completed).toEqual([]);
  });
});

describe('/mcp with a grant', () => {
  const call = (props: Record<string, unknown>) => mcpApiHandler.fetch(
    new Request(`${ORIGIN}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-pyramid-key': 'client-sent' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'load_memory', arguments: {} } }) }),
    env as unknown as Env,
    { props } as unknown as ExecutionContext,
  );

  it('sends a grant from before encryption (no key) back through sign-in', async () => {
    const res = await call({ userId: 'g-' + crypto.randomUUID(), agent: 'coder' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('invalid_token');
  });

  it("uses the grant's key, never one the client sent", async () => {
    const sub = 'g-' + crypto.randomUUID();
    const key = newKey();
    expect((await call({ userId: sub, agent: 'coder', key })).status).toBe(200);
    expect(await env.MEMORY_DO.get(env.MEMORY_DO.idFromName(sub)).isEncrypted()).toBe(true);
  });
});
