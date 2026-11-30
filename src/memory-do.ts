/**
 * MemoryDO — one Durable Object per authenticated principal.
 *
 * Holds *all* of a user's memory in DO-SQLite: models, observations,
 * observation_tags, summaries, and embedding blobs. DOs serialize access, so
 * there's no cross-conversation locking to worry about. Vectors are stored
 * inline as blobs and searched by brute-force cosine in JS (see vector-search,
 * Task #3) — no external store, so 100% of a user's data lives in this object.
 *
 * This module owns the storage layer (schema + CRUD). The MCP transport,
 * embeddings, recall, summarization, and the read tools (load_memory / load_model) build on top of it in
 * later tasks.
 */
import { DurableObject } from 'cloudflare:workers';
import { handleMcpRequest } from './mcp.js';
import { synthesize, looksLikeReasoning } from './synth.js';
import { embed, embedOne, EMBEDDING_DIM } from './embeddings.js';
import { batchTier0, batchRollup, buildTier0Job, buildRollupJob, stubSynthesize, type SynthJob } from './pyramid.js';
import { AGENT_HEADER, CONVERSATION_HEADER, DEFAULT_AGENT, isSelfModel, isValidAgent, selfModelName } from './agents.js';

export interface Env {
  MEMORY_DO: DurableObjectNamespace<MemoryDO>;
  AI: Ai;
}

/** The self model's description; each agent gets its own self model (see agents.ts). */
export const SELF_DESCRIPTION = "The agent's own self-model — its voice, dispositions, and evolving sense of who it is.";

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

export const PROTECTED_SEED_NAMES: ReadonlySet<string> = new Set(SEED_MODELS.map(m => m.name));

/**
 * Models an agent writes about itself (every agent's self), so no outside
 * summarizer compresses them: their notes stay raw and the agent keeps a
 * self-portrait instead.
 */
export function isAgentWritten(name: string): boolean {
  return isSelfModel(name);
}

export interface PortraitVersion { id: number; text: string; why: string; createdAt: number }

export function isProtectedSeed(name: string): boolean {
  return PROTECTED_SEED_NAMES.has(name) || isSelfModel(name);
}

// ---------- Row shapes ----------

export interface ModelRow {
  id: string;
  name: string;
  description: string | null;
  isSeed: boolean;
  archived: boolean;
  createdAt: number;
}

export interface ObservationRow {
  id: string;
  text: string;
  timestamp: number;
  source: string;
  /** IANA timezone the user was in when this was recorded; null for notes from before timezones were stamped. */
  tz?: string | null;
  /** The agent that wrote it (coder, reader, ...); null for notes from before agents were tracked. */
  agent?: string | null;
  /** Set on view rows only: this observation is already inside a tier-0 summary shown above (resolution ramp). */
  covered?: boolean;
}

export interface SummaryRow {
  id: string;
  tier: number;
  text: string;
  startTimestamp: number;
  endTimestamp: number;
  sourceCount: number;
  /** Raw observations behind this summary, through all tiers (transitive). */
  obsCount: number;
  /** Total chars of those observations — with the text length, the compression ratio. */
  sourceChars: number;
  /** Set on view rows only: this summary is already rolled into a higher tier shown above (resolution ramp). */
  covered?: boolean;
}

export type AddObservationResult =
  | { ok: true; id: string; tagged: string[]; deduped?: boolean }
  | { ok: false; unknown: string[] };

export interface ObservationMatch {
  id: string;
  text: string;
  timestamp: number;     // observation timestamp, or a summary's end timestamp
  score: number;         // lower = better (cosine distance blended with time penalty)
  kind: 'observation' | 'summary';
  tz?: string | null;    // observations only: timezone at recording
  agent?: string | null; // observations only: who wrote it
  tier?: number;         // summaries only
  startTimestamp?: number; // summaries only
  obsCount?: number;     // summaries only: raw observations behind it, through all tiers
}

export interface SummarySource { type: 'observation' | 'summary'; id: string }

export interface AdvanceResult { tier0: number; rollups: number; remaining: boolean }

/**
 * Summaries are immutable once written, so a degenerate synthesis result
 * (empty, a refusal, a couple of words) must be treated as a failure — thrown
 * here, caught by the trigger, retried next time — rather than stored forever.
 */
const MIN_SUMMARY_CHARS = 40;
export function checkSynthOutput(text: string): string {
  const t = text.trim();
  if (t.length < MIN_SUMMARY_CHARS) throw new Error(`synthesis returned degenerate output (${t.length} chars)`);
  if (looksLikeReasoning(t)) throw new Error(`synthesis opened with reasoning instead of the summary: ${t.slice(0, 80)}`);
  return t;
}

const DEDUP_WINDOW_MS = 24 * 3600 * 1000;
const DEDUP_PREFIX_CHARS = 80;

/** 30-day half-life recency penalty, mirroring Glopus recall.ts. */
const TIME_DECAY_HALF_LIFE_DAYS = 30;

