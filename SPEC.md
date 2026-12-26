# Pyramid MCP — design spec

A portable, agent-authored memory system exposed as a remote MCP server on Cloudflare. It packages the memory architecture proven inside Glopus - agent-authored multi-tag observations, a per-model summary pyramid, and receipt-recovery recall - so any MCP-capable agent backend can plug into it.

This is the canonical spec and describes the system as it stands (August 2026). Roads not taken and the reasons are in the footnotes at the end; they are part of the record, not decoration.

## 1. What it is

> You tell the agent things. It decides what's worth remembering and which mental model(s) it belongs to. For each model it keeps recent notes verbatim and older notes summarized in layers. When you ask it something, it grabs the relevant models and looks at its notes - and digs into the raw record when it needs a specific fact.

The model for this is human memory. Recent events are clear and detailed. Older events are abstracted into a story. Specific old details that turn out to matter can still be retrieved, and when they are retrieved and used they are re-encoded fresh.

The same primitives as Glopus memory, minus the parts that required owning the conversation harness.[^stream]

## 2. Architecture

- **One Durable Object per authenticated principal** (`MemoryDO`), keyed by Google OAuth `sub`. A SQLite-backed DO is a full private *database*, so it holds *everything* for that user - models, observations, tags, summaries, provenance, embedding blobs, config. One DO = one person's memory; DOs serialize access, so there are no cross-conversation locking concerns. The cost is that a DO's SQLite has no external console; every question about the data is an endpoint (`/admin/stats`, `/admin/model`).[^do]
- **The MCP endpoint is hosted inside that same DO.** The Worker routes `POST /mcp` to the user's DO by principal; the DO answers MCP JSON-RPC directly. Stateless: each call routes by token; memory is global per user, so there is no session state.
- **Vectors live in the DO** - brute-force cosine in JS over pre-normalized blobs, for observations and summaries alike. Instant at the current scale (thousands of vectors per user), keeps 100% of a user's data in one object.[^vectorize]
- **Workers AI for embeddings and synthesis.** `bge-m3` (1024-dim) for vectors, Llama 3.3 70B (fp8-fast) for summaries, via the `env.AI` binding. No per-user keys; billed to the account.[^byok] The `synthesize()` signature is provider-agnostic so MCP sampling can replace it.
- **No cron.** Background work (pyramid growth, the defrag hint) is folded into the tool calls with bounded work per call, plus admin endpoints for bulk catch-up.[^cron]

## 3. Tenancy & auth

- Sign-in through finereli-login (login.finereli.com), fronted by `@cloudflare/workers-oauth-provider`. Authenticated Google `sub` → DO name (the same `sub` the earlier direct Google sign-in used, so no pyramid moved).
- **Encryption at rest (Dec 2026, `src/vault.ts`).** The login service hands this server the person's key for Pyramid (`/exchange` with `key: true, keyVersion: 2`: HKDF of its master secret, Pyramid's origin, the `sub`). A random data key per pyramid is stored only wrapped under it (`config.vault`). The person's key lives in the OAuth grant's props, which the provider seals under the grant's tokens, and reaches the DO in `x-pyramid-key` on each request; Slow Reader's calls get it from finereli-login's `KeyApi` binding, which allows `read.finereli.com -> Pyramid`. The DO keeps the opened vault in memory for 10 minutes after the last keyed request, so background synthesis can finish, and never writes it down. Sealed: observation and summary text and vectors, model names (deterministically, so `WHERE name = ?` and UNIQUE still work; it reveals only which rows share a name) and descriptions, portrait text and why. Plain: ids, timestamps, tags, provenance, counts, timezones, agent and conversation ids, and `models.self_agent` (which agent a self model belongs to, so visibility checks need no names). A plain pyramid is sealed in place, in one transaction with the vault record, the first time a key arrives; grants from before carry no key and get a 401, which sends clients through sign-in again. Recall decrypts every vector it scores (about 240 ms for 8,000 notes, against 60 ms plain) and opens only the texts it returns.
- **The crypto is the pwa kit's `vault/` item** (`src/vault.ts`, `src/recovery.ts`, `src/login-key.ts`, `scripts/recovery-key.ts`, `scripts/check-keys.ts`, vendored with their `pwa-kit` headers; `kit.py status` shows them `current`, the scripts `modified` only in their import path). Fix crypto in the kit first, then copy it here.
- **Two ways in, so no single loss is fatal (`src/recovery.ts`).** Each DEK is also wrapped to an offline recovery key (X25519, ECIES: ephemeral key, HKDF, AES-GCM). The Worker holds only the public half (`RECOVERY_PUBLIC_KEY`); the private half is 32 bytes written as 14 groups of 4 Crockford base32 characters (the last group a checksum), made by `scripts/recovery-key.ts` on the owner's own machine and copied by hand. Vaults made or opened after the key is set get the wrap; the record also keeps a check value (`"pyramid"` sealed under the DEK) so a recovered DEK can prove itself. `scripts/check-keys.ts` proves offline that both `KEY_SECRET_2` and the recovery key open a pyramid's record (from `/admin/sealed`). If the login secret is ever lost: recover each DEK with the recovery key (`--print-dek`) and `/admin/rekey` it under a key from the new secret.
- **Backups (`export_memory`, `src/dump.ts`).** The tool answers with a one-use link, good for 15 minutes, to a plain SQLite SQL dump of the whole pyramid: models, notes, tags, summaries, provenance, portraits, the timezone, and embeddings unless `vectors: false`. Nothing plain is stored meanwhile: the link's token carries the person's key sealed under itself (`config.export:<sha256(token)>`), and the dump is made as it streams. It opens with `sqlite3`; `/admin/import` loads it into an empty pyramid (inserts into memory tables only; the vault record never leaves) and seals it if a key is present.
- **What encryption costs the operator.** Anything that reads a pyramid needs its owner's key, which only comes with their requests. `/admin` refuses a sealed pyramid (except `/admin/sealed` and `/admin/reset`), even while the owner has it open. So backfills run as the owner (with their token), and a change to the pyramid algorithm rolls out lazily: summaries build in the background of the owner's own calls, as they always have, so a new version rebuilds a model's stale summaries when its owner next touches it.
- No conversation tracking. Memory is global across conversations per principal.
- A new user signing in creates a fresh DO seeded with the five base models. One user's data is physically isolated from another's.

