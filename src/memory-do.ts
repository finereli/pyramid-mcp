/**
 * MemoryDO — one Durable Object per authenticated principal.
 *
 * Holds *all* of a user's memory in DO-SQLite: models, observations,
 * observation_tags, summaries, and embedding blobs. DOs serialize access, so
 * there's no cross-conversation locking to worry about. Vectors are stored
 * inline as blobs and searched by brute-force cosine in JS (see vector-search,
 * Task #3) — no external store, so 100% of a user's data lives in this object.
 *
 * Encrypted at rest (vault.ts): once a request has brought the person's key,
 * every text, model name and description, portrait and embedding is stored
 * sealed. A pyramid made before encryption is sealed in place the first time
 * a key arrives. Without a key (dev auth, tests) values stay plain.
 *
 * This module owns the storage layer (schema + CRUD). The MCP transport,
 * embeddings, recall, summarization, and the read tools (load_memory / load_model) build on top of it in
 * later tasks.
 */
import { DurableObject } from 'cloudflare:workers';
import { countSignup, type StatsEnv } from './stats.js';
import type { ImportConversation } from './import/parse.js';
import { IMPORT_SYSTEM, WINDOW_CHARS, parseNotes, windowPrompt, windows, type ImportMode, type ImportMemoryContext } from './import/steps.js';
import { importModelCall, IMPORT_MODEL, type SecretBinding } from './import/llm.js';
import { doneMail, failedMail, sendMail } from './import/email.js';
import { assistantId, type AssistantId } from './import/assistants.js';
import { handleMcpRequest } from './mcp.js';
import { synthesize, looksLikeReasoning } from './synth.js';
import { embed, embedOne, EMBEDDING_DIM } from './embeddings.js';
import { batchTier0, batchRollup, buildTier0Job, buildRollupJob, pickContext, stubSynthesize, type SynthJob } from './pyramid.js';
import { AGENT_HEADER, CONVERSATION_HEADER, DEFAULT_AGENT, isSelfModel, isValidAgent, selfModelName } from './agents.js';
import { createVault, openVault, personKey, vaultFromDek, SEAL_OVERHEAD, type Vault, type VaultRecord } from './vault';

/** The column labels sealed values are bound to (vault.ts). Never rename one once data is sealed under it. */
interface ImportState {
  state: 'running' | 'paused' | 'done' | 'failed';
  conversations: number;
  windows: number;
  started: number;
  finished?: number;
  errors: number;
  error?: string;
  /** Which export it came from, for the done email. */
  from?: AssistantId;
  /** The assistant they're moving to, when the switching guide said (import/assistants.ts). */
  to?: AssistantId;
  /** Whether the done (or stopped) email went out. */
  mailed?: boolean;
  /** Time spent in steps that ran, and the characters they read: the rate for time left, with pauses left out. */
  activeMs?: number;
  activeWork?: number;
  /** Set when timing began partway through (an import staged before it was counted). */
  partialTiming?: boolean;
}
type Field = 'obs.text' | 'sum.text' | 'model.desc' | 'portrait.text' | 'portrait.why' | 'skill.text' | 'obs.vec' | 'sum.vec' | 'import.conv' | 'import.earlier' | 'import.chunk' | 'import.vec' | 'import.email';
const NAME = 'model.name';
import { recoveryKeyId } from './recovery';
import { DUMP_TABLES, importable, insertStatement, splitStatements } from './dump.js';
import { sealForToken, openForToken } from './vault';
import { createHash, randomBytes } from 'node:crypto';

/** How long an export link works. It works once. */
const EXPORT_TTL_MS = 15 * 60 * 1000;
const tokenHash = (t: string) => createHash('sha256').update(t).digest('hex');

/** The person's finereli-login key for this app, set by the Worker on every request (and stripped from clients'). */
export const KEY_HEADER = 'x-pyramid-key';

/** How long an unlocked vault stays in memory after the last request that carried the key. */
const VAULT_TTL_MS = 10 * 60 * 1000;
/** Bump to rebuild every memory's summaries once, on its next unlock (upgradeSummaries). */
const SUMMARY_VERSION = '2';

/** Thrown when an encrypted pyramid is used without the person's key. */
export class LockedError extends Error {
  constructor() { super('This memory is encrypted and the request carried no key. Sign in again.'); }
}

/** A text column's length in characters, or near it: a sealed value's bytes less the seal. */
const textLen = (col: string) => `(LENGTH(${col}) - CASE WHEN typeof(${col}) = 'blob' THEN ${SEAL_OVERHEAD} ELSE 0 END)`;

export interface Env {
  /** Whose pyramids can keep models whole (wholeEnabled): Google ids or MemoryDO ids, comma-separated. */
  SKILLS_ALLOW?: string;
  MEMORY_DO: DurableObjectNamespace<MemoryDO>;
  AI: Ai;
  /** The offline recovery key's public half (recovery.ts). Every vault's DEK is also wrapped to it. */
  RECOVERY_PUBLIC_KEY?: string;
  /** This app's public origin, for links (export). Defaults to the origin requests arrive on. */
  PUBLIC_ORIGIN?: string;
  /** Visits and signups (stats.ts). */
  STATS_DO?: StatsEnv['STATS_DO'];
  /** OpenRouter, from the account's Secrets Store: the model that writes imported notes (import/llm.ts). */
  OPENROUTER_API_KEY?: SecretBinding;
  /** Resend, from the Secrets Store: the email when an import is done (import/email.ts). */
  RESEND_API_KEY?: SecretBinding;
}

/** The self model's description; each agent gets its own self model (see agents.ts). */
export const SELF_DESCRIPTION = "The agent's own self-model — its voice, dispositions, and evolving sense of who it is.";

export { SEED_MODELS } from './seed-models.js';
import { SEED_MODELS } from './seed-models.js';

export const PROTECTED_SEED_NAMES: ReadonlySet<string> = new Set(SEED_MODELS.map(m => m.name));

/**
 * Models an agent writes about itself (every agent's self), so no outside
 * summarizer compresses them: their notes stay raw and the agent keeps a
 * self-portrait instead.
 */
export function isAgentWritten(name: string): boolean {
  return isSelfModel(name);
}

