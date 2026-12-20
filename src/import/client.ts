/**
 * import/client.ts - the import page's script, run in the browser. It's bundled (with parse,
 * select, unzip and manifest) into client-bundle.ts by `npm run build:import`.
 *
 * The export is opened here: the zip is read in the browser, the conversations are parsed and
 * chosen here, and nothing goes to the server until the person presses Import. Then only the
 * chosen conversations' text is sent (POST /import/api/start).
 */
import { parseExport, conversationChars, type ImportConversation } from './parse.js';
import { planImport, type ImportLimits } from './select.js';
import { conversationsFromZip } from './unzip.js';
import { manifestLinks, type ManifestLink } from './manifest.js';

interface Progress { state: 'none' | 'running' | 'paused' | 'done' | 'failed'; conversations: number; done: number; windows: number; windowsDone: number; notes: number; error?: string }
interface Status { signedIn: boolean; email?: string | null; allowed?: boolean; memory?: { notes: number; summaries: number }; import?: Progress; limits: ImportLimits; error?: string }

const app = document.getElementById('import-app')!;
let status: Status;
let all: ImportConversation[] = [];
const left = new Set<string>();

const h = (tag: string, attrs: Record<string, string> = {}, ...kids: Array<Node | string>) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const k of kids) el.append(k);
  return el;
};
const step = (title: string, ...kids: Array<Node | string>) => h('section', { class: 'imp-step' }, h('h2', {}, title), ...kids);
const p = (...kids: Array<Node | string>) => h('p', {}, ...kids);
const a = (href: string, text: string, blank = false) => h('a', blank ? { href, target: '_blank', rel: 'noopener' } : { href }, text);
const button = (text: string, onClick: () => void, cls = 'button') => { const b = h('button', { class: cls, type: 'button' }, text); b.addEventListener('click', onClick); return b; };
const fmtDate = (t: number) => new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const fmtNum = (n: number) => n.toLocaleString();

async function load(): Promise<void> {
  const r = await fetch('/import/api/status', { credentials: 'same-origin' });
  status = (await r.json()) as Status;
  render();
}

function render(): void {
  app.replaceChildren();
  if (new URLSearchParams(location.search).get('signin') === 'failed') {
    app.append(h('p', { class: 'imp-error' }, "Signing in didn't work. Try again, and if it keeps failing, tell me on X (", a('https://x.com/finereli', '@finereli', true), ').'));
  }
  if (!status.signedIn) {
    app.append(step('1. Sign in',
      p("Sign in with the Google account you'll use with Pyramid. Your memory belongs to that account."),
      h('p', {}, a('/import/signin', 'Sign in with Google')),
    ));
    (app.querySelector('a[href="/import/signin"]') as HTMLElement).className = 'button';
    return;
  }
  app.append(h('p', { class: 'small' }, `Signed in as ${status.email ?? 'you'}. `, button('Sign out', signOut, 'linkish')));
  const prog = status.import;
  if (prog && prog.state !== 'none') { renderProgress(prog); return; }
  if (!status.allowed) {
    app.append(h('p', { class: 'imp-note' }, "Imports aren't open yet. If you'd like to be one of the first, tell me on X (", a('https://x.com/finereli', '@finereli', true), ')'));
    return;
  }
  if ((status.memory?.summaries ?? 0) > 0) {
    app.append(h('p', { class: 'imp-note' }, "Your memory already has summaries, and for now an import works only into a new memory. I'm working on importing into one that's already in use."));
    return;
  }
  renderExportStep();
  renderZipStep();
}

function renderExportStep(): void {
  const panel = h('div');
  const tabs = h('div', { class: 'imp-tabs', role: 'tablist' });
  const show = (which: 'claude' | 'chatgpt') => {
    for (const b of Array.from(tabs.children)) b.setAttribute('aria-selected', String(b.getAttribute('data-k') === which));
    panel.replaceChildren(...(which === 'claude' ? claudeHelp() : chatgptHelp()));
  };
  for (const [k, label] of [['claude', 'Claude'], ['chatgpt', 'ChatGPT']] as const) {
    const b = button(label, () => show(k), '');
    b.setAttribute('data-k', k);
    b.setAttribute('role', 'tab');
    tabs.append(b);
  }
  app.append(step('1. Get your export', tabs, panel));
  show('claude');
}

