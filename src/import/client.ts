/**
 * import/client.ts - the import page's script, run in the browser. It's bundled (with parse,
 * select, unzip, manifest and the kit's account-ui) into client-bundle.ts by `npm run build:import`.
 *
 * The page is an account page (pwa-kit landing, "Account pages"): one card for the import, its
 * state as a pill, the steps inside it one at a time, and Sign out in the quiet footer.
 *
 * The export is opened here: the zip is read in the browser and nothing goes to the server
 * until the person presses Import. Then only the text of the conversations that fit is sent
 * (POST /import/api/start).
 */
import { parseExport, type ImportConversation } from './parse.js';
import { planImport, type ImportLimits } from './select.js';
import { conversationsFromZip } from './unzip.js';
import { manifestLinks, type ManifestLink } from './manifest.js';
import { h, card, stats, meter, tags, muted, note, error, button, quiet, fmt, type Tone } from '../client/account-ui.js';

interface Progress { state: 'none' | 'running' | 'paused' | 'done' | 'failed'; conversations: number; done: number; windows: number; windowsDone: number; notes: number; work?: { total: number; done: number }; active?: { ms: number; work: number; whole?: boolean }; mail?: boolean; from?: string; to?: string; reading?: number; topics?: Array<{ name: string; notes: number }>; error?: string; started?: number; finished?: number }
interface ConnectStep { id: string; name: string; steps: string[] }
interface Status { signedIn: boolean; email?: string | null; allowed?: boolean; memory?: { notes: number; summaries: number }; import?: Progress; limits: ImportLimits; connect?: ConnectStep[]; mail?: boolean; error?: string }

/** Characters read per second, from the first imports (about 6 million in an hour and a half). Rough, for the estimate before it starts. */
const CHARS_PER_SECOND = 1000;
/** Time for the last summaries once every conversation is read. */
const TAIL_MS = 4 * 60_000;

const app = document.getElementById('app')!;

// Where they're moving from and to, when a switching guide sent them (/import?from=claude&to=chatgpt).
// Kept for the visit, since signing in comes back to plain /import.
const params = new URLSearchParams(location.search);
for (const k of ['from', 'to'] as const) { const v = params.get(k); if (v) sessionStorage.setItem(`import-${k}`, v); }
const move = { from: sessionStorage.getItem('import-from') ?? undefined, to: sessionStorage.getItem('import-to') ?? undefined };
let status: Status;
let polling = 0;

