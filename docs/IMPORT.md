# Importing a conversation history

Status (Dec 22): deployed to production on `main`, gated. Only the Google ids or emails in the `IMPORT_ALLOW` secret can import until `IMPORT_OPEN=true` (today: Eli's second Google account, for a full test). Done: parsing (ChatGPT, Claude), selection, the job (`MemoryDO.stageImport`, `importStatus`, `alarm`), Haiku 5.5 through OpenRouter writing the notes with each window seeing the memory as it stood (`src/import/llm.ts`, `importContext`), recall over the raw conversations, the import page (`/import`: sign-in, the Claude manifest, the zip opened in the browser, a one-screen summary, upload, progress with time left and a glimpse of what it's reading), the done card and email through Resend, and where you're moving from and to. Next: Eli's full test import on a real export, the fold pass if that run needs it, a cap, self-serve delete, then open it and un-draft the switching guide.

## Why

The people Pyramid is for have used AI memory long enough to watch it break, so they arrive with months or years of conversations in another assistant. Without an import, Pyramid starts them from zero, which is the opposite of the promise. With one, Pyramid is the way to switch assistants and keep what the old one knew.

## The plan (Dec 12, 2026): parked until a launch moment

What exists on this branch is the engine (parsing, selection, the job, recall over raw conversations) and two scripts (`import-preview.ts`, `import-run.ts`). The rest waits for a significant model release that gets people switching, so the import, the page and the announcement go out together. Build in this order:

