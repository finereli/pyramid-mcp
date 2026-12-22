/**
 * Production auth: finereli-login (login.finereli.com) says who someone is and
 * hands this server their data key, fronted by @cloudflare/workers-oauth-provider.
 * Two handlers wired in index.ts:
 *
 *   - loginAuthHandler (defaultHandler): the authorization UI. /authorize
 *     sends the browser to the login service; /callback trades its one-time
 *     code (server to server) for the person's Google id and their key for
 *     this app (version 2), opens their pyramid with it, and completes the
 *     OAuth grant with the key in its props. The provider keeps props sealed
 *     under the grant's tokens, so the key is only readable while one of
 *     their requests is running.
 *   - mcpApiHandler (apiHandler): token-protected /mcp. The principal (Google
 *     `sub`, in ctx.props.userId) keys the MemoryDO, the grant's agent picks
 *     the self model (agents.ts), and the key rides to the DO in KEY_HEADER.
 *
 * Google `sub` is the same id Pyramid's earlier direct Google sign-in used, so
 * everyone keeps their pyramid. Grants from before carry no key and get a 401,
 * which sends the client through sign-in again.
 */
import type { Env } from './index.js';
import { landingResponse } from './landing.js';
import { articleResponse, ARTICLE_PATH } from './article.js';
import { privacyResponse, PRIVACY_PATH } from './privacy.js';
import { guideResponse } from './guides.js';
import { connectResponse } from './connect-page.js';
import { importHandler } from './import/server.js';
import { countVisit, emailOf, rememberEmail } from './stats.js';
import { AGENT_HEADER, DEFAULT_AGENT, agentForClient, isValidAgent } from './agents.js';
import { KEY_HEADER } from './memory-do.js';
import { redeemWithKey } from './login-key';

const loginService = (env: Env) => (env.LOGIN_URL || 'https://login.finereli.com').replace(/\/+$/, '');
const LOGIN_COOKIE = 'pyramid_login';
const PENDING_TTL = 600;

function plain(title: string, body: string, status: number): Response {
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px/1.5 system-ui;max-width:32rem;margin:15vh auto;padding:0 16px"><h1 style="font-size:1.3rem">${title}</h1><p>${body}</p>`, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function cookie(request: Request, name: string): string | null {
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(request.headers.get('cookie') ?? '');
  return m ? m[1]! : null;
}

// ---------- defaultHandler: sign-in through finereli-login ----------

export const loginAuthHandler = {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const origin = url.origin;

    // 0. Browser hitting the root → the human-facing landing page.
    if (url.pathname === '/' && (request.method === 'GET' || request.method === 'HEAD')) {
      countVisit(request, env, ctx, '/');
      return landingResponse();
    }
    if (url.pathname === ARTICLE_PATH && (request.method === 'GET' || request.method === 'HEAD')) {
      countVisit(request, env, ctx, ARTICLE_PATH);
      return articleResponse();
    }
    if (url.pathname === PRIVACY_PATH && (request.method === 'GET' || request.method === 'HEAD')) {
      return privacyResponse();
    }
    if (url.pathname.startsWith('/switch/') && (request.method === 'GET' || request.method === 'HEAD')) {
      const guide = guideResponse(url.pathname);
      if (guide) { countVisit(request, env, ctx, url.pathname.replace(/\/$/, '')); return guide; }
    }

    { const c = connectResponse(url.pathname); if (c && (request.method === 'GET' || request.method === 'HEAD')) return c; }

    // The import page and its API (import/server.ts).
    const imported = await importHandler(request, env);
    if (imported) return imported;

    // 1. MCP client begins auth → park the OAuth request, send the browser to the login service.
    //    The cookie ties the way back to this browser, so a link someone else started can't
    //    sign this browser into their pyramid.
    if (url.pathname === '/authorize') {
      const oauthReq = await env.OAUTH_PROVIDER.parseAuthRequest(request);
      const p = crypto.randomUUID();
      await env.OAUTH_KV.put(`login:${p}`, JSON.stringify(oauthReq), { expirationTtl: PENDING_TTL });
      const back = `${origin}/callback?p=${p}`;
      const res = new Response(null, { status: 302, headers: { location: `${loginService(env)}/start?return=${encodeURIComponent(back)}` } });
      res.headers.append('set-cookie', `${LOGIN_COOKIE}=${p}; Path=/callback; Max-Age=${PENDING_TTL}; HttpOnly; Secure; SameSite=Lax`);
      return res;
    }

    // 2. The login service sends the browser back with a one-time code.
    if (url.pathname === '/callback') {
      const p = url.searchParams.get('p') ?? '';
      const saved = p && cookie(request, LOGIN_COOKIE) === p ? await env.OAUTH_KV.get(`login:${p}`) : null;
      if (!saved) return plain('Sign-in expired', 'Start again from the app that asked.', 400);
      await env.OAUTH_KV.delete(`login:${p}`);
      const code = url.searchParams.get('finereli_code');
      if (!code) return plain('Sign-in cancelled', 'Start again from the app that asked.', 400);
      const person = await redeemWithKey(code, loginService(env));
      if (!person) console.error('oauth:exchange refused');
      if (!person) return plain('Sign-in failed', 'The login service did not accept that sign-in. Start again from the app that asked.', 400);

      // Open the pyramid now: a first sign-in seals it here, and a key that
      // doesn't fit is better found before the client has a grant.
      const stub = env.MEMORY_DO.get(env.MEMORY_DO.idFromName(person.sub));
      if ((await stub.unlock(person.key)) !== 'ok') {
        console.error('oauth:wrong-key', { sub: person.sub });
        return plain('Sign-in failed', 'Your memory is sealed with a different key than the login service gave. Nothing was changed.', 403);
      }

      // Keep the address they signed in with, so the operator can reach them (stats.ts).
      await rememberEmail(env, person.sub, person.email);

      // The agent is the MCP client's registered name, looked up from the client id.
      const oauthReq = JSON.parse(saved) as { clientId: string };
      const client = await env.OAUTH_PROVIDER.lookupClient(oauthReq.clientId);
      const agent = agentForClient(client?.clientName);
      console.log('oauth:grant', { clientName: client?.clientName ?? null, agent });

      const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
        request: oauthReq as never,
        userId: person.sub,
        scope: ['memory'],
        metadata: { agent },
        props: { userId: person.sub, agent, key: person.key },
      });
      return Response.redirect(redirectTo, 302);
    }

    return new Response('pyramid-mcp', { status: 200 });
  },
};

