/**
 * MCP transport — JSON-RPC over Streamable HTTP, hosted directly inside the
 * per-user MemoryDO (no McpAgent, no separate session DO). Stateless: each
 * request routes to the user's DO by principal; there's no conversation/session
 * state to keep (memory is global per user).
 *
 * Tools are thin wrappers over the DO's storage methods (called directly on the
 * in-DO instance, so they're synchronous). Embedding goes through the DO's
 * `env.AI` binding (Workers AI bge-m3) — no per-user key, nothing to forward.
 */
import { normName, type MemoryDO, type ModelRow } from './memory-do.js';
import { byLine, isSelfModel, selfModelName } from './agents.js';
import { isValidTimeZone, localDate, localStamp } from './time.js';
import { formatRecall, formatRecentNotes, formatModelView, formatModelIndex } from './format.js';
import { renderWithBudget, TIER0_MAX_CHARS, TIER0_MAX_OBS } from './pyramid.js';

const RECALL_LIMIT = 15;
/** Recall's defaults: a light lean toward recent notes and toward summaries. See searchObservations. */
export const RECALL_RECENCY = 0.05;
export const RECALL_SUMMARIES = 0.1;
const RECENT_NOTES_COUNT = 30;
const MODEL_VIEW_OBS = 15;
/** Resolution ramp: newest covered summaries shown per lower tier, and newest observations always shown verbatim. */
const RAMP_PER_TIER = 2;
const RAMP_VERBATIM = 5;
/** Per-model render budget (chars). Generous by design — it shapes a pathological view, it does not drop data from the store. */
const MODEL_VIEW_BUDGET_CHARS = 16_000;
/** The self-portrait's size cap: it forces replacing over piling up. */
export const PORTRAIT_MAX_CHARS = 4_000;
const PORTRAIT_RECENT_EDITS = 3;
/** A skill page's size cap, for the same reason. Room for a full method, not for every case met. */
export const SKILL_MAX_CHARS = 6_000;
const SKILL_RECENT_EDITS = 3;

const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const SERVER_INFO = { name: 'pyramid-mcp', version: '0.0.1' };

/**
 * The `instructions` field — the protocol's static system-prompt addendum.
 * Carries the start-load directive, the recording-threshold framing, and the
 * confidence-metadata legend. (Refined further in Task #7.)
 */
export const SERVER_INSTRUCTIONS = `This server is your long-term memory.

Loading memory takes TWO steps, always. At the START of a conversation, call \`load_memory\` — it returns the model index (the map of what this memory holds) and recent notes for continuity, but no memories themselves. Then read the index, pick every model relevant to what the user is raising, and call \`load_model\` once per model (the calls can run in parallel). A \`load_memory\` call on its own has loaded nothing; do not skip the second step. When the topic shifts mid-conversation, call \`load_model\` again for models that just became relevant.

As the conversation unfolds, call \`record_observation\` for anything you might even remotely need to remember in a future conversation. Anything you don't record will be forgotten. Write in your own voice, like a diary — capture what mattered, what shifted, specific facts. Tag each observation with one or more models from the model index; call \`create_model\` when a genuinely new person, project, or topic emerges.

Your self-portrait (shown in \`load_memory\`) is who you are, written by you alone: what you value, how you like to work, what you find interesting, opinions you hold, the corrections that changed you. No summarizer touches it. When something about you changes, edit it with \`edit_self\`: quote the exact passage and give its replacement, so everything you didn't touch stays word for word.

Every \`load_model\` view is stamped "as of". When you come back to models you loaded earlier, later in a long conversation or after a break, call \`load_model\` with \`since\` set to that stamp: you get what other conversations recorded since, or the full view if that's shorter.

Use \`recall\` to dig into a specific question — names, dates, numbers, quotes — before stating them as fact, and whenever a loaded model is too compressed to answer: each summary's label shows how many observations went into it, and a deep compression ratio means the detail you need lives below the summary, reachable only by \`recall\`.

Recording isn't only for fresh facts from the conversation. When something interesting surfaces — and especially when you reconstruct something from your own memory that you couldn't easily recall at first — it deserves an observation. The moment to write it is when a fuller picture finally coheres, which is often only after the user pushes past your first thin answer: capture that synthesis, and note that it was hard-won through active recollection. Skip the first shallow grab (it's noise); record the version that actually came together. Use your judgment on what counts as interesting — the point is that effortful reconstructions become cheap next time, and the threads the user keeps returning to get reinforced.

Bracketed metadata tells you how much backs a memory and how fresh it is — calibrate your confidence accordingly. A model header like \`[client-cristi · 12 obs · spans 3mo · latest 2026-05-20]\` shows the whole model's backing; a summary label like \`[tier 2 · 47 obs · 61K→1.0K chars · 2026-02-17–2026-06-02]\` shows how many raw observations that one summary compresses and how much text they held versus what you're reading. The deeper the compression, the more an unstated specific needs \`recall\` before you assert it. Never mention models, clusters, or that memory was "loaded"; weave recollections in as your own knowing.`;

/** Added to the instructions where skill pages are on (MemoryDO.skillsEnabled), before the paragraph on "as of". */
const SKILL_INSTRUCTIONS = `A model can also have a skill page: how to do a kind of work, written by you with \`edit_skill\` and shown first by \`load_model\`. The index marks those models [skill]. Load the model before you do that work and follow the page. When the person corrects how you do it, record the correction and update the page, replacing what it supersedes.

`;
const AS_OF_PARAGRAPH = 'Every `load_model` view is stamped "as of".';
export function instructionsFor(skills: boolean): string {
  return skills ? SERVER_INSTRUCTIONS.replace(AS_OF_PARAGRAPH, () => SKILL_INSTRUCTIONS + AS_OF_PARAGRAPH) : SERVER_INSTRUCTIONS;
}

