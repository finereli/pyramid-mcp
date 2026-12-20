/**
 * import/steps.ts - the pure half of the import job: cut a conversation into windows, build
 * the prompt that turns one window into dated notes, and read the model's answer. The Durable
 * Object half (staging, the alarm loop, sealing, writing) is in memory-do.ts. See docs/IMPORT.md.
 *
 * Replay and digest are one engine with two window sizes. Replay cuts a recent conversation into
 * small windows and writes notes after each, the way they'd have been written live. Digest sends
 * an older conversation as one large window, since older memory becomes arcs anyway.
 */
import type { ImportConversation, ImportMessage } from './parse.js';

export type ImportMode = 'replay' | 'digest';

export const WINDOW_CHARS: Record<ImportMode, number> = { replay: 8_000, digest: 60_000 };

export interface ImportWindow {
  /** Index of this window within its conversation, from 0. */
  index: number;
  count: number;
  messages: ImportMessage[];
  /** Time of the window's last message, ms: the notes' date. */
  at: number;
}

/** Cut a conversation into windows of about `size` characters, on message boundaries. */
export function windows(c: ImportConversation, size: number): ImportWindow[] {
  const groups: ImportMessage[][] = [];
  let cur: ImportMessage[] = [], n = 0;
  for (const m of c.messages) {
    if (cur.length > 0 && n + m.text.length > size) { groups.push(cur); cur = []; n = 0; }
    cur.push(m.text.length > size ? { ...m, text: m.text.slice(0, size) } : m);
    n += Math.min(m.text.length, size);
  }
  if (cur.length) groups.push(cur);
  return groups.map((messages, index) => ({ index, count: groups.length, messages, at: messages[messages.length - 1]!.at }));
}

export interface ImportNote { text: string; models: string[] }
export interface ImportMemoryContext { summaries: Array<{ model: string; text: string; end: number }>; recent: Array<{ at: number; text: string }> }
export interface ImportNewModel { name: string; description: string }

export const IMPORT_SYSTEM = `You are bringing a person's past conversations with an AI assistant into a long-term memory, so a new assistant can start out knowing them. You read their conversations one part at a time, in the order they happened, and write the notes the assistant would have written down at the time, if it had kept a diary of what it learned about this person.

With each part you get the memory as it stood at that moment: the topics so far, the latest summaries, and the most recent notes. Use it the way you'd use your own memory. Don't repeat what's already there. When the person says something that changes or contradicts an earlier note (a plan that moved, a decision reversed, a project dropped), write down the change and what it replaced.

Write each note as a short diary entry from the assistant's side: what the person said, wanted, decided, felt or changed their mind about, with specifics (names, places, numbers, dates) and their own words in quotes where they matter. One thing per note, in two to four sentences. Call the person by their name once the conversations show it. Stick to what the conversation shows. Don't infer, embellish or praise. Skip small talk, the assistant's own explanations, and anything that only mattered inside the conversation (a code fix, a formula) unless it says something lasting about the person or their work.

File each note under one to three topics from the topic list. Use "user" for things about the person themselves. Prefer an existing topic. Add a new topic only for a lasting person, project or theme that none of the existing ones covers: a short lowercase name with hyphens and a one-line description.

Answer with JSON only, in this shape:
{"notes":[{"text":"...","models":["user","topic-name"]}],"new_models":[{"name":"topic-name","description":"..."}]}
Return {"notes":[],"new_models":[]} when nothing is worth keeping.`;

const fmtDate = (t: number) => new Date(t).toISOString().slice(0, 10);

/** The user message for one window. */
export function windowPrompt(opts: {
  conversation: Pick<ImportConversation, 'title' | 'source' | 'startedAt'>;
  window: ImportWindow;
  mode: ImportMode;
  models: Array<{ name: string; description: string }>;
  /** Notes already written from earlier windows of this conversation. */
  earlier: string[];
  /** The memory as it stood before this window: the newest summaries and the latest notes. */
  memory?: ImportMemoryContext;
}): string {
  const { conversation: c, window: w, mode, models, earlier, memory } = opts;
  const assistant = c.source === 'chatgpt' ? 'ChatGPT' : 'Claude';
  const lines = w.messages.map((m) => `${m.role === 'user' ? 'Person' : assistant}: ${m.text}`).join('\n\n');
  const summaries = memory?.summaries.length
    ? `Latest summaries:\n${memory.summaries.map((m) => `- ${m.model} (to ${fmtDate(m.end)}): ${m.text}`).join('\n')}` : '';
  const recent = memory?.recent.length
    ? `Most recent notes:\n${memory.recent.map((n) => `- [${fmtDate(n.at)}] ${n.text}`).join('\n')}` : '';
  return [
    `Topics:\n${models.map((m) => `- ${m.name}: ${m.description}`).join('\n')}`,
    summaries,
    recent,
    `Conversation: "${c.title}", with ${assistant}, started ${fmtDate(c.startedAt)}.` +
      (w.count > 1 ? ` This is part ${w.index + 1} of ${w.count}, up to ${fmtDate(w.at)}.` : ''),
    earlier.length ? `Notes already written from earlier parts (don't repeat them):\n${earlier.map((t) => `- ${t}`).join('\n')}` : '',
    `--- conversation ---\n${lines}\n--- end ---`,
    mode === 'replay'
      ? 'Write the notes worth keeping from this part, as they would have been written at the time.'
      : 'This is an older conversation. Write a few notes that capture what it says about the person: what they were doing, wanted or decided.',
  ].filter(Boolean).join('\n\n');
}

const NAME = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** Read the model's answer. Tolerates code fences and text around the JSON; drops malformed notes. */
export function parseNotes(raw: string, known: Set<string>): { notes: ImportNote[]; newModels: ImportNewModel[] } {
  const start = raw.indexOf('{'), end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return { notes: [], newModels: [] };
  let data: { notes?: unknown; new_models?: unknown };
  try { data = JSON.parse(raw.slice(start, end + 1)); } catch { return { notes: [], newModels: [] }; }
  const newModels: ImportNewModel[] = [];
  for (const m of Array.isArray(data.new_models) ? data.new_models : []) {
    const name = typeof m?.name === 'string' ? m.name.trim().toLowerCase() : '';
    const description = typeof m?.description === 'string' ? m.description.trim() : '';
    if (NAME.test(name) && description && !known.has(name) && !name.startsWith('self')) newModels.push({ name, description: description.slice(0, 300) });
  }
  const names = new Set([...known, ...newModels.map((m) => m.name)]);
  const notes: ImportNote[] = [];
  for (const n of Array.isArray(data.notes) ? data.notes : []) {
    const text = typeof n?.text === 'string' ? n.text.trim() : '';
    if (text.length < 10) continue;
    const given: unknown[] = Array.isArray(n.models) ? n.models : [];
    let models: string[] = given.filter((x): x is string => typeof x === 'string').map((x) => x.trim().toLowerCase()).filter((x) => names.has(x) && !x.startsWith('self'));
    if (models.length === 0) models = ['user'];
    notes.push({ text: text.slice(0, 2000), models: [...new Set(models)].slice(0, 3) });
  }
  return { notes, newModels };
}
