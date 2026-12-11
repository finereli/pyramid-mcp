# Importing a conversation history

Status: in progress on branch `import-history`. Not deployed. Done: parsing (ChatGPT, Claude), selection, the job (`MemoryDO.stageImport`, `importStatus`, `alarm`), recall over the raw conversations. Next: the upload page and its sign-in, then a cost run.

## Why

The people Pyramid is for have used AI memory long enough to watch it break, so they arrive with months or years of conversations in another assistant. Without an import, Pyramid starts them from zero, which is the opposite of the promise. With one, Pyramid is the way to switch assistants and keep what the old one knew.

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

## Costs

To estimate before launch, by running Eli's own export (or a sample) through it:

- Characters in, notes out, and Workers AI cost per 100 conversations, for replay and for digest.
- The budget that keeps one import under a set cost (for example, a dollar), and what share of a heavy user's history that covers.

## Formats

- **ChatGPT** `conversations.json`: an array of conversations, each with `title`, `create_time` (seconds), and `mapping`, a tree of nodes whose `message` has `author.role`, `create_time` and `content.parts`. Follow `current_node` back to the root for the branch the person kept.
- **Claude** `conversations.json`: an array with `uuid`, `name`, `created_at` (ISO) and `chat_messages`, each with `sender` (`human` or `assistant`), `created_at` and `text` (or `content` blocks).
- **Gemini** (later): Google Takeout's My Activity for Gemini Apps, which records prompts and replies as activity entries.

## Open questions

- Which model for replay: Workers AI (Qwen) keeps it in one bill; Haiku was better in the Slow Reader replay. Decide after the cost run.
- How long the replay window is: 30 days to start.
- Whether to let the person's own agent do the replay instead (their subscription, no cost to us), with Pyramid only staging the conversations.