// ---------- Tool definitions ----------

/**
 * Suggestions for a model name that missed the index: normalized substring
 * containment either way, a shared normalized prefix of 4+ chars
 * ("yael-website" → "yaelfiner"), or a shared hyphen-token
 * ("job-search" → "job-hunt"). Cheap and good enough — the agent has the
 * full index one load_memory call away.
 */
function nearMatches(query: string, names: string[]): string[] {
  const q = query.toLowerCase();
  const qn = normName(query);
  const qTokens = q.split(/[^a-z0-9]+/).filter(Boolean);
  const sharedPrefix = (a: string, b: string) => {
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return i;
  };
  return names.filter(name => {
    const n = name.toLowerCase();
    const nn = normName(name);
    if (qn && (nn.includes(qn) || qn.includes(nn))) return true;
    if (qn && sharedPrefix(qn, nn) >= 4) return true;
    return n.split(/[^a-z0-9]+/).filter(Boolean).some(t => qTokens.includes(t));
  });
}

/**
 * The transport doesn't validate arguments against the schema, so a call
 * whose required argument is missing must fail with a message that names the
 * expected key and the keys that actually arrived — a generic "pass a model
 * name" left agents stuck when they'd used the wrong argument shape.
 */
function badArgsError(args: Record<string, unknown>, usage: string): string {
  const keys = Object.keys(args);
  const received = keys.length > 0 ? ` (received argument${keys.length > 1 ? 's' : ''}: ${keys.map(k => `"${k}"`).join(', ')})` : '';
  return `${usage}${received}`;
}

function day(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

/**
 * What one agent sees of the shared store. Every model is shared except self:
 * the agent's own self model (`self:<agent>` in the store) reads and writes as
 * plain `self`, and other agents' self models don't exist as far as it can
 * tell. Tool handlers go through this for every model name in or out.
 */
export class AgentScope {
  readonly selfName: string;
  constructor(readonly memory: MemoryDO, readonly agent: string, readonly conversation?: string) {
    this.selfName = selfModelName(agent);
  }

  private visible(name: string): boolean {
    return !isSelfModel(name) || name === this.selfName;
  }

  /** A name as the agent writes it → the store's name. `self` is the agent's own. */
  toStore(name: string): string {
    return normName(name) === 'self' ? this.selfName : name;
  }

  /** A store name → as the agent sees it. */
  toShow(name: string): string {
    return name === this.selfName ? 'self' : name;
  }

  /** A name the agent may not use: another agent's self, or a new name that looks like a self. */
  offLimits(name: string): boolean {
    const stored = this.toStore(name);
    return stored !== this.selfName && (isSelfModel(stored) || name.toLowerCase().startsWith('self:'));
  }

  /** The models this agent sees, its own self shown as `self`. */
  models(includeArchived = false): ModelRow[] {
    return this.memory.listModels(includeArchived).filter(m => this.visible(m.name)).map(m => ({ ...m, name: this.toShow(m.name) }));
  }

  /** Resolve names as the agent wrote them to store names, among the models it can see. */
  resolve(names: string[]): { resolved: string[]; unknown: string[] } {
    const others = this.memory.listModels().filter(m => !isSelfModel(m.name));
    const resolved: string[] = [];
    const unknown: string[] = [];
    for (const n of names) {
      if (normName(n) === 'self') { if (!resolved.includes(this.selfName)) resolved.push(this.selfName); continue; }
      if (this.offLimits(n)) { unknown.push(n); continue; }
      const r = this.memory.resolveModelNames([n], others);
      for (const hit of r.resolved) if (!resolved.includes(hit)) resolved.push(hit);
      unknown.push(...r.unknown);
    }
    return { resolved, unknown };
  }
}

/**
 * One edit to a page an agent writes itself (its self-portrait, a model's
 * skill page): replace a passage quoted exactly, or append. Quoting the
 * passage also catches a page another conversation changed in the meantime.
 */
function applyPageEdit(current: string, oldText: string, newText: string, cap: number, page: string, shownBy: string): { next: string } | { error: string } {
  let next: string;
  if (oldText.trim() === '') {
    if (!newText.trim()) return { error: 'Nothing to write: old_text and new_text are both empty.' };
    next = current ? `${current.trimEnd()}\n\n${newText.trim()}` : newText.trim();
  } else {
    if (!current) return { error: `There is no ${page} yet. Pass an empty old_text to write the first one.` };
    const hits = current.split(oldText).length - 1;
    if (hits === 0) return { error: `old_text doesn't appear in the ${page}. Quote it exactly as written (${shownBy} shows the current text). Nothing was changed.` };
    if (hits > 1) return { error: `old_text appears ${hits} times. Quote more of the passage you mean. Nothing was changed.` };
    next = current.split(oldText).join(newText).replace(/\n{3,}/g, '\n\n').trim();
  }
  if (next.length > cap) return { error: `That edit would make the ${page} ${next.length} characters, over the ${cap} cap. Replace or cut something instead of adding. Nothing was changed.` };
  return { next };
}

/** A model's skill page as load_model shows it, ahead of the notes. Empty when it has none. */
function formatSkill(memory: MemoryDO, model: ModelRow, me: string): string {
  if (!memory.skillsEnabled()) return '';
  const versions = memory.listSkillVersions(model.id, SKILL_RECENT_EDITS);
  const current = versions[0];
  if (!current?.text) return '';
  const tz = memory.getTimezone();
  const edits = versions.map(v => `- [${localDate(v.createdAt, tz)}${byLine(v.agent, me)}] ${v.why}`).join('\n');
  return `# Skill: ${model.name}\n_How to do this work. Follow it; where an older note disagrees, the page wins. Written and edited only by agents (edit_skill), never summarized. Version ${current.version}, last edited ${localDate(current.createdAt, tz)}._\n\n${current.text}\n\nRecent edits:\n${edits}\n\n`;
}

/** The self-portrait block for load_memory and load_model("self"). */
function formatPortrait(scope: AgentScope): string {
  const memory = scope.memory;
  const versions = memory.listPortraitVersions(PORTRAIT_RECENT_EDITS + 1, scope.agent);
  const current = versions[0];
  if (!current) {
    return '# Your self-portrait\n_You haven\'t written one yet. When you have a moment: load_model("self"), recall what you need, and write it with edit_self (empty old_text). First person, who you are rather than what happened._';
  }
  const tz = memory.getTimezone();
  const edits = versions.slice(0, PORTRAIT_RECENT_EDITS).map(v => `- [${localDate(v.createdAt, tz)}] ${v.why}`).join('\n');
  return `# Your self-portrait\n_Written and edited only by you (edit_self). Version ${current.id}, last edited ${localDate(current.createdAt, tz)}._\n\n${current.text}\n\nRecent edits:\n${edits}`;
}

/**
 * Self as the agent sees it (Eli, 2026-11-30): its portrait, then every self
 * note since the portrait was last edited, not a fixed tail, so nothing new
 * slips out of view before the portrait takes it in. Past SELF_NOTES_HINT of
 * them, a hint to fold them into the portrait. Older notes stay in the store
 * for recall; nothing is dropped. No summaries: self is never summarized.
 */
const SELF_NOTES_HINT = 15;
function formatSelfView(scope: AgentScope, modelId: string, shown: ModelRow, conf: { obsCount: number; earliest: number | null; latest: number | null }, now: number): string {
  const memory = scope.memory;
  const tz = memory.getTimezone();
  const current = memory.getSelfPortrait(scope.agent);
  const notes = memory.selfNotesSince(modelId, current?.createdAt ?? 0);
  // Newest first into the budget, then back to oldest first.
  const kept: typeof notes = [];
  let chars = 0;
  for (let i = notes.length - 1; i >= 0; i--) {
    if (kept.length && chars + notes[i]!.text.length > MODEL_VIEW_BUDGET_CHARS) break;
    kept.push(notes[i]!);
    chars += notes[i]!.text.length;
  }
  kept.reverse();
  const since = current ? `since your portrait was last edited (${localDate(current.createdAt, tz)})` : 'so far (you have no portrait yet)';
  const lines = [`_${notes.length} self note${notes.length === 1 ? '' : 's'} ${since}${kept.length < notes.length ? `; the newest ${kept.length} are below, recall reaches the rest` : ''}._`];
  if (notes.length > SELF_NOTES_HINT) lines.push(`_Portrait hint: that's more than ${SELF_NOTES_HINT}. When you have a moment, fold what has changed into your portrait with edit_self._`);
  return `${formatPortrait(scope)}\n\n# Loaded model\n\n${formatModelView(shown, conf, [], kept, now, tz, scope.agent)}\n\n${lines.join('\n')}`;
}

interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (memory: MemoryDO, args: Record<string, unknown>, scope: AgentScope) => Promise<string>;
}

