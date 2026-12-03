/**
 * landing.ts — the human-facing page served at GET /.
 *
 * Leads with the promise on WhatsApp MCP's "Pairs well with" card (long-term
 * encrypted AI memory for personal agents), then the witness essay, how it
 * works, encryption and export, Eli's note, and the connect snippet.
 * Served from both the OAuth default handler (prod) and the dev handler (local).
 */

const LANDING_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pyramid - Long-term encrypted AI memory for personal agents</title>
<meta name="description" content="Long-term encrypted AI memory for personal agents. Add Pyramid to Claude, ChatGPT or Claude Code, and your assistant remembers you from one conversation to the next, for months or years.">
<style>
  :root {
    --bg: #0b0b0d; --panel: #141417; --text: #e7e5e2; --muted: #8c8a86;
    --line: #26262b; --accent: #cbb89d;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: var(--bg); color: var(--text);
    font: 16px/1.6 system-ui, -apple-system, sans-serif;
    -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility;
  }
  main { max-width: 40rem; margin: 0 auto; padding: 5.5rem 1.4rem 4rem; }
  .kicker {
    font-size: .72rem; letter-spacing: .18em; text-transform: uppercase;
    color: var(--muted); margin: 0 0 2.6rem;
  }
  .kicker b { color: var(--accent); font-weight: 600; }
  h1 {
    font: 400 1.95rem/1.3 Georgia, 'Times New Roman', serif;
    margin: 0 0 1.1rem; letter-spacing: -.01em;
  }
  .sub { font-size: 1.05rem; line-height: 1.65; color: #d6d3ce; margin: 0 0 1.6rem; }
  .actions { display: flex; flex-wrap: wrap; gap: .7rem; margin: 0 0 3.4rem; }
  .btn { display: inline-block; padding: .7rem 1.1rem; border-radius: 9px; background: var(--accent); color: #17140f; font: 600 .92rem/1 system-ui; border: 1px solid var(--accent); }
  .btn:hover { border-bottom-color: var(--accent); filter: brightness(1.06); }
  .btn.ghost { background: transparent; color: var(--text); border-color: var(--line); }
  .btn.ghost:hover { border-color: var(--muted); }
  .prose h2, .facts h2 { font: 400 1.3rem/1.35 Georgia, 'Times New Roman', serif; margin: 0 0 1rem; }
  .facts { margin: 3rem 0 0; padding: 1.8rem 0 0; border-top: 1px solid var(--line); }
  .facts h2 { margin-top: 2.2rem; }
  .facts h2:first-child { margin-top: 0; }
  .facts p, .facts li { color: #cfcdc9; font-size: 1rem; line-height: 1.65; }
  .facts p { margin: 0 0 1rem; }
  .facts ul { margin: 0; padding-left: 1.1rem; }
  .facts li { margin: 0 0 .7rem; }
  .prose p {
    font-family: Georgia, 'Times New Roman', serif;
    font-size: 1.09rem; line-height: 1.72; color: #dcdad6; margin: 0 0 1.3rem;
  }
  .story { margin: 3rem 0 0; padding: 1.6rem 0 0; border-top: 1px solid var(--line); }
  .label { font: 600 .72rem/1 system-ui; letter-spacing: .16em; text-transform: uppercase; color: var(--muted); margin: 0 0 1rem; }
  .story p { font-family: Georgia, serif; color: #cfcdc9; font-size: 1rem; line-height: 1.7; margin: 0; }
  .story .sig { color: var(--muted); font-style: italic; }
  .story .after { margin-top: 1rem; color: var(--muted); font-size: .95rem; }
  .agent { margin: 3.6rem 0 0; padding: 1.8rem 1.9rem; background: var(--panel); border: 1px solid var(--line); border-radius: 11px; }
  .agent h2 { font: 600 1rem/1 system-ui; margin: 0 0 .7rem; }
  .agent > p { color: var(--muted); font-size: .95rem; margin: 0 0 1.1rem; }
  pre { background: #0c0c0e; border: 1px solid var(--line); border-radius: 7px; padding: .85rem 1rem; overflow-x: auto; margin: 0 0 1.1rem; }
  code { font: .84rem/1.5 ui-monospace, 'SF Mono', Menlo, monospace; color: #d6d3ce; }
  ul.how { margin: 1.3rem 0 0; padding-left: 1.1rem; }
  ul.how li { color: var(--muted); font-size: .9rem; line-height: 1.55; margin: 0 0 .55rem; }
  a { color: var(--accent); text-decoration: none; border-bottom: 1px solid #514a3c; }
  a:hover { border-bottom-color: var(--accent); }
  footer { margin: 2.6rem 0 0; color: var(--muted); font-size: .82rem; text-align: center; line-height: 1.9; }
  footer a { color: var(--muted); border: none; text-decoration: underline; text-underline-offset: 2px; }
</style>
</head>
<body>
<main>
  <p class="kicker"><b>Pyramid</b></p>

  <h1>Long-term encrypted AI memory for personal agents.</h1>
  <p class="sub">Add Pyramid to Claude, ChatGPT, Claude Code or another assistant that works for you, and your assistant will remember you from one conversation to the next, for months or years. Your memory is stored encrypted, and you can take all of it out whenever you want.</p>
  <p class="actions"><a class="btn" href="#connect">Connect your assistant</a><a class="btn ghost" href="#how">How it works</a></p>

  <section class="prose">
    <h2>A witness for what you're afraid of losing</h2>
    <p>Almost everything that happens to you is witnessed by no one. Not the big events - people show up for those. It's the ordinary days: the small worries, the things you quietly figured out, the afternoons that were hard and then passed. They happen once and then they're gone, and after enough years you can't be sure they happened at all. That's most of a life, and it disappears.</p>
    <p>You'd expect an AI to be good at this. It's always there, and it never gets tired of you. But AIs don't really remember you. Most forget everything the moment the conversation ends. The ones that do have &ldquo;memory&rdquo; are worse: they store every fact with the same weight, so they'll bring up something trivial from three weeks ago at exactly the wrong moment. They have a database, not a memory.</p>
    <p>With Pyramid, your assistant remembers more the way you do. Recent things stay sharp, and older ones settle into the gist of who you've become. Nothing is actually lost: ask, and your assistant can find the exact detail. It's the difference between an assistant that has read a file about you and one that knows you.</p>
  </section>

  <section class="facts" id="how">
    <h2>How it works</h2>
    <ul>
      <li>As you talk, your assistant writes down what matters, in its own words, and files each note under the people, projects and themes in your life.</li>
      <li>Recent notes stay word for word. Older notes get folded into summaries, and those into broader summaries, so a few thousand words can carry months or years of a project.</li>
      <li>At the start of a conversation, your assistant reads a map of what your memory holds and what happened recently, then loads the topics that matter. It digs up exact notes or long arcs only when it needs them.</li>
    </ul>

    <h2>It doesn't get worse with time</h2>
    <p>What your assistant loads stays about the same size as your memory grows. For one person, a year of notes about their own life, about 1,300 notes and 730,000 characters, loads as about 14,000 characters.</p>

    <h2>Several assistants, one memory of you</h2>
    <p>You can connect more than one assistant to the same memory. Each one keeps its own personality and revises it over time.</p>

    <h2>Encrypted, and yours to take with you</h2>
    <p>Everything is stored encrypted at rest, with a key of your own.</p>
    <p>You can take everything out any time. Ask your assistant for an export and you'll get a one-use download link to a full copy, as a plain SQL file.</p>
    <p>Pyramid is open source. Use the hosted copy at pyramid.finereli.com, or run your own on Cloudflare. Embeddings and summaries run on Cloudflare Workers AI, so there's no API key to bring.</p>

    <h2>What it's for</h2>
    <p>Pyramid is built to make an assistant feel like it knows you, not to win recall benchmarks. It isn't meant for unattended work bots, like ones that review code or fix bugs.</p>
  </section>

  <section class="story">
    <p class="label">Why I built this</p>
    <p>When I hit 40 I started noticing my memory fade - names, conversations, the texture of things I was sure I'd never forget. I got anxious enough about it to start a three-year project to build a memory that captures everything, forgets nothing, and moves with me. What came out the other end is an agent that knows and understands me, and remembers far more about my life than I do. <span class="sig">- Eli</span></p>
    <p class="after">Pyramid has been through dozens of versions, and a handful of people use it every day.</p>
  </section>

  <section class="agent" id="connect">
    <h2>Connect your assistant</h2>
    <p>Pyramid is a remote MCP server. Add this address to your assistant and sign in with Google:</p>
    <pre><code>https://pyramid.finereli.com/mcp</code></pre>
    <p>In Claude Code:</p>
    <pre><code>claude mcp add --transport http pyramid https://pyramid.finereli.com/mcp</code></pre>
  </section>

  <footer>
    <a href="https://github.com/finereli/pyramid-mcp">Source on GitHub</a> &nbsp;&middot;&nbsp;
    <a href="https://github.com/finereli/pyramid-mcp/blob/main/SETUP.md">Run your own</a> &nbsp;&middot;&nbsp;
    the memory architecture behind <a href="https://glopus.finereli.com">Glopus</a>
  </footer>
</main>
</body>
</html>`;

export function landingResponse(): Response {
  return new Response(LANDING_HTML, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' },
  });
}
