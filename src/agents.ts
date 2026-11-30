/**
 * Agents: one pyramid per person, many agents writing to it. Every model is
 * shared except `self`: each agent has its own self model and self-portrait,
 * and can't see another agent's.
 *
 * In the store an agent's self model is named `self:<agent>`. Each agent reads
 * and writes its own simply as `self`; the MCP layer translates (see
 * AgentScope in mcp.ts).
 *
 * The agent comes from the MCP client's registered name (OAuth dynamic client
 * registration), looked up when the grant is made. Every install of Claude Code
 * registers again with a new client id but the same name, so all of them share
 * one self. Grants made before agents existed carry no agent and count as
 * DEFAULT_AGENT, which is who wrote the one self there was.
 */

/** The agent behind grants with no agent in their props, and the owner of the pre-agent self. */
export const DEFAULT_AGENT = 'coder';

/** Registered client names that map to a known agent. Anything else becomes its own agent. */
// Every Claude client is the coder for now: Claude Code on the laptop, and cloud
// sessions that reach Pyramid through a claude.ai connector (registered under
// some other "Claude..." name). The grant log (oauth:grant) shows the names.
const KNOWN_CLIENTS: ReadonlyArray<[RegExp, string]> = [
  [/^claude\b/i, 'coder'],
  [/^glopus\b/i, 'glopus'],
];

const AGENT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function isValidAgent(agent: string): boolean {
  return AGENT_ID.test(agent);
}

/** The agent for an MCP client's registered name. */
export function agentForClient(clientName: string | undefined | null): string {
  const name = (clientName ?? '').trim();
  if (!name) return DEFAULT_AGENT;
  for (const [re, agent] of KNOWN_CLIENTS) if (re.test(name)) return agent;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return slug && isValidAgent(slug) ? slug : DEFAULT_AGENT;
}

/** The header the Worker sets (always overwriting) to tell the MemoryDO which agent is calling. */
export const AGENT_HEADER = 'x-pyramid-agent';

/** The header an app uses to name the conversation a call belongs to (MCP clients use mcp-session-id). */
export const CONVERSATION_HEADER = 'x-pyramid-conversation';

/** The store name of an agent's self model. */
export function selfModelName(agent: string): string {
  return `self:${agent}`;
}

/** True for any agent's self model, and for the bare `self` of the pre-agent store. */
export function isSelfModel(name: string): boolean {
  return name === 'self' || name.startsWith('self:');
}

/** How other agents' notes are attributed when shown: who wrote this, in words an agent understands. */
const AGENT_LABELS: Readonly<Record<string, string>> = {
  coder: 'the coding agent',
  reader: 'the reading companion',
  glopus: 'Glopus, the life companion',
};
/** " · by you" for the caller's own notes, " · by <agent>" for another's, "" when unknown (notes from before agents were tracked). */
export function byLine(agent: string | null | undefined, me?: string): string {
  if (!agent) return '';
  if (me && agent === me) return ' · by you';
  return ` · by ${AGENT_LABELS[agent] ?? agent}`;
}