const a = (href: string, text: string, blank = false) => h('a', blank ? { href, target: '_blank', rel: 'noopener' } : { href }, text);
const p = (...kids: Array<Node | string>) => h('p', {}, ...kids);
const x = () => a('https://x.com/finereli', '@finereli', true);
/** "40 minutes", "1 hour 20 minutes", rounded to what's worth saying. */
function span(ms: number, short = false): string {
  const min = Math.max(1, Math.round(ms / 60_000 / (ms > 20 * 60_000 ? 5 : 1)) * (ms > 20 * 60_000 ? 5 : 1));
  const hr = Math.floor(min / 60), rest = min % 60;
  if (short) return hr ? `${hr} hr${rest ? ` ${rest} min` : ''}` : `${min} min`;
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'}`;
  return `${hr} hour${hr === 1 ? '' : 's'}${rest ? ` ${rest} minutes` : ''}`;
}
/** "4:10 PM", or "Tuesday 4:10 PM" when it isn't today. */
function at(t: number): string {
  const d = new Date(t), time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString(undefined, { weekday: 'long' })} ${time}`;
}
const month = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
/** The topics so far, by how many notes each has: names and counts, never the notes. */
const topicTags = (prog: Progress) => tags((prog.topics ?? []).map((t) => [t.name.replace(/[-_]/g, ' '), t.notes]));
const day = (t: number) => new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

async function load(): Promise<void> {
  const r = await fetch('/import/api/status', { credentials: 'same-origin' });
  status = (await r.json()) as Status;
  render();
}

function render(): void {
  clearTimeout(polling);
  app.replaceChildren();
  if (new URLSearchParams(location.search).get('signin') === 'failed') {
    app.append(error("Signing in didn't work. Try again, and if it keeps failing, tell me on X (", x(), ').'));
  }
  if (!status.signedIn) {
    const go = a('/import/signin', 'Sign in with Google');
    go.className = 'button';
    app.append(p("Sign in with the Google account you'll use with Pyramid. Your memory belongs to that account."), go);
    return;
  }
  const who = status.email ?? 'your Google account';
  const prog = status.import;
  if (prog && prog.state !== 'none') app.append(progressCard(prog, who));
  else if (!status.allowed) app.append(card({ title: 'Import', sub: who, pill: ['Not open yet', 'warn'], body: [p("Imports aren't open yet. If you'd like to be one of the first, tell me on X (", x(), ').')] }));
  else if ((status.memory?.summaries ?? 0) > 0) app.append(card({ title: 'Import', sub: who, pill: ['Not available', 'warn'], body: [p("This memory is already in use, and for now an import works only into a new one. I'm working on importing into a memory that's in use.")] }));
  else app.append(readyCard(who));
  app.append(quiet(button('Sign out', () => void signOut(), 'text')));
}

/** The import before it starts: where to get the export, then the zip, then what goes in. */
function readyCard(who: string): HTMLElement {
  const steps = h('div', {}, exportStep());
  const c = card({ title: 'Import', sub: who, pill: ['Ready', 'ok'], body: [steps] });
  return c;

  function exportStep(): HTMLElement {
    const panel = h('div');
    const tabs = h('div', { role: 'tablist' });
    const show = (which: 'claude' | 'chatgpt') => {
      for (const b of Array.from(tabs.children)) b.setAttribute('aria-selected', String(b.getAttribute('data-k') === which));
      panel.replaceChildren(...(which === 'claude' ? claudeHelp() : chatgptHelp()));
    };
    for (const [k, label] of [['claude', 'Claude'], ['chatgpt', 'ChatGPT']] as const) {
      tabs.append(h('button', { type: 'button', class: 'tab', role: 'tab', 'data-k': k, on: () => show(k) }, label));
    }
    const box = h('div', {}, h('h3', {}, '1. Get your export'), tabs, panel, h('h3', { style: 'margin-top:22px' }, '2. Pick the zip'), zipStep());
    show('claude');
    return box;
  }

  function claudeHelp(): Node[] {
    const out = h('div', { style: 'margin-top:12px' });
    const input = h('input', { type: 'file', accept: '.json,application/json', class: 'acct-file' }) as HTMLInputElement;
    input.addEventListener('change', async () => {
      const f = input.files?.[0];
      if (!f) return;
      let links: ManifestLink[];
      try { links = manifestLinks(JSON.parse(await f.text())); } catch { links = []; }
      if (!links.length) { out.replaceChildren(error("That file doesn't list any Claude download links. It should be the .json file from Claude's export email.")); return; }
      const conv = links.filter((l) => l.conversations);
      out.replaceChildren(
        p(conv.length
          ? "Open this link in the browser where you're signed in to Claude, and save the zip. It works only once."
          : "It isn't clear which link holds the conversations, so here are all of them. You need the one with \"conversations\" in its name. Each works only once."),
        h('ul', {}, ...(conv.length ? conv : links).map((l) => h('li', {}, a(l.url, l.name, true)))),
      );
    });
    return [muted("In Claude, go to Settings, Privacy, Export data. You'll get an email with a link to a .json file that lists your downloads. Save it and pick it here to see which link to open."), input, out];
  }

  function chatgptHelp(): Node[] {
    return [muted("In ChatGPT, go to Settings, Data controls, Export data. You'll get an email with a link to a zip file. Download it and pick it below.")];
  }

  function zipStep(): HTMLElement {
    const out = h('div', { style: 'margin-top:12px' });
    const input = h('input', { type: 'file', accept: '.zip,application/zip', class: 'acct-file' }) as HTMLInputElement;
    input.addEventListener('change', async () => {
      const f = input.files?.[0];
      if (!f) return;
      out.replaceChildren(muted('Opening the zip...'));
      try {
        const text = await conversationsFromZip(f);
        if (!text) throw new Error("That zip has no conversations.json in it. From Claude, it's the zip whose name starts with conversations.");
        const all = parseExport(JSON.parse(text));
        if (!all.length) throw new Error("No conversations were found in that file. If it's a Claude or ChatGPT export, tell me on X and I'll look at why.");
        // The card becomes the summary: what goes in, what happens to it, and the button.
        c.replaceWith(summaryCard(who, all));
      } catch (e) {
        out.replaceChildren(error(e instanceof Error ? e.message : String(e)));
      }
    });
    return h('div', {}, muted('It opens here, in your browser. Nothing is sent until you press Import.'), input, out);
  }
}

function summaryCard(who: string, all: ImportConversation[]): HTMLElement {
  const plan = planImport(all, status.limits);
  const taken = [...plan.digest, ...plan.replay];
  const first = Math.min(...taken.map((c) => c.startedAt));
  const last = Math.max(...taken.map((c) => c.endedAt));
  const go = button(`Import ${fmt(taken.length)} conversations`, () => void start(go, taken));
  return card({
    title: 'Import', sub: who, pill: ['Ready', 'ok'],
    body: [
      stats([['Conversations', fmt(taken.length)], ['From', day(first)], ['To', day(last)]]),
      muted(`${fmt(plan.chars)} characters.`, plan.skipped.conversations
        ? ` ${fmt(plan.skipped.conversations)} older conversations don't fit in one import (up to ${fmt(status.limits.maxChars)} characters), so they're left out.`
        : ' All of it fits.'),
      p(`It takes about ${span((plan.chars / CHARS_PER_SECOND) * 1000 + TAIL_MS)}. You can close the page while it runs`,
        status.mail ? `, and an email will be sent to ${who} when it's done.` : ' and come back to check on it.'),
      note("Only the text of these conversations goes to Pyramid. Claude Haiku 5.5 reads them to write the notes, through OpenRouter, and neither Anthropic nor OpenRouter trains on what's sent through their APIs. The notes and the original conversations are encrypted with a key of your own. More in the ", a('/privacy', 'privacy policy'), '.'),
      h('div', {}, go),
    ],
  });
}