// ---------- apiHandler: token-protected MCP ----------

export const mcpApiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== '/mcp' && !url.pathname.startsWith('/owner/')) return new Response('Not found', { status: 404 });
    const props = (ctx as unknown as { props?: { userId?: string; agent?: string; key?: string } }).props;
    const userId = props?.userId;
    if (!userId) {
      console.error('mcp:auth', { error: 'no userId in token props' });
      return new Response('Unauthorized', { status: 401 });
    }
    // A grant from before encryption carries no key: send the client through sign-in again.
    if (!props.key) {
      return new Response('Sign in again: Pyramid now encrypts your memory and needs a fresh sign-in.', {
        status: 401,
        headers: { 'www-authenticate': 'Bearer error="invalid_token", error_description="sign in again"' },
      });
    }
    // Owner actions on their own memory, for the people IMPORT_ALLOW names (testing): rebuild
    // every summary from the notes (POST), or see how far it got (GET).
    if (url.pathname === '/owner/rebuild-summaries') {
      const allowed = (env.IMPORT_ALLOW ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      const email = (await emailOf(env, userId))?.toLowerCase();
      if (!allowed.includes(userId.toLowerCase()) && !(email && allowed.includes(email))) return new Response('Not allowed', { status: 403 });
      const stub = env.MEMORY_DO.get(env.MEMORY_DO.idFromName(userId));
      if ((await stub.unlock(props.key)) !== 'ok') return new Response('Wrong key', { status: 403 });
      const model = url.searchParams.get('model') === 'qwen' ? 'qwen' : 'haiku';
      const prompt = url.searchParams.get('prompt') === 'context' ? 'context' : 'plain';
      return Response.json(request.method === 'POST' ? await stub.startRebuild({ model, prompt }) : await stub.rebuildStatus());
    }
    // Grants from before agents carry none: they're DEFAULT_AGENT. Always
    // overwrite the header so a client can't name its own agent.
    const agent = props.agent && isValidAgent(props.agent) ? props.agent : DEFAULT_AGENT;
    const forwarded = new Request(request);
    forwarded.headers.set(AGENT_HEADER, agent);
    forwarded.headers.set(KEY_HEADER, props.key);
    try {
      const stub = env.MEMORY_DO.get(env.MEMORY_DO.idFromName(userId));
      return await stub.fetch(forwarded);
    } catch (e) {
      console.error('mcp:do-error', { userId, error: String(e), stack: e instanceof Error ? e.stack : undefined });
      throw e;
    }
  },
};