export class MemoryDO extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.migrate();
    this.backfillSummaryStats();
    this.ensureSeedModels();
  }

  /**
   * MCP JSON-RPC endpoint — the server is hosted in this DO (see mcp.ts). The
   * Worker names the calling agent in AGENT_HEADER (overwriting anything the
   * client sent); no header means a pre-agent grant, DEFAULT_AGENT.
   */
  override fetch(request: Request): Promise<Response> {
    const named = request.headers.get(AGENT_HEADER)?.trim().toLowerCase();
    const agent = named && isValidAgent(named) ? named : DEFAULT_AGENT;
    this.ensureSelfModel(agent);
    // The conversation: an app names it (Slow Reader: reader and book); an MCP
    // client sends back the session id Pyramid gave it at initialize.
    const conversation = (request.headers.get(CONVERSATION_HEADER) || request.headers.get('mcp-session-id') || '').trim().slice(0, 128) || undefined;
    return handleMcpRequest(this, request, agent, conversation);
  }

  // ---------- Schema ----------

  private migrate(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS models (
        id                    TEXT PRIMARY KEY,
        name                  TEXT UNIQUE NOT NULL,
        description           TEXT,
        is_seed               INTEGER NOT NULL DEFAULT 0,
        archived              INTEGER NOT NULL DEFAULT 0,
        created_at            INTEGER NOT NULL,
        last_summarized_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS observations (
        id         TEXT PRIMARY KEY,
        text       TEXT NOT NULL,
        timestamp  INTEGER NOT NULL,
        source     TEXT NOT NULL DEFAULT 'direct',
        embedding  BLOB
      );
      CREATE INDEX IF NOT EXISTS idx_obs_ts ON observations(timestamp);
      CREATE TABLE IF NOT EXISTS observation_tags (
        observation_id TEXT NOT NULL,
        model_id       TEXT NOT NULL,
        PRIMARY KEY (observation_id, model_id)
      );
      CREATE INDEX IF NOT EXISTS idx_tags_model ON observation_tags(model_id);
      CREATE TABLE IF NOT EXISTS summaries (
        id              TEXT PRIMARY KEY,
        model_id        TEXT NOT NULL,
        tier            INTEGER NOT NULL,
        text            TEXT NOT NULL,
        start_timestamp INTEGER NOT NULL,
        end_timestamp   INTEGER NOT NULL,
        source_count    INTEGER NOT NULL DEFAULT 0,
        is_dirty        INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_sum_model ON summaries(model_id);
      CREATE TABLE IF NOT EXISTS summary_sources (
        summary_id  TEXT NOT NULL,
        source_type TEXT NOT NULL,
        source_id   TEXT NOT NULL,
        PRIMARY KEY (summary_id, source_id)
      );
      CREATE INDEX IF NOT EXISTS idx_ss_source ON summary_sources(source_type, source_id);
      CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT);
      -- The agent's self-portrait: every version kept, newest is current. Only the agent writes it (edit_self).
      CREATE TABLE IF NOT EXISTS self_portrait (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        text       TEXT NOT NULL,
        why        TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
    // Add columns introduced after the initial schema, for DOs created earlier.
    try { this.sql.exec('ALTER TABLE models ADD COLUMN last_summarized_count INTEGER NOT NULL DEFAULT 0'); } catch { /* already present */ }
    try { this.sql.exec('ALTER TABLE summaries ADD COLUMN embedding BLOB'); } catch { /* already present */ }
    // Transitive confidence stats: raw observations (and their chars) behind a
    // summary through all tiers. NULL marks pre-migration rows for backfill.
    try { this.sql.exec('ALTER TABLE summaries ADD COLUMN obs_count INTEGER'); } catch { /* already present */ }
    try { this.sql.exec('ALTER TABLE summaries ADD COLUMN source_chars INTEGER'); } catch { /* already present */ }
    // The user's timezone when each note was recorded, so dates read in local time even after a move.
    try { this.sql.exec('ALTER TABLE observations ADD COLUMN tz TEXT'); } catch { /* already present */ }
    // Agents (Nov 2026): each agent keeps its own portrait and self model. The
    // one portrait and the one `self` model there were belong to DEFAULT_AGENT.
    try { this.sql.exec(`ALTER TABLE self_portrait ADD COLUMN agent TEXT NOT NULL DEFAULT '${DEFAULT_AGENT}'`); } catch { /* already present */ }
    this.sql.exec('CREATE INDEX IF NOT EXISTS idx_portrait_agent ON self_portrait(agent, id)');
    // Which agent wrote each note (Nov 2026), so an agent can be shown what the
    // others recorded since it last looked. NULL for notes from before.
    try { this.sql.exec('ALTER TABLE observations ADD COLUMN agent TEXT'); } catch { /* already present */ }
    // And which conversation, and when it was recorded (an imported note's
    // timestamp is when it happened, not when it arrived), so load_model(since)
    // can give a conversation what's new to it. NULL for notes from before.
    try { this.sql.exec('ALTER TABLE observations ADD COLUMN conversation TEXT'); } catch { /* already present */ }
    try { this.sql.exec('ALTER TABLE observations ADD COLUMN recorded_at INTEGER'); } catch { /* already present */ }
    const owned = selfModelName(DEFAULT_AGENT);
    if (this.sql.exec('SELECT 1 FROM models WHERE name = ?', owned).toArray().length === 0) {
      this.sql.exec('UPDATE models SET name = ? WHERE name = ?', owned, 'self');
    }
    // Migration from the time-window pyramid (pre Aug 2026): a summary without
    // provenance rows is invalid in this design — nothing can be covered by it
    // and nothing can roll it up. Drop any such rows; the pyramid regrows
    // incrementally from the observations. Idempotent and cheap.
    this.sql.exec('DELETE FROM summaries WHERE NOT EXISTS (SELECT 1 FROM summary_sources ss WHERE ss.summary_id = summaries.id)');
  }

  private getConfig(key: string): string | undefined {
    const row = this.sql.exec('SELECT value FROM config WHERE key = ?', key).toArray()[0] as { value: string } | undefined;
    return row?.value;
  }

  private setConfig(key: string, value: string): void {
    this.sql.exec('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  }

  /**
   * Route synthesis through a deterministic stub instead of Workers AI. For
   * tests and dry runs; persisted in config so it survives across RPC calls to
   * the same DO. Never set in production paths.
   */
  enableStubSynthesis(mode: 'ok' | 'fail' | 'slow' = 'ok'): void { this.setConfig('synth_stub', mode); }

  private async runSynth(job: SynthJob): Promise<string> {
    const mode = this.getConfig('synth_stub');
    if (mode === 'fail') throw new Error('stub synthesis failure');
    if (mode === 'slow') { await new Promise(r => setTimeout(r, 20)); return stubSynthesize(job); } // yields like a real call
    if (mode) return stubSynthesize(job);
    return synthesize(this.env.AI, job.system, job.user, { maxTokens: job.maxTokens });
  }

  private ensureSeedModels(): void {
    const count = this.sql.exec('SELECT COUNT(*) AS c FROM models').one().c as number;
    if (count > 0) return; // already seeded (or migrated) — don't re-create
    const now = Date.now();
    for (const m of SEED_MODELS) {
      this.sql.exec(
        'INSERT INTO models (id, name, description, is_seed, created_at) VALUES (?, ?, ?, 1, ?)',
        crypto.randomUUID(), m.name, m.description, now,
      );
    }
  }

  /** Create the agent's self model the first time it calls. A seed: protected like the others. */
  ensureSelfModel(agent: string): void {
    this.sql.exec(
      'INSERT INTO models (id, name, description, is_seed, created_at) VALUES (?, ?, ?, 1, ?) ON CONFLICT(name) DO NOTHING',
      crypto.randomUUID(), selfModelName(agent), SELF_DESCRIPTION, Date.now(),
    );
  }

  /**
   * SQL condition on `o.id`: the observation is visible to `agent`, i.e. not
   * tagged only to other agents' self models. A note tagged to another agent's
   * self and to a shared model is shared knowledge and stays visible.
   */
  private visibleTo(agent: string | undefined): { where: string; args: string[] } {
    if (!agent) return { where: '1', args: [] };
    return {
      where: `o.id NOT IN (
        SELECT t.observation_id FROM observation_tags t JOIN models m ON m.id = t.model_id
        GROUP BY t.observation_id
        HAVING SUM(CASE WHEN m.name LIKE 'self:%' AND m.name != ? THEN 0 ELSE 1 END) = 0)`,
      args: [selfModelName(agent)],
    };
  }

  // ---------- Embeddings (Workers AI bge-m3, via the env.AI binding) ----------

  /** Embed one text. Throws on failure; callers decide whether that's fatal. */
  embed(text: string): Promise<number[]> {
    return embedOne(this.env.AI, text);
  }

  /** Schedule async work that outlives the current request. */
  background(fn: Promise<unknown>): void {
    this.ctx.waitUntil(fn);
  }

  /**
   * Re-embed observations whose stored vector isn't the current bge-m3
   * dimension (or is missing) — the in-place migration off OpenAI's 1536-dim
   * space. Processes up to `limit` per call so the caller can loop and stay
   * within per-request subrequest limits. Idempotent: re-running only touches
   * vectors not yet at EMBEDDING_DIM.
   */
  async reembedBatch(limit = 20): Promise<{ done: number; remaining: number; dim: number }> {
    const targetBytes = EMBEDDING_DIM * 4; // Float32
    const rows = this.sql.exec(
      'SELECT id, text FROM observations WHERE embedding IS NULL OR LENGTH(embedding) != ? LIMIT ?',
      targetBytes, limit,
    ).toArray() as Array<{ id: string; text: string }>;
    if (rows.length > 0) {
      const vecs = await embed(this.env.AI, rows.map(r => r.text));
      rows.forEach((r, i) => this.setObservationEmbedding(r.id, vecs[i]!));
    }
    // Summaries are embedded too (recall returns arcs as well as receipts).
    const srows = this.sql.exec(
      'SELECT id, text FROM summaries WHERE embedding IS NULL OR LENGTH(embedding) != ? LIMIT ?',
      targetBytes, Math.max(0, limit - rows.length),
    ).toArray() as Array<{ id: string; text: string }>;
    if (srows.length > 0) {
      const vecs = await embed(this.env.AI, srows.map(r => r.text));
      srows.forEach((r, i) => this.sql.exec('UPDATE summaries SET embedding = ? WHERE id = ?', floatsToBlob(normalizeVec(vecs[i]!)), r.id));
    }
    const remaining = (this.sql.exec(
      `SELECT (SELECT COUNT(*) FROM observations WHERE embedding IS NULL OR LENGTH(embedding) != ?)
            + (SELECT COUNT(*) FROM summaries WHERE embedding IS NULL OR LENGTH(embedding) != ?) AS c`,
      targetBytes, targetBytes,
    ).one() as { c: number }).c;
    return { done: rows.length + srows.length, remaining, dim: EMBEDDING_DIM };
  }

  // ---------- Models ----------

  /** Upsert by name. Returns the model id; updates description if it changed. */
  createModel(name: string, description: string): string {
    const existing = this.sql
      .exec('SELECT id, description FROM models WHERE name = ?', name)
      .toArray()[0] as { id: string; description: string | null } | undefined;
    if (existing) {
      if (existing.description !== description) {
        this.sql.exec('UPDATE models SET description = ? WHERE id = ?', description, existing.id);
      }
      return existing.id;
    }
    const id = crypto.randomUUID();
    this.sql.exec(
      'INSERT INTO models (id, name, description, is_seed, created_at) VALUES (?, ?, ?, 0, ?)',
      id, name, description, Date.now(),
    );
    return id;
  }

  updateModelDescription(name: string, description: string): boolean {
    const cursor = this.sql.exec('UPDATE models SET description = ? WHERE name = ?', description, name);
    return cursor.rowsWritten > 0;
  }

  listModels(includeArchived = false): ModelRow[] {
    const rows = this.sql
      .exec(`SELECT id, name, description, is_seed, archived, created_at FROM models${includeArchived ? '' : ' WHERE archived = 0'} ORDER BY name`)
      .toArray() as Array<Record<string, unknown>>;
    return rows.map(toModelRow);
  }

  /**
   * Note count and newest note per model, in one grouped query — what the
   * model index shows next to each description, so a description that has
   * gone stale ("active", but nothing recorded in months) is visible at a glance.
   */
  modelActivity(): Map<string, { obsCount: number; latest: number | null }> {
    const rows = this.sql.exec(
      `SELECT t.model_id AS id, COUNT(*) AS c, MAX(o.timestamp) AS latest
       FROM observation_tags t JOIN observations o ON o.id = t.observation_id
       GROUP BY t.model_id`,
    ).toArray() as Array<{ id: string; c: number; latest: number | null }>;
    return new Map(rows.map(r => [r.id, { obsCount: r.c, latest: r.latest }]));
  }

  getModel(name: string): ModelRow | undefined {
    const row = this.sql
      .exec('SELECT id, name, description, is_seed, archived, created_at FROM models WHERE name = ?', name)
      .toArray()[0] as Record<string, unknown> | undefined;
    return row ? toModelRow(row) : undefined;
  }

  // ---------- Observations ----------

  /**
   * Agent-authored multi-tag observation. Validates every model name exists,
   * dedups against recent identical-prefix observations, inserts one tag row
   * per model. Embedding (if provided) is stored inline as a blob; otherwise
   * the caller embeds asynchronously and calls setObservationEmbedding.
   */
  /**
   * Resolve agent-supplied model names to canonical index names: exact, then
   * case-insensitive, then separator-insensitive ("yael-finer" → "yaelfiner").
   * A normalized collision (two models differing only in separators) stays
   * unresolved rather than guessing. Misses keep their original spelling.
   */
  resolveModelNames(names: string[], models: ModelRow[] = this.listModels()): { resolved: string[]; unknown: string[] } {
    const byLower = new Map(models.map(m => [m.name.toLowerCase(), m.name]));
    const byNorm = new Map<string, string | null>();
    for (const m of models) {
      const k = normName(m.name);
      byNorm.set(k, byNorm.has(k) ? null : m.name);
    }
    const resolved: string[] = [];
    const unknown: string[] = [];
    for (const n of names) {
      const hit = byLower.get(n.toLowerCase()) ?? byNorm.get(normName(n)) ?? null;
      if (hit) { if (!resolved.includes(hit)) resolved.push(hit); }
      else unknown.push(n);
    }
    return { resolved, unknown };
  }

  addObservation(
    text: string,
    modelNames: string[],
    source = 'direct',
    embedding?: number[],
    agent?: string,
    conversation?: string,
  ): AddObservationResult {
    if (modelNames.length === 0) return { ok: false, unknown: [] };

    const found = this.sql
      .exec(`SELECT id, name FROM models WHERE name IN (${placeholders(modelNames.length)})`, ...modelNames)
      .toArray() as Array<{ id: string; name: string }>;
    const idByName = new Map(found.map(m => [m.name, m.id]));
    const unknown = modelNames.filter(n => !idByName.has(n));
    if (unknown.length > 0) return { ok: false, unknown };

    if (this.hasSimilarRecentObservation(text)) {
      return { ok: true, id: '', tagged: [], deduped: true };
    }

    const id = crypto.randomUUID();
    const timestamp = Date.now();
    const blob = embedding ? floatsToBlob(normalizeVec(embedding)) : null;
    this.sql.exec(
      'INSERT INTO observations (id, text, timestamp, source, embedding, tz, agent, conversation, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, text, timestamp, source, blob, this.getTimezone(), agent ?? null, conversation ?? null, timestamp,
    );
    for (const name of modelNames) {
      this.sql.exec(
        'INSERT OR IGNORE INTO observation_tags (observation_id, model_id) VALUES (?, ?)',
        id, idByName.get(name)!,
      );
    }
    return { ok: true, id, tagged: modelNames };
  }

  /**
   * Bulk import for seeding/migration (admin only). Preserves each observation's
   * ORIGINAL timestamp (unlike addObservation, which stamps now) and skips dedup.
   * Upserts models, inserts observations with normalized embeddings, and applies
   * tags. Model names are store names: an agent's self is `self:<agent>`.
   * `tz` is the timezone the note was written in (its local dates depend on it);
   * `source` marks where it came from (e.g. 'import'). Notes without an
   * embedding get one from /admin/reembed.
   */
  bulkLoad(
    models: Array<{ name: string; description: string }>,
    observations: Array<{ text: string; timestamp: number; models: string[]; embedding?: number[]; tz?: string; source?: string; agent?: string }>,
  ): { models: number; observations: number; tags: number } {
    // An agent's self model is a seed, created the way the agent's first call creates it.
    for (const m of models) {
      if (m.name.startsWith('self:')) this.ensureSelfModel(m.name.slice('self:'.length));
      else this.createModel(m.name, m.description);
    }
    const idByName = new Map(this.listModels(true).map(m => [m.name, m.id]));
    let oCount = 0, tCount = 0;
    for (const o of observations) {
      const id = crypto.randomUUID();
      const blob = o.embedding ? floatsToBlob(normalizeVec(o.embedding)) : null;
      this.sql.exec('INSERT INTO observations (id, text, timestamp, source, embedding, tz, agent, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, o.text, o.timestamp, o.source ?? 'direct', blob, o.tz ?? null, o.agent ?? null, Date.now());
      oCount++;
      for (const name of o.models) {
        const mid = idByName.get(name);
        if (mid) { this.sql.exec('INSERT OR IGNORE INTO observation_tags (observation_id, model_id) VALUES (?, ?)', id, mid); tCount++; }
      }
    }
    return { models: models.length, observations: oCount, tags: tCount };
  }

  setObservationEmbedding(observationId: string, embedding: number[]): void {
    this.sql.exec('UPDATE observations SET embedding = ? WHERE id = ?', floatsToBlob(normalizeVec(embedding)), observationId);
  }

  setSummaryEmbedding(summaryId: string, embedding: number[]): void {
    this.sql.exec('UPDATE summaries SET embedding = ? WHERE id = ?', floatsToBlob(normalizeVec(embedding)), summaryId);
  }

  /** Add a model tag to an existing observation (no-op if already tagged). */
  tagObservation(observationId: string, modelId: string): void {
    this.sql.exec('INSERT OR IGNORE INTO observation_tags (observation_id, model_id) VALUES (?, ?)', observationId, modelId);
  }

  /** Observation ids that still need an embedding (for backfill / seeding). */
  idsMissingEmbedding(limit = 500): Array<{ id: string; text: string }> {
    return this.sql
      .exec('SELECT id, text FROM observations WHERE embedding IS NULL ORDER BY timestamp ASC LIMIT ?', limit)
      .toArray() as Array<{ id: string; text: string }>;
  }

  /**
   * Brute-force cosine search over all embedded observations and summaries
   * (lower score = better). Vectors are stored pre-normalized, so cosine
   * similarity is a plain dot product. Fine for the single-DO scale we target;
   * revisit with Vectorize only if it gets slow.
   *
   * `timeWeight` blends in a 30-day-half-life age penalty: 0 ranks by meaning
   * alone. It has to stay small: the whole spread between a close match and a
   * loose one is about 0.2-0.3, so at 0.3 a note from months ago could never
   * outrank last week's (found 2026-11-30, after the Slow Reader backfill).
   * `summaryBoost` (0-1) shrinks summaries' scores by that fraction, favouring
   * arcs over receipts.
   */
  searchObservations(query: number[], limit = 20, timeWeight = 0.3, includeSummaries = true, agent?: string, summaryBoost = 0): ObservationMatch[] {
    const q = normalizeVec(query);
    const now = Date.now();
    const score = (v: ArrayBuffer, ts: number) => {
      const sim = dot(q, blobToFloats(v)); // both unit-length → cosine similarity
      return (1 - sim) * (1 - timeWeight) + computeTimePenalty(ts, now) * timeWeight;
    };
    // Another agent's self is out of reach: its notes are skipped, and so are
    // its summaries (self isn't summarized any more, but a self model can hold
    // summaries from before, like self:coder's).
    const vis = this.visibleTo(agent);
    const obs = this.sql
      .exec(`SELECT o.id, o.text, o.timestamp, o.tz, o.agent, o.embedding FROM observations o WHERE o.embedding IS NOT NULL AND ${vis.where}`, ...vis.args)
      .toArray() as Array<{ id: string; text: string; timestamp: number; tz: string | null; agent: string | null; embedding: ArrayBuffer }>;
    const scored: ObservationMatch[] = obs.map(r => ({ id: r.id, text: r.text, timestamp: r.timestamp, tz: r.tz, agent: r.agent, score: score(r.embedding, r.timestamp), kind: 'observation' as const }));

    if (includeSummaries) {
      // Arcs, not just receipts: summaries are searchable too. Recency uses the
      // summary's end timestamp — the newest material it covers.
      const own = agent ? selfModelName(agent) : null;
      const sums = this.sql
        .exec(`SELECT s.id, s.text, s.tier, s.start_timestamp, s.end_timestamp, s.obs_count, s.embedding FROM summaries s JOIN models m ON m.id = s.model_id
               WHERE s.embedding IS NOT NULL${own ? " AND NOT (m.name LIKE 'self:%' AND m.name != ?)" : ''}`, ...(own ? [own] : []))
        .toArray() as Array<{ id: string; text: string; tier: number; start_timestamp: number; end_timestamp: number; obs_count: number | null; embedding: ArrayBuffer }>;
      for (const s of sums) {
        scored.push({ id: s.id, text: s.text, timestamp: s.end_timestamp, score: score(s.embedding, s.end_timestamp) * (1 - summaryBoost), kind: 'summary', tier: s.tier, startTimestamp: s.start_timestamp, obsCount: s.obs_count ?? 0 });
      }
    }
    scored.sort((a, b) => a.score - b.score);
    return scored.slice(0, limit);
  }

  /** Prefix-match dedup against observations from the last 24h. */
  private hasSimilarRecentObservation(text: string): boolean {
    const cutoff = Date.now() - DEDUP_WINDOW_MS;
    const prefix = text.substring(0, DEDUP_PREFIX_CHARS).toLowerCase().trim();
    const recent = this.sql
      .exec('SELECT text FROM observations WHERE timestamp >= ? ORDER BY timestamp DESC', cutoff)
      .toArray() as Array<{ text: string }>;
    return recent.some(o => o.text.substring(0, DEDUP_PREFIX_CHARS).toLowerCase().trim() === prefix);
  }

  /**
   * A model's observations, newest first. `afterTs` (exclusive) restricts to
   * observations newer than that timestamp. (The read path's verbatim tail is
   * provenance-based — see listTailForModel; this is the plain listing.)
   */
  listObservationsForModel(modelId: string, limit = 200, afterTs = 0): ObservationRow[] {
    const rows = this.sql.exec(
      `SELECT o.id, o.text, o.timestamp, o.source, o.tz, o.agent
       FROM observations o
       JOIN observation_tags t ON t.observation_id = o.id
       WHERE t.model_id = ? AND o.timestamp > ?
       ORDER BY o.timestamp DESC, o.rowid DESC
       LIMIT ?`,
      modelId, afterTs, limit,
    ).toArray() as Array<Record<string, unknown>>;
    return rows.map(toObservationRow);
  }

  // ---------- Pyramid: provenance queries ----------

  /**
   * The model's COVER: summaries (any tier) that have not been rolled into a
   * higher summary. Together with the unsummarized tail this partitions the
   * model's history exactly, by provenance. Chronological by start.
   */
  listSummariesForModel(modelId: string): SummaryRow[] {
    const cover = this.sql.exec(
      `SELECT s.id, s.tier, s.text, s.start_timestamp, s.end_timestamp, s.source_count, s.obs_count, s.source_chars
       FROM summaries s
       WHERE s.model_id = ?
         AND NOT EXISTS (SELECT 1 FROM summary_sources up WHERE up.source_type = 'summary' AND up.source_id = s.id)
       ORDER BY s.start_timestamp ASC, s.tier ASC`,
      modelId,
    ).toArray() as Array<Record<string, unknown>>;
    return cover.map(toSummaryRow);
  }

  /** Every summary of a model, all tiers, whether or not rolled up. For export and stats. */
  listAllSummariesForModel(modelId: string): SummaryRow[] {
    const rows = this.sql.exec(
      `SELECT id, tier, text, start_timestamp, end_timestamp, source_count, obs_count, source_chars FROM summaries WHERE model_id = ? ORDER BY tier ASC, start_timestamp ASC`,
      modelId,
    ).toArray() as Array<Record<string, unknown>>;
    return rows.map(toSummaryRow);
  }

  /** Sources of one summary (observation ids for tier 0, summary ids above). */
  listSummarySources(summaryId: string): SummarySource[] {
    return (this.sql.exec('SELECT source_type AS type, source_id AS id FROM summary_sources WHERE summary_id = ?', summaryId)
      .toArray() as unknown as SummarySource[]);
  }

  /**
   * Observations tagged to the model that no tier-0 summary OF THIS MODEL has
   * consumed. Oldest first. Exact by provenance — an observation tagged to two
   * models is unsummarized for each independently.
   */
  unsummarizedObservations(modelId: string, limit = 100_000): ObservationRow[] {
    const rows = this.sql.exec(
      `SELECT o.id, o.text, o.timestamp, o.source, o.tz, o.agent
       FROM observations o
       JOIN observation_tags t ON t.observation_id = o.id
       WHERE t.model_id = ?
         AND NOT EXISTS (
           SELECT 1 FROM summary_sources ss JOIN summaries s ON s.id = ss.summary_id
           WHERE ss.source_type = 'observation' AND ss.source_id = o.id AND s.model_id = ?
         )
       ORDER BY o.timestamp ASC, o.rowid ASC
       LIMIT ?`,
      modelId, modelId, limit,
    ).toArray() as Array<Record<string, unknown>>;
    return rows.map(toObservationRow);
  }

  /** Tier-N summaries of the model not yet rolled into tier N+1. Oldest first. */
  unrolledSummaries(modelId: string, tier: number): SummaryRow[] {
    const rows = this.sql.exec(
      `SELECT s.id, s.tier, s.text, s.start_timestamp, s.end_timestamp, s.source_count, s.obs_count, s.source_chars
       FROM summaries s
       WHERE s.model_id = ? AND s.tier = ?
         AND NOT EXISTS (SELECT 1 FROM summary_sources up WHERE up.source_type = 'summary' AND up.source_id = s.id)
       ORDER BY s.start_timestamp ASC`,
      modelId, tier,
    ).toArray() as Array<Record<string, unknown>>;
    return rows.map(toSummaryRow);
  }

  /** The verbatim tail for the read path: the model's newest unsummarized observations, newest first. */
  listTailForModel(modelId: string, limit: number): ObservationRow[] {
    return this.unsummarizedObservations(modelId).slice(-limit).reverse();
  }

  /**
   * What load_model renders for a model: the cover, plus a RESOLUTION RAMP so
   * the recent past is never flatter than `ramp` tiles per tier and the last
   * `verbatim` observations are always shown raw — even when a higher tile
   * already covers them. Without the ramp the view collapses at a clean batch
   * boundary (250 observations = one tier-2 summary and nothing else) and
   * oscillates with count; the ramp is deliberate duplication at render time,
   * the way Angel's stream pyramid does it. Storage stays exact-once. Ramp rows
   * carry `covered: true` so the formatter can say so.
   */
  listViewForModel(modelId: string, opts: { ramp?: number; verbatim?: number; tailLimit?: number } = {}): { summaries: SummaryRow[]; observations: ObservationRow[] } {
    const ramp = opts.ramp ?? 2, verbatim = opts.verbatim ?? 5, tailLimit = opts.tailLimit ?? 15;
    const cover = this.listSummariesForModel(modelId);
    const top = cover.reduce((mx, s) => Math.max(mx, s.tier), -1);
    const summaries: SummaryRow[] = [...cover];
    for (let tier = 0; tier < top; tier++) {
      const rows = this.sql.exec(
        `SELECT s.id, s.tier, s.text, s.start_timestamp, s.end_timestamp, s.source_count, s.obs_count, s.source_chars
         FROM summaries s
         WHERE s.model_id = ? AND s.tier = ?
           AND EXISTS (SELECT 1 FROM summary_sources up WHERE up.source_type = 'summary' AND up.source_id = s.id)
         ORDER BY s.start_timestamp DESC LIMIT ?`,
        modelId, tier, ramp,
      ).toArray() as Array<Record<string, unknown>>;
      summaries.push(...rows.map(r => ({ ...toSummaryRow(r), covered: true })));
    }
    const tail = this.listTailForModel(modelId, tailLimit); // newest first
    const observations: ObservationRow[] = [...tail];
    const need = verbatim - tail.length;
    if (top >= 0 && need > 0) {
      const rows = this.sql.exec(
        `SELECT o.id, o.text, o.timestamp, o.source, o.tz, o.agent
         FROM observations o JOIN observation_tags t ON t.observation_id = o.id
         WHERE t.model_id = ?
           AND EXISTS (SELECT 1 FROM summary_sources ss JOIN summaries s ON s.id = ss.summary_id
                       WHERE ss.source_type = 'observation' AND ss.source_id = o.id AND s.model_id = ?)
         ORDER BY o.timestamp DESC, o.rowid DESC LIMIT ?`,
        modelId, modelId, need,
      ).toArray() as Array<Record<string, unknown>>;
      observations.push(...rows.map(r => ({ ...toObservationRow(r), covered: true })));
    }
    return { summaries, observations };
  }

  /**
   * Insert one summary with its provenance rows (required — a summary without
   * sources is invalid). Embeds the text (best effort) so it's recallable; a
   * failed embed is backfilled by reembedBatch.
   */
  async insertSummary(
    modelId: string,
    s: { tier: number; text: string; startTimestamp: number; endTimestamp: number; sourceCount: number },
    sources: SummarySource[],
  ): Promise<string> {
    if (sources.length === 0) throw new Error('insertSummary: a summary must have at least one source');
    const id = crypto.randomUUID();
    let blob: Uint8Array | null = null;
    if (!this.getConfig('synth_stub')) {
      try { blob = floatsToBlob(normalizeVec(await this.embed(s.text))); }
      catch (e) { console.error('[insertSummary] embed failed, storing without vector:', e); }
    }
    const stats = this.computeSourceStats(sources);
    this.sql.exec(
      'INSERT INTO summaries (id, model_id, tier, text, start_timestamp, end_timestamp, source_count, obs_count, source_chars, is_dirty, embedding) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)',
      id, modelId, s.tier, s.text, s.startTimestamp, s.endTimestamp, s.sourceCount, stats.obsCount, stats.sourceChars, blob,
    );
    for (const src of sources) {
      this.sql.exec('INSERT OR IGNORE INTO summary_sources (summary_id, source_type, source_id) VALUES (?, ?, ?)', id, src.type, src.id);
    }
    return id;
  }

  /**
   * Transitive stats for a summary's sources: how many raw observations sit
   * behind it through all tiers, and how many chars they held. Observation
   * sources count directly; summary sources contribute their own (already
   * computed) totals — so a rollup's stats are exact without walking the tree.
   */
  private computeSourceStats(sources: SummarySource[]): { obsCount: number; sourceChars: number } {
    const obsIds = sources.filter(x => x.type === 'observation').map(x => x.id);
    const sumIds = sources.filter(x => x.type === 'summary').map(x => x.id);
    let obsCount = 0, sourceChars = 0;
    if (obsIds.length > 0) {
      const r = this.sql.exec(
        `SELECT COUNT(*) AS c, COALESCE(SUM(LENGTH(text)), 0) AS ch FROM observations WHERE id IN (${placeholders(obsIds.length)})`,
        ...obsIds,
      ).one() as { c: number; ch: number };
      obsCount += r.c; sourceChars += r.ch;
    }
    if (sumIds.length > 0) {
      const r = this.sql.exec(
        `SELECT COALESCE(SUM(obs_count), 0) AS c, COALESCE(SUM(source_chars), 0) AS ch FROM summaries WHERE id IN (${placeholders(sumIds.length)})`,
        ...sumIds,
      ).one() as { c: number; ch: number };
      obsCount += r.c; sourceChars += r.ch;
    }
    return { obsCount, sourceChars };
  }

  /**
   * Fill obs_count/source_chars for summaries created before the columns
   * existed. Tier-ascending, so a rollup's children are computed before it
   * sums them. Idempotent: only NULL rows are touched, so after the first
   * run this is one indexed query on DO start.
   */
  private backfillSummaryStats(): void {
    const rows = this.sql
      .exec('SELECT id FROM summaries WHERE obs_count IS NULL ORDER BY tier ASC, start_timestamp ASC')
      .toArray() as Array<{ id: string }>;
    for (const { id } of rows) {
      const sources = this.sql
        .exec('SELECT source_type, source_id FROM summary_sources WHERE summary_id = ?', id)
        .toArray() as Array<{ source_type: 'observation' | 'summary'; source_id: string }>;
      const stats = this.computeSourceStats(sources.map(x => ({ type: x.source_type, id: x.source_id })));
      this.sql.exec('UPDATE summaries SET obs_count = ?, source_chars = ? WHERE id = ?', stats.obsCount, stats.sourceChars, id);
    }
  }

  private getModelById(id: string): ModelRow | undefined {
    const row = this.sql
      .exec('SELECT id, name, description, is_seed, archived, created_at FROM models WHERE id = ?', id)
      .toArray()[0] as Record<string, unknown> | undefined;
    return row ? toModelRow(row) : undefined;
  }

  // ---------- Pyramid: growth ----------

  /** In-flight advance per model. A second caller awaits the running one and reports `remaining` — no double work, no hot loop. */
  private advancing = new Map<string, Promise<AdvanceResult>>();

  /**
   * Grow a model's pyramid incrementally: summarize FULL tier-0 batches of
   * unsummarized observations, rolling up as soon as any tier has
   * ROLLUP_FAN_IN unrolled summaries (so the cover stays narrow even while a
   * backlog is being worked off). At most `maxCalls` LLM calls per invocation
   * so a request-path trigger stays bounded; returns whether work remains.
   * Each summary is inserted with its provenance before the next call starts,
   * so a failure mid-run leaves a valid (partially advanced) state and the next
   * trigger resumes. Never rewrites existing summaries.
   */
  async advancePyramid(modelId: string, opts: { maxCalls?: number } = {}): Promise<AdvanceResult> {
    const inflight = this.advancing.get(modelId);
    if (inflight) {
      await inflight.catch(() => undefined);
      return { tier0: 0, rollups: 0, remaining: true };
    }
    const run = this.advanceInner(modelId, opts);
    this.advancing.set(modelId, run);
    try { return await run; } finally { this.advancing.delete(modelId); }
  }

  private async advanceInner(modelId: string, opts: { maxCalls?: number }): Promise<AdvanceResult> {
    const maxCalls = opts.maxCalls ?? Number.POSITIVE_INFINITY;
    const result: AdvanceResult = { tier0: 0, rollups: 0, remaining: false };
    const model = this.getModelById(modelId);
    if (!model || isAgentWritten(model.name)) return result;
    let calls = 0;

    // Roll up every tier that has a full batch, climbing. Returns true if the
    // call budget ran out with work still pending.
    const rollupPass = async (): Promise<boolean> => {
      for (let tier = 0; tier < 50; tier++) {
        const groups = batchRollup(this.unrolledSummaries(modelId, tier));
        if (groups.length === 0) {
          if (!this.hasSummariesAtTier(modelId, tier + 1)) return false; // no tier above — done
          continue;
        }
        for (const children of groups) {
          if (calls >= maxCalls) return true;
          const job = buildRollupJob(model, children, this.getTimezone());
          const text = checkSynthOutput(await this.runSynth(job)); calls++;
          await this.insertSummary(modelId, { tier: job.tier, text, startTimestamp: job.startTs, endTimestamp: job.endTs, sourceCount: children.length },
            job.sourceIds.map(id => ({ type: 'summary' as const, id })));
          result.rollups++;
        }
      }
      return false;
    };

    // Tier 0: full batches only; the trailing partial batch stays verbatim.
    const { batches } = batchTier0(this.unsummarizedObservations(modelId));
    for (const batch of batches) {
      if (calls >= maxCalls) { result.remaining = true; return result; }
      const job = buildTier0Job(model, batch, this.getTimezone());
      const text = checkSynthOutput(await this.runSynth(job)); calls++;
      await this.insertSummary(modelId, { tier: 0, text, startTimestamp: job.startTs, endTimestamp: job.endTs, sourceCount: job.sourceIds.length },
        job.sourceIds.map(id => ({ type: 'observation' as const, id })));
      result.tier0++;
      if (await rollupPass()) { result.remaining = true; return result; }
    }
    if (await rollupPass()) { result.remaining = true; return result; }
    return result;
  }

  private hasSummariesAtTier(modelId: string, tier: number): boolean {
    return (this.sql.exec('SELECT COUNT(*) AS c FROM summaries WHERE model_id = ? AND tier = ?', modelId, tier).one() as { c: number }).c > 0;
  }

  /**
   * Advance every model, archived included (their observations are still part
   * of the record), sequentially — one DO, one LLM at a time is plenty. For the
   * admin catch-up loop. A synthesis failure on one model is reported in
   * `perModel[name].error` and the sweep continues; `remaining` stays true so
   * the loop retries it.
   */
  async advanceAll(opts: { maxCalls?: number; model?: string } = {}): Promise<{ models: number; tier0: number; rollups: number; remaining: boolean; perModel: Record<string, AdvanceResult & { error?: string }> }> {
    const models = opts.model ? [this.getModel(opts.model)].filter((m): m is ModelRow => !!m) : this.listModels(true);
    let budget = opts.maxCalls ?? Number.POSITIVE_INFINITY;
    const out = { models: models.length, tier0: 0, rollups: 0, remaining: false, perModel: {} as Record<string, AdvanceResult & { error?: string }> };
    for (const m of models) {
      if (budget <= 0) { out.remaining = true; break; }
      try {
        const r = await this.advancePyramid(m.id, { maxCalls: budget });
        budget -= r.tier0 + r.rollups;
        out.tier0 += r.tier0; out.rollups += r.rollups;
        out.remaining = out.remaining || r.remaining;
        out.perModel[m.name] = r;
      } catch (e) {
        console.error(`[advanceAll] ${m.name} failed:`, e);
        out.perModel[m.name] = { tier0: 0, rollups: 0, remaining: true, error: String(e) };
        out.remaining = true;
      }
    }
    return out;
  }

  /**
   * Delete one model's summaries and their provenance so its pyramid regrows
   * from the observations. The surgical undo for a bad synthesis run; the
   * observations are untouched. Admin-only, requires confirm at the endpoint.
   */
  unsummarizeModel(name: string): { ok: boolean; reason?: string; summaries?: number } {
    const m = this.getModel(name);
    if (!m) return { ok: false, reason: `No model named "${name}".` };
    const n = (this.sql.exec('SELECT COUNT(*) AS c FROM summaries WHERE model_id = ?', m.id).one() as { c: number }).c;
    this.sql.exec('DELETE FROM summary_sources WHERE summary_id IN (SELECT id FROM summaries WHERE model_id = ?)', m.id);
    this.sql.exec('DELETE FROM summaries WHERE model_id = ?', m.id);
    return { ok: true, summaries: n };
  }

  /**
   * Request-path trigger (record_observation / load_model). Advances each
   * named model a bounded number of LLM calls in the background; a no-op in
   * the common case (two indexed queries). Failures are swallowed so recording
   * and loading never fail on synthesis.
   */
  async maybeResummarize(modelNames: string[], maxCalls = 4): Promise<string[]> {
    const advanced: string[] = [];
    for (const name of modelNames) {
      const m = this.getModel(name);
      if (!m) continue;
      try {
        const r = await this.advancePyramid(m.id, { maxCalls });
        if (r.tier0 + r.rollups > 0) advanced.push(name);
      } catch (e) { console.error(`[advance] ${name} failed:`, e); }
    }
    return advanced;
  }

  /**
   * Recency-first across all models — the short-term continuity substitute:
   * simply the newest observations, whether or not a pyramid has covered them.
   * (It used to exclude covered ones, which made the block thin whenever
   * several models had just crossed a batch boundary — the same cliff the
   * per-model ramp fixes. The block is capped by characters at render time.)
   */
  recentObservations(limit = 30, agent?: string): ObservationRow[] {
    const vis = this.visibleTo(agent);
    const rows = this.sql.exec(
      `SELECT o.id, o.text, o.timestamp, o.source, o.tz, o.agent FROM observations o WHERE ${vis.where} ORDER BY o.timestamp DESC, o.rowid DESC LIMIT ?`,
      ...vis.args, limit,
    ).toArray() as Array<Record<string, unknown>>;
    return rows.map(toObservationRow);
  }

  /**
   * What other agents recorded since `since` (ms) on the given models: per
   * model, how many and the newest `limit`. The caller's own notes are left
   * out (it knows them), and so are notes it can't see. Notes recorded before
   * agents were tracked (agent NULL) count as someone else's.
   */
  changesSince(agent: string, since: number, modelNames: string[], limit = 5): Array<{ name: string; total: number; observations: ObservationRow[] }> {
    const vis = this.visibleTo(agent);
    const out: Array<{ name: string; total: number; observations: ObservationRow[] }> = [];
    for (const name of modelNames) {
      const m = this.getModel(name);
      if (!m) continue;
      const where = `t.model_id = ? AND o.timestamp > ? AND (o.agent IS NULL OR o.agent != ?) AND ${vis.where}`;
      const args = [m.id, since, agent, ...vis.args];
      const total = (this.sql.exec(`SELECT COUNT(*) AS c FROM observations o JOIN observation_tags t ON t.observation_id = o.id WHERE ${where}`, ...args).one() as { c: number }).c;
      if (!total) continue;
      const rows = this.sql.exec(
        `SELECT o.id, o.text, o.timestamp, o.source, o.tz, o.agent FROM observations o JOIN observation_tags t ON t.observation_id = o.id WHERE ${where} ORDER BY o.timestamp DESC LIMIT ?`,
        ...args, limit,
      ).toArray() as Array<Record<string, unknown>>;
      out.push({ name, total, observations: rows.map(toObservationRow) });
    }
    return out;
  }

  /**
   * A model's notes recorded after `since` (ms), oldest first, leaving out the
   * calling conversation's own and any the agent can't see. For
   * load_model(since): the caller decides between these and the full view.
   */
  notesSince(modelId: string, since: number, agent: string, conversation?: string): ObservationRow[] {
    const vis = this.visibleTo(agent);
    const rows = this.sql.exec(
      `SELECT o.id, o.text, o.timestamp, o.source, o.tz, o.agent FROM observations o JOIN observation_tags t ON t.observation_id = o.id
       WHERE t.model_id = ? AND COALESCE(o.recorded_at, o.timestamp) > ? AND (o.conversation IS NULL OR o.conversation != ?) AND ${vis.where}
       ORDER BY o.timestamp ASC, o.rowid ASC`,
      modelId, since, conversation ?? '', ...vis.args,
    ).toArray() as Array<Record<string, unknown>>;
    return rows.map(toObservationRow);
  }

  /**
   * An agent's self notes recorded after `since` (ms; its portrait's last
   * edit), oldest first, leaving out the notes the portrait edits themselves
   * leave (the portrait shows its own edits). What load_model shows for self.
   */
  selfNotesSince(modelId: string, since: number): ObservationRow[] {
    const rows = this.sql.exec(
      `SELECT o.id, o.text, o.timestamp, o.source, o.tz, o.agent FROM observations o JOIN observation_tags t ON t.observation_id = o.id
       WHERE t.model_id = ? AND COALESCE(o.recorded_at, o.timestamp) > ? AND o.source != 'self-edit'
       ORDER BY o.timestamp ASC, o.rowid ASC`,
      modelId, since,
    ).toArray() as Array<Record<string, unknown>>;
    return rows.map(toObservationRow);
  }

  /**
   * Take a model's tag off some notes (admin): the notes stay in the store
   * under their other models; a note with no other tag keeps this one, so
   * nothing is orphaned. Returns how many tags came off. Reversible by tagging
   * again (bulk notes are never deleted).
   */
  untag(modelName: string, ids: string[]): { removed: number; kept: number } {
    const m = this.getModel(modelName);
    if (!m) return { removed: 0, kept: ids.length };
    let removed = 0;
    for (const id of ids) {
      const others = (this.sql.exec('SELECT COUNT(*) AS c FROM observation_tags WHERE observation_id = ? AND model_id != ?', id, m.id).one() as { c: number }).c;
      if (!others) continue;
      removed += this.sql.exec('DELETE FROM observation_tags WHERE observation_id = ? AND model_id = ?', id, m.id).rowsWritten;
    }
    return { removed, kept: ids.length - removed };
  }

  /** Put a model's tag back on notes (admin): the undo for untag. */
  retag(modelName: string, ids: string[]): number {
    const m = this.getModel(modelName);
    if (!m) return 0;
    for (const id of ids) this.tagObservation(id, m.id);
    return ids.length;
  }

  /** Write an agent's portrait from outside a conversation (admin): a new version, and a note on its self saying so. */
  writePortrait(agent: string, text: string, why: string): number {
    this.ensureSelfModel(agent);
    const version = this.saveSelfPortrait(text, why, agent);
    this.addObservation(`I wrote my self-portrait (v${version}). Why: ${why}`, [selfModelName(agent)], 'self-edit', undefined, agent);
    return version;
  }

  // ---------- Confidence / stats ----------

  getModelConfidence(modelId: string): { obsCount: number; earliest: number | null; latest: number | null } {
    const row = this.sql.exec(
      `SELECT COUNT(*) AS c, MIN(o.timestamp) AS earliest, MAX(o.timestamp) AS latest
       FROM observation_tags t JOIN observations o ON o.id = t.observation_id
       WHERE t.model_id = ?`,
      modelId,
    ).one() as { c: number; earliest: number | null; latest: number | null };
    return { obsCount: row.c, earliest: row.earliest, latest: row.latest };
  }

  // ---------- Maintenance (cron-less; the agent calls these in-conversation) ----------

  /** Archive a model (drops from the index; observations + summaries frozen). Seeds protected. */
  archiveModel(name: string): { ok: boolean; reason?: string } {
    if (isProtectedSeed(name)) return { ok: false, reason: `"${name}" is a protected seed model and can't be archived.` };
    const m = this.getModel(name);
    if (!m) return { ok: false, reason: `No model named "${name}".` };
    this.sql.exec('UPDATE models SET archived = 1 WHERE id = ?', m.id);
    return { ok: true };
  }

  /** Rename a model (observations follow via model_id). Seeds protected; target must be free. */
  renameModel(oldName: string, newName: string): { ok: boolean; reason?: string } {
    if (isProtectedSeed(oldName)) return { ok: false, reason: `"${oldName}" is a protected seed model and can't be renamed.` };
    const m = this.getModel(oldName);
    if (!m) return { ok: false, reason: `No model named "${oldName}".` };
    if (this.getModel(newName)) return { ok: false, reason: `A model named "${newName}" already exists.` };
    this.sql.exec('UPDATE models SET name = ? WHERE id = ?', newName, m.id);
    return { ok: true };
  }

  /**
   * Fold one model into another: record a synthesis observation (timestamped now,
   * summarizing the source) tagged to the target, then archive the source. Source
   * seeds are protected. Reinforcement is intentional — the synthesis lands in the
   * target's recent tier.
   */
  foldModel(source: string, into: string, synthesis: string, embedding?: number[]): { ok: boolean; reason?: string } {
    if (isProtectedSeed(source)) return { ok: false, reason: `"${source}" is a protected seed model and can't be folded away.` };
    const s = this.getModel(source);
    const t = this.getModel(into);
    if (!s) return { ok: false, reason: `No model named "${source}".` };
    if (!t) return { ok: false, reason: `No model named "${into}".` };
    const id = crypto.randomUUID();
    const blob = embedding ? floatsToBlob(normalizeVec(embedding)) : null;
    const now = Date.now();
    this.sql.exec('INSERT INTO observations (id, text, timestamp, source, embedding, recorded_at) VALUES (?, ?, ?, ?, ?, ?)', id, synthesis, now, 'fold', blob, now);
    this.sql.exec('INSERT OR IGNORE INTO observation_tags (observation_id, model_id) VALUES (?, ?)', id, t.id);
    this.sql.exec('UPDATE models SET archived = 1 WHERE id = ?', s.id);
    return { ok: true };
  }

  /**
   * Fragmentation signal for the defrag hint. Counts active models and how many
   * (non-seed) are under-populated. (Centroid-similarity dedup is a later
   * refinement; this cheap version drives the in-conversation nudge.)
   */
  computeFragmentation(): { activeModels: number; underPopulated: number; fragmented: boolean } {
    const FLOOR = 5;
    const models = this.listModels();
    let under = 0;
    for (const m of models) {
      if (isProtectedSeed(m.name)) continue;
      if (this.getModelConfidence(m.id).obsCount < FLOOR) under++;
    }
    return { activeModels: models.length, underPopulated: under, fragmented: under >= 6 || models.length > 40 };
  }

  getStats(): { models: number; observations: number; summaries: number; embedded: number; summariesEmbedded: number; embeddingDim: number; observationSize: SizeStats; summarySize: SizeStats; perModel: ModelStats[] } {
    // Blob byte length / 4 (Float32) = vector dimension. Lets a migration check
    // distinguish old 1536-dim (OpenAI) data from new 1024-dim (bge-m3).
    const dimRow = this.sql.exec('SELECT LENGTH(embedding) AS b FROM observations WHERE embedding IS NOT NULL LIMIT 1').toArray()[0] as { b: number } | undefined;
    return {
      models: this.sql.exec('SELECT COUNT(*) AS c FROM models WHERE archived = 0').one().c as number,
      observations: this.sql.exec('SELECT COUNT(*) AS c FROM observations').one().c as number,
      summaries: this.sql.exec('SELECT COUNT(*) AS c FROM summaries').one().c as number,
      embedded: this.sql.exec('SELECT COUNT(*) AS c FROM observations WHERE embedding IS NOT NULL').one().c as number,
      summariesEmbedded: this.sql.exec('SELECT COUNT(*) AS c FROM summaries WHERE embedding IS NOT NULL').one().c as number,
      embeddingDim: dimRow ? dimRow.b / 4 : 0,
      observationSize: this.sizeStats('observations'),
      summarySize: this.sizeStats('summaries'),
      perModel: this.perModelStats(),
    };
  }

  /**
   * Read-only export of one model: row, every summary (all tiers, with
   * provenance), every observation (oldest first, no embeddings), and the
   * unsummarized tail ids. The verification tool for the pyramid.
   */
  exportModel(name: string): { model: ModelRow; summaries: Array<SummaryRow & { sources: SummarySource[] }>; observations: ObservationRow[]; unsummarized: string[] } | undefined {
    const model = this.getModel(name);
    if (!model) return undefined;
    return {
      model,
      summaries: this.listAllSummariesForModel(model.id).map(s => ({ ...s, sources: this.listSummarySources(s.id) })),
      observations: this.listObservationsForModel(model.id, 100_000).reverse(),
      unsummarized: this.unsummarizedObservations(model.id).map(o => o.id),
    };
  }

  /** One row per model (active and archived), biggest first: observation + summary counts, sizes, tier depth, time span. */
  private perModelStats(): ModelStats[] {
    const rows = this.sql.exec(
      `SELECT m.id, m.name, m.is_seed, m.archived, m.created_at,
              (SELECT COUNT(*) FROM observation_tags t WHERE t.model_id = m.id) AS obs,
              (SELECT COALESCE(SUM(LENGTH(o.text)), 0) FROM observation_tags t JOIN observations o ON o.id = t.observation_id WHERE t.model_id = m.id) AS obs_chars,
              (SELECT MIN(o.timestamp) FROM observation_tags t JOIN observations o ON o.id = t.observation_id WHERE t.model_id = m.id) AS earliest,
              (SELECT MAX(o.timestamp) FROM observation_tags t JOIN observations o ON o.id = t.observation_id WHERE t.model_id = m.id) AS latest,
              (SELECT COUNT(*) FROM summaries s WHERE s.model_id = m.id) AS sums,
              (SELECT COALESCE(SUM(LENGTH(s.text)), 0) FROM summaries s WHERE s.model_id = m.id) AS sum_chars,
              (SELECT COALESCE(MAX(s.tier), -1) FROM summaries s WHERE s.model_id = m.id) AS top_tier,
              (SELECT COUNT(*) FROM observation_tags t WHERE t.model_id = m.id AND NOT EXISTS (
                 SELECT 1 FROM summary_sources ss JOIN summaries s ON s.id = ss.summary_id
                 WHERE ss.source_type = 'observation' AND ss.source_id = t.observation_id AND s.model_id = m.id)) AS unsummarized,
              (SELECT COALESCE(SUM(LENGTH(o.text)), 0) FROM observation_tags t JOIN observations o ON o.id = t.observation_id
                 WHERE t.model_id = m.id AND NOT EXISTS (
                 SELECT 1 FROM summary_sources ss JOIN summaries s ON s.id = ss.summary_id
                 WHERE ss.source_type = 'observation' AND ss.source_id = o.id AND s.model_id = m.id)) AS tail_chars,
              (SELECT COUNT(*) FROM summaries s WHERE s.model_id = m.id AND NOT EXISTS (
                 SELECT 1 FROM summary_sources up WHERE up.source_type = 'summary' AND up.source_id = s.id)) AS cover_count,
              (SELECT COALESCE(SUM(LENGTH(s.text)), 0) FROM summaries s WHERE s.model_id = m.id AND NOT EXISTS (
                 SELECT 1 FROM summary_sources up WHERE up.source_type = 'summary' AND up.source_id = s.id)) AS cover_chars
       FROM models m
       ORDER BY obs DESC, m.name`,
    ).toArray() as Array<{ id: string; name: string; is_seed: number; archived: number; created_at: number; obs: number; obs_chars: number; earliest: number | null; latest: number | null; sums: number; sum_chars: number; top_tier: number; unsummarized: number; tail_chars: number; cover_count: number; cover_chars: number }>;
    return rows.map(r => ({
      name: r.name,
      seed: r.is_seed === 1,
      archived: r.archived === 1,
      createdAt: r.created_at,
      observations: r.obs,
      observationChars: r.obs_chars,
      observationTokens: Math.round(r.obs_chars / 4),
      meanObservationChars: r.obs ? Math.round(r.obs_chars / r.obs) : 0,
      earliest: r.earliest,
      latest: r.latest,
      summaries: r.sums,
      summaryChars: r.sum_chars,
      summaryTokens: Math.round(r.sum_chars / 4),
      topTier: r.top_tier,
      unsummarized: r.unsummarized,
      coverSummaries: r.cover_count,
      coverChars: r.cover_chars,
      tailChars: r.tail_chars,
      ...this.viewSize(r.id),
    }));
  }

  /** What load_model would render for a model (cover + ramp + tail), measured on the real view. */
  private viewSize(modelId: string): { viewSummaries: number; viewObservations: number; viewChars: number; viewTokens: number } {
    const v = this.listViewForModel(modelId);
    const chars = v.summaries.reduce((n, s) => n + s.text.length, 0) + v.observations.reduce((n, o) => n + o.text.length, 0);
    return { viewSummaries: v.summaries.length, viewObservations: v.observations.length, viewChars: chars, viewTokens: Math.round(chars / 4) };
  }

  /** Text-length distribution for a table with a `text` column. Tokens are a chars/4 estimate. */
  private sizeStats(table: 'observations' | 'summaries'): SizeStats {
    const lens = (this.sql.exec(`SELECT LENGTH(text) AS n FROM ${table} ORDER BY n`).toArray() as Array<{ n: number }>).map(r => r.n);
    if (lens.length === 0) return { count: 0, minChars: 0, maxChars: 0, meanChars: 0, medianChars: 0, totalChars: 0, minTokens: 0, maxTokens: 0, meanTokens: 0, medianTokens: 0, totalTokens: 0 };
    const total = lens.reduce((a, b) => a + b, 0);
    const mid = lens.length >> 1;
    const median = lens.length % 2 ? lens[mid]! : (lens[mid - 1]! + lens[mid]!) / 2;
    const tok = (c: number) => Math.round(c / 4);
    const mean = Math.round(total / lens.length);
    return {
      count: lens.length,
      minChars: lens[0]!, maxChars: lens[lens.length - 1]!, meanChars: mean, medianChars: Math.round(median), totalChars: total,
      minTokens: tok(lens[0]!), maxTokens: tok(lens[lens.length - 1]!), meanTokens: tok(mean), medianTokens: tok(median), totalTokens: tok(total),
    };
  }

  /**
   * Wipe ALL of this user's memory and restore the cold-start seed models.
   * Destructive and irreversible — used by the token-gated /admin/reset for the
   * embedding-space migration (old 1536-dim data can't be queried by 1024-dim
   * bge-m3 vectors, so it has to be cleared and re-seeded).
   */
  // ---------- Timezone ----------

  /** The user's current IANA timezone (UTC until set). New notes are stamped with it. */
  getTimezone(): string {
    return this.getConfig('timezone') ?? 'UTC';
  }

  setTimezone(tz: string): void {
    this.setConfig('timezone', tz);
  }

  // ---------- Self-portrait ----------

  /** The agent's current self-portrait, or undefined before it has written one. */
  getSelfPortrait(agent: string = DEFAULT_AGENT): PortraitVersion | undefined {
    return this.listPortraitVersions(1, agent)[0];
  }

  /** The agent's portrait versions, newest first. Ids are global, so an agent's versions aren't numbered 1, 2, 3. */
  listPortraitVersions(limit: number, agent: string = DEFAULT_AGENT): PortraitVersion[] {
    return (this.sql.exec('SELECT id, text, why, created_at FROM self_portrait WHERE agent = ? ORDER BY id DESC LIMIT ?', agent, limit)
      .toArray() as Array<{ id: number; text: string; why: string; created_at: number }>)
      .map(r => ({ id: r.id, text: r.text, why: r.why, createdAt: r.created_at }));
  }

  /** Store a new version as the current portrait. */
  saveSelfPortrait(text: string, why: string, agent: string = DEFAULT_AGENT): number {
    const row = this.sql.exec('INSERT INTO self_portrait (text, why, created_at, agent) VALUES (?, ?, ?, ?) RETURNING id', text, why, Date.now(), agent).one() as { id: number };
    return row.id;
  }

  resetMemory(): { cleared: true } {
    this.sql.exec('DELETE FROM observation_tags');
    this.sql.exec('DELETE FROM observations');
    this.sql.exec('DELETE FROM summary_sources');
    this.sql.exec('DELETE FROM summaries');
    this.sql.exec('DELETE FROM models');
    this.sql.exec('DELETE FROM config');
    this.sql.exec('DELETE FROM self_portrait');
    this.ensureSeedModels();
    return { cleared: true };
  }
}

export interface ModelStats {
  name: string; seed: boolean; archived: boolean; createdAt: number;
  observations: number; observationChars: number; observationTokens: number; meanObservationChars: number;
  earliest: number | null; latest: number | null;
  summaries: number; summaryChars: number; summaryTokens: number; topTier: number;
  unsummarized: number;
  coverSummaries: number; coverChars: number; tailChars: number;
  viewSummaries: number; viewObservations: number; viewChars: number; viewTokens: number;
}

function toSummaryRow(r: Record<string, unknown>): SummaryRow {
  return {
    id: r.id as string,
    tier: r.tier as number,
    text: r.text as string,
    startTimestamp: r.start_timestamp as number,
    endTimestamp: r.end_timestamp as number,
    sourceCount: r.source_count as number,
    obsCount: (r.obs_count as number | null) ?? 0,
    sourceChars: (r.source_chars as number | null) ?? 0,
  };
}

export interface SizeStats {
  count: number;
  minChars: number; maxChars: number; meanChars: number; medianChars: number; totalChars: number;
  minTokens: number; maxTokens: number; meanTokens: number; medianTokens: number; totalTokens: number;
}

// ---------- helpers ----------

function placeholders(n: number): string {
  return Array.from({ length: n }, () => '?').join(',');
}

/**
 * A name collapsed to bare alphanumerics — "yael-finer", "Yael Finer", and
 * "yaelfiner" are all the same name. Separator conventions are the most common
 * way an agent misses an exact match, and they carry no meaning worth failing on.
 */
export function normName(x: string): string {
  return x.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function toModelRow(r: Record<string, unknown>): ModelRow {
  return {
    id: r.id as string,
    name: r.name as string,
    description: (r.description as string | null) ?? null,
    isSeed: Boolean(r.is_seed),
    archived: Boolean(r.archived),
    createdAt: r.created_at as number,
  };
}

function toObservationRow(r: Record<string, unknown>): ObservationRow {
  return {
    id: r.id as string,
    text: r.text as string,
    timestamp: r.timestamp as number,
    source: r.source as string,
    tz: (r.tz as string | null | undefined) ?? null,
    agent: (r.agent as string | null | undefined) ?? null,
  };
}

/** L2-normalize a vector so cosine similarity reduces to a dot product. */
export function normalizeVec(v: number[]): number[] {
  let s = 0;
  for (const x of v) s += x * x;
  const n = Math.sqrt(s);
  if (n === 0) return v.slice();
  return v.map(x => x / n);
}

function dot(a: number[], b: Float32Array): number {
  let s = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) s += a[i]! * b[i]!;
  return s;
}

/** 0 (just now) → 1 (ancient). 30-day half-life. Null timestamp → 0.5. */
function computeTimePenalty(timestampMs: number | null, now: number): number {
  if (timestampMs === null) return 0.5;
  const ageDays = (now - timestampMs) / 86_400_000;
  const decayRate = Math.log(2) / TIME_DECAY_HALF_LIFE_DAYS;
  return 1 - Math.exp(-ageDays * decayRate);
}

/** Float vector → bytes for BLOB storage. */
export function floatsToBlob(v: number[]): Uint8Array {
  return new Uint8Array(new Float32Array(v).buffer);
}

/** BLOB bytes → Float32Array (for cosine search in Task #3). */
export function blobToFloats(blob: ArrayBuffer | Uint8Array): Float32Array {
  const buf = blob instanceof Uint8Array ? blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength) : blob;
  return new Float32Array(buf);
}
