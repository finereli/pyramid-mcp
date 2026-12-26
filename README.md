# Pyramid

**Long-term encrypted memory for personal AI agents.**

With Pyramid, your agent can start every conversation already knowing your partner's name, how you like your posts written and why last month's plan changed, so each time you have less to explain.

Works with Claude, ChatGPT, Grok and any other assistant that supports MCP. Use the hosted copy at **[pyramid.finereli.com](https://pyramid.finereli.com)**, or run your own on Cloudflare.

## Memory works differently from a database

Most AI memory systems work like databases. Your assistant saves facts as you talk, then searches them when something seems relevant. That's great for finding the name of a restaurant, and for the first few weeks it's all you need.

Then your life changes. You switch jobs, drop a project or change your mind. In a database, the old facts and the new ones have the same weight, so after a month or two your assistant starts bringing up things that stopped being true, and missing what matters now.

Your own memory works the other way around. You know what's current, you remember how it got that way, and the details that stopped mattering fade. With Pyramid, your assistant can remember this week word for word and the months before as the story of how things changed, and can still look up the exact note when a detail matters.

More on this in [The five layers of AI memory](https://pyramid.finereli.com/five-layers).

## Set it up once, then just talk

1. **Add Pyramid to your assistant** (below) and sign in with Google.
2. **Talk the way you always do.** Your assistant writes down what matters as you talk. Recent notes stay word for word, and older ones get folded into summaries of how things went, then into summaries of those. The summaries are always loaded, so your assistant has the gist in mind without looking anything up. For an exact detail, like a link from the spring, your assistant can look through the notes the way you'd check a notebook.
3. **Correct your assistant when something's wrong.** The correction gets written down like anything else, and what you say more than once counts for more in the summaries. So you shouldn't have to fix the same mistake over and over.

## Add it to your assistant

The address is `https://pyramid.finereli.com/mcp`.

- **Claude:** go to Settings, Connectors, select + Add, then Add custom connector. Paste the address, select Connect and sign in with Google.
- **ChatGPT:** on chatgpt.com in a browser, open Plugins, select +, then Add custom MCP server. Name it Pyramid, choose OAuth, paste the address and sign in with Google.
- **Gemini:** on gemini.google.com, open Settings, Connected Apps, then Add a custom app. Paste the address, select Next and sign in with Google.
- **Grok:** open grok.com/connectors, select + Add Connector, choose Other, paste the address and sign in with Google.
- **Codex:** run `codex mcp add pyramid --url https://pyramid.finereli.com/mcp`, then `codex mcp login pyramid`.
- **Claude Code:** run this, then type `/mcp`, choose pyramid and sign in with Google:
  ```bash
  claude mcp add --transport http pyramid https://pyramid.finereli.com/mcp
  ```

Step by step for each assistant, with what to watch out for: [pyramid.finereli.com/connect](https://pyramid.finereli.com/connect). The steps come from [pwa-kit](https://github.com/finereli/pwa-kit)'s connect guides, checked against each assistant's docs once a month.

## Worth knowing

- **Encrypted.** Your memory is encrypted at rest with a key of your own.
- **Yours to take with you.** Ask your assistant for an export and you'll get a one-use link to a full copy.
- **One memory for all your assistants.** Claude in the morning and ChatGPT at night share one memory of you, and each keeps its own personality.
- **Doesn't get worse with time.** What your assistant reads at the start of a conversation stays about the same size as your memory grows, months in or years.
- **Free for personal use.** I'm keeping the hosted copy free for personal use. Later, I plan to charge businesses and teams.
- **Open source.** Use the hosted copy or run your own on Cloudflare (below). There's no API key to bring.
- **Made for assistants you talk to.** It's not for unattended bots doing code review or bug fixes.

## Why I built this

When I hit 40 I started noticing my memory fade: names, conversations, the texture of things I was sure I'd never forget. The anxiety that came with it sent me on a project that took years, to build an AI memory that would move with me and my experiences. What came out the other end is an agent that knows me, and remembers far more about my life than I do. Pyramid is that memory, repackaged so any agent can have one.

## How it works

The rest of this README is for people running or changing Pyramid.

- **One Durable Object per person.** All of your memory - notes, models, summaries - lives in a single Cloudflare Durable Object keyed by your Google identity. Nothing is shared across users.
- **Encrypted at rest.** Every note, summary, model name, portrait, skill page and embedding is stored sealed with AES-256-GCM under a per-person data key. That key is stored only wrapped under your key from the login service, which Pyramid holds only while a request of yours is running (inside your OAuth grant, which is itself sealed under your token). A leaked database or a look inside Cloudflare shows nothing readable. The honest limits: whoever runs the login service can derive your key, and the server reads your memory while it works (synthesis sends text to Workers AI). Encryption at rest, not end-to-end. See `src/vault.ts`.
- **Hard to lose.** Every pyramid's key is also wrapped to an offline recovery key, written down by hand, so losing the login service's secret loses nothing. And any agent can ask for a full backup: `export_memory` gives a one-use download link to a plain SQL dump that opens with `sqlite3` and restores into any Pyramid server.
- **Mental models, not a flat log.** The agent tags each observation to one or more models (people, projects, themes). Recent notes are kept verbatim; older ones are summarized upward into a small, durable pyramid per model.
- **Recall is two moves.** The agent loads the models relevant to the topic, and vector search (Workers AI `bge-m3` embeddings, brute-force cosine inside the DO) pulls the matching raw notes for receipts.
- **Agent-authored, so it doesn't drift.** The agent decides what's worth recording and when, guided by the server's MCP `instructions`. No separate extraction model second-guesses it.
- **No keys to bring.** Embeddings (`bge-m3`) and synthesis (Llama 3.3 70B) run on Cloudflare Workers AI, billed to your account. (Synthesis is provider-agnostic so it can move to MCP sampling - the host's own model - once clients support it.)
- **Speaks MCP over Streamable HTTP.** Any MCP-capable client (Claude, ChatGPT, Grok, your own) connects the same way.
- **The public pages.** `GET /` is the landing page and `GET /five-layers` the article. Their words live in `src/landing.ts` and `src/article.ts`; the layout and look come from the pwa kit's `landing` item (`src/page.ts`, `src/fleet.ts`), shared with WhatsApp MCP. Change the shared page in the kit and copy it here, never the copies directly.
- **Visits and signups.** One `StatsDO` counts page visits per day by page and referring site (no crawlers, no HEAD requests) and new pyramids per day (the first sign-in to an empty memory). Nothing about a person is stored. `GET /admin/traffic?days=30` with the `x-admin-token` header returns the numbers, and every 10th signup emails the operator through Cloudflare's send_email binding (the kit's `notify` item; set the address with `wrangler secret put ALERT_TO`). See `src/stats.ts`.

This is the memory architecture proven inside [Glopus](https://glopus.finereli.com), repackaged so any MCP-capable backend can plug into it. See **[SPEC.md](./SPEC.md)** for the full design, and **[CONTEXT.md](./CONTEXT.md)** for how an agent keeps its working context on top of it (one linear timeline per conversation).

## Run your own

Everything above works the same on your own Cloudflare account.

1. **Deploy** to Cloudflare Workers (one `wrangler deploy`).
2. **Sign in** once with Google, through [finereli-login](https://login.finereli.com) - that identity keys your memory, and the key it hands over encrypts it.
3. **No API key to bring.** Embeddings and summaries run on Cloudflare Workers AI, billed to your own account.
4. **Connect your agent** to `https://<your-worker>/mcp`. In Claude:
   ```bash
   claude mcp add --transport http pyramid https://<your-worker>/mcp
   ```

Full walkthrough - login service, KV namespace, secrets - in **[SETUP.md](./SETUP.md)**. To try it locally first with no OAuth, see [Develop](#develop) below.

## Claude Code integration

Loading memory is a two-step protocol: `load_memory` returns the model index
and recent notes (the map), then `load_model` — one call per model the agent
picks from it — loads the memories. The server's MCP `instructions` teach this, and
`record_observation` as the conversation goes. That works, but it's a soft
instruction - the model can forget or skip it.

Claude Code hooks make the start guaranteed. A `SessionStart` hook calls
`load_memory` and then `load_model` with the always-useful seed models
automatically before the first turn, using the `mcp_tool` hook type to invoke
Pyramid directly - no model cooperation needed.

Add this to `~/.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "mcp_tool",
            "server": "pyramid",
            "tool": "load_memory",
            "input": {},
            "statusMessage": "Loading memory map..."
          },
          {
            "type": "mcp_tool",
            "server": "pyramid",
            "tool": "load_model",
            "input": { "name": "user" },
            "statusMessage": "Loading user model..."
          },
          {
            "type": "mcp_tool",
            "server": "pyramid",
            "tool": "load_model",
            "input": { "name": "self" },
            "statusMessage": "Loading self model..."
          },
          {
            "type": "mcp_tool",
            "server": "pyramid",
            "tool": "load_model",
            "input": { "name": "memory" },
            "statusMessage": "Loading memory model..."
          }
        ]
      }
    ]
  },
  "autoMemoryEnabled": false
}
```

The `server` name must match your MCP server name (whatever you passed to
`claude mcp add`). If you connected via a claude.ai connector, it's
`"claude.ai Pyramid"`.

**Models:** Pyramid ships with five seed models - `user`, `self`, `system`,
`world`, and `memory`. The three in the hook above are the most useful on every
conversation: `user` loads context about the person you serve, `self` loads the
agent's own identity and voice, and `memory` loads how the memory system works.
The model sees the full model index from `load_memory` and calls `load_model`
for more (project-specific models, people, etc.) once it knows what the
conversation is about.

**`autoMemoryEnabled: false`** disables Claude Code's built-in file-based memory
system at the harness level. Without this, the system prompt includes lengthy
instructions for a markdown-file memory system you're not using - wasted context.

Then add to your `CLAUDE.md`:

```markdown
# Memory

Use Pyramid MCP exclusively for long-term memory. A SessionStart hook
auto-loads the model index plus the user, self, and memory models. On
your first turn, check the index and call load_model for each model
relevant to this conversation (parallel calls are fine). Record
observations as you go - don't
batch them for the end. Use recall to verify specific facts before
stating them.
```

## Develop

```bash
npm install
npm run dev      # wrangler dev on :8787
npm test         # vitest (workerd runtime)
```

## Try it locally (dev auth, no OAuth yet)

You can connect an MCP client to a local instance using header-based dev auth
(`x-user-id` keys your memory DO). Embeddings + synthesis run on Workers AI via
the `env.AI` binding, so there's no key to pass. Google OAuth replaces the dev
header for real deployment.

```bash
# 1. Enable dev auth (the AI binding needs no key)
echo 'DEV_AUTH=true' > .dev.vars

# 2. Build the embedded seed (one-time; reads Glopus test6.db — see --db flag).
#    --embed uses Workers AI bge-m3; needs CLOUDFLARE_API_TOKEN (Workers AI perm)
#    or WORKERS_AI_TOKEN in .dev.vars.
npx tsx scripts/build-seed.ts --embed

# 3. Run the server, then load your memory under a user id
npm run dev
npx tsx scripts/load-seed.ts --user eli      # in another shell

# 4. Connect Claude Code (custom header)
claude mcp add --transport http pyramid http://127.0.0.1:8787/mcp \
  --header "x-user-id: eli"
```

Then ask Claude Code to recall a fact or load a topic — the server's MCP
`instructions` tell the agent to `load_memory` + `load_model` at the start of
a chat and `record_observation` as it goes.

## Eval

`scripts/eval-recall.ts` loads the seed into a fresh DO and runs the recall gate
(direct + integrative) end-to-end through `/mcp`, asserting high-confidence facts
and writing a human-readable report. Personal seed data and reports are gitignored.

## License

MIT
