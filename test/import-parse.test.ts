import { describe, it, expect } from 'vitest';
import { detectSource, parseExport, conversationChars } from '../src/import/parse.js';
import { planImport, trimConversation } from '../src/import/select.js';

const T = Date.UTC(2026, 9, 1) / 1000; // Oct 1 2026, seconds

const chatgpt = [
  {
    id: 'c1', title: 'Lisbon trip', create_time: T, current_node: 'n4',
    mapping: {
      root: { parent: null, message: null },
      n1: { parent: 'root', message: { author: { role: 'system' }, create_time: T, content: { parts: ['You are ChatGPT'] } } },
      n2: { parent: 'n1', message: { author: { role: 'user' }, create_time: T + 10, content: { parts: ['Maya said yes to the trip!'] } } },
      n3: { parent: 'n2', message: { author: { role: 'assistant' }, create_time: T + 20, content: { parts: ['Great news.'] } } },
      n3b: { parent: 'n2', message: { author: { role: 'assistant' }, create_time: T + 21, content: { parts: ['A discarded branch.'] } } },
      n4: { parent: 'n3', message: { author: { role: 'user' }, create_time: T + 30, content: { parts: ['Plan day one?', { image: 1 }] } } },
    },
  },
  { id: 'empty', title: 'Nothing', create_time: T, current_node: 'x', mapping: { x: { parent: null, message: null } } },
];

const claude = [
  {
    uuid: 'k1', name: 'Sourdough', created_at: '2026-11-01T10:00:00Z',
    chat_messages: [
      { sender: 'human', created_at: '2026-11-01T10:00:05Z', text: 'My starter is flat', content: [{ type: 'text', text: 'My starter is flat' }] },
      { sender: 'assistant', created_at: '2026-11-01T10:00:09Z', text: '', content: [{ type: 'text', text: 'Feed it twice a day.' }, { type: 'tool_use' }] },
    ],
  },
];

describe('parseExport', () => {
  it('detects the source', () => {
    expect(detectSource(chatgpt)).toBe('chatgpt');
    expect(detectSource(claude)).toBe('claude');
    expect(detectSource({})).toBeNull();
    expect(detectSource([])).toBeNull();
  });

  it('reads ChatGPT along the kept branch, user and assistant only, text only', () => {
    const [c, ...rest] = parseExport(chatgpt);
    expect(rest).toHaveLength(0); // the empty conversation is dropped
    expect(c!.title).toBe('Lisbon trip');
    expect(c!.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'Maya said yes to the trip!'],
      ['assistant', 'Great news.'],
      ['user', 'Plan day one?'],
    ]);
    expect(c!.startedAt).toBe(T * 1000);
    expect(c!.endedAt).toBe((T + 30) * 1000);
  });

  it('reads Claude, preferring text blocks', () => {
    const [c] = parseExport(claude);
    expect(c!.messages.map((m) => m.text)).toEqual(['My starter is flat', 'Feed it twice a day.']);
    expect(c!.endedAt).toBe(Date.parse('2026-11-01T10:00:09Z'));
  });
});

const conv = (id: string, daysAgo: number, chars: number) => {
  const at = Date.UTC(2026, 11, 1) - daysAgo * 86_400_000;
  return { id, source: 'chatgpt' as const, title: id, startedAt: at, endedAt: at, messages: [{ role: 'user' as const, text: 'x'.repeat(chars), at }] };
};

describe('planImport', () => {
  it('takes the newest conversations that fit, replays the last 30 days and digests the rest', () => {
    const plan = planImport([conv('old', 200, 100), conv('mid', 60, 100), conv('new', 5, 100), conv('newest', 0, 100)], { maxChars: 300, replayDays: 30, maxConversationChars: 1000 });
    expect(plan.replay.map((c) => c.id)).toEqual(['new', 'newest']);
    expect(plan.digest.map((c) => c.id)).toEqual(['mid']);
    expect(plan.skipped.conversations).toBe(1);
    expect(plan.chars).toBe(300);
  });

  it('cuts a very long conversation to its latest messages', () => {
    const at = Date.UTC(2026, 11, 1);
    const c = { id: 'long', source: 'claude' as const, title: 'long', startedAt: at, endedAt: at + 3, messages: [
      { role: 'user' as const, text: 'a'.repeat(50), at }, { role: 'assistant' as const, text: 'b'.repeat(50), at: at + 1 }, { role: 'user' as const, text: 'c'.repeat(50), at: at + 2 },
    ] };
    const t = trimConversation(c, 100);
    expect(t.messages.map((m) => m.text[0])).toEqual(['b', 'c']);
    expect(conversationChars(t)).toBe(100);
    expect(t.startedAt).toBe(at + 1);
  });
});
