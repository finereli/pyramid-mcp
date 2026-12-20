/**
 * import-replay.ts - run a whole import the way the job does, outside the Durable Object, and
 * write what came out: every window's notes and new topics, in order, with tokens and cost.
 * The memory each window sees is built up as it goes (topics and the latest notes), the same
 * shape the job gives it. Summaries aren't built here (the job builds them with Workers AI),
 * so a window sees no summaries: that makes this a slightly harder test than the real thing.
 *
 * Usage: tsx scripts/import-replay.ts <export.zip | conversations.json> [--max-chars N] [--limit-windows N] [--out FILE]
 * Auth: OPENROUTER_API_KEY (or OPENROUTER_API_TOKEN): `secret-env openrouter -- ...`.
 * The report holds the person's own notes, so it goes outside the repo.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseExport, type ImportConversation } from '../src/import/parse.js';
import { DEFAULT_LIMITS, planImport } from '../src/import/select.js';
import { IMPORT_SYSTEM, WINDOW_CHARS, parseNotes, windowPrompt, windows, type ImportMode } from '../src/import/steps.js';
import { importModelCall, IMPORT_MODEL } from '../src/import/llm.js';
import { SEED_MODELS } from '../src/seed-models.js';

const PRICE = { in: 0.1, out: 0.5 }; // Haiku 5.5 on OpenRouter, USD per million tokens (checked 2026-12-21)

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
if (!file) { console.error('usage: tsx scripts/import-replay.ts <export.zip | conversations.json> [--max-chars N] [--limit-windows N] [--out FILE]'); process.exit(1); }
const key = process.env.OPENROUTER_API_KEY ?? process.env.OPENROUTER_API_TOKEN;
if (!key) { console.error('Set OPENROUTER_API_KEY.'); process.exit(1); }

const raw = file.endsWith('.zip') ? execFileSync('unzip', ['-p', file, 'conversations.json'], { maxBuffer: 2 ** 31 }).toString('utf8') : readFileSync(file, 'utf8');
const plan = planImport(parseExport(JSON.parse(raw)), { ...DEFAULT_LIMITS, maxChars: Number(opt('max-chars') ?? DEFAULT_LIMITS.maxChars) });
const items: Array<{ c: ImportConversation; mode: ImportMode }> = [
  ...plan.digest.map((c) => ({ c, mode: 'digest' as const })),
  ...plan.replay.map((c) => ({ c, mode: 'replay' as const })),
].sort((a, b) => a.c.endedAt - b.c.endedAt);
const limit = Number(opt('limit-windows') ?? Infinity);

const topics = SEED_MODELS.map((m) => ({ ...m }));
const notes: Array<{ at: number; text: string; models: string[] }> = [];
const out: string[] = [`# Import replay with ${IMPORT_MODEL}`, '', `${items.length} conversations, ${plan.chars.toLocaleString()} characters.`, ''];
let tin = 0, tout = 0, calls = 0, failed = 0;
const started = Date.now();
const day = (t: number) => new Date(t).toISOString().slice(0, 10);

outer: for (const { c, mode } of items) {
  out.push(`## ${c.title} (${mode}, ${day(c.startedAt)})`, '');
  const earlier: string[] = [];
  for (const w of windows(c, WINDOW_CHARS[mode])) {
    if (calls >= limit) break outer;
    const skip = new Set(earlier);
    const recent = notes.slice(-30).filter((n) => !skip.has(n.text)).slice(-25).map((n) => ({ at: n.at, text: n.text.length > 400 ? n.text.slice(0, 400) + '...' : n.text }));
    const prompt = windowPrompt({ conversation: c, window: w, mode, models: topics, earlier, memory: { summaries: [], recent } });
    let r;
    try { r = await importModelCall(key, IMPORT_SYSTEM, prompt); } catch (e) { failed++; out.push(`- (failed: ${String(e).slice(0, 200)})`); continue; }
    calls++; tin += r.inputTokens; tout += r.outputTokens;
    const { notes: got, newModels } = parseNotes(r.text, new Set(topics.map((t) => t.name)));
    if (!got.length && !r.text.includes('"notes"')) { failed++; out.push(`- (answer didn't parse: ${r.text.slice(0, 200)})`); }
    for (const m of newModels) { topics.push(m); out.push(`- **new topic** \`${m.name}\`: ${m.description}`); }
    for (const n of got) { notes.push({ at: w.at, ...n }); earlier.push(n.text); out.push(`- [${n.models.join(', ')}] ${n.text}`); }
    out.push('');
    process.stderr.write(`window ${calls}: ${got.length} notes, ${newModels.length} new topics\n`);
  }
}

const cost = (tin * PRICE.in + tout * PRICE.out) / 1e6;
out.splice(3, 0, `${calls} windows, ${notes.length} notes, ${topics.length - SEED_MODELS.length} new topics, ${failed} failed. Tokens: ${tin.toLocaleString()} in, ${tout.toLocaleString()} out, about $${cost.toFixed(3)}. ${Math.round((Date.now() - started) / 1000)} s.`, '',
  `Topics: ${topics.map((t) => t.name).join(', ')}`, '');
const dest = opt('out') ?? `${process.env.TMPDIR ?? '/tmp'}/import-replay.md`;
writeFileSync(dest, out.join('\n'));
console.log(out.slice(3, 6).join('\n'));
console.log(`Report: ${dest}`);
