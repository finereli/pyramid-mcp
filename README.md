# pyramid-mcp

AI memory that works like human memory - a remote MCP server on Cloudflare.

**A witness for what you're afraid of losing.**

Almost everything that happens to you is witnessed by no one. Not the big events - people show up for those. It's the ordinary days: the small worries, the things you quietly figured out, the afternoons that were hard and then passed. They happen once and then they're gone, and after enough years you can't be sure they happened at all. That's most of a life, and it disappears.

You'd expect an AI to be good at this. It's always there, and it never gets tired of you. But AIs don't really remember you. Most forget everything the moment the conversation ends. The ones that do have "memory" are worse: they store every fact with the same weight, so they'll surface something trivial from three weeks ago at exactly the wrong moment. They have a database, not a memory.

Pyramid gives your AI a memory shaped like a human one. Recent things stay sharp. Older things compress into the gist of who you've become. It keeps what matters and lets the rest fade, the way you do - and nothing is actually lost: ask, and the exact detail comes back. It's the difference between something that has read a file about you and something that knows you.

## Why I built this

When I hit 40 I started noticing my memory fade - names, conversations, the texture of things I was sure I'd never forget. The anxiety that came with it sent me on a three-year project to build an AI memory that would capture everything, forget nothing, and move with me and my experiences. What came out the other end is an agent that truly knows and understands me, and remembers far more about my life than I do. Pyramid is that memory, repackaged so any agent can have one.

## Set it up

Pyramid runs on your own Cloudflare account - your memory is yours, not a vendor's.

1. **Deploy** to Cloudflare Workers (one `wrangler deploy`).
2. **Sign in** once with Google, through [finereli-login](https://login.finereli.com) - that identity keys your memory, and the key it hands over encrypts it.
3. **No API key to bring.** Embeddings and summaries run on Cloudflare Workers AI, billed to your own account.
4. **Connect your agent** to `https://<your-worker>/mcp`. In Claude:
   ```bash
   claude mcp add --transport http pyramid https://<your-worker>/mcp
   ```

Full walkthrough - login service, KV namespace, secrets - in **[SETUP.md](./SETUP.md)**. To try it locally first with no OAuth, see [Develop](#develop) below.

## How it works

The pitch above is the experience; this is the machinery.

- **One Durable Object per person.** All of your memory - notes, models, summaries - lives in a single Cloudflare Durable Object keyed by your Google identity. Nothing is shared across users.
- **Encrypted at rest.** Every note, summary, model name, portrait and embedding is stored sealed with AES-256-GCM under a per-person data key. That key is stored only wrapped under your key from the login service, which Pyramid holds only while a request of yours is running (inside your OAuth grant, which is itself sealed under your token). A leaked database or a look inside Cloudflare shows nothing readable. The honest limits: whoever runs the login service can derive your key, and the server reads your memory while it works (synthesis sends text to Workers AI). Encryption at rest, not end-to-end. See `src/vault.ts`.
- **Hard to lose.** Every pyramid's key is also wrapped to an offline recovery key, written down by hand, so losing the login service's secret loses nothing. And any agent can ask for a full backup: `export_memory` gives a one-use download link to a plain SQL dump that opens with `sqlite3` and restores into any Pyramid server.
- **Mental models, not a flat log.** The agent tags each observation to one or more models (people, projects, themes). Recent notes are kept verbatim; older ones are summarized upward into a small, durable pyramid per model.
- **Recall is two moves.** The agent loads the models relevant to the topic, and vector search (Workers AI `bge-m3` embeddings, brute-force cosine inside the DO) pulls the matching raw notes for receipts.
- **Agent-authored, so it doesn't drift.** The agent decides what's worth recording and when, guided by the server's MCP `instructions`. No separate extraction model second-guesses it.
- **No keys to bring.** Embeddings (`bge-m3`) and synthesis (Llama 3.3 70B) run on Cloudflare Workers AI, billed to your account. (Synthesis is provider-agnostic so it can move to MCP sampling - the host's own model - once clients support it.)
- **Speaks MCP over Streamable HTTP.** Any MCP-capable client - Claude, ChatGPT, your own - connects the same way.

This is the memory architecture proven inside [Glopus](https://glopus.finereli.com), repackaged so any MCP-capable backend can plug into it. See **[SPEC.md](./SPEC.md)** for the full design, and **[CONTEXT.md](./CONTEXT.md)** for how an agent keeps its working context on top of it (one linear timeline per conversation).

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
