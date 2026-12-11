# Roadmap

What's next for Pyramid, roughly in order. Ideas, not promises.

## Import your history

The people Pyramid is for have already used AI memory long enough to watch it break, so most of them arrive with months or years of history in another assistant. Bringing it in is the first thing they'll want.

- **A batch upload.** Upload a zip of your conversations (ChatGPT's data export, Claude's export, Gemini's Takeout, plus memory files such as CLAUDE.md), and Pyramid imports it into your own encrypted memory, ready to attach to any agent.
- **Reuse the Slow Reader backfill.** Slow Reader already replays past conversations through Qwen to write first-person observations (2,846 of them from 19 books, Nov 2026). The import is the same job with a different input.
- **Keep the original dates.** Each note needs the date its conversation happened, not the day of the import, so the summaries build up as if the months had happened in order. Otherwise every imported memory lands as "today" and the arcs that make long-term memory work are lost.
- **Cap it by size** to keep costs down: estimate the Workers AI cost per thousand conversations, then set a free limit and decide what happens above it.
- Then add a "Bring your history" item to the landing page.

## Switch to the new model, keep your memory

A marketing idea that the import makes possible. Every time a new model makes a splash (Gemini Neon is the current one), people want to try it, and trying it means leaving behind everything their old assistant knew. With Pyramid they don't have to: "Try the new model with everything your old one knew."

- Messaging or ads timed to each big release, and maybe a landing page per release ("Moving to Gemini? Bring your memory").
- Needs the import first, so people who haven't used Pyramid yet can bring their history in on the day they switch.

## Migration guides (programmatic SEO)

A guide for every popular switch, one page each: ChatGPT to Claude, Claude to Gemini, Grok to ChatGPT, and so on, for models and for agents. Each guide covers the real steps of moving, with a Pyramid step in the middle: import your conversations into Pyramid, then connect the new agent to Pyramid, and the new agent will know everything the old one did. People search for these when a new model makes a splash, which is the moment they're most ready to switch. Needs the import first.

## Other

- Let people delete their memory and account themselves (an MCP tool or a page), instead of asking.

- A Gemini tab's exact steps for adding a connector, checked against the app.
- Agents that grow: test whether agents notice when the present should change how they see the past (see the five layers article). Maybe regenerate the top tiers from the lower ones with the present as the lens.