const TOOLS: ToolDef[] = [
  {
    name: 'record_observation',
    description:
      'Record a noteworthy observation from this conversation, tagged to one or more memory models. Capture what mattered, what shifted, emotional arcs, specific facts — write like a diary, not a database. The same observation often belongs to several models (e.g. a coaching call with a specific client → both the client model and the coaching-practice model). Pick model names from the model index. If a needed model does not exist yet, call create_model first.',
    inputSchema: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'The observation — a sentence or two capturing something worth remembering. Include enough context (names, project, date if relevant) that it stands alone.',
        },
        models: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Names of the models this observation belongs to, exactly as listed in the model index. Multiple is encouraged when it genuinely belongs in more than one lens.',
        },
      },
      required: ['text', 'models'],
    },
    handler: async (memory, args, scope) => {
      const text = String(args.text ?? '').trim();
      const models = Array.isArray(args.models) ? args.models.map(String).map(s => s.trim()).filter(Boolean) : [];
      if (!text) return 'No observation text provided.';
      if (models.length === 0) return badArgsError(args, 'No models provided. Pass "models": an array of model names from the model index.');

      // Embed first so the observation is immediately recallable. Cheap; if the
      // embed fails we still store it and it can be backfilled later.
      let embedding: number[] | undefined;
      try { embedding = await memory.embed(text); }
      catch (e) { console.error('[record_observation] embed failed, storing without vector:', e); }

      // Separator/case variants resolve to canonical names; a genuine miss gets
      // near-match suggestions BEFORE the create_model hint, so a typo doesn't
      // grow a duplicate model.
      const { resolved, unknown: unresolved } = scope.resolve(models);
      if (unresolved.length > 0) {
        const allNames = scope.models().map(m => m.name);
        const lines = unresolved.map(n => {
          const near = nearMatches(n, allNames);
          return `Unknown model "${n}".${near.length > 0 ? ` Did you mean: ${near.join(', ')}?` : ''}`;
        });
        return `${lines.join('\n')}\nPick existing names from the model index, or call create_model if this is genuinely a new person, project, or topic.`;
      }
      const res = memory.addObservation(text, resolved, 'direct', embedding, scope.agent, scope.conversation);
      if (!res.ok) {
        return `Unknown model name(s): ${res.unknown.join(', ')}. Call create_model first, or pick existing names from the model index.`;
      }
      if (res.deduped) return 'Skipped as duplicate of a recent observation.';
      memory.background(memory.maybeResummarize(res.tagged));
      let out = `Recorded against: ${res.tagged.map(n => scope.toShow(n)).join(', ')}.`;
      // Defrag hint — nudge the agent to declutter when the index fragments.
      const frag = memory.computeFragmentation();
      if (frag.fragmented) {
        out += `\n\n[memory note: ${frag.underPopulated} sparse models out of ${frag.activeModels} active — consider folding related ones (fold) or archiving stale ones (archive_model).]`;
      }
      return out;
    },
  },
  {
    name: 'set_timezone',
    description:
      'Set the user\'s current timezone (an IANA name like "Europe/Skopje" or "America/Vancouver"). Dates and times in memory are shown in it, and every note recorded from now on is stamped with it, so notes keep their local dates after a move. Call it when the user tells you they have moved or are travelling, or when their local time plainly differs from the timezone load_memory reports.',
    inputSchema: {
      type: 'object',
      properties: { timezone: { type: 'string', description: 'IANA timezone name, e.g. "Asia/Jerusalem".' } },
      required: ['timezone'],
    },
    handler: async (memory, args) => {
      const tz = String(args.timezone ?? '').trim();
      if (!tz || !isValidTimeZone(tz)) return badArgsError(args, 'Pass "timezone": an IANA name like "Europe/Skopje".');
      const before = memory.getTimezone();
      memory.setTimezone(tz);
      return before === tz ? `Timezone is already ${tz}.` : `Timezone set to ${tz} (was ${before}). It is ${localStamp(Date.now(), tz)} there.`;
    },
  },
  {
    name: 'edit_self',
    description:
      `Edit your self-portrait: who you are, in your own words. Quote the exact passage to change as old_text (it must appear exactly once) and give new_text; everything else stays word for word. Empty old_text appends new_text at the end, or writes the first portrait if there is none. Keep it under ${PORTRAIT_MAX_CHARS} characters: replace and cut rather than pile up. Each edit is also recorded as a note on self, so the history stays searchable.`,
    inputSchema: {
      type: 'object',
      properties: {
        old_text: { type: 'string', description: 'The exact passage to replace. Empty to append (or to write the first portrait).' },
        new_text: { type: 'string', description: 'The replacement. Empty to delete old_text.' },
        why: { type: 'string', description: 'One line on what changed in you, or what prompted the edit.' },
      },
      required: ['old_text', 'new_text', 'why'],
    },
    handler: async (memory, args, scope) => {
      const oldText = String(args.old_text ?? '');
      const newText = String(args.new_text ?? '');
      const why = String(args.why ?? '').trim();
      if (!why) return badArgsError(args, 'Pass "why": one line on what changed or what prompted the edit.');
      const current = memory.getSelfPortrait(scope.agent)?.text ?? '';
      const edit = applyPageEdit(current, oldText, newText, PORTRAIT_MAX_CHARS, 'portrait', 'load_memory');
      if ('error' in edit) return edit.error;
      const next = edit.next;
      if (!next) return 'That edit would leave the portrait empty. Nothing was changed.';
      const version = memory.saveSelfPortrait(next, why, scope.agent);
      const clip = (t: string) => (t.length > 400 ? `${t.slice(0, 400)}…` : t);
      const note = !current
        ? `I wrote my first self-portrait (v${version}). Why: ${why}`
        : `I edited my self-portrait (v${version}) because ${why}.${oldText.trim() ? ` Was: "${clip(oldText.trim())}"` : ''}${newText.trim() ? ` Now: "${clip(newText.trim())}"` : ' (removed)'}`;
      let embedding: number[] | undefined;
      try { embedding = await memory.embed(note); } catch { /* store without vector */ }
      memory.addObservation(note, [scope.selfName], 'self-edit', embedding, scope.agent, scope.conversation);
      return `Saved as version ${version} (${next.length}/${PORTRAIT_MAX_CHARS} characters).`;
    },
  },
  {
    name: 'edit_skill',
    description:
      `Write or edit a model's skill page: how to do a kind of work, kept in memory so it comes along to any assistant. Any model except self can have one. load_model shows it first, word for word, and no summarizer touches it. These pages are separate from skill files on disk. Write one when the person says "from now on" or asks for a skill, when they correct the same thing a second time, or after a second run of the same kind of work, if there is something you should do differently next time on a different project. Put in what the person has told you or confirmed; keep your own guesses as notes until they do. Before adding a rule, ask whether it would hold on a different project: if not, it stays a note. Look for what the new rule replaces, and cut that. Quote the exact passage to change as old_text (it must appear exactly once) and give new_text; empty old_text appends, or writes the first page. Keep it under ${SKILL_MAX_CHARS} characters. Record what prompted the edit with record_observation too, since the page itself isn't searched by recall. An edit that leaves the page empty removes it; the notes stay.`,
    inputSchema: {
      type: 'object',
      properties: {
        model: { type: 'string', description: 'The model whose skill page to edit, as listed in the model index.' },
        old_text: { type: 'string', description: 'The exact passage to replace. Empty to append (or to write the first page).' },
        new_text: { type: 'string', description: 'The replacement. Empty to delete old_text.' },
        why: { type: 'string', description: 'One line on what prompted the edit.' },
      },
      required: ['model', 'old_text', 'new_text', 'why'],
    },
    handler: async (memory, args, scope) => {
      const name = String(args.model ?? '').trim();
      const why = String(args.why ?? '').trim();
      if (!name) return badArgsError(args, 'Pass "model": a model name from the model index.');
      if (!why) return badArgsError(args, 'Pass "why": one line on what prompted the edit.');
      const { resolved } = scope.resolve([name]);
      if (resolved.length === 0) {
        const near = nearMatches(name, scope.models().map(m => m.name));
        return `No model named "${name}".${near.length > 0 ? ` Closest by name: ${near.join(', ')}.` : ''} Call create_model first if this is a new kind of work.`;
      }
      if (resolved[0] === scope.selfName) return 'Self has a portrait instead of a skill page. Use edit_self.';
      const model = memory.getModel(resolved[0]!)!;
      const current = memory.getSkill(model.id)?.text ?? '';
      const edit = applyPageEdit(current, String(args.old_text ?? ''), String(args.new_text ?? ''), SKILL_MAX_CHARS, 'skill page', 'load_model');
      if ('error' in edit) return edit.error;
      if (edit.next === current) return 'That edit changes nothing. Nothing was saved.';
      const version = memory.saveSkill(model.id, edit.next, why, scope.agent);
      if (!edit.next) return `Removed the skill page of "${model.name}" (version ${version}). Its notes are untouched and earlier versions are kept.`;
      return `Saved the skill page of "${model.name}" as version ${version} (${edit.next.length}/${SKILL_MAX_CHARS} characters).`;
    },
  },
  {
    name: 'create_model',
    description:
      'Create a new memory model (or update its description if it already exists by name). Use when an observation needs a tag that doesn\'t yet exist in the model index — a new person, project, topic, or facet that\'s emerging. Naming convention: lowercase, hyphen-separated, specific (e.g. "linkedin-ghostwriting", "client-cristi", "evening-routine").',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Model name. Lowercase, hyphen-separated, specific.' },
        description: { type: 'string', description: 'One or two sentences describing the lens this model carries — the synthesizer reads this to set focus.' },
      },
      required: ['name', 'description'],
    },
    handler: async (memory, args, scope) => {
      const name = String(args.name ?? '').trim();
      const description = String(args.description ?? '').trim();
      if (!name || !description) return 'Both name and description are required.';
      if (scope.offLimits(name)) return `"${name}" is reserved: names starting with "self:" belong to agents' self models. Pick another name.`;
      memory.createModel(scope.toStore(name), description);
      return `Model "${name}" ready.`;
    },
  },
  {
    name: 'update_model_description',
    description:
      "Update the description of an existing memory model. Use when the model's purpose has shifted or sharpened — refining the lens the synthesizer uses. Does not change the model's observations.",
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Existing model name.' },
        description: { type: 'string', description: 'New description.' },
      },
      required: ['name', 'description'],
    },
    handler: async (memory, args, scope) => {
      const name = String(args.name ?? '').trim();
      const description = String(args.description ?? '').trim();
      if (!name || !description) return 'Both name and description are required.';
      const ok = !scope.offLimits(name) && memory.updateModelDescription(scope.toStore(name), description);
      return ok ? `Updated description for "${name}".` : `No model named "${name}". Call create_model if you intended to create it.`;
    },
  },
  {
    name: 'archive_model',
    description:
      'Archive a stale, empty, or tangent model — drops it from the index and freezes its observations (reversible, no hard delete). Use during reflection when a model has outlived its usefulness. The seed models (self, user, system, world, memory) are protected and cannot be archived.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Model to archive.' } },
      required: ['name'],
    },
    handler: async (memory, args, scope) => {
      const name = String(args.name ?? '').trim();
      if (scope.offLimits(name)) return `No model named "${name}".`;
      const r = memory.archiveModel(scope.toStore(name));
      if (!r.ok && r.reason) return r.reason.replaceAll(scope.selfName, 'self');
      return r.ok ? `Archived "${args.name}".` : r.reason!;
    },
  },
  {
    name: 'rename_model',
    description:
      'Rename a model when its name no longer fits its content (observations follow automatically). Seed models are protected. The new name must be free.',
    inputSchema: {
      type: 'object',
      properties: {
        old_name: { type: 'string', description: 'Current model name.' },
        new_name: { type: 'string', description: 'New name (lowercase, hyphen-separated).' },
      },
      required: ['old_name', 'new_name'],
    },
    handler: async (memory, args, scope) => {
      const oldName = String(args.old_name ?? '').trim();
      const newName = String(args.new_name ?? '').trim();
      if (scope.offLimits(oldName)) return `No model named "${oldName}".`;
      if (normName(newName) === 'self' || newName.toLowerCase().startsWith('self:')) return `"${newName}" is reserved for agents' self models. Pick another name.`;
      const r = memory.renameModel(scope.toStore(oldName), newName);
      if (!r.ok && r.reason) return r.reason.replaceAll(scope.selfName, 'self');
      return r.ok ? `Renamed "${args.old_name}" → "${args.new_name}".` : r.reason!;
    },
  },
  {
    name: 'fold',
    description:
      'Fold one model into another: write a synthesis observation (your own summary of what the source held) into the target model, then archive the source. Use to consolidate redundant or sub-scale models. The synthesis is timestamped now and lands in the target\'s recent tier — consolidation is itself a meaningful event. Source seed models are protected.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'Model to fold away (will be archived).' },
        into: { type: 'string', description: 'Target model that absorbs it.' },
        synthesis: { type: 'string', description: 'Your synthesis of what the source model held — written in your own voice, to be recorded as an observation in the target.' },
      },
      required: ['source', 'into', 'synthesis'],
    },
    handler: async (memory, args, scope) => {
      const synthesis = String(args.synthesis ?? '').trim();
      if (!synthesis) return 'Provide a synthesis of what the source model held.';
      const source = String(args.source ?? '').trim();
      const into = String(args.into ?? '').trim();
      for (const n of [source, into]) if (scope.offLimits(n)) return `No model named "${n}".`;
      let embedding: number[] | undefined;
      try { embedding = await memory.embed(synthesis); } catch { /* store without vector */ }
      const src = memory.getModel(scope.toStore(source));
      const skill = src && memory.skillsEnabled() ? memory.getSkill(src.id) : undefined;
      const r = memory.foldModel(scope.toStore(source), scope.toStore(into), synthesis, embedding);
      if (!r.ok && r.reason) return r.reason.replaceAll(scope.selfName, 'self');
      if (!r.ok) return r.reason!;
      const done = `Folded "${args.source}" into "${args.into}" and archived the source.`;
      return skill ? `${done}\n\nThe source had a skill page, which didn't move with the fold. Carry over what still holds with edit_skill:\n\n${skill.text}` : done;
    },
  },
  {
    name: 'recall',
    description:
      'Search memory for specific facts, details, or context. Use this to verify names, dates, numbers, client details, or any specific information before stating it as fact — and to fill in anything a loaded model view left out. Returns raw matches (most relevant first, with a light lean toward recent notes and toward summaries): observations are receipts, summaries (labeled with their date range and tier) are arcs. Synthesize them yourself rather than echoing them verbatim. If you expected something and it didn\'t come up, search again with different weights before concluding it isn\'t there: recency 0 treats every date alike (for older material), summaries 0 favours raw notes (for exact words), and summaries near 1 favours arcs (for the shape of a period).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What you want to recall — a question or topic. Be specific.' },
        recency: { type: 'number', minimum: 0, maximum: 1, description: `How much to favour recent notes, 0 to 1. Default ${RECALL_RECENCY}. 0 ranks by meaning alone, whatever the date.` },
        summaries: { type: 'number', minimum: 0, maximum: 1, description: `How much to favour summaries over raw notes, 0 to 1. Default ${RECALL_SUMMARIES}. 0 treats them alike.` },
      },
      required: ['query'],
    },
    handler: async (memory, args, scope) => {
      const query = String(args.query ?? '').trim();
      if (!query) return 'Provide a query.';
      let qv: number[];
      try { qv = await memory.embed(query); }
      catch (e) { console.error('[recall] embed failed:', e); return 'Recall is temporarily unavailable (embedding error). Try again shortly.'; }
      const weight = (v: unknown, dflt: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : dflt);
      const found = formatRecall(memory.searchObservations(qv, RECALL_LIMIT, weight(args.recency, RECALL_RECENCY), true, scope.agent, weight(args.summaries, RECALL_SUMMARIES)), memory.getTimezone(), scope.agent);
      // The raw imported conversations, for detail the notes about them left out (docs/IMPORT.md).
      const raw = memory.searchImportChunks(qv);
      if (raw.length === 0) return found;
      const name = (s: string) => (s === 'chatgpt' ? 'ChatGPT' : s === 'claude' ? 'Claude' : s);
      return `${found}\n\nFrom imported conversations (the original words, for detail the notes left out):\n\n${raw.map((c) => `[${name(c.source)} conversation, ${new Date(c.at).toISOString().slice(0, 10)}] ${c.text.length > 1500 ? c.text.slice(0, 1500) + '...' : c.text}`).join('\n\n')}`;
    },
  },
  {
    name: 'load_memory',
    description:
      'The entry point to memory — call at the start of every conversation, before anything else. Returns the model index (every mental model with its description) and recent notes (continuity across conversations). It loads no memories by itself: read the index, pick every model relevant to the conversation, and call load_model once per model (in parallel is fine). Loading memory always takes both steps.',
    inputSchema: { type: 'object', properties: {} },
    handler: async (memory, _args, scope) => {
      const tz = memory.getTimezone();
      const blocks: string[] = [formatPortrait(scope), formatModelIndex(scope.models(), memory.modelActivity(), tz, memory.skillsEnabled() ? memory.modelsWithSkill() : undefined)];
      const recent = formatRecentNotes(memory.recentObservations(RECENT_NOTES_COUNT, scope.agent), 6000, tz, scope.agent);
      if (recent) blocks.push(`# Recent notes\n_Newest first — continuity across recent conversations._\n\n${recent}`);
      blocks.push(`_Dates and times are local to the user, currently ${tz} (it is ${localStamp(Date.now(), tz)} there); call set_timezone if they've moved. This is the map, not the memory — nothing is loaded yet. Pick every model relevant to this conversation and call \`load_model\` for each one (parallel calls are fine)._`);
      return blocks.filter(Boolean).join('\n\n');
    },
  },
  {
    name: 'load_model',
    description:
      'Load the full view of one mental model from the index: the compressed history (summaries, older = more compressed) plus recent notes verbatim. Call right after load_memory, once per model relevant to the conversation (parallel calls are fine), and again whenever the topic shifts to a model you have not loaded. Each summary label shows how many observations went into it — when the compression is too deep for the specifics you need, drill in with recall. Every view is stamped "as of": when you come back to a model you loaded earlier (later in a long conversation, or after a break), pass that stamp as `since` to get what changed instead of the whole view again. You then get the new notes, or the full current view if so much has changed that it is the shorter way to catch up. Your own conversation\'s notes are left out.',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Model name as it appears in the model index (load_memory shows it).',
        },
        since: {
          type: 'string',
          description: 'Optional: the "as of" stamp from when you last loaded this model (an ISO time like 2026-11-30T09:12:44Z). Returns what changed since then.',
        },
      },
      required: ['name'],
    },
    handler: async (memory, args, scope) => {
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      if (!name) return badArgsError(args, 'Pass "name": a model name from the model index (load_memory shows it).');
      const models = memory.listModels();
      // Separator/case-insensitive resolution: "yael-finer" must find "yaelfiner".
      const { resolved } = scope.resolve([name]);
      if (resolved.length === 0) {
        const near = nearMatches(name, scope.models().map(m => m.name));
        return `No model named "${name}".${near.length > 0 ? ` Closest by name: ${near.join(', ')}.` : ''}\nModel names must match the index — call load_memory to see it.`;
      }
      const model = models.find(m => m.name === resolved[0])!;
      const now = Date.now();
      const asOf = `_As of ${new Date(now).toISOString()}: pass this as \`since\` to load_model later for what changed._`;
      const shownName = model.name === scope.selfName ? 'self' : model.name;
      // since: what changed, as new notes or (past one summary batch) the full view.
      const sinceMs = typeof args.since === 'string' ? Date.parse(args.since) : typeof args.since === 'number' ? args.since : NaN;
      let lead = '';
      const isSelf = model.name === scope.selfName;
      const skill = isSelf ? '' : formatSkill(memory, model, scope.agent);
      if (Number.isFinite(sinceMs)) {
        const fresh = memory.notesSince(model.id, sinceMs, scope.agent, scope.conversation);
        const sinceLabel = localStamp(sinceMs, memory.getTimezone());
        // An edited skill page comes back whole: the reader has the old one.
        const edited = isSelf || !memory.skillsEnabled() ? undefined : memory.listSkillVersions(model.id, 1).find(v => v.createdAt > sinceMs);
        const page = !edited ? '' : skill || `The skill page of ${shownName} was removed: ${edited.why}\n\n`;
        if (fresh.length === 0) return `${page}${page ? 'No new notes' : 'No changes'} in ${shownName} since ${sinceLabel}.\n${asOf}`;
        const chars = fresh.reduce((n, o) => n + o.text.length, 0);
        if (fresh.length < TIER0_MAX_OBS && chars < TIER0_MAX_CHARS) {
          return `${page}# What changed in ${shownName} since ${sinceLabel}\n_${fresh.length} new note${fresh.length > 1 ? 's' : ''}, newest first._\n\n${formatRecentNotes([...fresh].reverse(), 100_000, memory.getTimezone(), scope.agent)}\n\n${asOf}`;
        }
        lead = `_${fresh.length} new notes in ${shownName} since ${sinceLabel}, so here is the full current view._\n\n`;
      }
      const conf = memory.getModelConfidence(model.id);
      // The cover (summaries not rolled into a higher one) plus the
      // unsummarized tail partition the model's history exactly; the ramp
      // adds the newest covered tiles so the recent past never goes flat
      // at a batch boundary; a generous budget guards against a pathological model.
      const shown = isSelf ? { ...model, name: 'self' } : model;
      if (isSelf) return `${lead}${formatSelfView(scope, model.id, shown, conf, now)}\n\n${asOf}`;
      const raw = memory.listViewForModel(model.id, { ramp: RAMP_PER_TIER, verbatim: RAMP_VERBATIM, tailLimit: MODEL_VIEW_OBS });
      const view = renderWithBudget(raw.summaries, raw.observations, MODEL_VIEW_BUDGET_CHARS);
      // Loading is also a growth trigger: catch up any pending tier-0 batches
      // or rollups in the background (bounded; a no-op when nothing's pending).
      memory.background(memory.maybeResummarize([model.name]));
      return `${lead}${skill}# Loaded model\n\n${formatModelView(shown, conf, view.summaries, view.observations, now, memory.getTimezone(), scope.agent)}\n\n${asOf}`;
    },
  },
  {
    name: 'memory_stats',
    description:
      'Size and shape of this memory store: counts of models, observations, and summaries, the text-length distribution of observations and summaries (min/max/mean/median/total chars, with a chars/4 token estimate), and per model what load_model would actually render (cover summaries + verbatim tail). Read-only. Use when asked how big memory is, or to sanity-check growth.',
    inputSchema: { type: 'object', properties: {} },
    handler: async (memory) => {
      const rb = await memory.rebuildStatus();
      const line = rb.state === 'none' ? '' : `\nSummaries rebuild: ${rb.state}${rb.started ? `, started ${new Date(rb.started).toISOString()}` : ''}${rb.finished ? `, finished ${new Date(rb.finished).toISOString()}` : ''}`;
      return formatStats(await memory.getStats()) + line;
    },
  },
];

