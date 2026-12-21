/**
 * import/server.ts - the routes behind the import page (/import). See docs/IMPORT.md.
 *
 *   GET  /import              the page (its script is client.ts, bundled into client-bundle.ts)
 *   GET  /import/signin       off to finereli-login, the same way /authorize goes
 *   GET  /import/callback     back from it: redeem the code for who it is and their key
 *   POST /import/signout
 *   GET  /import/api/status   who's signed in, whether they may import, the memory's size, progress
 *   POST /import/api/start    { conversations } -> planned again here, then staged in their memory
 *
 * The person's key is needed for the whole visit (staging seals everything, and checking on
 * progress reopens the memory if it restarted). It's kept split in two: a random secret in the
 * cookie, and the key sealed under that secret in KV. Neither half alone opens anything, and
 * the session ends after SESSION_TTL.
 *
 * Until imports open to everyone (IMPORT_OPEN=true), only the Google ids or emails in IMPORT_ALLOW
 * (a secret, comma-separated) can import.
 */
import type { Env } from '../index.js';
import { redeemWithKey } from '../login-key';
import { rememberEmail } from '../stats.js';
import { mailReady } from './email.js';
import { assistantId, connectSteps } from './assistants.js';
import type { ImportConversation } from './parse.js';
import { planImport, DEFAULT_LIMITS } from './select.js';
import { importPageResponse } from './page.js';

const COOKIE = 'pyramid_import';
const PENDING_COOKIE = 'pyramid_import_login';
const SESSION_TTL = 6 * 3600;
const PENDING_TTL = 600;
const MAX_BODY = 24 * 1024 * 1024;

const loginService = (env: Env) => (env.LOGIN_URL || 'https://login.finereli.com').replace(/\/+$/, '');

const b64u = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

function cookie(request: Request, name: string): string | null {
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(request.headers.get('cookie') ?? '');
  return m ? m[1]! : null;
}

interface StoredSession { sub: string; email?: string; iv: string; sealed: string }
export interface ImportSession { sub: string; email?: string; key: string }

async function aes(secret: Uint8Array) {
  return crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Start a session: the key sealed in KV, the secret that opens it for the cookie. */
export async function createSession(env: Env, person: { sub: string; email?: string; key: string }): Promise<string> {
  const id = b64u(crypto.getRandomValues(new Uint8Array(16)));
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aes(secret), new TextEncoder().encode(person.key));
  const stored: StoredSession = { sub: person.sub, email: person.email, iv: b64u(iv), sealed: b64u(sealed) };
  await env.OAUTH_KV.put(`import:sess:${id}`, JSON.stringify(stored), { expirationTtl: SESSION_TTL });
  return `${id}.${b64u(secret)}`;
}

export async function readSession(env: Env, request: Request): Promise<ImportSession | null> {
  const v = cookie(request, COOKIE);
  const m = v ? /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(v) : null;
  if (!m) return null;
  const raw = await env.OAUTH_KV.get(`import:sess:${m[1]}`);
  if (!raw) return null;
  const s = JSON.parse(raw) as StoredSession;
  try {
    const key = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(s.iv) }, await aes(unb64u(m[2]!)), unb64u(s.sealed));
    return { sub: s.sub, email: s.email, key: new TextDecoder().decode(key) };
  } catch { return null; }
}

export const sessionCookie = (value: string) => `${COOKIE}=${value}; Path=/import; Max-Age=${SESSION_TTL}; HttpOnly; Secure; SameSite=Lax`;

