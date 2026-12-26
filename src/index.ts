/**
 * pyramid-mcp — Worker entrypoint.
 *
 * Two auth modes:
 *   - DEV_AUTH=true (.dev.vars only): header-based dev auth (dev-handler.ts).
 *     Used for local development and the eval/seed scripts.
 *   - otherwise: sign-in through finereli-login, fronted by
 *     @cloudflare/workers-oauth-provider (oauth.ts). The principal keys the
 *     per-user MemoryDO, and the person's key (vault.ts) opens it. Embedding and
 *     synthesis run on Workers AI (env.AI) — no per-user key. See SETUP.md.
 */
import { WorkerEntrypoint } from 'cloudflare:workers';
import { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { MemoryDO } from './memory-do.js';
import { StatsDO } from './stats.js';
import { devHandler, adminHandler } from './dev-handler.js';
import { loginAuthHandler, mcpApiHandler } from './oauth.js';
import type { LoginKeyApi } from './login-key';
import { apiHandler } from './api.js';

export { MemoryDO, StatsDO };

/**
 * The API for Eli's apps (api.ts), reached only through a service binding:
 *   "services": [{ "binding": "PYRAMID", "service": "pyramid-mcp", "entrypoint": "PyramidApi" }]
 * then env.PYRAMID.fetch('https://pyramid/api', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body }).
 */
export class PyramidApi extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Promise<Response> {
    return apiHandler(request, this.env);
  }
}

export interface Env {
  MEMORY_DO: DurableObjectNamespace<MemoryDO>;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  AI: Ai;
  /** finereli-login's KeyApi, through a service binding: the person's key for the API path (api.ts). */
  LOGIN?: LoginKeyApi;
  /** The login service's address. Defaults to https://login.finereli.com. */
  LOGIN_URL?: string;
  /** This app's origin as the login service knows it (the key's salt). Defaults to https://pyramid.finereli.com. */
  PUBLIC_ORIGIN?: string;
  DEV_AUTH?: string;
  ADMIN_TOKEN?: string;
  LOGIN_ISSUER?: string; // a stand-in login service, for local tests only
  /** Visits and signups (stats.ts). */
  STATS_DO?: DurableObjectNamespace<StatsDO>;
  /** Signup emails: a send_email binding, the operator's address (a secret) and the From address. */
  ALERT_EMAIL?: SendEmail;
  ALERT_TO?: string;
  ALERT_FROM?: string;
  /** "true" opens the import page to everyone; until then only the Google ids or sign-in emails in IMPORT_ALLOW (a secret, comma-separated) can import. */
  IMPORT_OPEN?: string;
  IMPORT_ALLOW?: string;
  /** Whose pyramids can keep models whole (MemoryDO.wholeEnabled): Google ids or MemoryDO ids, a secret, comma-separated. Unset means nobody. Named for the skill pages this replaced. */
  SKILLS_ALLOW?: string;
  /** Resend, from the Secrets Store: the email when an import is done (import/email.ts). */
  RESEND_API_KEY?: { get(): Promise<string> };
}

// Single-user server — no reason to force a monthly re-auth. The library's
// default refreshTokenTTL is 30 days and doesn't slide on refresh, so it was
// expiring on a fixed clock from whenever we last authorized. Set it to 10
// years instead; revoke by clearing the grant from OAUTH_KV or revoking the
// Google OAuth grant if that's ever needed.
const TEN_YEARS_SECONDS = 10 * 365 * 24 * 60 * 60;

const oauthProvider = new OAuthProvider({
  apiRoute: ['/mcp', '/owner/'],
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  apiHandler: mcpApiHandler as any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  defaultHandler: loginAuthHandler as any,
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/token',
  clientRegistrationEndpoint: '/register',
  scopesSupported: ['memory'],
  refreshTokenTTL: TEN_YEARS_SECONDS,
});

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const start = Date.now();
    let response: Response;
    try {
      const exp = /^\/export\/([0-9a-f]{64})\/([A-Za-z0-9_-]{43})$/.exec(url.pathname);
      if (exp && request.method === 'GET') {
        // An export link (MemoryDO.createExport): the token is the only credential.
        let id: DurableObjectId | null = null;
        try { id = env.MEMORY_DO.idFromString(exp[1]!); } catch { /* not one of ours */ }
        response = id ? await env.MEMORY_DO.get(id).downloadExport(exp[2]!) : new Response('Not found', { status: 404 });
      } else if (url.pathname.startsWith('/admin/')) {
        response = await adminHandler(request, env);
      } else if (env.DEV_AUTH === 'true') {
        response = await devHandler(request, env);
      } else {
        response = await oauthProvider.fetch(request, env, ctx);
      }
    } catch (err) {
      console.error('Unhandled error', { path: url.pathname, method: request.method, error: String(err), stack: err instanceof Error ? err.stack : undefined });
      response = new Response('Internal error', { status: 500 });
    }
    const ms = Date.now() - start;
    if (ms > 1000 || response.status >= 500) {
      console.log('req', { method: request.method, path: url.pathname, status: response.status, ms });
    }
    return response;
  },
};