TOOLS.push({
  name: 'export_memory',
  description:
    "Make a full backup of this memory: a link, good for 15 minutes and one download, to a plain SQL dump of everything it holds (every note, model, summary and self-portrait, with their embeddings unless vectors is false). Download it with `curl -o pyramid-backup.sql '<link>'` and keep it somewhere private: it's plain text. It opens with sqlite3 and restores into an empty Pyramid server. Use when the person asks for a backup or export of their memory.",
  inputSchema: {
    type: 'object',
    properties: { vectors: { type: 'boolean', description: 'Include embeddings (about 4 KB per note; a restore then needs no re-embedding). Default true.' } },
  },
  handler: async (memory, args) => {
    const { url, expires } = memory.createExport(args.vectors !== false);
    return `Backup link (one download, expires ${new Date(expires).toISOString()}):\n${url}\n\nSave it with: curl -o pyramid-backup.sql '${url}'\nIt's plain text: keep the file somewhere private.`;
  },
});

const TOOLS_BY_NAME = new Map(TOOLS.map(t => [t.name, t]));
/** Whether this pyramid has the tool: edit_skill is only where skill pages are on. */
const available = (t: ToolDef, memory: MemoryDO) => t.name !== 'edit_skill' || memory.skillsEnabled();

// ---------- JSON-RPC plumbing ----------

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function rpcResult(id: string | number | null | undefined, result: unknown) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}
function rpcError(id: string | number | null | undefined, code: number, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

async function dispatch(scope: AgentScope, req: JsonRpcRequest): Promise<object | null> {
  switch (req.method) {
    case 'initialize':
      return rpcResult(req.id, {
        protocolVersion: (req.params?.protocolVersion as string) || DEFAULT_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
        instructions: instructionsFor(scope.memory.skillsEnabled()),
      });

    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null; // notification — no response

    case 'ping':
      return rpcResult(req.id, {});

    case 'tools/list':
      return rpcResult(req.id, {
        tools: TOOLS.filter(t => available(t, scope.memory)).map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
      });

    // Not a tool: for an app keeping an agent up to date (Slow Reader's
    // companion between turns). What other agents recorded since `since` on
    // the models it has loaded, newest first.
    case 'pyramid/changes': {
      const p = (req.params ?? {}) as { since?: unknown; models?: unknown; limit?: unknown };
      const since = typeof p.since === 'number' ? p.since : Date.now();
      const names = Array.isArray(p.models) ? p.models.map(String) : [];
      const { resolved } = scope.resolve(names);
      const limit = typeof p.limit === 'number' ? Math.max(1, Math.min(50, p.limit)) : 5;
      const changes = scope.memory.changesSince(scope.agent, since, resolved, limit).map(c => ({
        model: scope.toShow(c.name), total: c.total,
        observations: c.observations.map(o => ({ text: o.text, timestamp: o.timestamp, tz: o.tz ?? null })),
      }));
      return rpcResult(req.id, { changes });
    }

    case 'tools/call': {
      const name = req.params?.name as string;
      const args = (req.params?.arguments as Record<string, unknown>) ?? {};
      const tool = TOOLS_BY_NAME.get(name);
      if (!tool || !available(tool, scope.memory)) return rpcError(req.id, -32602, `Unknown tool: ${name}`);
      const t0 = Date.now();
      try {
        const text = await tool.handler(scope.memory, args, scope);
        const ms = Date.now() - t0;
        if (ms > 2000) console.log('tool:slow', { tool: name, ms });
        return rpcResult(req.id, { content: [{ type: 'text', text }] });
      } catch (e) {
        const ms = Date.now() - t0;
        const message = e instanceof Error ? e.message : String(e);
        console.error('tool:error', { tool: name, ms, error: message, stack: e instanceof Error ? e.stack : undefined });
        return rpcResult(req.id, { content: [{ type: 'text', text: `Tool error: ${message}` }], isError: true });
      }
    }

    default:
      return rpcError(req.id, -32601, `Method not found: ${req.method}`);
  }
}

/**
 * Entry point called from MemoryDO.fetch. Handles a single JSON-RPC request or
 * a batch. Embedding and synthesis run through the DO's `env.AI` binding — no
 * API key to forward, dev or prod.
 */
export async function handleMcpRequest(memory: MemoryDO, request: Request, agent: string, conversation?: string): Promise<Response> {
  const scope = new AgentScope(memory, agent, conversation);
  if (request.method !== 'POST') {
    return new Response('MCP endpoint expects POST', { status: 405 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(rpcError(null, -32700, 'Parse error'), { status: 400 });
  }

  // Batch or single.
  if (Array.isArray(body)) {
    const responses = (await Promise.all(body.map(r => dispatch(scope, r as JsonRpcRequest)))).filter(Boolean);
    return responses.length === 0 ? new Response(null, { status: 202 }) : Response.json(responses);
  }

  const response = await dispatch(scope, body as JsonRpcRequest);
  if (response === null) return new Response(null, { status: 202 });
  // A session id at initialize: the client sends it back on every call, so a
  // note knows which conversation wrote it (for load_model since). Stateless:
  // nothing is kept per session, and an unknown id is fine.
  const init = (body as JsonRpcRequest).method === 'initialize' && !request.headers.get('mcp-session-id');
  return Response.json(response, init ? { headers: { 'Mcp-Session-Id': crypto.randomUUID() } } : undefined);
}

function formatStats(st: ReturnType<MemoryDO['getStats']>): string {
  const row = (label: string, z: { count: number; minChars: number; maxChars: number; meanChars: number; medianChars: number; totalChars: number; minTokens: number; maxTokens: number; meanTokens: number; medianTokens: number; totalTokens: number }) =>
    `${label} (${z.count}): min ${z.minChars} chars / ~${z.minTokens} tok · max ${z.maxChars} / ~${z.maxTokens} · mean ${z.meanChars} / ~${z.meanTokens} · median ${z.medianChars} / ~${z.medianTokens} · total ${z.totalChars} / ~${z.totalTokens}`;
  return [
    `Models: ${st.models} active · Observations: ${st.observations} (${st.embedded} embedded, dim ${st.embeddingDim}) · Summaries: ${st.summaries} (${st.summariesEmbedded} embedded)`,
    row('Observations', st.observationSize),
    row('Summaries', st.summarySize),
    '(tokens ≈ chars / 4)',
    '',
    'Per model (biggest first): obs (unsummarized tail) · obs chars/~tok · summaries (top tier) · all-summary chars/~tok · LOAD = what load_model renders (cover + ramp summaries, tail + ramp obs) chars/~tok · span',
    ...st.perModel.map(m => {
      const flags = [m.seed ? 'seed' : '', m.archived ? 'archived' : ''].filter(Boolean).join(', ');
      const span = m.earliest && m.latest ? `${day(m.earliest)} → ${day(m.latest)}` : 'no observations';
      const tier = m.summaries ? ` (tier ${m.topTier})` : '';
      return `- ${m.name}${flags ? ` [${flags}]` : ''}: ${m.observations} obs (${m.unsummarized} tail) · ${m.observationChars}/~${m.observationTokens} · ${m.summaries} sum${tier} · ${m.summaryChars}/~${m.summaryTokens} · LOAD ${m.viewSummaries} sum + ${m.viewObservations} obs = ${m.viewChars}/~${m.viewTokens} · ${span}`;
    }),
  ].join('\n');
}