1. **Notes in date order, with the memory as it stood.** Each window gets what a live agent would have at that point: the topic list, the latest notes and the newest summaries. Then corrections can show up ("earlier I noted X; now they say Y"), and topics arise one at a time, the way they do live. No topic planning up front. Imported notes will still be drier and more objective than live ones, because we can't recreate the conversation's own conditions (the model that had it, with the memory it had then). That's acceptable.
2. **A fold pass** every ~50 windows that merges topics that turned out to be the same.
3. **Haiku through OpenRouter** (`OPENROUTER_API_KEY` is in the Cloudflare Secrets Store), replacing Qwen: about a fifth of the price, and in the cost run Qwen misfiled notes under fresh topics, wrote long notes and broke JSON 1 time in 8. No Batch API: each window depends on the one before.
4. **The import page**, in this order:
   1. Sign in with Google.
   2. How to get your export, per assistant. Claude: Settings, Privacy, Export data, then the email with the manifest. ChatGPT: Settings, Data controls, Export, then one download link.
   3. Upload the manifest (Claude). The page lists the download links to use (mainly conversations), each good once, in your own browser.
   4. Upload the zips. The browser opens them and nothing is sent yet: how many conversations, from when to when, what fits the limit, and a way to leave any conversation out.
   5. What happens to your data, before the button: the conversations go to Pyramid and are read by Anthropic's model to write notes (under Anthropic's API terms, no training); the notes, and the original conversations if you keep them, are encrypted with your key; nothing else is kept; how to delete it.
   6. Import, with progress. The page can be closed.
   7. Done: connect your new assistant (the landing page's tabs).
5. **An email when it's done**, through Resend (`RESEND_API_KEY` in the Secrets Store). Cloudflare's send_email binding only reaches verified addresses, so it can't write to users.
6. **A cap** on imports until it's a paid feature (it costs us about $1 per full import on Haiku).
7. **Launch with the release:** the migration guide for that switch (the first of the programmatic SEO pages), the landing page's "Bring your history" item, and Show HN.

Later: existing memories (merging into months that already have summaries), Claude Code sessions as a source (on disk, so a local command, not an upload), Gemini Takeout.

## The page's script

`src/import/client.ts` runs in the browser and is bundled, with `parse.ts`, `select.ts`, `unzip.ts` and `manifest.ts`, into `src/import/client-bundle.ts` by `npm run build:import` (also part of `npm run deploy`). The bundle is committed so tests and typechecks work without a build step; rebuild it after changing any of those files. `unzip.ts` reads only the zip's directory and the conversations.json entry, so a multi-gigabyte ChatGPT export with images doesn't have to fit in memory. The sign-in keeps the person's key split between a secret in the cookie and the key sealed under it in KV (6 hours), so the page can reopen the memory on each visit, which also resumes a paused import.

## What the person does

1. Exports their history from the old assistant: ChatGPT (Settings, Data controls, Export), Claude (Settings, Privacy, Export data), later Gemini (Google Takeout).
2. Opens pyramid.finereli.com/import, signs in with Google, and picks the zip.
3. The page unzips it in the browser, finds the conversations, and shows what will be imported: the newest conversations that fit the limit, about three months for a heavy user.
4. They press Import. The page uploads only those conversations (text, no images) and shows progress.
5. They connect the new agent to Pyramid. It starts the first conversation already knowing them.

## Decisions

**It runs in the person's Durable Object, not a VM.** The work is a long list of model calls, almost all of it waiting on Workers AI rather than using CPU. A Durable Object can do that in steps with alarms: one conversation per step, as many steps as it takes, resumable after a restart. The parts that need more than a Worker are unzipping a large archive (a ChatGPT export with images can be gigabytes) and parsing it, and the browser does both. So nothing needs a container. If a later format can't be parsed in a browser, Cloudflare Containers is the fallback.

**The browser picks what to import.** It parses the export, sorts conversations newest first, and takes them until a character budget is used up, rather than failing on a big export. The server checks the budget again.

**Newer conversations are replayed, older ones are digested.** For the most recent weeks (the replay window), each conversation goes through the model turn by turn, the way it happened, with one memory step per exchange: "here's what was said, what's worth remembering?" That gives the detailed, dated notes recent memory needs. For older conversations the whole conversation goes to the model once, and it writes a few notes about it. Older memory becomes arcs and stories anyway, so one pass is enough there, and it costs a fraction. The Slow Reader backfill found that one-pass reports embellish, so the digest prompt asks for what was said and decided, quoted where possible, and nothing inferred.

**Every note keeps its original date.** The note's timestamp is the time of the exchange (replay) or of the conversation (digest), so the summaries build up as if the months had happened in order.

**The raw conversations stay, as a last resort for recall.** Each imported conversation is also kept, sealed like everything else, in chunks with embeddings. `recall` searches them after notes and summaries and labels hits as "from an imported conversation". That covers the detail a digest left out.

**Import into an empty memory (v1).** Summaries are built from each model's oldest unsummarized notes, so notes dated months back, added to a memory that already has summaries for those months, would land in the wrong place. A new user's memory is empty, and that's the migration case. The page refuses an import into a memory that already has summaries, until we handle merging.

**The person's key.** Everything stored is sealed, so the job needs the vault open while it writes. The vault opens with the keyed request that starts the import, and the job keeps it open in memory while it runs, the same way a request does; the key is never written down. If the Durable Object restarts (a deploy, a crash), the key is gone and the job pauses. It carries on the next time the vault opens: back on the import page, or when the person's agent uses Pyramid.

**Source and agent.** Imported notes are stored with `source: 'import:chatgpt'` (or claude) and no agent, so they belong to the shared memory, not to any one agent's self.

## Haiku sample (Dec 21, 2026)

`scripts/import-replay.ts` runs a whole import outside the Durable Object, windows in order with the memory built up as it goes, and writes every note to a report outside the repo. On 135K characters of one real Claude conversation (the Pyramid landing page work, split into 8 dated parts): 23 windows, 109 notes, 3 new topics, no failed answers, $0.028, 148 s. The notes were faithful and specific, quoted the person, and wrote down changes of plan. After asking for one thing per note in two to four sentences, the median note fell from 402 to 310 characters. At that rate a full 6M import is about $1.25 for the notes, and roughly an hour and a half of windows one after another.

## Costs

Measured on Dec 12, 2026 with `scripts/import-run.ts` (stats for any export; `--sample N` runs real conversations through the models and writes a report outside the repo).

**Prices.** Qwen 3.8 27B on Workers AI: $0.45 per million input tokens, $3.20 output. Haiku 5.5: $0.10 and $0.50, the same from Anthropic and on OpenRouter, and Anthropic's Batch API takes 50% off. bge-m3 embeddings: $0.0118 per million tokens, about a cent per import.

**Per million characters of conversation**, writing the notes: about $0.25 on Qwen (measured, 8-conversation sample), about $0.06 on Haiku and $0.03 with the Batch API (estimated from the same sample's tokens, plus 30% for Haiku's tokenizer). The summaries built afterwards add about $0.08 on Qwen (estimated from about 3 notes per 10K characters).

**The limit is 6M characters.** One heavy single-agent user's history: about 3.6M characters of claude.ai over almost three years (about 1M a month at its busiest), and about 4.4M of Claude Code in the three months still on disk. 6M is roughly a year of conversations worth remembering at that intensity: generous for one person with one agent, small for someone running many agents in parallel. A full 6M import costs about $2 on Qwen and $0.85 on Haiku, or about $0.30 with Haiku on the Batch API for the notes and summaries both. That's cheap per person but not free at scale, so imports need a cap on how many we allow until the import becomes a paid feature.

**What counts.** Only the visible text of messages: tool calls and results, thinking, attachments and compaction summaries are left out. For Claude Code, keeping only the person's messages and Claude's last reply per turn barely helps (4.1M against 4.4M), because the final replies are most of what Claude writes.

## Getting the export

Claude's export arrives as a manifest JSON listing one-time links, one per part (conversations, projects, artifacts, Claude Code cloud sessions, account metadata). Each link opens a claude.ai page that asks the person's logged-in session for a signed URL and then downloads; the first open spends the link. A Worker can't follow them, since that needs the person's claude.ai login. The person downloads the parts themselves, and only `conversations-000.zip` is needed for chat history. Later: accept the manifest on the import page and show which links to download and upload. Claude Code keeps sessions on disk only for a limited time, so most people have a few months of those at most.

## Formats

- **ChatGPT** `conversations.json`: an array of conversations, each with `title`, `create_time` (seconds), and `mapping`, a tree of nodes whose `message` has `author.role`, `create_time` and `content.parts`. Follow `current_node` back to the root for the branch the person kept.
- **Claude** `conversations.json`: an array with `uuid`, `name`, `created_at` (ISO) and `chat_messages`, each with `sender` (`human` or `assistant`), `created_at` and `text` (or `content` blocks).
- **Gemini** (later): Google Takeout's My Activity for Gemini Apps, which records prompts and replies as activity entries.

## Open questions

- Which model for replay: Haiku 5.5 costs about a quarter of Qwen and was better in the Slow Reader replay; with the Batch API it suits the import's alarm loop. Not yet compared on the same sample. In the Qwen sample, Qwen filed notes under topics it had just made when they didn't belong, wrote digest notes up to ~900 characters, and 1 of 8 answers didn't parse.
- How long the replay window is: 30 days to start.
- Whether to let the person's own agent do the replay instead (their subscription, no cost to us), with Pyramid only staging the conversations.
