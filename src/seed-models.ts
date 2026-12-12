/** seed-models.ts - the models every memory starts with. Kept apart from memory-do.ts so scripts can read them outside a Worker. */

/**
 * The shared seed models, protected from archive/rename. Cold-start scaffold.
 * Each agent's self model is a seed too, created the first time that agent calls.
 */
export const SEED_MODELS: ReadonlyArray<{ name: string; description: string }> = [
  { name: 'user', description: 'The human it primarily serves — who they are, what they care about, the central column of memory.' },
  { name: 'system', description: 'The operating substrate — how the agent works, what it knows about itself as software, its tools and constraints.' },
  { name: 'world', description: 'Everything else, until it differentiates into specific models. An escape valve, not a destination.' },
  { name: 'memory', description: 'The meta-model: how memory is organized in this instance — when to fold vs. split, what counts as stale, how this agent carves up its life.' },
];