/** A model kept whole, as load_model shows it: the latest rewrite, then the notes since. */
export interface WholeView {
  rewrite?: ObservationRow;
  /** Notes the rewrite doesn't cover, oldest first. */
  notes: ObservationRow[];
  /** How many older notes the rewrite stands for. */
  replaced: number;
  /** When the rewrite was saved, to tell a reader with an older view that it changed. */
  rewrittenAt: number;
  chars: number;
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
    try { this.backfillSummaryStats(); } catch (e) { if (!(e instanceof LockedError)) throw e; }
    this.ensureSeedModels();
  }

  /**
   * MCP JSON-RPC endpoint — the server is hosted in this DO (see mcp.ts). The
   * Worker names the calling agent in AGENT_HEADER (overwriting anything the
   * client sent); no header means a pre-agent grant, DEFAULT_AGENT.
   */
  override async fetch(request: Request): Promise<Response> {
    const key = request.headers.get(KEY_HEADER);
    if (key && (await this.unlock(key)) === 'wrong-key') {
      return Response.json({ error: 'wrong_key', message: 'This memory was sealed with a different key.' }, { status: 403 });
    }
    if (!key && this.isEncrypted() && !this.activeVault()) {
      return Response.json({ error: 'locked', message: new LockedError().message }, { status: 401 });
    }
    // Where links should point. The API path arrives on the service binding's made-up host.
    const at = new URL(request.url).origin;
    if (at !== 'https://pyramid') this.origin = at;
    const named = request.headers.get(AGENT_HEADER)?.trim().toLowerCase();
    const agent = named && isValidAgent(named) ? named : DEFAULT_AGENT;
    this.ensureSelfModel(agent);
    // The conversation: an app names it (Slow Reader: reader and book); an MCP
    // client sends back the session id Pyramid gave it at initialize.
    const conversation = (request.headers.get(CONVERSATION_HEADER) || request.headers.get('mcp-session-id') || '').trim().slice(0, 128) || undefined;
    this.adoptSkillPages();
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
      -- The summaries a rebuild replaces (startRebuild), shown for the stretch the new ones
      -- don't cover yet, and dropped model by model as each one's new pyramid is done.
      CREATE TABLE IF NOT EXISTS old_summaries (
        id              TEXT PRIMARY KEY,
        model_id        TEXT NOT NULL,
        tier            INTEGER NOT NULL,
        text            TEXT NOT NULL,
        start_timestamp INTEGER NOT NULL,
        end_timestamp   INTEGER NOT NULL,
        source_count    INTEGER NOT NULL DEFAULT 0,
        obs_count       INTEGER,
        source_chars    INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_old_sum_model ON old_summaries(model_id);
      CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT);
      -- The agent's self-portrait: every version kept, newest is current. Only the agent writes it (edit_self).
      CREATE TABLE IF NOT EXISTS self_portrait (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        text       TEXT NOT NULL,
        why        TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      -- Models kept whole: no summaries, notes shown word for word (set_summaries). A rewrite is a
      -- note (source 'rewrite') that stands for every note recorded up to covers_until.
      CREATE TABLE IF NOT EXISTS whole_models (
        model_id     TEXT PRIMARY KEY,
        rewrite_id   TEXT,
        covers_until INTEGER NOT NULL DEFAULT 0,
        rewritten_at INTEGER NOT NULL DEFAULT 0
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
    // Which agent a self model belongs to, so queries can tell self models
    // apart without reading names (which are sealed once a pyramid is).
    try { this.sql.exec('ALTER TABLE models ADD COLUMN self_agent TEXT'); } catch { /* already present */ }
    const owned = selfModelName(DEFAULT_AGENT);
    if (this.sql.exec('SELECT 1 FROM models WHERE name = ?', owned).toArray().length === 0) {
      this.sql.exec('UPDATE models SET name = ? WHERE name = ?', owned, 'self');
    }
    this.sql.exec("UPDATE models SET self_agent = substr(name, 6) WHERE self_agent IS NULL AND typeof(name) = 'text' AND name LIKE 'self:%'");
    // Migration from the time-window pyramid (pre Aug 2026): a summary without
    // provenance rows is invalid in this design — nothing can be covered by it
    // and nothing can roll it up. Drop any such rows; the pyramid regrows
    // incrementally from the observations. Idempotent and cheap.
    this.sql.exec('DELETE FROM summaries WHERE NOT EXISTS (SELECT 1 FROM summary_sources ss WHERE ss.summary_id = summaries.id)');
    // Importing a conversation history (docs/IMPORT.md): the queue of staged conversations,
    // and the raw conversations kept in chunks for recall to fall back on.
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS import_queue (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        source      TEXT NOT NULL,
        mode        TEXT NOT NULL,
        ended_at    INTEGER NOT NULL,
        payload     BLOB NOT NULL,
        windows     INTEGER NOT NULL,
        next_window INTEGER NOT NULL DEFAULT 0,
        notes       INTEGER NOT NULL DEFAULT 0,
        earlier     BLOB,
        done        INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS import_chunks (
        id        TEXT PRIMARY KEY,
        source    TEXT NOT NULL,
        at        INTEGER NOT NULL,
        text      BLOB NOT NULL,
        embedding BLOB
      );
    `);
  }

  // ---------- Encryption ----------

  private origin = 'https://pyramid.finereli.com';

  private vault: Vault | null = null;
  private vaultKey = '';
  private vaultUntil = 0;

  /** Whether this pyramid has been sealed (it then never goes back). */
  isEncrypted(): boolean {
    return this.getConfig('vault') !== undefined;
  }

  /** How much is here, for the operator (/admin/usage): counts and dates only, nothing sealed. */
  usage(): { notes: number; summaries: number; firstNote: string | null; lastNote: string | null } {
    const o = this.sql.exec<{ n: number; first: number | null; last: number | null }>('SELECT COUNT(*) AS n, MIN(timestamp) AS first, MAX(timestamp) AS last FROM observations').one();
    const s = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM summaries').one();
    const day = (t: number | null) => (t == null ? null : new Date(t > 1e12 ? t : t * 1000).toISOString().slice(0, 10));
    return { notes: o.n, summaries: s.n, firstNote: day(o.first), lastNote: day(o.last) };
  }

  /** The unlocked vault, if a request brought the key in the last VAULT_TTL_MS. */
  private activeVault(): Vault | null {
    if (this.vault && Date.now() > this.vaultUntil) { this.vault = null; this.vaultKey = ''; }
    return this.vault;
  }

  /** The vault to seal and open with: null for a plain pyramid, LockedError for a sealed one without a key. */
  private v(): Vault | null {
    const v = this.activeVault();
    if (v) return v;
    if (this.isEncrypted()) throw new LockedError();
    return null;
  }

  /**
   * Open this pyramid with the person's key (base64url, from finereli-login).
   * The first time ever, make the vault and seal every existing row in place,
   * in one transaction with the vault record, so a pyramid is never half sealed.
   */
  async unlock(keyB64: string): Promise<'ok' | 'wrong-key'> {
    if (this.vault && keyB64 === this.vaultKey) {
      this.vaultUntil = Date.now() + VAULT_TTL_MS;
      await this.resumeRebuild();
      return 'ok';
    }
    const key = personKey(keyB64);
    if (!key) return 'wrong-key';
    const raw = this.getConfig('vault');
    if (raw) {
      const record = JSON.parse(raw) as VaultRecord;
      const vault = openVault(key, record);
      if (!vault) return 'wrong-key';
      this.vault = vault;
      // Vaults from before the recovery key (or before a new one) get wrapped to it now.
      await this.ensureRecoveryWrap(vault, record);
    } else {
      // A restore point first: Durable Object SQLite keeps 30 days of point-in-time
      // history, and this bookmark is the moment before sealing (/admin/restore).
      try { this.setConfig('pre_seal_bookmark', await this.ctx.storage.getCurrentBookmark()); }
      catch (e) { console.log('[unlock] no bookmark (local dev?):', String(e)); }
      const { record, vault } = createVault(key);
      if (this.env.RECOVERY_PUBLIC_KEY) record.recovery = await vault.wrapForRecovery(this.env.RECOVERY_PUBLIC_KEY);
      const started = Date.now();
      // A pyramid with no notes yet, sealed for the first time, is a new person (stats.ts).
      const isNew = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM observations').one().n === 0;
      this.ctx.storage.transactionSync(() => {
        const { rows } = this.sealInPlace(vault);
        this.setConfig('vault', JSON.stringify(record));
        console.log('[unlock] sealed', { rows, ms: Date.now() - started });
      });
      if (isNew) this.ctx.waitUntil(countSignup(this.env));
      this.vault = vault;
    }
    this.vaultKey = keyB64;
    this.vaultUntil = Date.now() + VAULT_TTL_MS;
    await this.resumeImport();
    await this.resumeRebuild();
    await this.upgradeSummaries();
    // Chunks an import couldn't embed (a timeout) get another try, in the background.
    if (this.importState()?.state === 'done' && this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM import_chunks WHERE embedding IS NULL').one().n > 0) {
      this.ctx.waitUntil(this.reembedImportChunks(40).catch((e) => console.error('[import] chunk re-embed failed', String(e))));
    }
    return 'ok';
  }

  /** Add (or update) the record's recovery wrap and check value when they're missing or stale. */
  private async ensureRecoveryWrap(vault: Vault, record: VaultRecord): Promise<void> {
    let changed = false;
    if (!record.check) { record.check = vault.check(); changed = true; }
    const pub = this.env.RECOVERY_PUBLIC_KEY;
    if (pub && record.recovery?.id !== (await recoveryKeyId(pub))) { record.recovery = await vault.wrapForRecovery(pub); changed = true; }
    if (changed) this.setConfig('vault', JSON.stringify(record));
  }

  /** The vault record: the DEK wrapped (useless without a key), its check value and recovery wrap. For scripts/check-keys.ts. */
  vaultRecord(): VaultRecord | null {
    const raw = this.getConfig('vault');
    return raw ? (JSON.parse(raw) as VaultRecord) : null;
  }

  /**
   * The emergency path: rewrap this pyramid's DEK (recovered offline with the
   * recovery key, scripts/check-keys.ts) under a new person's key, e.g. after
   * the login service's master secret is lost and replaced. Refuses a DEK
   * that isn't this pyramid's.
   */
  rekey(dekB64: string, newKeyB64: string): { ok: boolean; reason?: string } {
    const record = this.vaultRecord();
    if (!record) return { ok: false, reason: 'not sealed' };
    const vault = vaultFromDek(Buffer.from(dekB64, 'base64url'), record);
    if (!vault) return { ok: false, reason: "that DEK isn't this pyramid's" };
    const key = personKey(newKeyB64);
    if (!key) return { ok: false, reason: 'new key must be 32 bytes, base64url' };
    record.wrapped = vault.wrapFor(key);
    this.setConfig('vault', JSON.stringify(record));
    this.lock();
    return { ok: true };
  }

  // ---------- Backup: export and import (dump.ts) ----------

  /**
   * A one-use link, good for EXPORT_TTL_MS, that downloads this whole pyramid
   * as a plain SQL dump. Nothing plain is stored meanwhile: the link's token
   * carries the person's key (sealed under the token), and the dump is made
   * as it downloads.
   */
  createExport(vectors = true): { url: string; expires: number } {
    if (this.isEncrypted() && !this.activeVault()) throw new LockedError();
    const now = Date.now();
    for (const r of this.sql.exec("SELECT key, value FROM config WHERE key LIKE 'export:%'").toArray() as Array<{ key: string; value: string }>) {
      if ((JSON.parse(r.value) as { expires: number }).expires < now) this.sql.exec('DELETE FROM config WHERE key = ?', r.key);
    }
    const token = randomBytes(32).toString('base64url');
    const expires = now + EXPORT_TTL_MS;
    this.setConfig(`export:${tokenHash(token)}`, JSON.stringify({ expires, vectors, key: this.vaultKey ? sealForToken(token, this.vaultKey) : null }));
    return { url: `${this.env.PUBLIC_ORIGIN || this.origin}/export/${this.ctx.id.toString()}/${token}`, expires };
  }

  /** The download behind an export link: once, before it expires. */
  async downloadExport(token: string): Promise<Response> {
    const k = `export:${tokenHash(token)}`;
    const raw = this.getConfig(k);
    if (!raw) return new Response('This export link is used up or never existed. Ask your agent for a new one.', { status: 404 });
    this.sql.exec('DELETE FROM config WHERE key = ?', k);
    const rec = JSON.parse(raw) as { expires: number; vectors: boolean; key: string | null };
    if (rec.expires < Date.now()) return new Response('This export link has expired. Ask your agent for a new one.', { status: 410 });
    if (rec.key) {
      const key = openForToken(token, rec.key);
      if (!key || (await this.unlock(key)) !== 'ok') return new Response('This export link no longer opens this memory.', { status: 403 });
    } else if (this.isEncrypted()) return new Response('This export link no longer opens this memory.', { status: 403 });

    const lines = this.dumpLines(rec.vectors);
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      pull: (c) => {
        let chunk = '';
        for (let i = 0; i < 200; i++) {
          const n = lines.next();
          if (n.done) { if (chunk) c.enqueue(enc.encode(chunk)); c.close(); return; }
          chunk += n.value + '\n';
        }
        c.enqueue(enc.encode(chunk));
      },
    });
    const day = new Date().toISOString().slice(0, 10);
    return new Response(body, { headers: {
      'content-type': 'application/sql; charset=utf-8',
      'content-disposition': `attachment; filename="pyramid-${day}.sql"`,
      'cache-control': 'no-store',
    } });
  }

  /** The dump, a statement per line (values may hold newlines), opened as it goes, a page at a time. */
  private *dumpLines(vectors: boolean): Generator<string> {
    yield `-- Pyramid memory export, ${new Date().toISOString()}.`;
    yield '-- Plain text: everything this memory holds. Keep it somewhere private.';
    yield '-- Open it: sqlite3 pyramid.db < this-file.sql   Restore it: an empty Pyramid server\'s /admin/import.';
    yield 'BEGIN TRANSACTION;';
    for (const t of DUMP_TABLES) {
      const ddl = this.sql.exec("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", t).toArray()[0] as { sql: string } | undefined;
      if (ddl) yield ddl.sql.replace(/^CREATE TABLE /, 'CREATE TABLE IF NOT EXISTS ') + ';';
    }
    const vec = (blob: unknown, field: Field) => (vectors && blob ? new Uint8Array(this.openVec(blob as ArrayBuffer, field).buffer) : null);
    const open: Record<string, (r: Record<string, unknown>) => Record<string, unknown>> = {
      models: r => ({ ...r, name: this.openName(r.name), description: this.open(r.description, 'model.desc') }),
      observations: r => ({ ...r, text: this.open(r.text, 'obs.text'), embedding: vec(r.embedding, 'obs.vec') }),
      summaries: r => ({ ...r, text: this.open(r.text, 'sum.text'), embedding: vec(r.embedding, 'sum.vec') }),
      self_portrait: r => ({ ...r, text: this.open(r.text, 'portrait.text'), why: this.open(r.why, 'portrait.why') }),
    };
    for (const t of DUMP_TABLES) {
      let after = -1;
      for (;;) {
        const where = t === 'config' ? " AND key = 'timezone'" : '';
        const page = this.sql.exec(`SELECT rowid AS _r, * FROM ${t} WHERE rowid > ?${where} ORDER BY rowid LIMIT 300`, after).toArray() as Array<Record<string, unknown>>;
        if (page.length === 0) break;
        for (const row of page) {
          const { _r, ...rest } = row;
          yield insertStatement(t, open[t] ? open[t]!(rest) : rest);
        }
        after = page[page.length - 1]!._r as number;
      }
    }
    yield 'COMMIT;';
  }

  /**
   * Load an export (downloadExport's dump) into this pyramid, which must hold
   * no notes yet (its seed models are replaced by the dump's). Only inserts
   * into memory tables run. A sealed pyramid needs its key, and the imported
   * rows are sealed straight away.
   */
  importDump(sql: string, opts: { append?: boolean } = {}): { ok: boolean; statements?: number; reason?: string } {
    // A big dump comes in several calls (an RPC carries at most a few tens of MB):
    // the first checks the pyramid is empty and clears its seeds, the rest append.
    if (opts.append) {
      if (!this.getConfig('importing')) return { ok: false, reason: 'no import in progress' };
    } else if ((this.sql.exec('SELECT COUNT(*) AS c FROM observations').one() as { c: number }).c > 0) {
      return { ok: false, reason: 'this pyramid already holds notes; import only into an empty one' };
    }
    const vault = this.v(); // LockedError for a sealed pyramid without its key
    const statements = splitStatements(sql).filter(importable);
    if (!opts.append && !statements.some(s => s.startsWith('INSERT INTO models'))) return { ok: false, reason: "that doesn't look like a Pyramid export" };
    this.ctx.storage.transactionSync(() => {
      if (!opts.append) {
        for (const t of ['observation_tags', 'summary_sources', 'summaries', 'self_portrait', 'whole_models', 'models']) this.sql.exec(`DELETE FROM ${t}`);
        this.setConfig('importing', String(Date.now()));
      }
      for (const s of statements) this.sql.exec(s);
      this.sql.exec("UPDATE models SET self_agent = substr(name, 6) WHERE self_agent IS NULL AND typeof(name) = 'text' AND name LIKE 'self:%'");
      if (vault) this.sealInPlace(vault);
    });
    return { ok: true, statements: statements.length };
  }

  /** The end of a (possibly multi-call) import. */
  finishImport(): void {
    this.sql.exec("DELETE FROM config WHERE key = 'importing'");
  }

  /** The restore point taken just before this pyramid was sealed, if any. */
  preSealBookmark(): string | null {
    return this.getConfig('pre_seal_bookmark') ?? null;
  }

  /**
   * Roll this pyramid's storage back to a bookmark (point-in-time recovery,
   * up to 30 days back) and restart the object. The undo for a bad migration:
   * restoring the pre-seal bookmark returns it to plain, as it was.
   */
  async restoreTo(bookmark: string): Promise<void> {
    await this.ctx.storage.onNextSessionRestoreBookmark(bookmark);
    this.ctx.abort('restoring to a bookmark');
  }

  /** Forget the key now, as if VAULT_TTL_MS had passed. */
  lock(): void {
    this.vault = null; this.vaultKey = ''; this.vaultUntil = 0;
  }

  /** How many sensitive values are stored plain. 0 for a sealed pyramid; the check after a migration. */
  plainValueCount(): number {
    const q = (sql: string) => (this.sql.exec(sql).one() as { c: number }).c;
    return q("SELECT COUNT(*) AS c FROM models WHERE typeof(name) = 'text' OR typeof(description) = 'text'")
      + q("SELECT COUNT(*) AS c FROM observations WHERE typeof(text) = 'text' OR (embedding IS NOT NULL AND LENGTH(embedding) % 4 = 0)")
      + q("SELECT COUNT(*) AS c FROM summaries WHERE typeof(text) = 'text' OR (embedding IS NOT NULL AND LENGTH(embedding) % 4 = 0)")
      + q("SELECT COUNT(*) AS c FROM self_portrait WHERE typeof(text) = 'text' OR typeof(why) = 'text'");
  }

  /** Seal every plain value. Idempotent: rows already sealed (blobs) are skipped. */
  private sealInPlace(v: Vault): { rows: number } {
    let rows = 0;
    const plain = (x: unknown): x is string => typeof x === 'string';
    for (const m of this.sql.exec('SELECT id, name, description FROM models').toArray() as Array<{ id: string; name: unknown; description: unknown }>) {
      if (!plain(m.name)) continue;
      this.sql.exec('UPDATE models SET name = ?, description = ? WHERE id = ?', v.sealLookup(m.name, NAME), plain(m.description) ? v.sealText(m.description, 'model.desc') : m.description as null, m.id);
      rows++;
    }
    // In pages by rowid: a big pyramid's vectors (4 KB each) don't all fit in a
    // Durable Object's memory at once, let alone next to their sealed copies.
    for (const [table, textField, vecField] of [['observations', 'obs.text', 'obs.vec'], ['summaries', 'sum.text', 'sum.vec']] as const) {
      let after = -1;
      for (;;) {
        const page = this.sql.exec(`SELECT rowid AS r, id, text, embedding FROM ${table} WHERE rowid > ? AND typeof(text) = 'text' ORDER BY rowid LIMIT 200`, after)
          .toArray() as Array<{ r: number; id: string; text: string; embedding: ArrayBuffer | null }>;
        if (page.length === 0) break;
        for (const row of page) {
          const vec = row.embedding && row.embedding.byteLength % 4 === 0 ? v.sealBytes(row.embedding, vecField) : row.embedding;
          this.sql.exec(`UPDATE ${table} SET text = ?, embedding = ? WHERE id = ?`, v.sealText(row.text, textField), vec, row.id);
          rows++;
        }
        after = page[page.length - 1]!.r;
      }
    }
    for (const r of this.sql.exec("SELECT id, text, why FROM self_portrait WHERE typeof(text) = 'text'").toArray() as Array<{ id: number; text: string; why: string }>) {
      this.sql.exec('UPDATE self_portrait SET text = ?, why = ? WHERE id = ?', v.sealText(r.text, 'portrait.text'), v.sealText(r.why, 'portrait.why'), r.id);
      rows++;
    }
    return { rows };
  }

  /** A value to store: sealed when this pyramid is, plain otherwise. */
  private seal(text: string, field: Field): string | ArrayBuffer {
    const v = this.v();
    return v ? v.sealText(text, field) : text;
  }
  /** A stored value back to text, sealed or plain. */
  private open(x: unknown, field: Field): string {
    if (x === null || x === undefined) return x as unknown as string;
    if (typeof x === 'string') return x;
    const v = this.v();
    if (!v) throw new LockedError();
    return v.openText(x as ArrayBuffer, field);
  }
  /** A model name as stored (the lookup key for `WHERE name = ?`). */
  private nameKey(name: string): string | ArrayBuffer {
    const v = this.v();
    return v ? v.sealLookup(name, NAME) : name;
  }
  private openName(x: unknown): string {
    if (typeof x === 'string') return x;
    const v = this.v();
    if (!v) throw new LockedError();
    return v.openLookup(x as ArrayBuffer, NAME);
  }
  /** A unit vector to store. */
  private sealVec(vec: number[], field: Field): Uint8Array | ArrayBuffer {
    const bytes = floatsToBlob(normalizeVec(vec));
    const v = this.v();
    return v ? v.sealBytes(bytes, field) : bytes;
  }
  /** A stored vector back to floats. Plain vectors are a multiple of 4 bytes; sealed ones aren't (the seal adds 29). */
  private openVec(blob: ArrayBuffer, field: Field): Float32Array {
    if (blob.byteLength % 4 === 0) return blobToFloats(blob);
    const v = this.v();
    if (!v) throw new LockedError();
    return blobToFloats(v.openBytes(blob, field));
  }

  private readonly obsRow = (r: Record<string, unknown>): ObservationRow => ({ ...toObservationRow(r), text: this.open(r.text, 'obs.text') });
  private readonly sumRow = (r: Record<string, unknown>): SummaryRow => ({ ...toSummaryRow(r), text: this.open(r.text, 'sum.text') });
  private readonly modelRow = (r: Record<string, unknown>): ModelRow => ({ ...toModelRow(r), name: this.openName(r.name), description: this.open(r.description, 'model.desc') ?? null });

  private getConfig(key: string): string | undefined {
    const row = this.sql.exec('SELECT value FROM config WHERE key = ?', key).toArray()[0] as { value: string } | undefined;
    return row?.value;
  }

  private deleteConfig(key: string): void {
    this.sql.exec('DELETE FROM config WHERE key = ?', key);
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
    // Haiku writes the summaries where the OpenRouter key is bound (the hosted copy): it kept to
    // the facts where Qwen invented relationships and kept re-describing the person. Qwen on
    // Workers AI stays the fallback, and the default for a self-hosted copy with no key.
    if (this.env.OPENROUTER_API_KEY && this.getConfig('synth_model') !== 'qwen') {
      try {
        const r = await importModelCall(await this.env.OPENROUTER_API_KEY.get(), job.system, job.user, { maxTokens: job.maxTokens, title: 'Pyramid summaries' });
        console.log('[synth] haiku', { kind: job.kind, tier: job.tier, in: r.inputTokens, out: r.outputTokens });
        return r.text.trim();
      } catch (e) {
        console.error('[synth] haiku failed, using Qwen', String(e));
      }
    }
    return synthesize(this.env.AI, job.system, job.user, { maxTokens: job.maxTokens });
  }

  // ---------- Rebuilding summaries (an owner's request; docs/IMPORT.md) ----------

  /** Drop every summary and let the pyramids regrow from the notes, in alarm steps. Needs the vault open. */
  async startRebuild(opts: { model?: 'qwen' | 'haiku'; prompt?: 'context' | 'plain' } = {}): Promise<{ ok: boolean; summaries: number; model: string; prompt: string }> {
    this.v();
    // The experiment's switches, kept for this memory's summaries from now on.
    const model = opts.model ?? 'haiku', prompt = opts.prompt ?? 'context';
    this.setConfig('synth_model', model);
    this.setConfig('synth_prompt', prompt);
    let n = 0;
    for (const m of this.listModels(true)) {
      if (this.isWhole(m.id)) continue; // not summarized; any old summaries wait in case it is again
      // Rebuilt in place: the old cover stays readable until the new one reaches past it. A
      // restart keeps the first rebuild's old summaries, not the half-built new ones.
      if (this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM old_summaries WHERE model_id = ?', m.id).one().n === 0) {
        this.sql.exec(
          `INSERT INTO old_summaries (id, model_id, tier, text, start_timestamp, end_timestamp, source_count, obs_count, source_chars)
           SELECT s.id, s.model_id, s.tier, s.text, s.start_timestamp, s.end_timestamp, s.source_count, s.obs_count, s.source_chars
           FROM summaries s WHERE s.model_id = ?
             AND NOT EXISTS (SELECT 1 FROM summary_sources up WHERE up.source_type = 'summary' AND up.source_id = s.id)`, m.id);
      }
      n += this.unsummarizeModel(m.name).summaries ?? 0;
    }
    this.setConfig('rebuild_state', JSON.stringify({ state: 'running', started: Date.now(), dropped: n }));
    await this.ctx.storage.setAlarm(Date.now() + 100);
    return { ok: true, summaries: n, model, prompt };
  }

  /**
   * Summaries written before SUMMARY_VERSION get rebuilt once, the first time the vault opens
   * after a deploy that raises it (the notes are sealed, so it can't happen any sooner).
   * v2: Haiku with the context prompt. A memory already on those settings just gets the stamp.
   */
  private async upgradeSummaries(): Promise<void> {
    if (this.getConfig('summary_version') === SUMMARY_VERSION) return;
    this.setConfig('summary_version', SUMMARY_VERSION);
    const rb = this.getConfig('rebuild_state');
    if (rb && JSON.parse(rb).state === 'running') return;
    if (this.getConfig('synth_model') === 'haiku' && this.getConfig('synth_prompt') === 'context') return;
    if (this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM summaries').one().n === 0) return;
    const r = await this.startRebuild();
    console.log('[rebuild] upgrading summaries', { to: SUMMARY_VERSION, dropped: r.summaries });
  }

  /** A paused rebuild goes on; so does a running one whose alarm was lost (a reset mid-step). */
  private async resumeRebuild(): Promise<void> {
    const rb = this.getConfig('rebuild_state');
    const rbs = rb ? (JSON.parse(rb) as { state: string }).state : undefined;
    if (rbs !== 'paused' && rbs !== 'running') return;
    if (rbs === 'running' && (await this.ctx.storage.getAlarm()) !== null) return;
    this.setConfig('rebuild_state', JSON.stringify({ ...JSON.parse(rb!), state: 'running' }));
    await this.ctx.storage.setAlarm(Date.now() + 100);
    console.log('[rebuild] resumed', { was: rbs });
  }

  rebuildStatus(): { state: string; dropped?: number; summaries: number; started?: number; finished?: number } {
    const raw = this.getConfig('rebuild_state');
    const st = raw ? JSON.parse(raw) : { state: 'none' };
    return { ...st, summaries: this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM summaries').one().n };
  }

  /** One rebuild step from the alarm. True while there's more to do. */
  private async rebuildStep(): Promise<boolean> {
    const raw = this.getConfig('rebuild_state');
    if (!raw) return false;
    const st = JSON.parse(raw) as { state: string; finished?: number };
    if (st.state !== 'running') return false;
    if (this.isEncrypted() && !this.activeVault()) { st.state = 'paused'; this.setConfig('rebuild_state', JSON.stringify(st)); return false; }
    if (this.vault) this.vaultUntil = Date.now() + VAULT_TTL_MS;
    // Every model at once (the model is an outside API); each one's own summaries stay in order,
    // since each reads the ones before it.
    const r = await this.advanceAll({ perModelCalls: 6, concurrency: 12 });
    console.log('[rebuild] step', { tier0: r.tier0, rollups: r.rollups, remaining: r.remaining });
    // A restart while this step ran wins: don't write back the older state over it.
    const now = this.getConfig('rebuild_state');
    if (now !== raw) return true;
    if (!r.remaining) { st.state = 'done'; st.finished = Date.now(); this.sql.exec('DELETE FROM old_summaries'); }
    this.setConfig('rebuild_state', JSON.stringify(st));
    return r.remaining;
  }

  private ensureSeedModels(): void {
    const count = this.sql.exec('SELECT COUNT(*) AS c FROM models').one().c as number;
    if (count > 0) return; // already seeded (or migrated) — don't re-create
    const now = Date.now();
    for (const m of SEED_MODELS) {
      this.sql.exec(
        'INSERT INTO models (id, name, description, is_seed, created_at) VALUES (?, ?, ?, 1, ?)',
        crypto.randomUUID(), this.nameKey(m.name), this.seal(m.description, 'model.desc'), now,
      );
    }
  }

  /** Create the agent's self model the first time it calls. A seed: protected like the others. */
  ensureSelfModel(agent: string): void {
    this.sql.exec(
      'INSERT INTO models (id, name, description, is_seed, created_at, self_agent) VALUES (?, ?, ?, 1, ?, ?) ON CONFLICT(name) DO NOTHING',
      crypto.randomUUID(), this.nameKey(selfModelName(agent)), this.seal(SELF_DESCRIPTION, 'model.desc'), Date.now(), agent,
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
        HAVING SUM(CASE WHEN m.self_agent IS NOT NULL AND m.self_agent != ? THEN 0 ELSE 1 END) = 0)`,
      args: [agent],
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
    const sealedBytes = targetBytes + SEAL_OVERHEAD;
    const rows = (this.sql.exec(
      'SELECT id, text FROM observations WHERE embedding IS NULL OR LENGTH(embedding) NOT IN (?, ?) LIMIT ?',
      targetBytes, sealedBytes, limit,
    ).toArray() as Array<{ id: string; text: unknown }>).map(r => ({ id: r.id, text: this.open(r.text, 'obs.text') }));
    if (rows.length > 0) {
      const vecs = await embed(this.env.AI, rows.map(r => r.text));
      rows.forEach((r, i) => this.setObservationEmbedding(r.id, vecs[i]!));
    }
    // Summaries are embedded too (recall returns arcs as well as receipts).
    const srows = (this.sql.exec(
      'SELECT id, text FROM summaries WHERE embedding IS NULL OR LENGTH(embedding) NOT IN (?, ?) LIMIT ?',
      targetBytes, sealedBytes, Math.max(0, limit - rows.length),
    ).toArray() as Array<{ id: string; text: unknown }>).map(r => ({ id: r.id, text: this.open(r.text, 'sum.text') }));
    if (srows.length > 0) {
      const vecs = await embed(this.env.AI, srows.map(r => r.text));
      srows.forEach((r, i) => this.setSummaryEmbedding(r.id, vecs[i]!));
    }
    const remaining = (this.sql.exec(
      `SELECT (SELECT COUNT(*) FROM observations WHERE embedding IS NULL OR LENGTH(embedding) NOT IN (?, ?))
            + (SELECT COUNT(*) FROM summaries WHERE embedding IS NULL OR LENGTH(embedding) NOT IN (?, ?)) AS c`,
      targetBytes, sealedBytes, targetBytes, sealedBytes,
    ).one() as { c: number }).c;
    return { done: rows.length + srows.length, remaining, dim: EMBEDDING_DIM };
  }

  // ---------- Models ----------

  /** Upsert by name. Returns the model id; updates description if it changed. */
  createModel(name: string, description: string): string {
    const existing = this.sql
      .exec('SELECT id, description FROM models WHERE name = ?', this.nameKey(name))
      .toArray()[0] as { id: string; description: unknown } | undefined;
    if (existing) {
      if (this.open(existing.description, 'model.desc') !== description) {
        this.sql.exec('UPDATE models SET description = ? WHERE id = ?', this.seal(description, 'model.desc'), existing.id);
      }
      return existing.id;
    }
    const id = crypto.randomUUID();
    this.sql.exec(
      'INSERT INTO models (id, name, description, is_seed, created_at) VALUES (?, ?, ?, 0, ?)',
      id, this.nameKey(name), this.seal(description, 'model.desc'), Date.now(),
    );
    return id;
  }

  updateModelDescription(name: string, description: string): boolean {
    const cursor = this.sql.exec('UPDATE models SET description = ? WHERE name = ?', this.seal(description, 'model.desc'), this.nameKey(name));
    return cursor.rowsWritten > 0;
  }

  listModels(includeArchived = false): ModelRow[] {
    const rows = this.sql
      .exec(`SELECT id, name, description, is_seed, archived, created_at FROM models${includeArchived ? '' : ' WHERE archived = 0'}`)
      .toArray() as Array<Record<string, unknown>>;
    // Sorted here, not in SQL: sealed names don't sort.
    return rows.map(this.modelRow).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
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
      .exec('SELECT id, name, description, is_seed, archived, created_at FROM models WHERE name = ?', this.nameKey(name))
      .toArray()[0] as Record<string, unknown> | undefined;
    return row ? this.modelRow(row) : undefined;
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
      .exec(`SELECT id, name FROM models WHERE name IN (${placeholders(modelNames.length)})`, ...modelNames.map(n => this.nameKey(n)))
      .toArray() as Array<{ id: string; name: unknown }>;
    const idByName = new Map(found.map(m => [this.openName(m.name), m.id]));
    const unknown = modelNames.filter(n => !idByName.has(n));
    if (unknown.length > 0) return { ok: false, unknown };

    if (this.hasSimilarRecentObservation(text)) {
      return { ok: true, id: '', tagged: [], deduped: true };
    }

    const id = crypto.randomUUID();
    const timestamp = Date.now();
    const blob = embedding ? this.sealVec(embedding, 'obs.vec') : null;
    this.sql.exec(
      'INSERT INTO observations (id, text, timestamp, source, embedding, tz, agent, conversation, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, this.seal(text, 'obs.text'), timestamp, source, blob, this.getTimezone(), agent ?? null, conversation ?? null, timestamp,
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
  // ---------- Importing a conversation history (docs/IMPORT.md) ----------

  private importState(): ImportState | null {
    const raw = this.getConfig('import_state');
    return raw ? (JSON.parse(raw) as ImportState) : null;
  }
  private setImportState(st: ImportState): void { this.setConfig('import_state', JSON.stringify(st)); }

  /**
   * Stage a planned import and start it. Needs the vault open (the caller's keyed request).
   * v1 only imports into a memory with no summaries yet: notes dated months back would
   * otherwise land after summaries that already cover those months.
   */
  async stageImport(plan: { replay: ImportConversation[]; digest: ImportConversation[] }, notify?: string, move: { from?: AssistantId; to?: AssistantId } = {}): Promise<{ ok: true; conversations: number; windows: number } | { ok: false; error: string }> {
    this.v(); // throws if sealed and closed
    const st = this.importState();
    if (st && (st.state === 'running' || st.state === 'paused')) return { ok: false, error: 'An import is already running.' };
    const summaries = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM summaries').one().n;
    if (summaries > 0) return { ok: false, error: 'This memory already has summaries. For now, importing works only into a new memory.' };
    const items: Array<{ c: ImportConversation; mode: ImportMode }> = [
      ...plan.digest.map((c) => ({ c, mode: 'digest' as const })),
      ...plan.replay.map((c) => ({ c, mode: 'replay' as const })),
    ].sort((a, b) => a.c.endedAt - b.c.endedAt);
    let total = 0;
    this.sql.exec('DELETE FROM import_queue');
    for (const { c, mode } of items) {
      const n = windows(c, WINDOW_CHARS[mode]).length;
      total += n;
      this.sql.exec('INSERT INTO import_queue (source, mode, ended_at, payload, windows) VALUES (?, ?, ?, ?, ?)',
        c.source, mode, c.endedAt, this.seal(JSON.stringify(c), 'import.conv'), n);
    }
    // Where they're moving from: what the guide said, else the export it came from.
    const from = move.from ?? assistantId(items[0]?.c.source);
    const to = move.to;
    this.setImportState({ state: 'running', conversations: items.length, windows: total, started: Date.now(), errors: 0, activeMs: 0, activeWork: 0, ...(from ? { from } : {}), ...(to ? { to } : {}) });
    this.deleteConfig('import_notify');
    if (notify) this.storeNotify(notify);
    this.setConfig('import_tokens', JSON.stringify({ in: 0, out: 0 }));
    await this.ctx.storage.setAlarm(Date.now() + 100);
    return { ok: true, conversations: items.length, windows: total };
  }

  /** Progress, for the import page. Counts only. */
  importStatus(): { state: ImportState['state'] | 'none'; conversations: number; done: number; windows: number; windowsDone: number; notes: number; work?: { total: number; done: number }; active?: { ms: number; work: number; whole: boolean }; mail?: boolean; from?: AssistantId; to?: AssistantId; reading?: number; topics?: Array<{ name: string; notes: number }>; error?: string; tokens?: { in: number; out: number }; started?: number; finished?: number } {
    const st = this.importState();
    if (!st) return { state: 'none', conversations: 0, done: 0, windows: 0, windowsDone: 0, notes: 0 };
    const tokens = JSON.parse(this.getConfig('import_tokens') ?? '{"in":0,"out":0}') as { in: number; out: number };
    const q = this.importCounts();
    return { state: st.state, conversations: st.conversations, done: q.done, windows: st.windows, windowsDone: q.wdone, notes: q.notes, work: { total: q.work, done: q.workDone }, active: { ms: st.activeMs ?? 0, work: st.activeWork ?? 0, whole: st.activeMs !== undefined && st.started > 0 && !st.partialTiming }, mail: this.getConfig('import_notify') !== undefined || !!st.mailed, from: st.from, to: st.to, ...this.importGlimpse(st), tokens, started: st.started, ...(st.finished ? { finished: st.finished } : {}), ...(st.error ? { error: st.error } : {}) };
  }

  /**
   * A glimpse of what the import is building, for the page: when the conversation it's reading
   * ended, and the topics it has filed notes under so far, with counts. Never the notes themselves.
   * Topic names are sealed, so this needs the memory open; without it, the page gets no glimpse.
   */
  private importGlimpse(st: ImportState): { reading?: number; topics?: Array<{ name: string; notes: number }> } {
    const next = st.state === 'done' ? undefined : this.sql.exec<{ ended_at: number }>(
      'SELECT ended_at FROM import_queue WHERE done = 0 ORDER BY ended_at, id LIMIT 1').toArray()[0];
    let topics: Array<{ name: string; notes: number }> | undefined;
    try {
      topics = this.sql.exec<{ name: ArrayBuffer | string; notes: number }>(
        `SELECT m.name AS name, COUNT(*) AS notes FROM observation_tags t
         JOIN observations o ON o.id = t.observation_id JOIN models m ON m.id = t.model_id
         WHERE o.source LIKE 'import:%' AND m.is_seed = 0 AND m.archived = 0
         GROUP BY m.id ORDER BY notes DESC LIMIT 14`).toArray()
        .map((r) => ({ name: this.openName(r.name), notes: r.notes }))
        .filter((r) => !isSelfModel(r.name))
        .slice(0, 10);
    } catch (e) {
      if (!(e instanceof LockedError)) throw e;
    }
    return { ...(next ? { reading: next.ended_at } : {}), ...(topics ? { topics } : {}) };
  }

  private importCounts(): { done: number; wdone: number; notes: number; work: number; workDone: number } {
    return this.sql.exec<{ done: number; wdone: number; notes: number; work: number; workDone: number }>(
      `SELECT COALESCE(SUM(done), 0) AS done, COALESCE(SUM(next_window), 0) AS wdone, COALESCE(SUM(notes), 0) AS notes,
        COALESCE(SUM(windows * CASE mode WHEN 'digest' THEN ? ELSE ? END), 0) AS work,
        COALESCE(SUM(MIN(next_window, windows) * CASE mode WHEN 'digest' THEN ? ELSE ? END), 0) AS workDone FROM import_queue`,
      WINDOW_CHARS.digest, WINDOW_CHARS.replay, WINDOW_CHARS.digest, WINDOW_CHARS.replay).one();
  }

  /** The address for the done email, sealed like everything else; erased once it's sent. */
  private storeNotify(email: string): void {
    const sealed = this.seal(email, 'import.email');
    this.setConfig('import_notify', typeof sealed === 'string' ? `p:${sealed}` : `b:${Buffer.from(sealed).toString('base64')}`);
  }

  /** Remember where to send the done email for an import still under way that has no address yet (one staged before the email existed). */
  notifyImport(email: string): void {
    this.v();
    const st = this.importState();
    if (!st || st.state === 'done' || st.mailed || this.getConfig('import_notify') !== undefined) return;
    this.storeNotify(email);
  }

  /** Start a stopped import again from where it stopped (the person asked, from the import page). */
  async retryImport(): Promise<{ ok: boolean }> {
    this.v();
    const st = this.importState();
    if (st?.state !== 'failed') return { ok: false };
    st.state = 'running'; st.errors = 0; delete st.error; st.mailed = false;
    this.setImportState(st);
    await this.ctx.storage.setAlarm(Date.now() + 100);
    return { ok: true };
  }

  /** Resume a paused import once the vault is open again. */
  private async resumeImport(): Promise<void> {
    const st = this.importState();
    if (st?.state === 'paused') { st.state = 'running'; this.setImportState(st); await this.ctx.storage.setAlarm(Date.now() + 100); }
  }

  /** One step of the import, then the next alarm. */
  override async alarm(): Promise<void> {
    try {
      if (await this.rebuildStep()) { await this.ctx.storage.setAlarm(Date.now() + 50); return; }
    } catch (e) {
      console.error('[rebuild] step failed', String(e));
      await this.ctx.storage.setAlarm(Date.now() + 5000);
      return;
    }
    const st = this.importState();
    if (!st || st.state !== 'running') return;
    if (this.isEncrypted() && !this.activeVault()) { st.state = 'paused'; this.setImportState(st); return; }
    // The job keeps the vault open while it runs (in memory only, as during a request).
    if (this.vault) this.vaultUntil = Date.now() + VAULT_TTL_MS;
    let more = false;
    const t0 = Date.now(), w0 = this.importCounts().workDone;
    if (st.activeMs === undefined) st.partialTiming = true;
    try {
      more = await this.importStep();
      st.activeWork = (st.activeWork ?? 0) + (this.importCounts().workDone - w0);
      if (!more) {
        // Every conversation is in: finish the summaries, a few calls per alarm.
        const r = await this.advanceAll({ maxCalls: 6 });
        await this.reembedBatch(40);
        const chunksLeft = await this.reembedImportChunks(20);
        more = r.remaining || chunksLeft > 0;
        if (!more) { st.state = 'done'; st.finished = Date.now(); this.sql.exec('DELETE FROM import_queue WHERE done = 1'); }
      }
      // Counted after the last summaries too, so "Took" is the time it spent working.
      st.activeMs = (st.activeMs ?? 0) + (Date.now() - t0);
      st.errors = 0;
    } catch (e) {
      if (e instanceof LockedError) { st.state = 'paused'; this.setImportState(st); return; }
      console.error('[import] step failed', String(e));
      st.errors++;
      if (st.errors >= 5) { st.state = 'failed'; st.error = String(e).slice(0, 300); }
      more = st.state === 'running';
    }
    if ((st.state === 'done' || st.state === 'failed') && !st.mailed) await this.mailImport(st);
    this.setImportState(st);
    if (more && st.state === 'running') await this.ctx.storage.setAlarm(Date.now() + (st.errors ? 5000 * st.errors : 50));
  }

  /** Email the person that the import is done (or stopped), once, then forget the address. */
  private async mailImport(st: ImportState): Promise<void> {
    st.mailed = true;
    const stored = this.getConfig('import_notify');
    // Kept after a stop, so a retry can still say when it's done.
    if (st.state === 'done') this.deleteConfig('import_notify');
    if (!stored || !this.env.RESEND_API_KEY) return;
    try {
      const raw = stored.startsWith('b:') ? Uint8Array.from(Buffer.from(stored.slice(2), 'base64')).buffer : stored.slice(2);
      const to = this.open(raw, 'import.email');
      await sendMail(this.env.RESEND_API_KEY, to, st.state === 'done' ? doneMail(st.conversations, { from: st.from, to: st.to }) : failedMail(st.error ?? 'an unknown error'));
      console.log('[import] mailed', st.state);
    } catch (e) {
      console.error('[import] mail failed', String(e));
    }
  }

  /** Turn the next window of the next conversation into dated notes. False when the queue is empty. */
  private async importStep(): Promise<boolean> {
    const row = this.sql.exec<{ id: number; source: string; mode: string; payload: ArrayBuffer | string; next_window: number; windows: number; earlier: ArrayBuffer | string | null }>(
      'SELECT id, source, mode, payload, next_window, windows, earlier FROM import_queue WHERE done = 0 ORDER BY ended_at, id LIMIT 1').toArray()[0];
    if (!row) return false;
    const c = JSON.parse(this.open(row.payload, 'import.conv')) as ImportConversation;
    const mode = row.mode as ImportMode;
    const ws = windows(c, WINDOW_CHARS[mode]);
    const w = ws[row.next_window];
    if (!w) { this.sql.exec('UPDATE import_queue SET done = 1 WHERE id = ?', row.id); return true; }
    const earlier = row.earlier ? (JSON.parse(this.open(row.earlier, 'import.earlier')) as string[]) : [];
    const models = this.listModels().filter((m) => !isSelfModel(m.name)).map((m) => ({ name: m.name, description: m.description ?? '' }));
    const prompt = windowPrompt({ conversation: c, window: w, mode, models, earlier, memory: this.importContext(earlier) });
    const raw = await this.runImportSynth(prompt, c.title, w.index);
    const { notes, newModels } = parseNotes(raw, new Set(models.map((m) => m.name)));
    for (const m of newModels) this.createModel(m.name, m.description);
    const source = `import:${row.source}`;
    let vecs: number[][] = [];
    if (notes.length) { try { vecs = await this.importEmbed(notes.map((n) => n.text)); } catch (e) { console.error('[import] embed failed', String(e)); } }
    this.bulkLoad([], notes.map((n, i) => ({ text: n.text, timestamp: w.at, models: n.models, embedding: vecs[i], source })));
    await this.storeImportChunks(row.source, w.messages, w.at, c.source === 'chatgpt' ? 'ChatGPT' : 'Claude');
    const nextEarlier = [...earlier, ...notes.map((n) => n.text)].slice(-20);
    const last = row.next_window + 1 >= ws.length;
    this.sql.exec('UPDATE import_queue SET next_window = next_window + 1, notes = notes + ?, earlier = ?, done = ? WHERE id = ?',
      notes.length, this.seal(JSON.stringify(nextEarlier), 'import.earlier'), last ? 1 : 0, row.id);
    // Build summaries as the months go by, so they form in date order.
    await this.advanceAll({ maxCalls: 2 });
    return true;
  }

  /** Keep the raw text of a window, in chunks with embeddings, for recall to fall back on. */
  /** Embedding for import work: a longer wait than a request gets, and one retry. */
  private async importEmbed(texts: string[]): Promise<number[][]> {
    try { return await embed(this.env.AI, texts, 20_000); }
    catch { return await embed(this.env.AI, texts, 30_000); }
  }

  /** Embed imported conversation chunks that are still missing one (a timeout during the import). How many are left. */
  async reembedImportChunks(limit = 20): Promise<number> {
    const rows = this.sql.exec<{ id: string; text: ArrayBuffer | string }>('SELECT id, text FROM import_chunks WHERE embedding IS NULL LIMIT ?', limit).toArray();
    if (rows.length) {
      const vecs = await this.importEmbed(rows.map((r) => this.open(r.text, 'import.chunk')));
      rows.forEach((r, i) => this.sql.exec('UPDATE import_chunks SET embedding = ? WHERE id = ?', this.sealVec(vecs[i]!, 'import.vec'), r.id));
    }
    return this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM import_chunks WHERE embedding IS NULL').one().n;
  }

  private async storeImportChunks(source: string, messages: ImportConversation['messages'], at: number, assistant: string): Promise<void> {
    const text = messages.map((m) => `${m.role === 'user' ? 'Person' : assistant}: ${m.text}`).join('\n\n');
    const chunks: string[] = [];
    for (let i = 0; i < text.length; i += 4000) chunks.push(text.slice(i, i + 4000));
    let vecs: number[][] = [];
    try { vecs = await this.importEmbed(chunks); } catch (e) { console.error('[import] chunk embed failed', String(e)); }
    chunks.forEach((t, i) => this.sql.exec('INSERT INTO import_chunks (id, source, at, text, embedding) VALUES (?, ?, ?, ?, ?)',
      crypto.randomUUID(), source, at, this.seal(t, 'import.chunk'), vecs[i] ? this.sealVec(vecs[i]!, 'import.vec') : null));
  }

  /**
   * The memory as it stood before the next window, the way a live agent would see it: each
   * topic's newest summary and the latest notes. Imported notes go in in date order, so "latest"
   * is the moment the window comes from. Notes from earlier parts of the same conversation are
   * listed separately in the prompt, so they're left out here.
   */
  private importContext(earlier: string[]): ImportMemoryContext {
    const skip = new Set(earlier);
    const recent = (this.sql.exec<{ text: ArrayBuffer | string; timestamp: number }>(
      'SELECT text, timestamp FROM observations ORDER BY timestamp DESC LIMIT 30').toArray())
      .map((r) => ({ at: r.timestamp, text: this.open(r.text, 'obs.text') }))
      .filter((n) => !skip.has(n.text)).slice(0, 25).reverse()
      .map((n) => ({ at: n.at, text: n.text.length > 400 ? n.text.slice(0, 400) + '...' : n.text }));
    // Names are sealed in a sealed memory, like the text: open both.
    const summaries = (this.sql.exec<{ name: ArrayBuffer | string; text: ArrayBuffer | string; end_timestamp: number }>(
      `SELECT m.name AS name, s.text AS text, s.end_timestamp AS end_timestamp FROM summaries s JOIN models m ON m.id = s.model_id
       WHERE s.id = (SELECT s2.id FROM summaries s2 WHERE s2.model_id = s.model_id ORDER BY s2.end_timestamp DESC, s2.tier DESC LIMIT 1)
       ORDER BY s.end_timestamp DESC LIMIT 12`).toArray())
      .map((r) => ({ ...r, name: this.openName(r.name) }))
      .filter((r) => !isSelfModel(r.name))
      .map((r) => { const t = this.open(r.text, 'sum.text'); return { model: r.name, end: r.end_timestamp, text: t.length > 800 ? t.slice(0, 800) + '...' : t }; });
    return { summaries, recent };
  }

  private async runImportSynth(prompt: string, title: string, part: number): Promise<string> {
    const stub = this.getConfig('synth_stub');
    if (stub === 'fail') throw new Error('stub synthesis failure');
    if (stub) return JSON.stringify({ notes: [{ text: `Imported note from "${title}", part ${part + 1}.`, models: ['user', 'imported-topic'] }], new_models: [{ name: 'imported-topic', description: 'A topic the import found.' }] });
    if (!this.env.OPENROUTER_API_KEY) throw new Error('No OPENROUTER_API_KEY binding: the import has no model to write notes with.');
    const r = await importModelCall(await this.env.OPENROUTER_API_KEY.get(), IMPORT_SYSTEM, prompt, { maxTokens: 2500 });
    // Kept apart from import_state, which the alarm holds in memory and writes back after each step.
    const t = JSON.parse(this.getConfig('import_tokens') ?? '{"in":0,"out":0}') as { in: number; out: number };
    this.setConfig('import_tokens', JSON.stringify({ in: t.in + r.inputTokens, out: t.out + r.outputTokens }));
    console.log('[import] window', { model: IMPORT_MODEL, in: r.inputTokens, out: r.outputTokens });
    return r.text;
  }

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
      const blob = o.embedding ? this.sealVec(o.embedding, 'obs.vec') : null;
      this.sql.exec('INSERT INTO observations (id, text, timestamp, source, embedding, tz, agent, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, this.seal(o.text, 'obs.text'), o.timestamp, o.source ?? 'direct', blob, o.tz ?? null, o.agent ?? null, Date.now());
      oCount++;
      for (const name of o.models) {
        const mid = idByName.get(name);
        if (mid) { this.sql.exec('INSERT OR IGNORE INTO observation_tags (observation_id, model_id) VALUES (?, ?)', id, mid); tCount++; }
      }
    }
    return { models: models.length, observations: oCount, tags: tCount };
  }

  setObservationEmbedding(observationId: string, embedding: number[]): void {
    this.sql.exec('UPDATE observations SET embedding = ? WHERE id = ?', this.sealVec(embedding, 'obs.vec'), observationId);
  }

  setSummaryEmbedding(summaryId: string, embedding: number[]): void {
    this.sql.exec('UPDATE summaries SET embedding = ? WHERE id = ?', this.sealVec(embedding, 'sum.vec'), summaryId);
  }

  /** Add a model tag to an existing observation (no-op if already tagged). */
  tagObservation(observationId: string, modelId: string): void {
    this.sql.exec('INSERT OR IGNORE INTO observation_tags (observation_id, model_id) VALUES (?, ?)', observationId, modelId);
  }

  /** Observation ids that still need an embedding (for backfill / seeding). */
  idsMissingEmbedding(limit = 500): Array<{ id: string; text: string }> {
    return (this.sql
      .exec('SELECT id, text FROM observations WHERE embedding IS NULL ORDER BY timestamp ASC LIMIT ?', limit)
      .toArray() as Array<{ id: string; text: unknown }>).map(r => ({ id: r.id, text: this.open(r.text, 'obs.text') }));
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
  /**
   * Search the raw imported conversations (docs/IMPORT.md), the last resort under notes and
   * summaries: the best chunks above `minSim`, newest first among equals.
   */
  searchImportChunks(query: number[], limit = 2, minSim = 0.55): Array<{ text: string; at: number; source: string; sim: number }> {
    const q = normalizeVec(query);
    const rows = this.sql.exec<{ text: ArrayBuffer | string; at: number; source: string; embedding: ArrayBuffer | null }>('SELECT text, at, source, embedding FROM import_chunks WHERE embedding IS NOT NULL').toArray();
    return rows
      .map((r) => ({ r, sim: dot(q, this.openVec(r.embedding as ArrayBuffer, 'import.vec')) }))
      .filter((x) => x.sim >= minSim)
      .sort((a, b) => b.sim - a.sim || b.r.at - a.r.at)
      .slice(0, limit)
      .map(({ r, sim }) => ({ text: this.open(r.text, 'import.chunk'), at: r.at, source: r.source, sim }));
  }

  searchObservations(query: number[], limit = 20, timeWeight = 0.3, includeSummaries = true, agent?: string, summaryBoost = 0): ObservationMatch[] {
    const q = normalizeVec(query);
    const now = Date.now();
    const score = (v: ArrayBuffer, ts: number, field: Field) => {
      const sim = dot(q, this.openVec(v, field)); // both unit-length → cosine similarity
      return (1 - sim) * (1 - timeWeight) + computeTimePenalty(ts, now) * timeWeight;
    };
    // Another agent's self is out of reach: its notes are skipped, and so are
    // its summaries (self isn't summarized any more, but a self model can hold
    // summaries from before, like self:coder's).
    const vis = this.visibleTo(agent);
    const obs = this.sql
      .exec(`SELECT o.id, o.text, o.timestamp, o.tz, o.agent, o.embedding FROM observations o WHERE o.embedding IS NOT NULL AND ${vis.where}`, ...vis.args)
      .toArray() as Array<{ id: string; text: unknown; timestamp: number; tz: string | null; agent: string | null; embedding: ArrayBuffer }>;
    // Score first and open only the texts that make the cut: a sealed text costs a decryption.
    const scored: Array<ObservationMatch & { raw?: unknown; field?: Field }> = obs.map(r => ({ id: r.id, text: '', raw: r.text, field: 'obs.text' as const, timestamp: r.timestamp, tz: r.tz, agent: r.agent, score: score(r.embedding, r.timestamp, 'obs.vec'), kind: 'observation' as const }));

    if (includeSummaries) {
      // Arcs, not just receipts: summaries are searchable too. Recency uses the
      // summary's end timestamp — the newest material it covers.
      const sums = this.sql
        .exec(`SELECT s.id, s.text, s.tier, s.start_timestamp, s.end_timestamp, s.obs_count, s.embedding FROM summaries s JOIN models m ON m.id = s.model_id
               WHERE s.embedding IS NOT NULL${agent ? ' AND NOT (m.self_agent IS NOT NULL AND m.self_agent != ?)' : ''}`, ...(agent ? [agent] : []))
        .toArray() as Array<{ id: string; text: unknown; tier: number; start_timestamp: number; end_timestamp: number; obs_count: number | null; embedding: ArrayBuffer }>;
      for (const s of sums) {
        scored.push({ id: s.id, text: '', raw: s.text, field: 'sum.text', timestamp: s.end_timestamp, score: score(s.embedding, s.end_timestamp, 'sum.vec') * (1 - summaryBoost), kind: 'summary', tier: s.tier, startTimestamp: s.start_timestamp, obsCount: s.obs_count ?? 0 });
      }
    }
    scored.sort((a, b) => a.score - b.score);
    return scored.slice(0, limit).map(({ raw, field, ...m }) => ({ ...m, text: this.open(raw, field!) }));
  }

  /** Prefix-match dedup against observations from the last 24h. */
  private hasSimilarRecentObservation(text: string): boolean {
    const cutoff = Date.now() - DEDUP_WINDOW_MS;
    const prefix = text.substring(0, DEDUP_PREFIX_CHARS).toLowerCase().trim();
    const recent = this.sql
      .exec('SELECT text FROM observations WHERE timestamp >= ? ORDER BY timestamp DESC', cutoff)
      .toArray() as Array<{ text: unknown }>;
    return recent.some(o => this.open(o.text, 'obs.text').substring(0, DEDUP_PREFIX_CHARS).toLowerCase().trim() === prefix);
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
    return rows.map(this.obsRow);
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
    return cover.map(this.sumRow);
  }

  /** Every summary of a model, all tiers, whether or not rolled up. For export and stats. */
  listAllSummariesForModel(modelId: string): SummaryRow[] {
    const rows = this.sql.exec(
      `SELECT id, tier, text, start_timestamp, end_timestamp, source_count, obs_count, source_chars FROM summaries WHERE model_id = ? ORDER BY tier ASC, start_timestamp ASC`,
      modelId,
    ).toArray() as Array<Record<string, unknown>>;
    return rows.map(this.sumRow);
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
    return rows.map(this.obsRow);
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
    return rows.map(this.sumRow);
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
      summaries.push(...rows.map(r => ({ ...this.sumRow(r), covered: true })));
    }
    // Mid-rebuild: the old summaries for the stretch the new ones haven't reached yet.
    const newEnd = cover.reduce((mx, s) => Math.max(mx, s.endTimestamp), 0);
    const old = this.sql.exec(
      `SELECT id, tier, text, start_timestamp, end_timestamp, source_count, obs_count, source_chars
       FROM old_summaries WHERE model_id = ? AND end_timestamp > ? ORDER BY start_timestamp ASC`,
      modelId, newEnd,
    ).toArray() as Array<Record<string, unknown>>;
    summaries.push(...old.map(this.sumRow));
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
      observations.push(...rows.map(r => ({ ...this.obsRow(r), covered: true })));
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
    let blob: Uint8Array | ArrayBuffer | null = null;
    if (!this.getConfig('synth_stub')) {
      try { blob = this.sealVec(await this.embed(s.text), 'sum.vec'); }
      catch (e) { console.error('[insertSummary] embed failed, storing without vector:', e); }
    }
    const stats = this.computeSourceStats(sources);
    this.sql.exec(
      'INSERT INTO summaries (id, model_id, tier, text, start_timestamp, end_timestamp, source_count, obs_count, source_chars, is_dirty, embedding) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)',
      id, modelId, s.tier, this.seal(s.text, 'sum.text'), s.startTimestamp, s.endTimestamp, s.sourceCount, stats.obsCount, stats.sourceChars, blob,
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
      // Lengths of the opened texts: a sealed value's byte length isn't its length in characters.
      const texts = this.sql.exec(`SELECT text FROM observations WHERE id IN (${placeholders(obsIds.length)})`, ...obsIds).toArray() as Array<{ text: unknown }>;
      obsCount += texts.length;
      for (const t of texts) sourceChars += this.open(t.text, 'obs.text').length;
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
    return row ? this.modelRow(row) : undefined;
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
    if (this.isWhole(modelId)) return { tier0: 0, rollups: 0, remaining: false };
    const maxCalls = opts.maxCalls ?? Number.POSITIVE_INFINITY;
    const result: AdvanceResult = { tier0: 0, rollups: 0, remaining: false };
    const model = this.getModelById(modelId);
    if (!model || isAgentWritten(model.name)) return result;
    let calls = 0;
    // Each summary also gets the earlier summaries the reader will already have read (the cover
    // entries that end before it starts), so it writes what its window adds. 'plain' turns it off.
    const withContext = this.getConfig('synth_prompt') !== 'plain';
    const contextBefore = (start: number, exclude: string[] = []) => withContext
      ? pickContext(this.listSummariesForModel(modelId).filter(s => s.endTimestamp <= start && !exclude.includes(s.id)))
      : undefined;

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
          const job = buildRollupJob(model, children, this.getTimezone(), contextBefore(Math.min(...children.map(c => c.startTimestamp)), children.map(c => c.id)));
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
      const job = buildTier0Job(model, batch, this.getTimezone(), contextBefore(Math.min(...batch.map(o => o.timestamp))));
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
  async advanceAll(opts: { maxCalls?: number; model?: string; perModelCalls?: number; concurrency?: number } = {}): Promise<{ models: number; tier0: number; rollups: number; remaining: boolean; perModel: Record<string, AdvanceResult & { error?: string }> }> {
    const models = opts.model ? [this.getModel(opts.model)].filter((m): m is ModelRow => !!m) : this.listModels(true);
    let budget = opts.maxCalls ?? Number.POSITIVE_INFINITY;
    const out = { models: models.length, tier0: 0, rollups: 0, remaining: false, perModel: {} as Record<string, AdvanceResult & { error?: string }> };
    const one = async (m: ModelRow, maxCalls: number) => {
      try {
        const r = await this.advancePyramid(m.id, { maxCalls });
        out.tier0 += r.tier0; out.rollups += r.rollups;
        out.remaining = out.remaining || r.remaining;
        out.perModel[m.name] = r;
        // This model's new pyramid is done: the old summaries a rebuild kept can go.
        if (!r.remaining && !this.advancing.has(m.id)) this.sql.exec('DELETE FROM old_summaries WHERE model_id = ?', m.id);
        return r.tier0 + r.rollups;
      } catch (e) {
        console.error(`[advanceAll] ${m.name} failed:`, e);
        out.perModel[m.name] = { tier0: 0, rollups: 0, remaining: true, error: String(e) };
        out.remaining = true;
        return 0;
      }
    };
    if (opts.concurrency && opts.concurrency > 1) {
      // Models are independent: run up to `concurrency` at once, each up to perModelCalls calls.
      const queue = [...models];
      const per = opts.perModelCalls ?? 4;
      await Promise.all(Array.from({ length: Math.min(opts.concurrency, queue.length) }, async () => {
        for (let m = queue.shift(); m; m = queue.shift()) await one(m, per);
      }));
      return out;
    }
    for (const m of models) {
      if (budget <= 0) { out.remaining = true; break; }
      budget -= await one(m, budget);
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
      `SELECT o.id, o.text, o.timestamp, o.source, o.tz, o.agent FROM observations o WHERE ${vis.where} AND o.source != 'rewrite' ORDER BY o.timestamp DESC, o.rowid DESC LIMIT ?`,
      ...vis.args, limit,
    ).toArray() as Array<Record<string, unknown>>;
    return rows.map(this.obsRow);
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
      out.push({ name, total, observations: rows.map(this.obsRow) });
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
    return rows.map(this.obsRow);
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
    return rows.map(this.obsRow);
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
    this.sql.exec('UPDATE models SET name = ? WHERE id = ?', this.nameKey(newName), m.id);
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
    const blob = embedding ? this.sealVec(embedding, 'obs.vec') : null;
    const now = Date.now();
    this.sql.exec('INSERT INTO observations (id, text, timestamp, source, embedding, recorded_at) VALUES (?, ?, ?, ?, ?, ?)', id, this.seal(synthesis, 'obs.text'), now, 'fold', blob, now);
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

  getStats(): { models: number; observations: number; summaries: number; embedded: number; summariesEmbedded: number; embeddingDim: number; encrypted: boolean; plainValues: number; observationSize: SizeStats; summarySize: SizeStats; perModel: ModelStats[] } {
    // Blob byte length / 4 (Float32) = vector dimension. Lets a migration check
    // distinguish old 1536-dim (OpenAI) data from new 1024-dim (bge-m3).
    const dimRow = this.sql.exec('SELECT LENGTH(embedding) AS b FROM observations WHERE embedding IS NOT NULL LIMIT 1').toArray()[0] as { b: number } | undefined;
    return {
      models: this.sql.exec('SELECT COUNT(*) AS c FROM models WHERE archived = 0').one().c as number,
      observations: this.sql.exec('SELECT COUNT(*) AS c FROM observations').one().c as number,
      summaries: this.sql.exec('SELECT COUNT(*) AS c FROM summaries').one().c as number,
      embedded: this.sql.exec('SELECT COUNT(*) AS c FROM observations WHERE embedding IS NOT NULL').one().c as number,
      summariesEmbedded: this.sql.exec('SELECT COUNT(*) AS c FROM summaries WHERE embedding IS NOT NULL').one().c as number,
      embeddingDim: dimRow ? (dimRow.b % 4 === 0 ? dimRow.b : dimRow.b - SEAL_OVERHEAD) / 4 : 0,
      encrypted: this.isEncrypted(),
      plainValues: this.plainValueCount(),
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
              (SELECT COALESCE(SUM(${textLen('o.text')}), 0) FROM observation_tags t JOIN observations o ON o.id = t.observation_id WHERE t.model_id = m.id) AS obs_chars,
              (SELECT MIN(o.timestamp) FROM observation_tags t JOIN observations o ON o.id = t.observation_id WHERE t.model_id = m.id) AS earliest,
              (SELECT MAX(o.timestamp) FROM observation_tags t JOIN observations o ON o.id = t.observation_id WHERE t.model_id = m.id) AS latest,
              (SELECT COUNT(*) FROM summaries s WHERE s.model_id = m.id) AS sums,
              (SELECT COALESCE(SUM(${textLen('s.text')}), 0) FROM summaries s WHERE s.model_id = m.id) AS sum_chars,
              (SELECT COALESCE(MAX(s.tier), -1) FROM summaries s WHERE s.model_id = m.id) AS top_tier,
              (SELECT COUNT(*) FROM observation_tags t WHERE t.model_id = m.id AND NOT EXISTS (
                 SELECT 1 FROM summary_sources ss JOIN summaries s ON s.id = ss.summary_id
                 WHERE ss.source_type = 'observation' AND ss.source_id = t.observation_id AND s.model_id = m.id)) AS unsummarized,
              (SELECT COALESCE(SUM(${textLen('o.text')}), 0) FROM observation_tags t JOIN observations o ON o.id = t.observation_id
                 WHERE t.model_id = m.id AND NOT EXISTS (
                 SELECT 1 FROM summary_sources ss JOIN summaries s ON s.id = ss.summary_id
                 WHERE ss.source_type = 'observation' AND ss.source_id = o.id AND s.model_id = m.id)) AS tail_chars,
              (SELECT COUNT(*) FROM summaries s WHERE s.model_id = m.id AND NOT EXISTS (
                 SELECT 1 FROM summary_sources up WHERE up.source_type = 'summary' AND up.source_id = s.id)) AS cover_count,
              (SELECT COALESCE(SUM(${textLen('s.text')}), 0) FROM summaries s WHERE s.model_id = m.id AND NOT EXISTS (
                 SELECT 1 FROM summary_sources up WHERE up.source_type = 'summary' AND up.source_id = s.id)) AS cover_chars
       FROM models m
       ORDER BY obs DESC`,
    ).toArray() as Array<{ id: string; name: string; is_seed: number; archived: number; created_at: number; obs: number; obs_chars: number; earliest: number | null; latest: number | null; sums: number; sum_chars: number; top_tier: number; unsummarized: number; tail_chars: number; cover_count: number; cover_chars: number }>;
    return rows.map(r => ({
      name: this.openName(r.name),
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
    if (this.isWhole(modelId)) {
      const w = this.wholeView(modelId);
      return { viewSummaries: 0, viewObservations: w.notes.length + (w.rewrite ? 1 : 0), viewChars: w.chars, viewTokens: Math.round(w.chars / 4) };
    }
    const v = this.listViewForModel(modelId);
    const chars = v.summaries.reduce((n, s) => n + s.text.length, 0) + v.observations.reduce((n, o) => n + o.text.length, 0);
    return { viewSummaries: v.summaries.length, viewObservations: v.observations.length, viewChars: chars, viewTokens: Math.round(chars / 4) };
  }

  /** Text-length distribution for a table with a `text` column. Tokens are a chars/4 estimate. */
  private sizeStats(table: 'observations' | 'summaries'): SizeStats {
    const lens = (this.sql.exec(`SELECT ${textLen('text')} AS n FROM ${table} ORDER BY n`).toArray() as Array<{ n: number }>).map(r => r.n);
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
      .map(r => ({ id: r.id, text: this.open(r.text, 'portrait.text'), why: this.open(r.why, 'portrait.why'), createdAt: r.created_at }));
  }

  /** Store a new version as the current portrait. */
  saveSelfPortrait(text: string, why: string, agent: string = DEFAULT_AGENT): number {
    const row = this.sql.exec('INSERT INTO self_portrait (text, why, created_at, agent) VALUES (?, ?, ?, ?) RETURNING id', this.seal(text, 'portrait.text'), this.seal(why, 'portrait.why'), Date.now(), agent).one() as { id: number };
    return row.id;
  }

  // ---------- Models kept whole ----------

  private wholeOn?: boolean;
  /**
   * Whether this pyramid can keep models whole yet (SKILLS_ALLOW). Decided here,
   * from the object's own id, so every way in (MCP, the apps' API) agrees and no
   * request can claim it. Off, nothing an agent sees mentions it.
   */
  wholeEnabled(): boolean {
    return (this.wholeOn ??= (this.env.SKILLS_ALLOW ?? '').split(',').map(s => s.trim()).filter(Boolean)
      .some(who => who === this.ctx.id.toString() || this.env.MEMORY_DO.idFromName(who).equals(this.ctx.id)));
  }

  isWhole(modelId: string): boolean {
    return this.wholeEnabled() && this.sql.exec('SELECT 1 FROM whole_models WHERE model_id = ?', modelId).toArray().length > 0;
  }

  /** Keep a model whole, or summarize it again. Notes, rewrites and existing summaries all stay in the store. */
  setWhole(modelId: string, whole: boolean): void {
    if (whole) this.sql.exec('INSERT OR IGNORE INTO whole_models (model_id) VALUES (?)', modelId);
    else this.sql.exec('DELETE FROM whole_models WHERE model_id = ?', modelId);
  }

  wholeView(modelId: string): WholeView {
    const w = this.sql.exec('SELECT rewrite_id, covers_until, rewritten_at FROM whole_models WHERE model_id = ?', modelId).toArray()[0] as { rewrite_id: string | null; covers_until: number; rewritten_at: number } | undefined;
    const until = w?.covers_until ?? 0, id = w?.rewrite_id ?? '';
    const cols = 'o.id, o.text, o.timestamp, o.source, o.tz, o.agent';
    const rewrite = id ? this.sql.exec(`SELECT ${cols} FROM observations o WHERE o.id = ?`, id).toArray()[0] as Record<string, unknown> | undefined : undefined;
    const notes = (this.sql.exec(
      `SELECT ${cols} FROM observations o JOIN observation_tags t ON t.observation_id = o.id
       WHERE t.model_id = ? AND COALESCE(o.recorded_at, o.timestamp) > ? AND o.id != ?
       ORDER BY o.timestamp ASC, o.rowid ASC`, modelId, until, id).toArray() as Array<Record<string, unknown>>).map(this.obsRow);
    const total = (this.sql.exec('SELECT COUNT(*) AS c FROM observation_tags WHERE model_id = ?', modelId).one() as { c: number }).c;
    const first = rewrite ? this.obsRow(rewrite) : undefined;
    return { rewrite: first, notes, replaced: first ? total - notes.length - 1 : 0, rewrittenAt: w?.rewritten_at ?? 0, chars: (first?.text.length ?? 0) + notes.reduce((n, o) => n + o.text.length, 0) };
  }

  /**
   * Replace what a whole model shows with one new note. It stands for the notes
   * recorded up to `asOf`, the moment the writer loaded the model: one another
   * conversation added since then was never read, so it stays in view.
   */
  rewriteModel(modelId: string, text: string, asOf: number, embedding?: number[], agent?: string, conversation?: string): { ok: boolean; reason?: string } {
    if (this.wholeView(modelId).rewrittenAt > asOf) return { ok: false, reason: 'It was rewritten after you loaded it.' };
    this.ctx.storage.transactionSync(() => this.insertRewrite(modelId, text, Date.now(), asOf, embedding, agent, conversation));
    return { ok: true };
  }

  private insertRewrite(modelId: string, text: string, at: number, coversUntil: number, embedding?: number[], agent?: string, conversation?: string): void {
    const id = crypto.randomUUID();
    this.sql.exec('INSERT INTO observations (id, text, timestamp, source, embedding, tz, agent, conversation, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, this.seal(text, 'obs.text'), at, 'rewrite', embedding ? this.sealVec(embedding, 'obs.vec') : null, this.getTimezone(), agent ?? null, conversation ?? null, at);
    this.sql.exec('INSERT INTO observation_tags (observation_id, model_id) VALUES (?, ?)', id, modelId);
    this.sql.exec(`INSERT INTO whole_models (model_id, rewrite_id, covers_until, rewritten_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(model_id) DO UPDATE SET rewrite_id = excluded.rewrite_id, covers_until = excluded.covers_until, rewritten_at = excluded.rewritten_at`, modelId, id, coversUntil, at);
  }

  /**
   * Skill pages (Dec 26, 2026, one day, one account) become first rewrites of
   * their models, once. The old table is left as it was, so the version that
   * used it can still be rolled back to.
   */
  private adoptSkillPages(): void {
    if (!this.wholeEnabled() || this.getConfig('skill_pages_adopted')) return;
    if (this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'skill_pages'").toArray().length === 0) return;
    const pages = this.sql.exec('SELECT model_id, text, agent, created_at FROM skill_pages WHERE id IN (SELECT MAX(id) FROM skill_pages GROUP BY model_id)')
      .toArray() as Array<{ model_id: string; text: string; agent: string; created_at: number }>;
    this.ctx.storage.transactionSync(() => {
      for (const p of pages) {
        const text = this.open(p.text, 'skill.text');
        if (text && !this.isWhole(p.model_id)) this.insertRewrite(p.model_id, text, p.created_at, p.created_at, undefined, p.agent);
      }
      this.setConfig('skill_pages_adopted', String(Date.now()));
    });
  }

  resetMemory(): { cleared: true } {
    this.sql.exec('DELETE FROM observation_tags');
    this.sql.exec('DELETE FROM observations');
    this.sql.exec('DELETE FROM summary_sources');
    this.sql.exec('DELETE FROM summaries');
    this.sql.exec('DELETE FROM old_summaries');
    this.sql.exec('DELETE FROM models');
    // The vault stays: a sealed pyramid never goes back to plain.
    this.sql.exec("DELETE FROM config WHERE key != 'vault'");
    this.sql.exec('DELETE FROM self_portrait');
    this.sql.exec('DELETE FROM whole_models');
    this.sql.exec('DROP TABLE IF EXISTS skill_pages');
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
