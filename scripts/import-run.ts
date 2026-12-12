/**
 * import-run.ts - try the import on a real export, outside the Durable Object: what it would
 * take, what it would cost, and (with --sample) the notes each model writes for a sample of it.
 * Uses the same parse, select, windows, prompt and note parsing as the job. See docs/IMPORT.md.
 *
 * Usage:
 *   tsx scripts/import-run.ts <export.zip | conversations.json> [options]
 *
 * Options:
 *   --max-chars N        the import budget (default: DEFAULT_LIMITS.maxChars)
 *   --replay-days N      the replay window (default: DEFAULT_LIMITS.replayDays)
 *   --sample N           run N replay and N digest conversations through the models (default 0: stats only)
 *   --models qwen,haiku  which models to sample with (default qwen)
 *   --seed N             which conversations the sample picks (default 1)
 *   --out FILE           where the sample report goes (default: the scratchpad or /tmp)
 *
 * Auth: Qwen runs on Workers AI over REST (CLOUDFLARE_API_TOKEN: `secret-env cloudflare -- ...`).
 * Haiku runs on OpenRouter (OPENROUTER_API_KEY: `secret-env openrouter -- ...`).
 *
 * The report holds the person's own conversations' notes, so it goes outside the repo.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { conversationChars, detectSource, parseExport, type ImportConversation } from '../src/import/parse.js';
import { DEFAULT_LIMITS, planImport } from '../src/import/select.js';
import { IMPORT_SYSTEM, WINDOW_CHARS, parseNotes, windowPrompt, windows, type ImportMode, type ImportNote } from '../src/import/steps.js';
import { SEED_MODELS } from '../src/seed-models.js';
import { extractText, synthRequestBody } from '../src/synth.js';

const CF_ACCOUNT_ID = process.env.CF_ACCOUNT_ID ?? '7485eb8ab648601f411b650cd794bce3';

/** USD per million tokens, checked 2026-12-12 (Workers AI model catalog, OpenRouter /models). */
const MODELS = {
  qwen: { label: 'Qwen 3.8 27B (Workers AI)', in: 0.45, out: 3.2 },
  haiku: { label: 'Haiku 5.5 (OpenRouter)', in: 0.1, out: 0.5 },
} as const;
type ModelKey = keyof typeof MODELS;

/** Before the sample measures it: characters per token, and output tokens per call. */
const GUESS = { charsPerToken: 3.5, outTokensPerCall: 350 };

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const num = (flag: string, d: number) => (arg(flag) !== undefined ? Number(arg(flag)) : d);

function readExport(path: string): unknown {
  const raw = path.endsWith('.zip')
    ? execFileSync('unzip', ['-p', path, 'conversations.json'], { maxBuffer: 4 << 30 }).toString('utf8')
    : readFileSync(path, 'utf8');
  return JSON.parse(raw);
}

const day = (t: number) => new Date(t).toISOString().slice(0, 10);
const M = (n: number) => `${(n / 1e6).toFixed(2)}M`;
const usd = (n: number) => `$${n.toFixed(n < 1 ? 3 : 2)}`;

/** Deterministic shuffle, so a seed picks the same sample twice. */
function pick<T>(list: T[], n: number, seed: number): T[] {
  let s = seed;
  const rand = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  return [...list].sort(() => rand() - 0.5).slice(0, n);
}

// ---------- stats ----------

const path = process.argv[2];
if (!path || path.startsWith('--')) {
  console.error('usage: tsx scripts/import-run.ts <export.zip | conversations.json> [--max-chars N] [--sample N] [--models qwen,haiku]');
  process.exit(1);
}
const data = readExport(path);
const source = detectSource(data);
const all = parseExport(data);
if (!source || all.length === 0) {
  console.error('No conversations found: not a ChatGPT or Claude conversations.json?');
  process.exit(1);
}
const limits = { ...DEFAULT_LIMITS, maxChars: num('--max-chars', DEFAULT_LIMITS.maxChars), replayDays: num('--replay-days', DEFAULT_LIMITS.replayDays) };
const plan = planImport(all, limits);
const totalChars = all.reduce((n, c) => n + conversationChars(c), 0);
const span = (cs: ImportConversation[]) => cs.length ? `${day(Math.min(...cs.map((c) => c.startedAt)))} to ${day(Math.max(...cs.map((c) => c.endedAt)))}` : '-';

