/**
 * stats.ts - visits to the public pages and new pyramids, counted per day in one Durable
 * Object, with an email to the operator every SIGNUP_EMAIL_EVERY signups.
 *
 * Nothing about a person is stored: a visit is a day, a page and the referring site's host;
 * a signup is a day. Counting never fails the request that triggered it.
 */
import { DurableObject } from 'cloudflare:workers';
import { EmailMessage } from 'cloudflare:email';

/** What counting needs from the Worker's env (index.ts and memory-do.ts both carry it). */
export interface StatsEnv {
  STATS_DO?: DurableObjectNamespace<StatsDO>;
  ALERT_EMAIL?: SendEmail;
  ALERT_TO?: string;
  ALERT_FROM?: string;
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
  }

  visit(page: string, src: string): void {
    this.ctx.storage.sql.exec(`INSERT INTO visits VALUES (?, ?, ?, 1) ON CONFLICT DO UPDATE SET n = n + 1`, day(), page, src);
  }

  /** Counts a new pyramid and returns the total so far. */
  async signup(): Promise<number> {
    this.ctx.storage.sql.exec(`INSERT INTO signups VALUES (?, 1) ON CONFLICT DO UPDATE SET n = n + 1`, day());
    const total = this.ctx.storage.sql.exec<{ t: number }>(`SELECT COALESCE(SUM(n), 0) AS t FROM signups`).one().t;
    if (total % SIGNUP_EMAIL_EVERY === 0) {
      const week = this.summary(7);
      await notify(this.env, `pyramid-mcp: ${total} signups`,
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
    const total = sql.exec<{ t: number }>(`SELECT COALESCE(SUM(n), 0) AS t FROM signups`).one().t;
    return {
      days,
      visits: { landing: perDay.reduce((a, d) => a + d.landing, 0), article: perDay.reduce((a, d) => a + d.article, 0) },
      signups: signupDays.reduce((a, d) => a + d.n, 0),
      signupsAllTime: total,
      sources,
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

export const trafficSummary = (env: StatsEnv, days: number) => stats(env).summary(days);

/**
 * Email the operator, through Cloudflare Email Routing's send_email binding (which only sends
 * to addresses verified in the account). Only counts go in a message. True if handed over.
 */
async function notify(env: StatsEnv, title: string, message: string): Promise<boolean> {
  if (!env.ALERT_EMAIL || !env.ALERT_FROM || !env.ALERT_TO) return false;
  try {
    const raw = [
      `From: Pyramid <${env.ALERT_FROM}>`,
      `To: <${env.ALERT_TO}>`,
      `Subject: ${title.replace(/[\r\n]+/g, ' ')}`,
      `Message-ID: <${crypto.randomUUID()}@${env.ALERT_FROM.split('@')[1]}>`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      message,
    ].join('\r\n');
    await env.ALERT_EMAIL.send(new EmailMessage(env.ALERT_FROM, env.ALERT_TO, raw));
    return true;
  } catch (e) {
    console.error('notify failed', String(e));
    return false;
  }
}
