/**
 * import/email.ts - the email an import sends when it's done (or stops), through Resend.
 * Cloudflare's send_email binding only reaches verified addresses, so it can't write to users.
 * finereli.com is verified in Resend; the key is RESEND_API_KEY in the Secrets Store.
 *
 * The email says nothing about what was imported beyond a count: no titles, no notes.
 */
import { CONTENT } from '../landing.js';
import type { SecretBinding } from './llm.js';

const FROM = 'Pyramid <pyramid@finereli.com>';
const REPLY_TO = 'eli@finereli.com';
const ORIGIN = 'https://pyramid.finereli.com';

export interface ImportMail { subject: string; text: string; html: string }

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** The steps to add Pyramid to each assistant, from the landing page's install tabs. */
export function connectSteps(): Array<{ tab: string; how: string; code: string }> {
  return CONTENT.install?.tabs ?? [];
}

export function doneMail(conversations: number, from: 'claude' | 'chatgpt' | null): ImportMail {
  const n = conversations.toLocaleString('en-US');
  const left = from === 'claude' ? 'Claude' : from === 'chatgpt' ? 'ChatGPT' : 'the assistant you used before';
  const steps = connectSteps();
  const intro = `Your import is done: ${n} conversations are in your Pyramid memory.`;
  const next = `Next, add Pyramid to the assistant you're moving to, so it starts out knowing what you told ${left}. If you'd like to keep using ${left} too, add Pyramid there as well, and both will share one memory.`;
  const text = [
    intro, '', next, '',
    ...steps.flatMap((s) => [`${s.tab}: ${s.how}`, s.code, '']),
    `Then start a conversation and ask it what it knows about you.`, '',
    `You can check on your memory at ${ORIGIN}/import.`, '',
    'Eli',
  ].join('\n');
  const html = `<div style="font:16px/1.55 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1c1a17;max-width:560px">
<p>${esc(intro)}</p>
<p>${esc(next)}</p>
${steps.map((s) => `<p><b>${esc(s.tab)}</b>: ${esc(s.how)}<br><code style="background:#f4efe6;padding:2px 6px;border-radius:6px">${esc(s.code)}</code></p>`).join('\n')}
<p>Then start a conversation and ask it what it knows about you.</p>
<p>You can check on your memory at <a href="${ORIGIN}/import">${ORIGIN.replace('https://', '')}/import</a>.</p>
<p>Eli</p>
</div>`;
  return { subject: 'Your Pyramid memory is ready', text, html };
}

export function failedMail(error: string): ImportMail {
  const text = [
    "Your Pyramid import stopped partway through. The notes it wrote before that are still in your memory.",
    '',
    `What went wrong: ${error}`,
    '',
    "Reply to this email and I'll look at it.",
    '',
    'Eli',
  ].join('\n');
  const html = `<div style="font:16px/1.55 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1c1a17;max-width:560px">
${text.split('\n\n').map((p) => `<p>${esc(p)}</p>`).join('\n')}
</div>`;
  return { subject: 'Your Pyramid import stopped', text, html };
}

/** Send through Resend. Throws on failure, so the caller can log it. */
export async function sendMail(key: SecretBinding, to: string, mail: ImportMail): Promise<void> {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${await key.get()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: FROM, to: [to], reply_to: REPLY_TO, subject: mail.subject, text: mail.text, html: mail.html }),
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

let ready = false;
/** Whether the done email can go out (the key is in the Secrets Store). Remembered once it is. */
export async function mailReady(key: SecretBinding | undefined): Promise<boolean> {
  if (ready || !key) return ready;
  try { ready = !!(await key.get()); } catch { ready = false; }
  return ready;
}