## 3a. Agents and conversations

One pyramid per person, many agents (Nov 2026). Every model is shared except self: each agent keeps its own self model and self-portrait and can't see another's (src/agents.ts, AgentScope in src/mcp.ts). The agent is the MCP client's registered name, looked up at the OAuth callback (Claude clients are `coder`); for Eli's apps it is the audience of the finereli-login token on the PyramidApi entrypoint (read.finereli.com is `reader`).

A **conversation** is one continuous context on the agent's side. MCP clients get a session id at `initialize` (the `Mcp-Session-Id` header) and send it back; apps name theirs in `x-pyramid-conversation`. Notes remember their conversation so `load_model(since)` can leave out what the caller wrote itself (§6.1). Stateless: nothing is kept per session.

## 4. Data model

```
models            id, name, description, is_seed, archived, created_at, last_summarized_count (unused, kept)
observations      id, text, timestamp, source, embedding, tz, agent, conversation, recorded_at
self_portrait     id, text, why, created_at, agent
skill_pages       id, model_id, text, why, agent, created_at (every version kept; empty text = removed)
observation_tags  observation_id, model_id
summaries         id, model_id, tier, text, start_timestamp, end_timestamp, source_count, is_dirty (unused), embedding
summary_sources   summary_id, source_type ('observation' | 'summary'), source_id
config            key, value
```

