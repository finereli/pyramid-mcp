# Roadmap

What's next for Pyramid, roughly in order. Ideas, not promises.

## Import your history

The people Pyramid is for have already used AI memory long enough to watch it break, so most of them arrive with months or years of history in another assistant. Bringing it in is the first thing they'll want.

- **Upload a conversation history**, not a stream of `record_observation` calls: ChatGPT's data export (`conversations.json`), Claude's export, Gemini's Takeout, plus memory files such as CLAUDE.md.
- **Keep the original dates.** Notes need the date the conversation happened, not the day of the import, so the summaries build up as if the months had happened in order. Otherwise every imported memory lands as "today" and the arcs that make long-term memory work are lost.
- **Work out the costs first.** A heavy user's export can hold thousands of conversations. Reading them, writing dated notes and building the summaries all cost Workers AI time (or the person's own assistant, if their agent does the reading). Estimate the cost per thousand conversations, and decide what's free, what's capped and what's paid.
- Then add a "Bring your history" item to the landing page.

## Switch to the new model, keep your memory

A marketing idea that the import makes possible. Every time a new model makes a splash (Gemini Neon is the current one), people want to try it, and trying it means leaving behind everything their old assistant knew. With Pyramid they don't have to: "Try the new model with everything your old one knew."

- Messaging or ads timed to each big release, and maybe a landing page per release ("Moving to Gemini? Bring your memory").
- Needs the import first, so people who haven't used Pyramid yet can bring their history in on the day they switch.

## Other

- A Gemini tab's exact steps for adding a connector, checked against the app.
- Agents that grow: test whether agents notice when the present should change how they see the past (see the five layers article). Maybe regenerate the top tiers from the lower ones with the present as the lens.
