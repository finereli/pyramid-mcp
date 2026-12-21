// pwa-kit: landing/client/account-ui.ts v18
/**
 * account-ui.ts - the pieces of an account page (renderAccount in functions/page.ts), for the
 * app's browser script. Bundle it with the script (esbuild), or copy what you need into an
 * inline one. The classes match the page's CSS; the README's "Account pages" says when to use
 * which. From WhatsApp MCP's linked numbers and agents, then Pyramid's import (Dec 2026).
 */

type Kid = Node | string | null | undefined | false;

/** An element: attributes as strings (`on` is the click handler), then its children. */
export function h(tag: string, attrs: Record<string, string | ((e: Event) => void)> = {}, ...kids: Kid[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'on' && typeof v === 'function') el.addEventListener('click', v);
    else if (typeof v === 'string') el.setAttribute(k, v);
  }
  for (const k of kids) if (k) el.append(k);
  return el;
}

export type Tone = 'ok' | 'warn' | 'busy';
export interface Action { label: string; on: () => void; danger?: boolean }

/**
 * One thing the person has (a linked number, an import, a memory): its name, a line under it,
 * its state as a pill, what's in it, and its own actions along the bottom.
 */
export function card(o: { title: string; sub?: string; pill?: [string, Tone]; body?: Kid[]; actions?: Action[] }): HTMLElement {
  const head = h('div', { class: 'acct-card-head' },
    h('div', {}, h('div', { class: 'acct-title' }, o.title), o.sub ? h('div', { class: 'acct-sub' }, o.sub) : null),
    o.pill ? h('span', { class: `acct-pill ${o.pill[1]}` }, o.pill[0]) : null);
  const art = h('article', { class: 'acct-card', 'aria-label': o.title }, h('div', { class: 'acct-body' }, head, ...(o.body ?? [])));
  if (o.actions?.length) art.append(actionBar(o.actions));
  return art;
}

export function actionBar(actions: Action[]): HTMLElement {
  return h('div', { class: 'acct-actions' }, ...actions.map((a) => h('button', { type: 'button', class: a.danger ? 'danger' : '', on: a.on }, a.label)));
}

/**
 * Ask before something that can't be undone, inside the card's action bar instead of a dialog:
 * the question, the action in red, and Cancel. `go` runs on yes; the bar comes back on Cancel.
 */
export function confirmIn(bar: HTMLElement, question: string, yes: string, go: () => Promise<unknown>, restore: () => void): void {
  const y = h('button', { type: 'button', class: 'danger' }, yes) as HTMLButtonElement;
  y.addEventListener('click', () => { y.disabled = true; y.textContent = 'Working...'; void go(); });
  bar.replaceChildren(h('span', {}, question), y, h('button', { type: 'button', on: restore }, 'Cancel'));
  y.focus();
}

/** A few numbers side by side: [label, value]. */
export const stats = (pairs: Array<[string, string]>) =>
  h('div', { class: 'acct-stats' }, ...pairs.map(([k, v]) => h('div', {}, h('span', { class: 'k' }, k), h('span', { class: 'v' }, v))));

/** A progress meter; null for "working, no number yet". */
export const meter = (pct: number | null) =>
  h('div', { class: `acct-meter${pct === null ? ' wait' : ''}`, role: 'progressbar', ...(pct === null ? {} : { 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }) },
    h('i', pct === null ? {} : { style: `width:${Math.max(3, Math.min(100, pct))}%` }));

/** A row of small tags, each with an optional count after it (topics in a memory, say). */
export const tags = (items: Array<[string, number?]>) =>
  h('ul', { class: 'acct-tags' }, ...items.map(([t, n]) => h('li', {}, t, ...(n === undefined ? [] : [h('span', { class: 'n' }, fmt(n))]))));

/** A list of rows (connected agents, say): each row is its parts, laid out left to right. */
export const rows = (items: Kid[][]) => h('div', { class: 'acct-rows' }, ...items.map((r) => h('div', { class: 'acct-row' }, ...r)));

/** A quiet line of text, a note, or an error. */
export const muted = (...kids: Kid[]) => h('p', { class: 'muted' }, ...kids);
export const note = (...kids: Kid[]) => h('p', { class: 'acct-note' }, ...kids);
export const error = (...kids: Kid[]) => h('p', { class: 'acct-err' }, ...kids);

/** A button in the page's accent; `text` styles it as a link. */
export function button(label: string, on: () => void, kind: 'button' | 'text' = 'button'): HTMLButtonElement {
  return h('button', { type: 'button', class: kind, on }, label) as HTMLButtonElement;
}

/** The footer of the page: Sign out, Delete everything. Out of the way, never in a card. */
export const quiet = (...kids: Kid[]) => h('div', { class: 'acct-quiet' }, ...kids);

/** "5 min ago", "3 h ago", or the date. */
export function ago(ms: number | null | undefined): string {
  if (!ms) return 'Not yet';
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'Just now';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export const fmt = (n: number) => n.toLocaleString();
