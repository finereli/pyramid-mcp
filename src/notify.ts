// pwa-kit: notify/functions/notify.ts v1
/**
 * notify.ts - email the operator (you) about something worth knowing: every tenth signup, a
 * service filling up, an outage. Uses Cloudflare Email Routing's send_email binding, which
 * only sends to addresses verified in the account, so it can't be turned into a way to email
 * strangers. Put only counts in a message, never anything about a person. Failing to notify
 * never fails the thing that triggered it.
 */
import { EmailMessage } from 'cloudflare:email';

export interface NotifyEnv {
  /** The send_email binding. */
  ALERT_EMAIL?: SendEmail;
  /** The operator's address, verified in Email Routing. Set it as a secret in a public repo. */
  ALERT_TO?: string;
  /** The From address, on a domain with Email Routing, e.g. pyramid-mcp@finereli.com. */
  ALERT_FROM?: string;
}

/** Email the operator. `from` is the display name (the app's name). True if the email was handed over. */
export async function notify(env: NotifyEnv, from: string, title: string, message: string): Promise<boolean> {
  if (!env.ALERT_EMAIL || !env.ALERT_FROM || !env.ALERT_TO) return false;
  try {
    const raw = [
      `From: ${from.replace(/[\r\n<>"]+/g, ' ')} <${env.ALERT_FROM}>`,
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

/** True when a running total lands on a milestone: every `every`th (10th, 100th...). */
export const isMilestone = (total: number, every: number) => total > 0 && every > 0 && total % every === 0;