/** Calls and prompt characters for a set of conversations, with notes from earlier windows guessed at 3 per window. */
function workload(cs: ImportConversation[], mode: ImportMode) {
  let calls = 0, promptChars = 0;
  const topics = SEED_MODELS.map((m) => `- ${m.name}: ${m.description}`).join('\n').length + 15 * 80; // a memory grows ~15 topics
  for (const c of cs) {
    const ws = windows(c, WINDOW_CHARS[mode]);
    ws.forEach((w, i) => {
      calls++;
      promptChars += IMPORT_SYSTEM.length + topics + w.messages.reduce((n, m) => n + m.text.length + 12, 0) + i * 3 * 250 + 400;
    });
  }
  return { calls, promptChars };
}
const rw = workload(plan.replay, 'replay');
const dw = workload(plan.digest, 'digest');

console.log(`\n${source} export: ${all.length} conversations, ${M(totalChars)} chars, ${span(all)}`);
console.log(`budget ${M(limits.maxChars)} chars, replay window ${limits.replayDays} days`);
console.log(`  replay: ${plan.replay.length} conversations, ${span(plan.replay)}, ${rw.calls} calls, ${M(rw.promptChars)} prompt chars`);
console.log(`  digest: ${plan.digest.length} conversations, ${span(plan.digest)}, ${dw.calls} calls, ${M(dw.promptChars)} prompt chars`);
console.log(`  left out: ${plan.skipped.conversations} conversations, ${M(plan.skipped.chars)} chars${plan.skipped.newestSkipped ? `, newest ${day(plan.skipped.newestSkipped)}` : ''}`);
const calls = rw.calls + dw.calls;
const inTok = (rw.promptChars + dw.promptChars) / GUESS.charsPerToken;
const outTok = calls * GUESS.outTokensPerCall;
console.log(`\nestimate (${GUESS.charsPerToken} chars/token, ${GUESS.outTokensPerCall} output tokens/call; --sample measures both):`);
for (const [k, p] of Object.entries(MODELS)) {
  console.log(`  ${p.label}: ${usd((inTok * p.in + outTok * p.out) / 1e6)} (in ${M(inTok)} tok, out ${M(outTok)} tok)`);
}

// ---------- sample ----------

const sampleN = num('--sample', 0);
if (sampleN <= 0) process.exit(0);

const keys = (arg('--models') ?? 'qwen').split(',').map((s) => s.trim()) as ModelKey[];
for (const k of keys) if (!MODELS[k]) { console.error(`unknown model ${k}`); process.exit(1); }

interface Usage { inTok: number; outTok: number; cost: number }