async function start(go: HTMLButtonElement, plan: ImportConversation[]): Promise<void> {
  go.disabled = true;
  go.textContent = 'Sending...';
  const r = await fetch('/import/api/start', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversations: plan, ...move }) });
  const body = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) {
    go.disabled = false;
    go.textContent = 'Try again';
    go.after(error(body.error ?? `The upload failed (${r.status}).`));
    return;
  }
  await load();
}

function progressCard(prog: Progress, who: string): HTMLElement {
  const pills: Record<Progress['state'], [string, Tone]> = { none: ['Ready', 'ok'], running: ['Importing', 'busy'], paused: ['Paused', 'warn'], done: ['Done', 'ok'], failed: ['Stopped', 'warn'] };
  const work = prog.work ?? { total: prog.windows, done: prog.windowsDone };
  const elapsed = prog.started ? (prog.finished ?? Date.now()) - prog.started : 0;
  const body: Array<Node | null> = [];
  if (prog.state === 'done') {
    // Time spent working, without pauses; an import from before that was counted shows the clock time.
    const took = prog.active?.whole && prog.active.ms ? prog.active.ms : elapsed;
    body.push(stats([['Conversations', fmt(prog.conversations)], ['Took', took ? span(took, true) : '-']]));
    if (prog.topics?.length) body.push(h('p', { class: 'muted', style: 'margin-bottom:6px' }, 'Topics in your memory'), topicTags(prog));
    body.push(...nextSteps(prog));
  } else if (prog.state === 'failed') {
    body.push(error(`It stopped partway through: ${prog.error ?? 'an unknown error'}.`));
    body.push(p("The notes it wrote so far are kept. You can pick up from where it stopped, and if it stops again, tell me on X (", x(), ")."));
    const again = button('Pick up where it stopped', () => void retry(again));
    body.push(h('div', {}, again));
  } else {
    // The estimate goes by characters read, since the oldest conversations are read in larger parts,
    // and by time spent reading, so a pause (the import waits while the memory is locked) doesn't count.
    const active = prog.active ?? { ms: 0, work: 0 };
    let left: string, around: string | null = null;
    if (work.done >= work.total) left = 'a few minutes';
    else if (active.ms < 60_000 || active.work === 0) left = 'working it out';
    else {
      const ms = (active.ms / active.work) * (work.total - work.done) + TAIL_MS;
      left = `~${span(ms, true)}`;
      around = at(Date.now() + ms);
    }
    body.push(stats([['Read', `${fmt(prog.done)} of ${fmt(prog.conversations)}`], ['Notes so far', fmt(prog.notes)], ['Time left', left]]));
    body.push(meter(work.total ? Math.round((100 * work.done) / work.total) : null));
    if (prog.reading && work.done < work.total) body.push(p(h('b', {}, 'Now reading: '), `conversations from ${month(prog.reading)}.`));
    if (prog.topics?.length) body.push(h('p', { class: 'muted', style: 'margin-bottom:6px' }, 'Topics so far'), topicTags(prog));
    if (prog.state === 'paused') body.push(muted("The import paused. It picks up again now that you're back on this page."));
    else {
      const when = around ? `It should be done around ${around}. ` : work.done >= work.total ? 'Every conversation is read; the last summaries are being written. ' : '';
      body.push(muted(when, prog.mail
        ? `You can close this page. An email will be sent to ${who} when it's done, with how to connect your assistants.`
        : 'You can close this page and come back to check on it.'));
    }
    polling = window.setTimeout(() => void load(), 8000);
  }
  return card({ title: 'Import', sub: who, pill: pills[prog.state], body });
}

