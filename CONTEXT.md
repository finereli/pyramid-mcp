# Linear context: a design spec

How an agent built on Pyramid keeps its working context. SPEC.md is the memory:
what's kept for good, shared by all of a person's agents. This is the context:
what one agent has in front of it, turn by turn, in one conversation. The first
user is Slow Reader's reading companion; the design is meant for any companion
that follows what a person takes in (a book in our reader, Kindle through the
Kindle patch, a podcast beside Spotify) and for agents like Claude Code coming
back to a project after a break.

Written 2026-11-30 from Eli's design in conversation. Where it comes from is at
the end.

## The rule

One timeline per conversation. Everything the agent meets enters it, with its
content, in the order the person and the agent met it. Time runs one way. The
further back something is, the more it is compressed; recent things stay whole.

Three things follow from that rule, and they're why it was chosen:

- **The agent's sense of time is right.** It knows what it learned when, and
  what it didn't know yet at a given point. It reads along with the person
  instead of holding a rewritten summary of the present.
- **Every turn can be reconstructed.** The context at turn N is what came before
  it in the log. When the person says "that reply was weird", we can see exactly
  what the agent had. That review loop is what made Slow Reader's companion good.
- **The prompt cache holds.** A context that only grows at its end never
  invalidates the cached part. Nothing is rewritten in place.

## Events

What enters the timeline, each with a time:

- **Input**: what the person is looking at or hearing, in full. A page of a book,
  a screen of Kindle, a stretch of a podcast. A page counts once it has stayed on
  screen a few seconds, so flicking through to find a passage doesn't flood the
  context. **Going back to an earlier page puts it in again, whole.** If the
  reader on page 100 goes back to page 50, page 50 is fresh and clear in their
  mind, so it should be in the agent's, not a summary from fifty pages ago. And a
  companion that only sees the screen (Kindle) can't do anything else anyway.
  The tokens are cheap next to the faithfulness.
- **Messages**: what the person says, and the agent's replies.
- **Notes**: what the person writes for themselves with no reply wanted.
- **Memory loads**: a model view from Pyramid (`load_model`), when the agent asks
  for one or when the conversation begins. A companion loads `user` and `self` at
  the start; everything else when the conversation turns to it.
- **Memory updates**: before each of the person's messages, the app asks Pyramid
  `load_model(name, since)` for every model the conversation has loaded (`since`
  being the "as of" stamp of the last load). Whatever comes back, if anything,
  goes in just before the message. Pyramid decides the form: a few new notes, or,
  past one summary batch, the whole current view (SPEC.md §6.1). Notes the agent
  wrote in this conversation never come back to it.
- **Recall results**: what a search during a reply returned.
- **Recorded**: a one-line marker when the agent records an observation
  ("noted: ..."), not the text. The agent knows it saved something; the content
  is in the memory if it ever needs it.

## Compression

Older stretches of the timeline are summarized in tiers, the further back the
coarser, so a long conversation over a long book fits and the recent past is
always verbatim.

- **Recent window, verbatim**: the last several exchanges and the input around
  them. The newest is what the agent follows most (in Slow Reader, the last four
  messages are its strongest example of how it talks).
- **Tiers behind it**: stretches of the timeline become summaries, and summaries
  combine into coarser ones, each labeled with its span. Inputs and messages are
  summarized together, as they happened ("we read the Foulon passage; he argued
  justice is violence aimed at de-escalation").
- **A ramp, not a cliff**: right after a coarse summary forms, the newest finer
  summary of each tier stays alongside it, so detail rises toward the present.
  (Both the Flutter app and the PWA learned this.)
- **Summaries are variable length**, written to keep what matters, labeled with
  how much they cover. Never fixed-size lines: forced shorthand cross-binds facts
  (the tree turned "we have terrible theory of mind" plus a remark about AI into
  "AI 'terrible ToM'").
- **Memory items compress like everything else**, except that a model view is
  superseded, not summarized: when a newer view of the same model arrives, the
  old one drops out of the prompt (it stays in the log). Summarizing Pyramid's
  summaries again would be compression of compression.
- What's dropped from the prompt is never lost: the log keeps every event, and
  Pyramid holds what mattered. The agent reaches older detail by recall.

## The prompt

In order, so the cache holds as long as possible:

1. Static instructions (who the agent is, why it's there, how to read the
   context). Never changes within a conversation.
2. The compressed past, oldest and coarsest first.
3. The recent window, verbatim.
4. The newest events and the person's message.

Cache marks go after the static part and at the end of the compressed past.
A new summary changes the compressed past, so it is added at a stable point (a
tier boundary), not continuously.

## Recording

The agent records after it replies, in a separate memory step, not inside the
reply: the reply isn't slowed, and the step can run on a cheaper model than the
conversation (Haiku 5.5 when the conversation is on Sonnet). The step sees what
the agent saw for the turn, plus the reply, plus Pyramid's instructions, and has
one tool, `record_observation`. A saved note runs the step at once.

Lessons from replaying 2,846 Slow Reader turns this way (Nov 2026):

- Placed in its own situation, a model writes good memories; asked to report on
  a conversation from outside, it writes reports, and embellishes.
- It records about two notes per turn. Dense, and right for a memory whose job
  is to give references into the latent space more than to be read.
- It needs to be told what it can't see (tools the replies had at the time), or
  it audits its own past against the present setup.
- "Self" is what the person showed it about the two of them: corrections,
  reactions, how they want it to talk. Not its own audit of its replies.

## Front ends

- **Slow Reader** (read.finereli.com): pages from the reader, messages, notes.
  Conversation id: reader and book.
- **The Kindle patch**: inputs are screens captured once the page settles, read
  by OCR; highlights from tinted words.
- **Podcasts**: inputs would be stretches of transcript as they play.
- **Claude Code and other MCP agents**: no input stream, but the memory half
  applies directly. Returning to a conversation, the agent calls
  `load_model(name, since)` for the models it had loaded and gets what changed.

## Open

- How many seconds make a page count.
- Recent-window size and tier sizes for the unified timeline. Starting points:
  the PWA's (text tier 0 = 1,500 chars, x5 per tier; conversation x6 per tier, 6
  messages verbatim).
- Whether memory updates and recall results show in the app, small and grey, or
  only in the log.

## Where it comes from

- **The Flutter app** (2025-26): page summaries in tiers of 1, 5, 25 and 125
  pages; chat summaries in tiers with the last 6 messages verbatim; the ramp for
  the conversation; one book, one log.
- **The PWA** (Nov 2026): summaries placed by character offset; the coarsest
  summary covering each point; the ramp for the text too; recaps; prompt caching
  with the page on screen in the last message.
- **The UniiChat tree** (Nov 24-28, 2026): one stream in viewing order, notes in
  the stream, zoom into raw text. Retired for fixed-size lines that cross-bound
  facts; the stream and the order were right.
- **Pyramid** (SPEC.md): variable-length tiered summaries per model, recall, and
  `load_model(since)`.
- Eli's decisions of 2026-11-30: one linear timeline instead of a rebuilt prefix;
  pages in again on every look; memory updates as events, with Pyramid choosing
  between new notes and a full view; conversation ids so an agent's own notes
  don't come back to it.