async function callQwen(user: string): Promise<{ text: string; usage: Usage }> {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token) throw new Error('CLOUDFLARE_API_TOKEN missing: run under `secret-env cloudflare --`');
  const model = '@cf/qwen/qwen3.8-27b';
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/ai/run/${model}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(synthRequestBody(model, IMPORT_SYSTEM, user, 2500)),
  });
  if (!res.ok) throw new Error(`Workers AI ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = (await res.json()) as { result: { usage?: { prompt_tokens?: number; completion_tokens?: number } } };
  const u = json.result.usage ?? {};
  const inTok = u.prompt_tokens ?? 0, outTok = u.completion_tokens ?? 0;
  return { text: extractText(json.result), usage: { inTok, outTok, cost: (inTok * MODELS.qwen.in + outTok * MODELS.qwen.out) / 1e6 } };
}

async function callHaiku(user: string): Promise<{ text: string; usage: Usage }> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error('OPENROUTER_API_KEY missing: run under `secret-env openrouter --`');
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'anthropic/claude-haiku-5.5',
      messages: [{ role: 'system', content: IMPORT_SYSTEM }, { role: 'user', content: user }],
      temperature: 0.4,
      max_tokens: 2500,
      usage: { include: true },
    }),
  });
  if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = (await res.json()) as { choices: Array<{ message: { content: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number } };
  const u = json.usage ?? {};
  const inTok = u.prompt_tokens ?? 0, outTok = u.completion_tokens ?? 0;
  return { text: json.choices[0]?.message?.content?.trim() ?? '', usage: { inTok, outTok, cost: u.cost ?? (inTok * MODELS.haiku.in + outTok * MODELS.haiku.out) / 1e6 } };
}

const CALL: Record<ModelKey, (user: string) => Promise<{ text: string; usage: Usage }>> = { qwen: callQwen, haiku: callHaiku };

const seed = num('--seed', 1);
const sample: Array<{ c: ImportConversation; mode: ImportMode }> = [
  ...pick(plan.digest, sampleN, seed).map((c) => ({ c, mode: 'digest' as const })),
  ...pick(plan.replay, sampleN, seed).map((c) => ({ c, mode: 'replay' as const })),
].sort((a, b) => a.c.endedAt - b.c.endedAt);

interface Result { usage: Usage; costByMode: Record<ImportMode, number>; calls: number; chars: number; notes: Array<{ conv: string; mode: ImportMode; at: number; note: ImportNote }>; newModels: string[]; failures: number }

async function runModel(k: ModelKey): Promise<Result> {
  const topics = SEED_MODELS.map((m) => ({ ...m }));
  const r: Result = { usage: { inTok: 0, outTok: 0, cost: 0 }, costByMode: { replay: 0, digest: 0 }, calls: 0, chars: 0, notes: [], newModels: [], failures: 0 };
  for (const { c, mode } of sample) {
    const earlier: string[] = [];
    for (const w of windows(c, WINDOW_CHARS[mode])) {
      const prompt = windowPrompt({ conversation: c, window: w, mode, models: topics, earlier });
      let out;
      try { out = await CALL[k](prompt); } catch (e) { console.error(`  ${k} failed on "${c.title}" part ${w.index + 1}: ${String(e).slice(0, 200)}`); r.failures++; continue; }
      r.calls++;
      r.chars += w.messages.reduce((n, m) => n + m.text.length, 0);
      r.usage.inTok += out.usage.inTok; r.usage.outTok += out.usage.outTok; r.usage.cost += out.usage.cost; r.costByMode[mode] += out.usage.cost;
      const { notes, newModels } = parseNotes(out.text, new Set(topics.map((t) => t.name)));
      if (notes.length === 0 && !/"notes"\s*:\s*\[\s*\]/.test(out.text)) { r.failures++; console.error(`  ${k} unreadable answer on "${c.title}": ${out.text.slice(0, 120)}`); }
      for (const m of newModels) { topics.push(m); r.newModels.push(`${m.name}: ${m.description}`); }
      for (const n of notes) { r.notes.push({ conv: c.title, mode, at: w.at, note: n }); earlier.push(n.text); }
    }
    process.stderr.write(`  ${k}: ${r.calls} calls, ${r.notes.length} notes, ${usd(r.usage.cost)}\r`);
  }
  process.stderr.write('\n');
  return r;
}

const sampleChars = sample.reduce((n, s) => n + conversationChars(s.c), 0);
console.log(`\nsample: ${sample.filter((s) => s.mode === 'digest').length} digest + ${sample.filter((s) => s.mode === 'replay').length} replay conversations, ${M(sampleChars)} chars`);

const results = {} as Record<ModelKey, Result>;
for (const k of keys) results[k] = await runModel(k);

const lines: string[] = [`# Import sample, ${source} export, ${new Date().toISOString().slice(0, 16)}`, ''];
lines.push(`Budget ${M(limits.maxChars)} chars: ${plan.replay.length} replay and ${plan.digest.length} digest conversations, ${calls} calls in all.`, '');
lines.push('| model | calls | failures | notes | notes per 10K chars | in tok | out tok | sample cost | whole import, scaled by chars |', '|---|---|---|---|---|---|---|---|---|');
for (const k of keys) {
  const r = results[k];
  // Scale each mode separately: digest and replay cost differently per char.
  const scaled = (['replay', 'digest'] as const).reduce((sum, mode) => {
    const sampled = sample.filter((x) => x.mode === mode).reduce((n, x) => n + conversationChars(x.c), 0);
    const planned = plan[mode].reduce((n, c) => n + conversationChars(c), 0);
    return sum + (sampled ? r.costByMode[mode] * planned / sampled : 0);
  }, 0);
  console.log(`${MODELS[k].label}: ${r.calls} calls, ${r.failures} failures, ${r.notes.length} notes, ${usd(r.usage.cost)} for the sample, about ${usd(scaled)} for the whole import`);
  lines.push(`| ${MODELS[k].label} | ${r.calls} | ${r.failures} | ${r.notes.length} | ${(r.notes.length / Math.max(1, r.chars) * 1e4).toFixed(1)} | ${r.usage.inTok} | ${r.usage.outTok} | ${usd(r.usage.cost)} | ${usd(scaled)} |`);
}
for (const { c, mode } of sample) {
  lines.push('', `## ${c.title}`, '', `${mode}, ${day(c.startedAt)} to ${day(c.endedAt)}, ${c.messages.length} messages, ${conversationChars(c)} chars`);
  for (const k of keys) {
    lines.push('', `**${MODELS[k].label}**`, '');
    for (const n of results[k].notes.filter((x) => x.conv === c.title)) lines.push(`- (${day(n.at)}; ${n.note.models.join(', ')}) ${n.note.text}`);
  }
}
for (const k of keys) {
  lines.push('', `## New topics, ${MODELS[k].label}`, '', ...results[k].newModels.map((m) => `- ${m}`));
}
const out = arg('--out') ?? `${process.env.CLAUDE_SCRATCHPAD ?? '/tmp'}/import-sample-${keys.join('-')}.md`;
writeFileSync(out, lines.join('\n') + '\n');
console.log(`\nreport: ${out}`);