/** Whether this person may import yet: everyone once IMPORT_OPEN is on, else whoever IMPORT_ALLOW names (Google ids or sign-in emails). */
export function mayImport(env: Env, who: { sub: string; email?: string }): boolean {
  if (env.IMPORT_OPEN === 'true') return true;
  const allowed = (env.IMPORT_ALLOW ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return allowed.includes(who.sub.toLowerCase()) || (!!who.email && allowed.includes(who.email.toLowerCase()));
}

const memoryOf = (env: Env, sub: string) => env.MEMORY_DO.get(env.MEMORY_DO.idFromName(sub));

/** Check a conversation sent by the page: the shape parse.ts makes, nothing more. */
function cleanConversation(c: unknown): ImportConversation | null {
  const o = c as Partial<ImportConversation> | null;
  if (!o || typeof o.id !== 'string' || (o.source !== 'claude' && o.source !== 'chatgpt') || !Array.isArray(o.messages)) return null;
  const num = (n: unknown) => (typeof n === 'number' && isFinite(n) ? n : NaN);
  const messages = o.messages
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.text.length > 0 && isFinite(num(m.at)))
    .map((m) => ({ role: m.role, text: m.text, at: m.at }));
  if (!messages.length) return null;
  const times = messages.map((m) => m.at);
  return {
    id: o.id.slice(0, 200), source: o.source, title: (typeof o.title === 'string' ? o.title : 'Untitled').slice(0, 300),
    startedAt: Math.min(...times), endedAt: Math.max(...times), messages,
  };
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/** The import routes, or null for any other path. */
export async function importHandler(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, '');
  if (path !== '/import' && !path.startsWith('/import/')) return null;

  if (path === '/import' && (request.method === 'GET' || request.method === 'HEAD')) return importPageResponse();

  if (path === '/import/signin' && request.method === 'GET') {
    const p = crypto.randomUUID();
    await env.OAUTH_KV.put(`import:login:${p}`, '1', { expirationTtl: PENDING_TTL });
    const back = `${url.origin}/import/callback?p=${p}`;
    const res = new Response(null, { status: 302, headers: { location: `${loginService(env)}/start?return=${encodeURIComponent(back)}` } });
    res.headers.append('set-cookie', `${PENDING_COOKIE}=${p}; Path=/import/callback; Max-Age=${PENDING_TTL}; HttpOnly; Secure; SameSite=Lax`);
    return res;
  }

  if (path === '/import/callback' && request.method === 'GET') {
    const p = url.searchParams.get('p') ?? '';
    const ok = p && cookie(request, PENDING_COOKIE) === p && (await env.OAUTH_KV.get(`import:login:${p}`));
    const code = url.searchParams.get('finereli_code');
    if (!ok || !code) return Response.redirect(`${url.origin}/import?signin=failed`, 302);
    await env.OAUTH_KV.delete(`import:login:${p}`);
    const person = await redeemWithKey(code, loginService(env));
    if (!person) return Response.redirect(`${url.origin}/import?signin=failed`, 302);
    if ((await memoryOf(env, person.sub).unlock(person.key)) !== 'ok') {
      console.error('import:wrong-key', { sub: person.sub });
      return Response.redirect(`${url.origin}/import?signin=failed`, 302);
    }
    await rememberEmail(env, person.sub, person.email);
    const res = new Response(null, { status: 302, headers: { location: `${url.origin}/import` } });
    res.headers.append('set-cookie', sessionCookie(await createSession(env, person)));
    return res;
  }

  if (path === '/import/signout' && request.method === 'POST') {
    const v = cookie(request, COOKIE);
    if (v) await env.OAUTH_KV.delete(`import:sess:${v.split('.')[0]}`);
    const res = json({ ok: true });
    res.headers.append('set-cookie', `${COOKIE}=; Path=/import; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
    return res;
  }

  if (path === '/import/api/status' && request.method === 'GET') {
    const s = await readSession(env, request);
    if (!s) return json({ signedIn: false, limits: DEFAULT_LIMITS });
    const memory = memoryOf(env, s.sub);
    // Reopening the memory also picks up an import that paused when it restarted.
    if ((await memory.unlock(s.key)) !== 'ok') return json({ error: 'wrong-key' }, 403);
    if (s.email && (await mailReady(env.RESEND_API_KEY))) await memory.notifyImport(s.email);
    const [usage, progress] = await Promise.all([memory.usage(), memory.importStatus()]);
    return json({ signedIn: true, email: s.email ?? null, allowed: mayImport(env, s), memory: { notes: usage.notes, summaries: usage.summaries }, import: progress, limits: DEFAULT_LIMITS, connect: connectSteps({ from: progress.from, to: progress.to }), mail: await mailReady(env.RESEND_API_KEY) });
  }

  if (path === '/import/api/retry' && request.method === 'POST') {
    if (!(request.headers.get('content-type') ?? '').startsWith('application/json')) return json({ error: 'Send JSON.' }, 415);
    const s = await readSession(env, request);
    if (!s) return json({ error: 'Sign in first.' }, 401);
    const memory = memoryOf(env, s.sub);
    if ((await memory.unlock(s.key)) !== 'ok') return json({ error: 'wrong-key' }, 403);
    const r = await memory.retryImport();
    return r.ok ? json(r) : json({ error: "There's no stopped import to pick up." }, 409);
  }

  if (path === '/import/api/start' && request.method === 'POST') {
    // JSON only: a cross-site form can't send it, and SameSite=Lax keeps the cookie off cross-site POSTs.
    if (!(request.headers.get('content-type') ?? '').startsWith('application/json')) return json({ error: 'Send JSON.' }, 415);
    const s = await readSession(env, request);
    if (!s) return json({ error: 'Sign in first.' }, 401);
    if (!mayImport(env, s)) return json({ error: "Imports aren't open yet." }, 403);
    if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) return json({ error: 'That upload is too large.' }, 413);
    const text = await request.text();
    if (text.length > MAX_BODY) return json({ error: 'That upload is too large.' }, 413);
    let body: { conversations?: unknown; from?: unknown; to?: unknown };
    try { body = JSON.parse(text) as typeof body; } catch { return json({ error: 'That upload is not valid JSON.' }, 400); }
    const list = Array.isArray(body.conversations) ? body.conversations.map(cleanConversation).filter((c): c is ImportConversation => c !== null) : [];
    if (!list.length) return json({ error: 'No conversations to import.' }, 400);
    // The page already chose; the budget is checked again here.
    const plan = planImport(list, DEFAULT_LIMITS);
    const memory = memoryOf(env, s.sub);
    if ((await memory.unlock(s.key)) !== 'ok') return json({ error: 'wrong-key' }, 403);
    const r = await memory.stageImport({ replay: plan.replay, digest: plan.digest }, s.email, { from: assistantId(body.from), to: assistantId(body.to) });
    if (!r.ok) return json({ error: r.error }, 409);
    console.log('import:start', { conversations: r.conversations, windows: r.windows, chars: plan.chars });
    return json(r);
  }

  return new Response('Not found', { status: 404 });
}
