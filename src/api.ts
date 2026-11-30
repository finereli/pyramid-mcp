/**
 * The API for Eli's own apps: the same JSON-RPC as /mcp (initialize,
 * tools/list, tools/call), authorized by the person's finereli-login token
 * instead of Pyramid's OAuth. Slow Reader's server forwards the reader's token
 * on each call.
 *
 * The token's audience names the agent: a token minted for read.finereli.com
 * is the `reader` agent, and nothing else. `sub` is the Google account id,
 * the same id Pyramid's own Google sign-in keys the MemoryDO by, so the reader
 * reaches the same pyramid their MCP clients do.
 *
 * Reached only through a service binding to the PyramidApi entrypoint
 * (index.ts), never from the internet: accepting another app's tokens is a
 * deliberate exception to finereli-login's one-app scoping, so a leaked Slow
 * Reader token alone can't open a pyramid.
 */
import type { Env } from './index.js';
import { AGENT_HEADER } from './agents.js';
import { verifyLogin, type LoginClaims } from './verify-login.js';

/** Apps whose finereli-login tokens Pyramid accepts, and the agent each one is. */
export const AGENTS: Readonly<Record<string, string>> = {
  'https://read.finereli.com': 'reader',
};

export type Verify = (request: Request) => Promise<LoginClaims | null>;

// LOGIN_ISSUER: a stand-in login service, for local tests only (unset in production).
const verifyAgentToken = (env: Env): Verify => (request) => verifyLogin(request, { audience: Object.keys(AGENTS), issuer: env.LOGIN_ISSUER || undefined });

export async function apiHandler(request: Request, env: Env, verify: Verify = verifyAgentToken(env)): Promise<Response> {
  if (request.method !== 'POST') return new Response('POST JSON-RPC', { status: 405 });
  const user = await verify(request);
  const agent = user ? AGENTS[user.aud] : undefined;
  if (!user || !agent) return Response.json({ error: 'unauthorized' }, { status: 401 });
  const forwarded = new Request(request);
  forwarded.headers.set(AGENT_HEADER, agent);
  forwarded.headers.delete('authorization');
  return env.MEMORY_DO.get(env.MEMORY_DO.idFromName(user.sub)).fetch(forwarded);
}
