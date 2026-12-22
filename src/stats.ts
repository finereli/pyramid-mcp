/**
 * stats.ts - visits to the public pages and new pyramids, counted per day in one Durable
 * Object, with an email to the operator every SIGNUP_EMAIL_EVERY signups; and the email
 * address each person signs in with, so the operator can reach the people using Pyramid
 * (news, outages), as WhatsApp MCP does.
 *
 * A visit is a day, a page and the referring site's host; a signup is a day. The address
 * list is the only thing here about a person, and it never goes in an email. Counting and
 * remembering never fail the request that triggered them.
 */
import { DurableObject } from 'cloudflare:workers';
import { notify, isMilestone, type NotifyEnv } from './notify.js';

/** What counting needs from the Worker's env (index.ts and memory-do.ts both carry it). */
export interface StatsEnv extends NotifyEnv {
  STATS_DO?: DurableObjectNamespace<StatsDO>;
}

export const SIGNUP_EMAIL_EVERY = 10;

const day = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

/** Crawlers, link previews and uptime checks, which shouldn't count as visits. */
const BOT = /bot|crawl|spider|slurp|preview|fetch|monitor|curl|wget|python|httpclient|headless|lighthouse|facebookexternalhit|embedly|whatsapp|telegram|discord|slack/i;

/** The referring site, as a host, or 'direct'. Our own pages count as 'internal'. */
function source(request: Request): string {
  const ref = request.headers.get('referer');
  if (!ref) return 'direct';
  try {
    const host = new URL(ref).host;
    return host === new URL(request.url).host ? 'internal' : host;
  } catch { return 'direct'; }
}

export class StatsDO extends DurableObject<StatsEnv> {
  constructor(ctx: DurableObjectState, env: StatsEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS visits (day TEXT, page TEXT, source TEXT, n INTEGER, PRIMARY KEY (day, page, source))`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS signups (day TEXT PRIMARY KEY, n INTEGER)`);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS people (sub TEXT PRIMARY KEY, email TEXT NOT NULL, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL)`);
  }

  /** The address someone signed in with, kept current on every sign-in. */
  remember(sub: string, email: string): void {
    const now = new Date().toISOString();
    this.ctx.storage.sql.exec(`INSERT INTO people VALUES (?, ?, ?, ?) ON CONFLICT (sub) DO UPDATE SET email = excluded.email, last_seen = excluded.last_seen`, sub, email, now, now);
  }

  /** The address one person signed in with, if we have it. */
  emailFor(sub: string): string | null {
    return this.ctx.storage.sql.exec<{ email: string }>(`SELECT email FROM people WHERE sub = ?`, sub).toArray()[0]?.email ?? null;
  }

  /** Everyone's address, oldest first. For the operator only (/admin/emails). */
  emails(): { sub: string; email: string; first_seen: string; last_seen: string }[] {
    return this.ctx.storage.sql.exec<{ sub: string; email: string; first_seen: string; last_seen: string }>(`SELECT sub, email, first_seen, last_seen FROM people ORDER BY first_seen`).toArray();
  }

  visit(page: string, src: string): void {
    this.ctx.storage.sql.exec(`INSERT INTO visits VALUES (?, ?, ?, 1) ON CONFLICT DO UPDATE SET n = n + 1`, day(), page, src);
  }

  /** Counts a new pyramid and returns the total so far. */
  async signup(): Promise<number> {
    this.ctx.storage.sql.exec(`INSERT INTO signups VALUES (?, 1) ON CONFLICT DO UPDATE SET n = n + 1`, day());
    const total = this.ctx.storage.sql.exec<{ t: number }>(`SELECT COALESCE(SUM(n), 0) AS t FROM signups`).one().t;
    if (isMilestone(total, SIGNUP_EMAIL_EVERY)) {
      const week = this.summary(7);
      await notify(this.env, 'Pyramid', `pyramid-mcp: ${total} signups`,
        `${total} people have signed up for Pyramid so far, ${week.signups} of them in the last 7 days.\n\n` +
        `Landing page visits in the last 7 days: ${week.visits.landing}, and ${week.visits.article} to the five layers article.\n` +
        `Where visitors came from: ${week.sources.map((s) => `${s.source} ${s.n}`).join(', ') || 'nowhere yet'}.`);
    }
    return total;
  }

  /** Totals for the last `days` days, and per day. */
  summary(days = 30) {
    const since = day(Date.now() - (days - 1) * 86_400_000);
    const sql = this.ctx.storage.sql;
    const perDay = sql.exec<{ day: string; landing: number; article: number }>(
      `SELECT day, SUM(CASE WHEN page = '/' THEN n ELSE 0 END) AS landing, SUM(CASE WHEN page != '/' THEN n ELSE 0 END) AS article FROM visits WHERE day >= ? GROUP BY day ORDER BY day`, since).toArray();
    const signupDays = sql.exec<{ day: string; n: number }>(`SELECT day, n FROM signups WHERE day >= ? ORDER BY day`, since).toArray();
    const sources = sql.exec<{ source: string; n: number }>(`SELECT source, SUM(n) AS n FROM visits WHERE day >= ? GROUP BY source ORDER BY n DESC LIMIT 10`, since).toArray();
    const pages = sql.exec<{ page: string; n: number }>(`SELECT page, SUM(n) AS n FROM visits WHERE day >= ? GROUP BY page ORDER BY n DESC`, since).toArray();
    const total = sql.exec<{ t: number }>(`SELECT COALESCE(SUM(n), 0) AS t FROM signups`).one().t;
    return {
      days,
      visits: { landing: perDay.reduce((a, d) => a + d.landing, 0), article: perDay.reduce((a, d) => a + d.article, 0) },
      signups: signupDays.reduce((a, d) => a + d.n, 0),
      signupsAllTime: total,
      sources,
      pages,
      perDay: perDay.map((d) => ({ ...d, signups: signupDays.find((s) => s.day === d.day)?.n ?? 0 })),
    };
  }
}

const stats = (env: StatsEnv) => env.STATS_DO!.get(env.STATS_DO!.idFromName('global'));

/** Count a visit to a public page, in the background. Skips HEAD and crawlers. */
export function countVisit(request: Request, env: StatsEnv, ctx: ExecutionContext | undefined, page: string): void {
  if (!ctx || request.method !== 'GET' || !env.STATS_DO || BOT.test(request.headers.get('user-agent') ?? '')) return;
  ctx.waitUntil(stats(env).visit(page, source(request)).catch((e) => console.error('stats:visit', String(e))));
}

/** Count a new pyramid. */
export async function countSignup(env: StatsEnv): Promise<void> {
  if (!env.STATS_DO) return;
  try { await stats(env).signup(); } catch (e) { console.error('stats:signup', String(e)); }
}

/** Keep the address someone signed in with. Never stops a sign-in. */
export async function rememberEmail(env: StatsEnv, sub: string, email: string | undefined): Promise<void> {
  const e = email?.trim().toLowerCase();
  if (!env.STATS_DO || !e) return;
  try { await stats(env).remember(sub, e); } catch (err) { console.error('stats:remember', String(err)); }
}

export const emailOf = (env: StatsEnv, sub: string) => (env.STATS_DO ? stats(env).emailFor(sub) : Promise.resolve(null));

export const emailList = (env: StatsEnv) => stats(env).emails();

export const trafficSummary = (env: StatsEnv, days: number) => stats(env).summary(days);
