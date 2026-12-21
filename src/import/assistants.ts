/**
 * import/assistants.ts - which assistant someone is moving from and to, and how to add Pyramid to
 * each. The switching guides link to /import?from=<id>&to=<id> with the kit's guide ids
 * (connect.ts: chatgpt, claude, claude-code, codex, grok, cursor); the import keeps both, and the
 * done card and the done email put the new assistant's steps first.
 */
import { GUIDES, guides } from '../connect.js';
import { APP } from '../connect-page.js';

export type AssistantId = string;

export interface ConnectStep { id: string; name: string; steps: string[] }

/** An assistant id from a query string or request body, or undefined if the kit has no guide for it. */
export function assistantId(x: unknown): AssistantId | undefined {
  return typeof x === 'string' && x !== 'other' ? GUIDES.find((g) => g.id === x)?.id : undefined;
}
export const assistantName = (id: AssistantId) => GUIDES.find((g) => g.id === id)?.name ?? id;

/** The assistants most people use, shown when the import doesn't know where they're going. */
const COMMON = ['chatgpt', 'claude', 'grok'];

/**
 * The guides for the done card and the email: the one they're moving to, then the one they're
 * leaving; or, without a 'to', the common ones with the one they're leaving last.
 */
export function connectSteps(move: { from?: AssistantId; to?: AssistantId } = {}): ConnectStep[] {
  const ids = move.to
    ? [move.to, ...(move.from && move.from !== move.to ? [move.from] : [])]
    : [...COMMON.filter((id) => id !== move.from), ...(move.from ? [move.from] : [])];
  const all = guides(APP);
  return ids.flatMap((id) => all.filter((g) => g.id === id)).map((g) => ({ id: g.id, name: g.name, steps: g.steps }));
}

export const MCP_URL = APP.mcp;
export const CONNECT_URL = 'https://pyramid.finereli.com/connect';
