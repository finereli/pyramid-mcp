/**
 * import-preview.ts - see what an import would do with a real export, without touching any
 * memory. Reads an export's conversations.json (or a folder or zip holding one), prints what the
 * parser found and what the plan would take, and with --sample N runs N windows through Workers
 * AI and prints the notes the model writes. See docs/IMPORT.md.
 *
 *   npx tsx scripts/import-preview.ts ~/source/temp/pyramid-import/30d/conversations-000.zip
 *   npx tsx scripts/import-preview.ts <path> --sample 5 [--model qwen|llama] [--mode replay|digest]
 *
 * --sample needs CLOUDFLARE_API_TOKEN (Workers AI) and CLOUDFLARE_ACCOUNT_ID. Nothing is written
 * except to stdout. The export holds private conversations: keep it and the output out of repos.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseExport, conversationChars, type ImportConversation } from '../src/import/parse.js';
import { planImport, DEFAULT_LIMITS } from '../src/import/select.js';
import { IMPORT_SYSTEM, WINDOW_CHARS, parseNotes, windowPrompt, windows, type ImportMode } from '../src/import/steps.js';
import { SYNTH_MODELS, synthRequestBody, extractText } from '../src/synth.js';

const args = process.argv.slice(2);
const path = args.find((a) => !a.startsWith('--'));
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
if (!path) { console.error('usage: npx tsx scripts/import-preview.ts <conversations.json | folder | zip> [--sample N] [--model qwen|llama] [--mode replay|digest]'); process.exit(1); }

function load(p: string): unknown {
  if (statSync(p).isDirectory()) {
    const found = findFile(p, 'conversations.json');
    if (!found) throw new Error(`no conversations.json under ${p}`);
    return JSON.parse(readFileSync(found, 'utf8'));
  }
  if (p.endsWith('.zip')) {
    const list = execFileSync('unzip', ['-Z1', p], { encoding: 'utf8' }).split('\n');
    const name = list.find((n) => n.endsWith('conversations.json'));
    if (!name) throw new Error(`no conversations.json in ${p}; it has: ${list.filter(Boolean).slice(0, 10).join(', ')}`);
    return JSON.parse(execFileSync('unzip', ['-p', p, name], { encoding: 'utf8', maxBuffer: 2 ** 31 - 1 }));
  }
  return JSON.parse(readFileSync(p, 'utf8'));
}
function findFile(dir: string, name: string): string | null {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isFile() && e.name === name) return full;
    if (e.isDirectory()) { const f = findFile(full, name); if (f) return f; }
  }
  return null;
}

const day = (t: number) => new Date(t).toISOString().slice(0, 10);
const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));

const conversations: ImportConversation[] = parseExport(load(path));
if (conversations.length === 0) { console.error('The parser found no conversations. Check the file is a ChatGPT or Claude conversations.json.'); process.exit(1); }
const chars = conversations.reduce((n, c) => n + conversationChars(c), 0);
const sorted = [...conversations].sort((a, b) => a.endedAt - b.endedAt);
console.log(`Found ${conversations.length} ${conversations[0]!.source} conversations, ${k(chars)} characters, ${day(sorted[0]!.startedAt)} to ${day(sorted.at(-1)!.endedAt)}.`);
console.log(`Messages: ${conversations.reduce((n, c) => n + c.messages.length, 0)}. Longest conversation: ${k(Math.max(...conversations.map(conversationChars)))} characters.`);

const plan = planImport(conversations);
const windowsOf = (list: ImportConversation[], mode: ImportMode) => list.reduce((n, c) => n + windows(c, WINDOW_CHARS[mode]).length, 0);
console.log(`\nPlan with the default limits (${k(DEFAULT_LIMITS.maxChars)} characters, ${DEFAULT_LIMITS.replayDays}-day replay window):`);
console.log(`  replay ${plan.replay.length} conversations in ${windowsOf(plan.replay, 'replay')} windows`);
console.log(`  digest ${plan.digest.length} conversations in ${windowsOf(plan.digest, 'digest')} windows`);
console.log(`  takes ${k(plan.chars)} characters${plan.skipped.conversations ? `; leaves out ${plan.skipped.conversations} older conversations (${k(plan.skipped.chars)} characters, newest left out ${day(plan.skipped.newestSkipped!)})` : ''}`);
const taken = [...plan.digest, ...plan.replay];
if (taken.length) console.log(`  covers ${day(taken[0]!.startedAt)} to ${day(taken.at(-1)!.endedAt)}`);
console.log(`  model calls: about ${windowsOf(plan.replay, 'replay') + windowsOf(plan.digest, 'digest')}, plus summaries`);

const sample = Number(opt('sample') ?? 0);
if (sample > 0) {
  const token = process.env.CLOUDFLARE_API_TOKEN, account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !account) { console.error('\n--sample needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID'); process.exit(1); }
  const model = SYNTH_MODELS[(opt('model') ?? 'qwen') as keyof typeof SYNTH_MODELS] ?? SYNTH_MODELS.qwen;
  const mode = (opt('mode') ?? (plan.replay.length ? 'replay' : 'digest')) as ImportMode;
  const pool = mode === 'replay' ? plan.replay : plan.digest;
  const picks = pool.length <= sample ? pool : Array.from({ length: sample }, (_, i) => pool[Math.floor((i * pool.length) / sample)]!);
  const models = [
    { name: 'user', description: 'The person: who they are, how they think, their life.' },
    { name: 'world', description: 'Facts and ideas with no personal hook.' },
  ];
  console.log(`\nSample: ${picks.length} ${mode} conversations through ${model}, first window of each.\n`);
  for (const c of picks) {
    const w = windows(c, WINDOW_CHARS[mode])[0]!;
    const body = synthRequestBody(model, IMPORT_SYSTEM, windowPrompt({ conversation: c, window: w, mode, models, earlier: [] }), 2500);
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${model}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = (await res.json()) as { result?: unknown; errors?: unknown };
    if (!res.ok) { console.log(`"${c.title}": Workers AI error ${res.status} ${JSON.stringify(json.errors)}`); continue; }
    const { notes, newModels } = parseNotes(extractText(json.result), new Set(models.map((m) => m.name)));
    console.log(`=== "${c.title}" (${day(c.startedAt)}, ${c.messages.length} messages, window 1 of ${w.count}, ${k(w.messages.reduce((n, m) => n + m.text.length, 0))} chars)`);
    for (const n of notes) console.log(`- [${n.models.join(', ')}] ${n.text}`);
    if (newModels.length) console.log(`  new topics: ${newModels.map((m) => `${m.name} (${m.description})`).join('; ')}`);
    if (!notes.length) console.log('  (no notes)');
    console.log();
  }
}