function claudeHelp(): Node[] {
  const out = h('div');
  const input = h('input', { type: 'file', accept: '.json,application/json', class: 'imp-file' }) as HTMLInputElement;
  input.addEventListener('change', async () => {
    const f = input.files?.[0];
    if (!f) return;
    let links: ManifestLink[];
    try { links = manifestLinks(JSON.parse(await f.text())); } catch { links = []; }
    if (!links.length) { out.replaceChildren(h('p', { class: 'imp-error' }, "That file doesn't list any Claude download links. It should be the .json file from Claude's export email.")); return; }
    const conv = links.filter((l) => l.conversations);
    out.replaceChildren(
      p(conv.length
        ? 'Open this link in the browser where you\'re signed in to Claude, and save the zip it downloads. Each link works only once.'
        : "I couldn't tell which link holds the conversations, so here are all of them. The one you need has \"conversations\" in its name. Each link works only once."),
      h('ul', { class: 'imp-links' }, ...(conv.length ? conv : links).map((l) => h('li', {}, a(l.url, l.name, true)))),
      p('Then pick that zip in the next step.'),
    );
  });
  return [
    p('In Claude, go to Settings, Privacy, Export data. You\'ll get an email with a link to a .json file that lists your download links. Save that file and pick it here, and you\'ll see which link to open.'),
    input, out,
  ];
}

function chatgptHelp(): Node[] {
  return [p('In ChatGPT, go to Settings, Data controls, Export data. You\'ll get an email with a link to a zip file. Download it, then pick it in the next step.')];
}

function renderZipStep(): void {
  const out = h('div');
  const input = h('input', { type: 'file', accept: '.zip,application/zip', class: 'imp-file' }) as HTMLInputElement;
  input.addEventListener('change', async () => {
    const f = input.files?.[0];
    if (!f) return;
    out.replaceChildren(p('Opening the zip...'));
    try {
      const text = await conversationsFromZip(f);
      if (!text) throw new Error("That zip has no conversations.json in it. From Claude, it's the zip whose name starts with conversations.");
      all = parseExport(JSON.parse(text));
      if (!all.length) throw new Error("I couldn't find any conversations in that file. If it's a Claude or ChatGPT export, tell me on X and I'll look at why.");
      left.clear();
      renderChoice(out);
    } catch (e) {
      out.replaceChildren(h('p', { class: 'imp-error' }, e instanceof Error ? e.message : String(e)));
    }
  });
  app.append(step('2. Pick the zip',
    p('Pick the conversations zip. It opens here, in your browser, and nothing is sent until you press Import.'),
    input, out));
}