- An **observation** is a short agent-authored note, tagged to one or more models. Observations are never edited or deleted by the system.[^dirty]
- **Time.** Timestamps are stored in UTC. Each observation also stores `tz`, the IANA timezone the user was in when it was recorded (the memory's current timezone, `config.timezone`, set with `set_timezone`; UTC until set). Every label, in summary prompts and in views, is rendered in local time: a note in its own zone, a summary window in the current one. Notes from before stamping fall back to the current zone. A note written at 00:30 in Skopje reads as that day, and a note written in Vancouver keeps Vancouver time after a move.
- **Who and when.** Since Nov 2026 each observation also stores the `agent` that wrote it, the `conversation` it came from (an MCP session id, or a name an app gives, like Slow Reader's reader-and-book), and `recorded_at`, when it arrived. `timestamp` is when it happened, which for an imported note is long before it arrived; "what changed since" goes by `recorded_at`. All three are NULL for older notes.
- A **model** is a mental model - a person, project, topic, or facet. The seed models `user`, `system`, `world`, `memory`, and each agent's own self model (`self:<agent>`, created on its first call and shown to it as `self`), are protected from archive and rename. See §3a.
- A **summary** is one node of a model's pyramid. `tier` is **depth**: 0 = built from observations, 1 = built from tier-0 summaries, and so on.[^tiername] `summary_sources` records exactly which observations (tier 0) or summaries (tier N+1) it was built from. A summary without sources is invalid and is deleted on DO start.[^legacy]

Derived sets, all per model and all by provenance:

- **unsummarized observations** - tagged to the model, not a `source_id` of any tier-0 summary of that model. The verbatim tail.
- **unrolled summaries at tier N** - the model's tier-N summaries not a `source_id` of any summary. Rollup candidates.
- **cover** - the model's summaries (any tier) not a `source_id` of any summary. Cover + tail partition the model's history exactly.[^coverts]

## 5. The pyramid

### 5.1 Invariants

1. **Every observation is summarized exactly once at tier 0** per model it is tagged to, through that model's lens, and that membership is recorded in `summary_sources`.
2. **Tier N+1 is built only from tier N.** A rollup never sees raw observations.
3. **Summaries are immutable.** New material creates new summaries; nothing rewrites old ones.
4. **No observation is dropped, truncated, or skipped before synthesis.** Batches are sized so everything fits.[^inputcap]
5. **Length comes from the prompt.** Every prompt states a target; `max_tokens` is a safety net at ~2.5x target and should not fire on a normal run.[^maxtokens]
6. **Every summary carries a start and an end timestamp**; prompts ask for date ranges on arcs and dates on discrete events.[^recency]
7. **The tiers are the record.** What the agent sees is shaped by rendering, never by discarding data from the store.
8. **Observations and summaries are both embedded and searchable.**

### 5.2 Growth

**Tier 0.** Take the model's unsummarized observations oldest first and cut them into batches. A batch closes at **10 observations** or **8,000 characters**, whichever comes first (the char rule is checked after adding, so a batch can exceed 8,000 by its last observation); a single oversize observation closes a batch by itself. Ties on timestamp break by insertion order, so batching is deterministic. The trailing partial batch stays verbatim until it fills. No time rule.[^timebatch] Each batch becomes one tier-0 summary with a provenance row per observation, `start/end` = min/max timestamp, `source_count` = batch size.

**Tier N+1.** When a model has **5 unrolled tier-N summaries**, the oldest 5 become one tier-N+1 summary with provenance rows of type `summary`. Repeat upward until no tier has 5. Rollups are checked after every tier-0 batch, not only after the whole backlog, so the cover stays narrow while a model catches up. Input is bounded by construction. Fan-in 5 makes the pyramid wide rather than tall, which suits large context windows.[^fanin]

**Length.** Soft targets: tier 0 ~600 chars, tier 1 ~800, tier 2 ~1,000, tier 3+ ~1,200. Ceiling `max_tokens = target × 2.5 / 3.5`. Actual lengths are visible in `/admin/stats` and `memory_stats`; tuning is a process (see Roadmap).

**Trigger.** `record_observation` calls `advancePyramid` in the background for every model it tagged; `load_model` calls it for the model it loads. Each call does up to 4 LLM calls per model, so a request never waits on a long chain; a backlog catches up over a few interactions or all at once via `/admin/advance`. One advance per model runs at a time: a second caller awaits the running one and reports `remaining: true` with no work of its own. When there is nothing to do the cost is a handful of queries (the unsummarized scan loads observation text, so it is proportional to the tail - small once caught up).

**Embedding.** Every summary is embedded on insert; a failed embed is stored anyway and backfilled by `reembedBatch`, which covers observations and summaries.

**Failure.** A failed synthesis leaves the batch unsummarized and stops that run; the next trigger retries. Degenerate output (empty, a refusal, under 40 characters) is treated as a failure, not stored - summaries are immutable, so a bad one must never get in. There is no transaction across LLM calls; every intermediate state is valid. Recording never fails because synthesis failed. The surgical undo for a bad run that did get through is `/admin/unsummarize`.

### 5.3 Prompts

Two prompts (`pyramid.ts`), both lens-aware, both stating the target length, both asking for date ranges on arcs and dates on events, both forbidding preamble and generic closers, both with factual discipline (never invent a number, name, or date).

- **Tier 0:** compress these observations through this lens; the raw observations are preserved and searchable; every word must earn its place; keep the specifics that make a memory verifiable later; trace the arc with causal connective tissue.
- **Rollup:** compress these summaries already written through this lens; merge patterns across periods, consolidate repeats, keep what is distinct and load-bearing.

### 5.4 Parameters

| name | value | where |
|---|---|---|
| `TIER0_MAX_OBS` | 10 | pyramid.ts |
| `TIER0_MAX_CHARS` | 8,000 | pyramid.ts |
| `ROLLUP_FAN_IN` | 5 | pyramid.ts |
| target chars by tier | 600 / 800 / 1,000 / 1,200+ | pyramid.ts |
| ceiling | target × 2.5 / 3.5 tokens | pyramid.ts |
| request-path advance cap | 4 LLM calls per model per trigger | memory-do.ts |
| model view render budget | 16,000 chars | mcp.ts |
| model view tail | 15 newest unsummarized observations | mcp.ts |
| `RAMP_PER_TIER` | 2 newest covered summaries per tier below the top | mcp.ts |
| `RAMP_VERBATIM` | 5 newest observations always verbatim | mcp.ts |
| minimum accepted summary | 40 chars | memory-do.ts |
| recent notes cap | 6,000 chars | format.ts |
| recall limit | 15 | mcp.ts |

## 6. Reading

### 6.1 load_memory + load_model

Loading is a deliberate two-step protocol, and the agent **is** the router: it has the user message in its own context, so relevance inference stays with it, not with the memory.[^receipts]

**`load_memory` (no arguments)** returns the map, never the memories:

1. **Model index** - every active model with its description, its note count and the date of its newest note (`[12 obs · last 2026-07-14]`, or `[no notes yet]`). Descriptions are written once and drift; the date makes a stale one ("active", last note four months ago) visible without loading the model.
2. **Recent notes** - the newest observations across all models, verbatim, newest first, capped by characters, whether or not a pyramid has covered them. The cross-conversation continuity substitute.[^stream][^recent]

The response ends by saying so in-band: nothing is loaded yet - pick the relevant models and call `load_model`. That visible incompleteness is the mechanism: an index alone is a menu, and a menu demands a pick.

**`load_model(name)`** loads the full view of one named model — one call per model, matching the singular shape agents reach for (the sibling admin tools all take `name`; the earlier `models[]` array invited `{"name": ...}` calls that fell through to an unhelpful error). Agents load several models with parallel calls. The name is matched case-insensitively against the index; an unknown name returns an error with near-matches, never a silent fallback. The view: header and confidence meta (`[name · N obs · spans · latest]`), then the summaries oldest first, each labeled `[tier T · N obs · in→out chars · start–end]` — the observation count and char totals are **transitive** (raw observations behind the summary through all tiers, computed at insert from the sources' own stats, backfilled tier-ascending on DO start), so the label shows the compression ratio at a glance; direct source counts are useless above tier 0 (always the fan-in). Deeper compression tells the agent to verify specifics with `recall`, whose summary labels carry the same obs count. Then recent observations verbatim oldest first. What is shown is the **cover plus a resolution ramp**: the cover (summaries nothing has rolled up) partitions the history exactly, and on top of it the view adds the newest `RAMP_PER_TIER` (2) summaries at every tier below the top even though a higher tile already covers them, and always the newest `RAMP_VERBATIM` (5) observations raw even when a tier-0 covers them. Ramp rows are labeled ("finer view of a period summarized above", "also summarized above") so the overlap is explicit. Reading this oldest-first gives old arcs at high tiers and progressively finer recent material - a resolution gradient that does not depend on where the observation count happens to fall.[^ramp] A generous per-model render budget (16K chars) guards against a pathological model with fill-down priority: top tier always, then newest lower summaries, then newest observations; whatever it cuts is still in the store.

**`load_model(name, since)`** returns what changed since an earlier load. Every view ends with an "as of" stamp (ISO time); an agent coming back to a model later in a long conversation, or after a break, passes it as `since`. The answer is "no changes", or the new notes (newest first) when there are fewer than one summary batch (`TIER0_MAX_OBS` notes and `TIER0_MAX_CHARS` chars), or the full current view with a line saying how many notes are new, since past that point the pyramid has summarized them and the view is the shorter way to catch up. Notes from the calling conversation are left out; notes the agent can't see (another agent's self) too. This is the primitive behind a linear context (CONTEXT.md): an agent's context only grows at the end, and updates arrive as events in order instead of rewriting what was loaded.

**Skill pages** (Dec 2026). Any model except self can have one: how to do a kind of work, written by the agents with `edit_skill` and never by the summarizer. A method can't be left to compression: a summary of notes about a method keeps the project news and loses the steps. `load_model` shows the page first, word for word, and the index marks the model `[skill]`; notes and summaries are unchanged underneath. There is no separate type of model, so a model becomes a skill when its page is written and stops when the page is emptied. Pages are shared across agents, like the models they belong to. With `since`, an edited page comes back whole.

They are being tried on named pyramids first: `SKILLS_ALLOW` (a secret, comma-separated Google ids or MemoryDO ids) says which. Everywhere else the tool isn't listed, the instructions don't mention it, and every view is as it was.

The known risk is that rules get added and never retired. The 6,000-character cap makes a new rule compete for room, but an agent at the cap can still squeeze the wording instead of cutting. The next thing to try, by hand first, is rewriting a page from the notes without looking at the old one, and showing the person what was dropped.

Self has a portrait the agent writes itself (`edit_self`), not a summary.[^portrait] Sizing: at 500 observations a model's cover is ~2 tier-2 + ≤4 tier-1 + ≤4 tier-0 + the tail, roughly 15K chars / 4K tokens; a five-model load is ~20K tokens. Fine for a 1M-token model.

Conversation start is driven by the MCP server `instructions` field (call `load_memory` first, then `load_model` once per relevant model; record as you go; the confidence-metadata legend). A Claude Code `SessionStart` hook makes it guaranteed (README).

### 6.2 recall

Brute-force cosine over observations and summaries, blended with a 30-day-half-life recency penalty (summaries use their end timestamp). The blend is light by default (recency 0.05; summaries favoured by 0.1) and both are arguments to recall: at the original 0.3, notes older than a few weeks could never outrank recent ones (found 2026-11-30, after the Slow Reader backfill: 0 of 15 results before November for queries about June books, 15 of 15 on topic at 0.05). Results labeled: observations `[date]`, summaries `[start–end · summary tier T]`. Observations are receipts, summaries are arcs. The agent synthesizes; recall returns raw.

### 6.3 Retrospective significance

A bottom-up pyramid cannot know at tier-0 time which detail will matter later. Handled without machinery: the raw observation stays in the store and embedded; `recall` finds it (and the summary that abstracted it) when the present makes it relevant; and rehearsal closes the loop - when the agent reconstructs an old fact that turned out to matter, it records a fresh observation restating it, re-encoding it at the top of the pyramid. The instructions nudge this. Tier prompts carry forward load-bearing specifics rather than only the arc.

## 7. Tool surface (MCP)

- `record_observation(text, models[])` - multi-tag, agent-authored, prefix-dedup within 24h. Rejects unknown model names. Triggers background pyramid growth; returns a **defrag hint** when the model index fragments (too many sparse models).
- `create_model(name, description)` - upsert by name. `update_model_description`, `rename_model`, `archive_model` - maintenance; seeds protected. `fold(source, into, synthesis)` - record a synthesis observation into the target, archive the source.
- `load_memory()` - §6.1; the map: model index + recent notes, no arguments.
- `load_model(name, since?)` - §6.1; one model's view, stamped "as of"; with `since`, what changed (new notes or the full view). Also triggers background growth for the loaded model.
- `edit_self(old_text, new_text, why)` - the agent's own portrait, by exact-quote replacement.
- `edit_skill(model, old_text, new_text, why)` - a model's skill page, edited the same way (§6.1).
- `set_timezone(timezone)` - the user's current IANA zone.
- `recall(query, recency?, summaries?)` - §6.2, with the weights as arguments.
- Not tools: `pyramid/changes` (JSON-RPC, for apps) returns what other agents recorded since a time on given models; the **PyramidApi** entrypoint (src/api.ts) speaks the same JSON-RPC to Eli's apps over a service binding, authorized by the person's finereli-login token; admin routes (`/admin/*`, `x-admin-token`) seed with original timestamps, re-embed, advance, inspect.
- `export_memory(vectors?)` - §3: a one-use, 15-minute link to a plain SQL dump of the whole pyramid, for the owner's own backups.
- `memory_stats()` - counts, size distributions (chars and ~tokens), per-model rows including the unsummarized tail, top tier, and LOAD: what `load_model` would render for the model (cover + ramp + tail), measured on the real view.

Recording threshold, by instruction rather than quota: *"Anything you don't record will be forgotten, so note down anything you might even remotely need to remember."* Observations are agent-authored, so this stays curated.

## 8. Operations

Token-gated admin endpoints (`x-admin-token`), all taking `userId` (the Google `sub`; discoverable from the `grant:` keys in the OAuth KV). On a sealed pyramid they all answer 409 except `/admin/sealed` (whether it is sealed, and how many values are still plain: 0 after the migration) and `/admin/reset`:

- `/admin/stats` - the `memory_stats` data as JSON.
- `/admin/model {model}` - full export: model row, every summary with its sources, every observation, unsummarized ids. The verification tool.
- `/admin/advance {model?, maxCalls?}` - run `advancePyramid` for one or all models (archived included), bounded; returns counts, `remaining`, and per-model results including any synthesis error (the sweep continues past a failing model). Loop until `remaining` is false. Idempotent and resumable.
- `/admin/unsummarize {model, confirm}` - delete one model's summaries and provenance so its pyramid regrows from the observations (untouched). The undo for a bad synthesis run.
- `/admin/recall {query}`, `/admin/reembed {limit}`, `/admin/seed`, `/admin/reset {confirm}`.

`scripts/advance-prod.ts` drives `/admin/advance` to completion and then verifies exact-once provenance via `/admin/model`. `scripts/logs.sh` queries Workers observability.

### Migration from the time-window pyramid (Aug 2026)

Schema changes and cleanup run in the DO constructor on first touch after deploy: create `summary_sources`, add `summaries.embedding`, delete provenance-less summaries. The pyramid regrows from observations - incrementally through tool calls, or at once through `/admin/advance`. For the operator's DO (2,094 observations, 28 models): deploy, run `advance-prod.ts`, check `verify: OK`. Other users need nothing run.[^legacy]

## 9. Evaluation

- Unit (`test/pyramid.test.ts`): batch rules, rollup at 5, prompt contents and provenance ids, target/ceiling relations, stub synthesis, render budget priority.
- DO (`test/memory-do.test.ts`): exact-once provenance on 23/55/100-observation models, rollup builds only from summaries, tier 2 from tier 1 across separate runs (260 observations), rollups interleaved mid-backlog, immutability across repeated advances, `maxCalls` + `remaining` resume, once-per-model for multi-tagged observations, provenance mandatory, failed synthesis inserts nothing and resumes, degenerate output refused, in-flight guard under real overlap, `advanceAll` budget / archived models / per-model errors, `unsummarizeModel`, tail and recent-notes coverage by provenance, recall returns labeled summaries.
- MCP (`test/mcp.test.ts`): tools/list, record/recall shapes, load_memory (map only, protocol footer), load_model (views, case-insensitive names, near-match errors), `record_observation` → background advance → `load_model` renders cover label + tail and `load_memory` recent notes include the newest regardless of coverage, `memory_stats`.
- Arc-coverage (manual): for a model, sample facts from old observations; each must be in the cover or retrievable by `recall`. Run before and after prompt changes.
- Recall eval (`scripts/eval-recall.ts`): seed a DO with the Glopus carve, advance, run the integrative and direct suites.

## 10. Roadmap

- **Length monitoring as a process** - a periodic check (cron-like or every N `record_observation` calls) that flags tiers drifting past target. Measurement exists; the loop does not.
- **Portrait as a pure view** over the cover, if main-model token cost ever bites.[^portrait]
- **Synthesized `recent` model** (Glopus-style 14-day cross-model window).[^recent]
- **`recall` nudge** in the instructions, if frontier models turn out not to fill gaps unprompted.
- **MCP sampling for synthesis** once clients support it - the host's own model writes its own memory.
- **Dirty-flag repair** if observation edit/delete arrives.[^dirty]
- **Who is "I" in a shared memory** (Eli, 2026-11-30). With several agents writing one pyramid, first-person notes mislead: the reading companion got a coding session's "I built the epub with pandoc" as its own memory. Notes now carry who wrote them (" · by the coding agent"), which fixes the attribution but not the voice. Open: should notes outside self be written in the third person ("the coding agent built..."), or as facts with an author, keeping "I" for self only? And summaries: a tier summary over notes by three agents has no single "I" at all. Also what's confusion and what's useful: one agent knowing what another did is the point of sharing. To discuss before more agents (Glopus) join.
- **Multi-agent memory under one account** - built 2026-11-29 (src/agents.ts). Every model is shared except `self`: each agent keeps its own self model (`self:<agent>` in the store, shown to the agent as plain `self`) and self-portrait, and can't see another's. The agent is the MCP client's registered name, looked up at the OAuth callback and kept in the grant's props (Claude clients → `coder`, Glopus → `glopus`, anything else → its own slug). Grants from before carry no agent and are `coder`, the owner of the one self there was. Agent affinity for models, and agents reading each other's selves, are left for later.
- **Memory viewer** Worker gated by the same OAuth.
- **Make pyramid-mcp the canonical implementation.** `~/source/pyramid` is the older (~6 months) implementation of the same idea; pyramid-mcp has overtaken it (provenance pyramid, Workers AI, MCP surface, admin tooling). Decide what, if anything, from the old repo is worth carrying over, then retire it. Logged 2026-08-22, not scheduled.

## 11. Stack

Cloudflare Workers + Durable Objects (SQLite) + Workers AI. MCP JSON-RPC (Streamable HTTP, stateless) hosted in the per-user DO. `@cloudflare/workers-oauth-provider` for Google OAuth. Tests via `vitest` on the workerd runtime (`@cloudflare/vitest-pool-workers`); synthesis is stubbed in tests (`enableStubSynthesis`).

---

## Footnotes: roads not taken

[^stream]: **The message stream.** A pull-based MCP server can't own the conversation, so Glopus's verbatim short-term/cross-conversation pyramid (`short-term-pyramid.ts`) is out. Intra-conversation continuity is free (the live context window); cold start is covered by recent notes. The trade: continuity is coarser and curated. Accepted at the outset.

[^do]: **Durable Objects vs. D1/Postgres.** Per-user isolation without `user_id` columns, compute co-located with the vectors (recall does the dot products in-process), single-writer serialization for free, zero ops. The cost is no SQL console - hence the admin endpoints. For a per-user memory store this is the right trade.

[^vectorize]: **Vectorize for recall - not now.** Brute-force cosine over a few thousand blobs is instant and keeps everything in one object. Revisit only if it gets slow.

[^byok]: **Per-user BYOK - dropped (June 2026).** The original design had each user supply an OpenRouter/OpenAI key. Replaced by Workers AI (bge-m3 + Llama 3.3 70B) so recall and synthesis work the moment a user signs in, with no onboarding step. An A/B (`scripts/synth-ab.ts`) found the 70B model retained more verified factual detail than gpt-4o-mini, which is what a memory substrate needs. The embedding space changed from 1536-dim to 1024-dim, which forced a re-embed migration (`/admin/reembed`).

[^cron]: **Cron / background pipeline (Glopus) - not ported.** The MCP server has no process lifecycle to hang a cron on. Growth is folded into tool calls with bounded work per call and an in-process guard; admin endpoints exist for bulk catch-up.

[^dirty]: **Dirty-flag repair (Glopus) - not ported.** Glopus regenerates a summary in place when its sources change and propagates the flag upward. pyramid-mcp has no observation edit/delete path, so there is nothing to repair. `is_dirty` stays in the schema unused. Port the mechanism if edits arrive.

[^tiername]: **Renaming `tier` to `depth` - not done.** Semantics changed from age to depth; the name was kept to avoid touching the view format and every test for no behavioral gain. "Tier" reads fine as depth.

[^legacy]: **Legacy-summary handling - built, then removed (Aug 22, 2026).** A first cut kept pre-migration summaries (rows without `summary_sources`) visible per model until that model's first provenance-backed summary, then deleted them - about 40 lines of fallbacks in the cover, the tail, the advance loop, and stats. Removed: the only thing it bought was a few minutes of slightly thinner views between deploy and the operator's migration run, and for the one other user the affected models were mostly under 10 observations and correctly have no summaries at all under the new design. A provenance-less summary is simply invalid now and is deleted on DO start.

[^coverts]: **Hierarchical cover by timestamp (Glopus `getNonOverlappingSummaries`) - replaced by provenance.** Glopus computes the cover as "top tier in full, then lower tiers with end_timestamp beyond what's covered". With `summary_sources` the cover is exact - summaries that are not a source of any summary - with no timestamp arithmetic and no boundary edge cases. The same goes for the tail and for recent-notes coverage, which used `end_timestamp >= observation.timestamp` before.

[^inputcap]: **Time-window tiers with an input cap (the June 2026 design) - dropped.** Tiers were age bands (0-30d, 30-90d, 90-365d, 365d+), one summary per band, rebuilt from raw observations whenever a model gained 8. The view was always a few blocks with hard caps - but the synthesizer's input was capped at 14K chars newest-first, and on the live data 83% of observations (3,052 of 3,676 model-tagged slots) were never read by the LLM; since every rebuild started from raw observations, anything that aged past the cap was gone from the pyramid permanently. Also: full rebuild every 8 observations meant the agent saw a different past each time and three LLM calls were spent where one would do; tier boundaries were frozen at rebuild time. The instinct to bound the view was right; the bound belonged at render time, not at synthesis input. Replaced by depth tiers with provenance.

[^maxtokens]: **Hard `max_tokens` as the length mechanism - dropped.** Added because the 70B model ignored the soft target; but a tight cap truncates mid-sentence, which is worse than being long. Length now comes from the prompt; `max_tokens` is a safety net at 2.5x; measured lengths feed prompt tuning.

[^timebatch]: **Time-based tiers or batch closing - dropped.** Time-window tiers created high tiers for sparse models for no reason; a "close a tier-0 batch after 45 days" rule proposed during review has the same disease in miniature (tiny summaries for sparse models). Tiers compress data, not time; timestamps in the text carry the sense of time.

[^fanin]: **Larger fan-in or a depth cap - not now.** Fan-in 5 gives tier 1 at 50 observations, tier 2 at 250, tier 3 at 1,250 - wide, not tall, which suits large context windows. A depth cap (stop rolling up past tier 3) would keep the oldest material from over-compressing; not needed at current scale.

[^recency]: **Recency labels.** Glopus's portrait prompt files each summary at its `endTimestamp`, so a February-May tier-2 reads as "May". Real gap in both implementations; here every summary carries start and end, prompts ask for ranges on arcs and dates on events, and the view labels each summary with its range.

[^portrait]: **A portrait per model (Glopus) - dropped, roadmap.** Glopus synthesizes one narrative per model from the cover so the main model reads one block. The argument for it: only something that knows the focal point (the present reinterprets the past) can compress aggressively, and the tiers don't know it. True - but the main model reading the cover *is* that something, and it reasons about relevance better than the synthesis model and can call `recall` for gaps, which frontier models do unprompted. With 1M-token contexts the token saving doesn't pay for the indirection, and a portrait that included the tail would need regeneration on every observation. Reversed during review of the plan; a retrieval-augmented portrait went with it.

[^ramp]: **The cliff, and the ramp (from Angel).** Batches are anchored at each model's first observation and rollups fire at a fixed fan-in, so the non-overlapping cover collapses at a clean boundary: a model at 249 observations shows 4 tier-1 + 4 tier-0 + 9 raw, at 250 it shows one tier-2 summary and nothing else, at 251 that apex plus one note. The view oscillated with count, not importance - visible in the first post-migration stats, where `bizdev` loaded in 1.1K tokens and `yael` in 2.5K purely by phase. Angel's stream pyramid hit the same geometry and settled on render-time duplication: keep storage exact and immutable, and have the view top each tier up to its newest few tiles even when a coarser tile covers them. Adopted here with RAMP_PER_TIER = 2 (Angel uses a full complement of W; a full complement is the ceiling we'd see at the worst phase anyway) and RAMP_VERBATIM = 5. The alternative - lagging rollups so the cover itself keeps recent tiles - was rejected: it changes growth, leaves the apex cliff, and makes the store bend for the view. Recent notes had the same phase dependence (it showed only uncovered observations) and now simply shows the newest.

[^receipts]: **Single-call load_memory with receipt RAG - dropped (Aug 24, 2026).** The original read entry point took `topics[]`: an exact model-name match loaded that view, and every other topic was embedded and answered with observation-RAG "receipts". In practice agents passed request-derived topics, almost never hit a model name exactly, read the receipts as the answer, and stopped - the response looked complete, so the intended second call with real model names never happened and the pyramid views went unread. An auto-routing fix (tally the model tags of the retrieved receipts and load the winning models) was rejected on philosophy: it moves relevance inference into the memory, and the model is smart, the memory is stupid. The fix was structural instead - split the call so the first response is visibly non-terminal: `load_memory` returns only the map, `load_model` returns the views, `recall` keeps the deep dive.

[^recent]: **Synthesized `recent` model (Glopus) - roadmap.** Glopus keeps a 14-day cross-model window with its own pyramid and a recency-gradient prompt. pyramid-mcp's verbatim uncovered tail does the same job with no synthesis; revisit once the per-model pyramid has lived a while.

**Glopus, for the record** (measured on a May 2026 snapshot: 5,569 observations, 587 tier-0, 85 tier-1, 4 tier-2, 80 portraits). Its pyramid is structurally right - exact-once provenance, immutable summaries, dirty repair - but has no length target at any tier, so it compresses only ~2x per level (tier-0 avg 1,564 chars, tier-1 2,841, tier-2 7,279 with a 14K max, larger than its portraits at 3.6K avg); count-only batching lets ten long observations make a 40K-char prompt; and the portrait prompt buckets by end timestamp. Suggestions passed along, not acted on here: soft length targets with a safety ceiling per tier; close tier-0 batches on chars as well as count; present items by full range.
