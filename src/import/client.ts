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
import { h, card, stats, meter, muted, note, error, button, quiet, fmt, type Tone } from '../client/account-ui.js';

interface Progress { state: 'none' | 'running' | 'paused' | 'done' | 'failed'; conversations: number; done: number; windows: number; windowsDone: number; notes: number; error?: string; started?: number; finished?: number }
interface Status { signedIn: boolean; email?: string | null; allowed?: boolean; memory?: { notes: number; summaries: number }; import?: Progress; limits: ImportLimits; error?: string }

const app = document.getElementById('app')!;
let status: Status;
let polling = 0;

const a = (href: string, text: string, blank = false) => h('a', blank ? { href, target: '_blank', rel: 'noopener' } : { href }, text);
const p = (...kids: Array<Node | string>) => h('p', {}, ...kids);
const x = () => a('https://x.com/finereli', '@finereli', true);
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
          : "I couldn't tell which link holds the conversations, so here are all of them. You need the one with \"conversations\" in its name. Each works only once."),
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
        if (!all.length) throw new Error("I couldn't find any conversations in that file. If it's a Claude or ChatGPT export, tell me on X and I'll look at why.");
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
      note("Only the text of these conversations goes to Pyramid. Claude Haiku 5.5 reads them to write the notes, through OpenRouter, and neither Anthropic nor OpenRouter trains on what's sent through their APIs. The notes and the original conversations are encrypted with a key of your own. More in the ", a('/privacy', 'privacy policy'), '.'),
      h('div', {}, go),
    ],
  });
}

async function start(go: HTMLButtonElement, plan: ImportConversation[]): Promise<void> {
  go.disabled = true;
  go.textContent = 'Sending...';
  const r = await fetch('/import/api/start', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversations: plan }) });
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
  const pct = prog.windows ? Math.round((100 * prog.windowsDone) / prog.windows) : 0;
  const pills: Record<Progress['state'], [string, Tone]> = { none: ['Ready', 'ok'], running: ['Importing', 'busy'], paused: ['Paused', 'warn'], done: ['Done', 'ok'], failed: ['Stopped', 'warn'] };
  const minutes = prog.started ? Math.max(1, Math.round(((prog.finished ?? Date.now()) - prog.started) / 60000)) : null;
  const body: Array<Node | null> = [];
  if (prog.state === 'done') {
    body.push(stats([['Conversations', fmt(prog.conversations)], ['Took', minutes ? `${fmt(minutes)} min` : '-']]));
    body.push(p('Your memory is ready. Connect an assistant to it with the steps on the ', a('/', 'front page'), ', and start talking.'));
  } else if (prog.state === 'failed') {
    body.push(error(`Something went wrong partway through: ${prog.error ?? 'an unknown error'}.`));
    body.push(p("Tell me on X (", x(), ") and I'll look at it."));
  } else {
    body.push(stats([['Read', `${fmt(prog.done)} of ${fmt(prog.conversations)}`], ['Notes so far', fmt(prog.notes)], ['Running', minutes ? `${fmt(minutes)} min` : '-']]));
    body.push(meter(prog.windows ? pct : null));
    body.push(muted(prog.state === 'paused'
      ? "The import paused. It picks up again now that you're back on this page."
      : 'You can close this page and come back to check on it. Once every conversation is read, the summaries get built, which takes a little longer.'));
    polling = window.setTimeout(() => void load(), 8000);
  }
  return card({ title: 'Import', sub: who, pill: pills[prog.state], body });
}

async function signOut(): Promise<void> {
  await fetch('/import/signout', { method: 'POST', credentials: 'same-origin' });
  await load();
}

load().catch(() => { app.replaceChildren(error("The page couldn't reach Pyramid. Reload to try again.")); });