/** Once it's done: add Pyramid to the new assistant, and the old one if they like. The server puts the new one first. */
function nextSteps(prog: Progress): Node[] {
  const steps = status.connect ?? [];
  const name = (id?: string) => steps.find((s) => s.id === id)?.name;
  const to = name(prog.to), from = name(prog.from);
  const left = from ?? 'your old assistant';
  const out: Node[] = [h('h3', { style: 'margin-top:8px' }, `Next: add Pyramid to ${to ?? 'your new assistant'}`)];
  out.push(p(to
    ? `It starts out knowing what you told ${left}. If you'd like to keep using ${left} too, add Pyramid there as well (the second tab), and both will share one memory.`
    : `It starts out knowing what you told ${left}. If you'd like to keep using ${left} too, add Pyramid there as well, and both will share one memory.`));
  if (!steps.length) return out;
  const panel = h('div');
  const tabs = h('div', { role: 'tablist' });
  const show = (i: number) => {
    Array.from(tabs.children).forEach((b, j) => b.setAttribute('aria-selected', String(i === j)));
    const st = steps[i]!;
    const mcp = `${location.origin}/mcp`;
    const copy = h('button', { type: 'button', class: 'copy', on: () => { void navigator.clipboard?.writeText(mcp); copy.textContent = 'Copied'; } }, 'Copy');
    panel.replaceChildren(h('div', { class: 'copyrow' }, h('code', {}, mcp), copy), h('ol', {}, ...st.steps.map((x) => h('li', {}, x))));
  };
  steps.forEach((st, i) => tabs.append(h('button', { type: 'button', class: 'tab', role: 'tab', on: () => show(i) }, st.name)));
  show(0);
  out.push(tabs, panel, muted('Then start a conversation and ask it what it knows about you. For another assistant, see ', a('/connect', 'all the assistants'), '.'));
  return out;
}

async function retry(btn: HTMLButtonElement): Promise<void> {
  btn.disabled = true;
  const r = await fetch('/import/api/retry', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' });
  if (!r.ok) {
    btn.disabled = false;
    const body = (await r.json().catch(() => ({}))) as { error?: string };
    btn.after(error(body.error ?? `That didn't work (${r.status}).`));
    return;
  }
  await load();
}

async function signOut(): Promise<void> {
  await fetch('/import/signout', { method: 'POST', credentials: 'same-origin' });
  await load();
}

load().catch(() => { app.replaceChildren(error("The page couldn't reach Pyramid. Reload to try again.")); });
