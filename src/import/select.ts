/**
 * import/select.ts - choose what to import from a parsed export: the newest conversations that
 * fit the budget, split into the ones to replay turn by turn (recent) and the ones to digest in
 * one pass (older). Pure, shared by the browser and the server. See docs/IMPORT.md.
 */
import { conversationChars, type ImportConversation } from './parse.js';

export interface ImportPlan {
  /** Recent conversations, replayed exchange by exchange, oldest first. */
  replay: ImportConversation[];
  /** Older conversations, digested in one pass each, oldest first. */
  digest: ImportConversation[];
  /** What was left out because the budget ran out (counts only). */
  skipped: { conversations: number; chars: number; newestSkipped: number | null };
  chars: number;
}

export interface ImportLimits {
  /** Most characters of conversation text one import takes. */
  maxChars: number;
  /** Conversations that ended within this many days of the newest one are replayed. */
  replayDays: number;
  /** The longest single conversation taken, in characters; longer ones are cut to their latest part. */
  maxConversationChars: number;
}

export const DEFAULT_LIMITS: ImportLimits = { maxChars: 6_000_000, replayDays: 30, maxConversationChars: 200_000 };

/** Keep a conversation's latest messages, up to max characters. */
export function trimConversation(c: ImportConversation, max: number): ImportConversation {
  if (conversationChars(c) <= max) return c;
  const kept: typeof c.messages = [];
  let n = 0;
  for (let i = c.messages.length - 1; i >= 0; i--) {
    const m = c.messages[i]!;
    if (n + m.text.length > max && kept.length > 0) break;
    kept.unshift(m.text.length > max ? { ...m, text: m.text.slice(-max) } : m);
    n += Math.min(m.text.length, max);
  }
  return { ...c, messages: kept, startedAt: kept[0]!.at };
}

export function planImport(conversations: ImportConversation[], limits: ImportLimits = DEFAULT_LIMITS): ImportPlan {
  const newestFirst = [...conversations].sort((a, b) => b.endedAt - a.endedAt);
  const taken: ImportConversation[] = [];
  let chars = 0;
  let skipped = 0, skippedChars = 0, newestSkipped: number | null = null;
  for (const raw of newestFirst) {
    const c = trimConversation(raw, limits.maxConversationChars);
    const n = conversationChars(c);
    if (chars + n > limits.maxChars) {
      skipped++; skippedChars += n;
      newestSkipped ??= c.endedAt;
      continue;
    }
    taken.push(c);
    chars += n;
  }
  const newest = taken[0]?.endedAt ?? 0;
  const cutoff = newest - limits.replayDays * 86_400_000;
  const oldestFirst = taken.reverse();
  return {
    replay: oldestFirst.filter((c) => c.endedAt >= cutoff),
    digest: oldestFirst.filter((c) => c.endedAt < cutoff),
    skipped: { conversations: skipped, chars: skippedChars, newestSkipped },
    chars,
  };
}
