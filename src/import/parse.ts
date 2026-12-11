/**
 * import/parse.ts - turn an assistant's data export into plain conversations. Pure and
 * dependency-free, so the browser (which unzips the export) and the server (which checks
 * what it's sent) run the same code. See docs/IMPORT.md.
 */

export type ImportSource = 'chatgpt' | 'claude';

export interface ImportMessage {
  role: 'user' | 'assistant';
  text: string;
  /** Milliseconds since the epoch. */
  at: number;
}

export interface ImportConversation {
  id: string;
  source: ImportSource;
  title: string;
  /** When the conversation started, ms. */
  startedAt: number;
  /** When its last message was written, ms. */
  endedAt: number;
  messages: ImportMessage[];
}

/** Characters of text in a conversation: what the import budget counts. */
export const conversationChars = (c: ImportConversation) => c.messages.reduce((n, m) => n + m.text.length, 0);

/** Which export this is, from the parsed conversations.json. */
export function detectSource(data: unknown): ImportSource | null {
  if (!Array.isArray(data) || data.length === 0) return null;
  const first = data[0] as Record<string, unknown>;
  if (first && typeof first === 'object' && 'mapping' in first) return 'chatgpt';
  if (first && typeof first === 'object' && 'chat_messages' in first) return 'claude';
  return null;
}

/** Parse a conversations.json from ChatGPT or Claude. Conversations with no text are dropped. */
export function parseExport(data: unknown): ImportConversation[] {
  const source = detectSource(data);
  if (!source) return [];
  const list = (data as unknown[]).map((c) => (source === 'chatgpt' ? fromChatGPT(c) : fromClaude(c)));
  return list.filter((c): c is ImportConversation => c !== null && c.messages.length > 0);
}

const ms = (seconds: unknown) => (typeof seconds === 'number' && isFinite(seconds) ? Math.round(seconds * 1000) : NaN);
const iso = (s: unknown) => (typeof s === 'string' ? Date.parse(s) : NaN);
const clean = (s: string) => s.replace(/\r\n/g, '\n').trim();

function finish(id: string, source: ImportSource, title: string, created: number, messages: ImportMessage[]): ImportConversation | null {
  if (!id || messages.length === 0) return null;
  // Messages without their own time take the one before them, or the conversation's start.
  let last = isNaN(created) ? NaN : created;
  for (const m of messages) {
    if (isNaN(m.at)) m.at = last;
    else last = m.at;
  }
  const times = messages.map((m) => m.at).filter((t) => !isNaN(t));
  if (times.length === 0) return null;
  const startedAt = isNaN(created) ? Math.min(...times) : created;
  for (const m of messages) if (isNaN(m.at)) m.at = startedAt;
  return { id, source, title: title.trim() || 'Untitled', startedAt, endedAt: Math.max(...times, startedAt), messages };
}

/** ChatGPT: follow current_node back to the root, so only the branch the person kept counts. */
function fromChatGPT(raw: unknown): ImportConversation | null {
  const c = raw as { id?: string; conversation_id?: string; title?: string; create_time?: number; current_node?: string; mapping?: Record<string, { parent?: string | null; message?: ChatGPTMessage | null }> };
  if (!c.mapping) return null;
  const chain: ChatGPTMessage[] = [];
  let node = c.current_node && c.mapping[c.current_node] ? c.current_node : lastLeaf(c.mapping);
  const seen = new Set<string>();
  while (node && !seen.has(node)) {
    seen.add(node);
    const n = c.mapping[node];
    if (!n) break;
    if (n.message) chain.push(n.message);
    node = n.parent ?? undefined;
  }
  chain.reverse();
  const messages: ImportMessage[] = [];
  for (const m of chain) {
    const role = m.author?.role;
    if (role !== 'user' && role !== 'assistant') continue;
    if (m.metadata?.is_visually_hidden_from_conversation) continue;
    const parts = m.content?.parts ?? (typeof m.content?.text === 'string' ? [m.content.text] : []);
    const text = clean(parts.filter((p): p is string => typeof p === 'string').join('\n'));
    if (!text) continue;
    messages.push({ role, text, at: ms(m.create_time) });
  }
  return finish(c.conversation_id ?? c.id ?? '', 'chatgpt', c.title ?? '', ms(c.create_time), messages);
}

interface ChatGPTMessage {
  author?: { role?: string };
  create_time?: number | null;
  content?: { parts?: unknown[]; text?: unknown };
  metadata?: { is_visually_hidden_from_conversation?: boolean };
}

/** When current_node is missing: the node nobody points to as a parent, latest first. */
function lastLeaf(mapping: Record<string, { parent?: string | null; message?: ChatGPTMessage | null }>): string | undefined {
  const parents = new Set(Object.values(mapping).map((n) => n.parent).filter(Boolean) as string[]);
  const leaves = Object.keys(mapping).filter((k) => !parents.has(k));
  return leaves.sort((a, b) => (mapping[b]?.message?.create_time ?? 0) - (mapping[a]?.message?.create_time ?? 0))[0];
}

/** Claude: chat_messages in order; text, or the text blocks of content. */
function fromClaude(raw: unknown): ImportConversation | null {
  const c = raw as { uuid?: string; name?: string; created_at?: string; chat_messages?: Array<{ sender?: string; created_at?: string; text?: string; content?: Array<{ type?: string; text?: string }> }> };
  const messages: ImportMessage[] = [];
  for (const m of c.chat_messages ?? []) {
    const role = m.sender === 'human' ? 'user' : m.sender === 'assistant' ? 'assistant' : null;
    if (!role) continue;
    const blocks = (m.content ?? []).filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text as string);
    const text = clean(blocks.length ? blocks.join('\n') : m.text ?? '');
    if (!text) continue;
    messages.push({ role, text, at: iso(m.created_at) });
  }
  return finish(c.uuid ?? '', 'claude', c.name ?? '', iso(c.created_at), messages);
}