function renderChoice(out: HTMLElement): void {
  const summary = h('p', { class: 'imp-note' });
  const list = h('div', { class: 'imp-list' });
  const go = button('Import', () => void start(go as HTMLButtonElement));
  const refresh = () => {
    const chosen = all.filter((c) => !left.has(c.id));
    const plan = planImport(chosen, status.limits);
    const taken = [...plan.digest, ...plan.replay];
    const takenIds = new Set(taken.map((c) => c.id));
    for (const lab of Array.from(list.children)) lab.classList.toggle('out', !takenIds.has(lab.getAttribute('data-id') ?? ''));
    const first = taken.length ? Math.min(...taken.map((c) => c.startedAt)) : 0;
    const last = taken.length ? Math.max(...taken.map((c) => c.endedAt)) : 0;
    summary.replaceChildren(
      taken.length
        ? `${fmtNum(taken.length)} conversations go in, from ${fmtDate(first)} to ${fmtDate(last)}: ${fmtNum(plan.chars)} characters.`
        : 'Nothing is chosen.',
      ...(plan.skipped.conversations
        ? [` ${fmtNum(plan.skipped.conversations)} older ones don't fit in one import (up to ${fmtNum(status.limits.maxChars)} characters), so they're left out.`]
        : []),
    );
    go.textContent = `Import ${fmtNum(taken.length)} conversations`;
    (go as HTMLButtonElement).disabled = taken.length === 0;
    (go as unknown as { plan: ImportConversation[] }).plan = taken;
  };
  const newestFirst = [...all].sort((x, y) => y.endedAt - x.endedAt);
  for (const c of newestFirst) {
    const box = h('input', { type: 'checkbox' }) as HTMLInputElement;
    box.checked = true;
    box.addEventListener('change', () => { if (box.checked) left.delete(c.id); else left.add(c.id); refresh(); });
    list.append(h('label', { 'data-id': c.id }, box, h('span', {}, c.title), h('small', {}, `${fmtDate(c.endedAt)} · ${fmtNum(Math.ceil(conversationChars(c) / 1000))}K`)));
  }
  out.replaceChildren(
    summary,
    p('Uncheck anything you\'d rather leave out. Greyed-out ones won\'t go in.'),
    list,
    h('h2', {}, '3. Import'),
    p('Only the conversations you chose go to Pyramid, as text. Claude Haiku 5.5 reads them to write the notes, through OpenRouter, and neither Anthropic nor OpenRouter trains on what\'s sent through their APIs. The notes and the original conversations are encrypted with a key of your own. The details are in the ', a('/privacy', 'privacy policy'), '.'),
    go,
  );
  refresh();
}

async function start(go: HTMLButtonElement): Promise<void> {
  const plan = (go as unknown as { plan: ImportConversation[] }).plan;
  go.disabled = true;
  go.textContent = 'Sending...';
  const r = await fetch('/import/api/start', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversations: plan }) });
  const body = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) {
    go.disabled = false;
    go.textContent = 'Try again';
    go.after(h('p', { class: 'imp-error' }, body.error ?? `The upload failed (${r.status}).`));
    return;
  }
  all = [];
  await load();
}

let polling = 0;
function renderProgress(prog: Progress): void {
  const pct = prog.windows ? Math.round((100 * prog.windowsDone) / prog.windows) : 0;
  const bar = h('div', { class: 'imp-bar' }, h('div', { style: `width:${prog.state === 'done' ? 100 : pct}%` }));
  if (prog.state === 'done') {
    app.append(step('Your memory is ready',
      p(`All ${fmtNum(prog.conversations)} conversations are in.`), bar,
      p('Now connect an assistant to it. The steps for Claude, ChatGPT, Grok and Gemini are on the ', a('/', 'front page'), '.')));
    return;
  }
  if (prog.state === 'failed') {
    app.append(step('The import stopped',
      h('p', { class: 'imp-error' }, `Something went wrong partway through: ${prog.error ?? 'an unknown error'}.`),
      p('Tell me on X (', a('https://x.com/finereli', '@finereli', true), ') and I\'ll look at it.')));
    return;
  }
  app.append(step('Importing',
    p(`${fmtNum(prog.done)} of ${fmtNum(prog.conversations)} conversations read so far, ${pct}% of the way. When every conversation is in, the summaries get built, which takes a little longer.`),
    bar,
    p(prog.state === 'paused'
      ? 'The import paused. It picks up again now that you\'re back on this page.'
      : 'You can close this page. The import keeps going, and you can come back here to check on it.')));
  clearTimeout(polling);
  polling = window.setTimeout(() => void load(), 8000);
}

async function signOut(): Promise<void> {
  await fetch('/import/signout', { method: 'POST', credentials: 'same-origin' });
  await load();
}

load().catch(() => { app.replaceChildren(h('p', { class: 'imp-error' }, "The page couldn't reach Pyramid. Reload to try again.")); });
