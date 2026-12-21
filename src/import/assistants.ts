/**
 * import/assistants.ts - which assistant someone is moving from and to, and how to add Pyramid
 * to each. The switching guides link to /import?from=<id>&to=<id>; the import keeps both, and
 * the done card and the done email put the steps for the new assistant first.
 *
 * The steps come from the landing page's install tabs for now. They're meant to move to a
 * shared per-assistant connect guide in pwa-kit (with WhatsApp MCP), keyed by these same ids.
 */
import { CONTENT } from '../landing.js';

export const ASSISTANTS = [
  { id: 'claude', name: 'Claude' },
  { id: 'chatgpt', name: 'ChatGPT' },
  { id: 'grok', name: 'Grok' },
  { id: 'gemini', name: 'Gemini' },
] as const;
export type AssistantId = (typeof ASSISTANTS)[number]['id'];

export interface ConnectStep { id: AssistantId; name: string; how: string; code: string }

/** An assistant id from a query string or request body, or undefined if it isn't one. */
export function assistantId(x: unknown): AssistantId | undefined {
  return ASSISTANTS.find((a) => a.id === x)?.id;
}
export const assistantName = (id: AssistantId) => ASSISTANTS.find((a) => a.id === id)!.name;

/** The steps to add Pyramid to each assistant: the one they're moving to first, the one they're leaving last. */
export function connectSteps(order: { from?: AssistantId; to?: AssistantId } = {}): ConnectStep[] {
  const tabs = CONTENT.install?.tabs ?? [];
  const steps = ASSISTANTS.flatMap((a) => {
    const t = tabs.find((t) => t.tab === a.name);
    return t ? [{ id: a.id, name: a.name, how: t.how, code: t.code }] : [];
  });
  const rank = (s: ConnectStep) => (s.id === order.to ? 0 : s.id === order.from ? 2 : 1);
  return steps.sort((a, b) => rank(a) - rank(b));
}
