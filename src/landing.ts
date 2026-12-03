/**
 * landing.ts - the page served at GET /.
 *
 * The shared design for the family of services (WhatsApp MCP, Pyramid):
 * white ground, Figtree in four sizes set far apart, one accent per product. Above the fold, before any persuasion, the reader learns what this
 * is, what's new and why it matters (headline, subhead, a chat window playing
 * one scene). Then before / after / how to start, a few facts worth knowing,
 * the button again, and what it pairs well with.
 *
 * The chat window follows the landing-animation skill: one scene, played once,
 * server-rendered empty state, reduced motion respected, paused off screen.
 */

const COPY = {
  title: 'Pyramid - Long-term encrypted AI memory for personal agents',
  description: 'Pyramid is long-term, encrypted memory for personal agents like Claude and ChatGPT. A new conversation feels like picking up with someone who knows you, not like a database lookup.',
  headline: 'Talk to an AI that remembers you like a friend does',
  subhead: 'Pyramid is long-term, encrypted memory for personal agents like Claude and ChatGPT. A new conversation feels like picking up with someone who knows you, not like a database lookup.',
  button: 'Add it to your assistant',
  window: { title: 'Assistant', empty: "Ask me anything. I remember what you've told me.", emptyQuiet: 'Memory by Pyramid, encrypted', placeholder: 'Message your assistant...' },
  scene: {
    q: 'Maya said yes to the trip!! Can you help me plan the first day?',
    status: 'Remembering Maya and the Lisbon trip...',
    found: 'Remembered Maya and the Lisbon trip',
    a: "That's great news. Last week you were worried she wouldn't get the time off. She's not a morning person, so maybe start slow: the market you wanted to see opens at ten, and that bakery near your rental is on the way.",
  },
  before: { h: 'Every chat starts from zero', p: [
    "You open a new chat to plan Friday dinner with your sister's family. Before you can ask anything, you're explaining it all again: who Dana is, that her son stopped eating meat, that the Thai place was too loud last time.",
    "You told ChatGPT half of this yesterday, and Claude the other half last month. All your assistant's built-in memory has is a note that you once asked about sourdough.",
  ] },
  after: { h: 'Pick up where you left off', p: [
    "You open a new chat and type \u201cDinner with Dana's lot on Friday, any ideas?\u201d Your assistant already knows about the vegetarian nephew and the loud Thai place, and remembers you wanted to try somewhere near the park.",
    "It's the same with Claude in the morning and ChatGPT at night: one long conversation that never starts over.",
  ] },
  bridge: { h: 'Set it up in a minute', steps: [
    { h: 'Add Pyramid to your assistant', p: 'Add this address as a connector (an MCP server) and sign in with Google.' },
    { h: 'Talk the way you always do', p: "Your assistant writes down what matters in its own words and files each note under the people, projects and themes in your life. Recent notes stay word for word; older ones get folded into summaries, so a few thousand words can carry months or years." },
    { h: 'Start any new conversation', p: "Your assistant reads what it remembers and what happened recently, and looks up the exact details only when it needs them. What it reads stays about the same size as your memory grows, so it doesn't get worse over time." },
  ] },
  worth: { h: 'Worth knowing', items: [
    { h: 'Encrypted', p: 'Your memory is encrypted at rest with a key of your own.' },
    { h: 'Yours to take with you', p: "Ask your assistant for an export and you'll get a one-use link to a full copy." },
    { h: 'Open source', p: "Use the hosted copy or run your own on Cloudflare. There's no API key to bring." },
    { h: 'Made for assistants you talk to', p: "Each assistant keeps its own personality over the one memory of you. It's not for unattended bots doing code review or bug fixes. I've been building it for years, through dozens of versions, and a handful of people use it every day." },
  ] },
  closing: 'Your next conversation can start where the last one ended.',
};

const MCP = 'https://pyramid.finereli.com/mcp';
const CLAUDE_CODE = `claude mcp add --transport http pyramid ${MCP}`;
const REPO = 'https://github.com/finereli/pyramid-mcp';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const pyramidIcon = '<svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true"><path d="M16 4 29 27H3Z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/><path d="M9.6 16h12.8M6.3 21.8h19.4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const sendIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
const checkIcon = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

const CSS = `
/* VOICE occasion, quiet: a product page for people who tinker with AI assistants
   IDEA the product working, shown before anything is claimed: one chat that remembers
   PICTURE the assistant window playing one scene, 40-50% of the first screen
   COLOUR white ground, near-black ink, one product accent (Pyramid: sand-gold) in flat bands
   TYPE Figtree 800 for display, Figtree 400 for text; four sizes, far apart
   LAYOUT laptop: headline and subhead left, window right; phone: headline, subhead, window, button */
:root { color-scheme: light dark;
  --bg: light-dark(#ffffff, #111110); --ink: light-dark(#14120f, #f3efe8); --muted: light-dark(#5e574d, #b3aa9c);
  --rule: light-dark(#e7e1d7, #2c2822); --band: light-dark(#fbf3e4, #1d1912); --accent: light-dark(#9a5a00, #f0a845);
  --accent-ink: light-dark(#ffffff, #1a1206); --mine: light-dark(#f6e4c4, #4a3612); --theirs: light-dark(#ffffff, #1a1815);
  --fog: light-dark(#f7f4ef, #191714); --code: light-dark(#f3eee6, #221f1a); --action: var(--accent); --action-ink: var(--accent-ink); }
:root[data-theme=light] { color-scheme: light; } :root[data-theme=dark] { color-scheme: dark; }
* { box-sizing: border-box; min-width: 0; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 400 19px/1.55 Figtree, ui-sans-serif, system-ui, sans-serif; overflow-x: clip; }
a { color: inherit; }
p { margin: 0 0 18px; max-width: 36rem; }
code { background: var(--code); border-radius: 6px; padding: 2px 7px; font: 0.82em ui-monospace, SFMono-Regular, Menlo, monospace; }
.wrap { max-width: 1180px; margin: 0 auto; padding-left: max(5vw, 16px, env(safe-area-inset-left, 0px)); padding-right: max(5vw, 16px, env(safe-area-inset-right, 0px)); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.muted { color: var(--muted); }

/* four sizes: display, section, body (19px), small (15px) */
h1 { font: 800 clamp(2.4rem, 8.4vw, 3.9rem)/1.03 Figtree, ui-sans-serif, system-ui, sans-serif; letter-spacing: -0.03em; margin: 0 0 18px; }
h2 { font: 800 clamp(1.8rem, 5vw, 2.7rem)/1.08 Figtree, ui-sans-serif, system-ui, sans-serif; letter-spacing: -0.025em; margin: 0 0 18px; }
h3 { font: 700 1.15rem/1.3 Figtree, ui-sans-serif, system-ui, sans-serif; margin: 0 0 6px; }
.small, .muted.alt, footer { font-size: 15px; }

.button { display: inline-block; font: 700 1.05rem/1 Figtree, ui-sans-serif, system-ui, sans-serif; padding: 17px 24px; border-radius: 12px; background: var(--accent); color: var(--accent-ink); text-decoration: none; }
.button:hover { filter: brightness(1.07); }
.ghost { display: inline-block; font: 700 1.05rem/1 Figtree, ui-sans-serif, system-ui, sans-serif; padding: 15px 20px; border-radius: 12px; border: 2px solid var(--rule); text-decoration: none; }
.ghost:hover { border-color: var(--ink); }
a:focus-visible, button:focus-visible { outline: 3px solid var(--ink); outline-offset: 3px; }

.top { display: flex; align-items: center; justify-content: space-between; padding-top: 18px; padding-bottom: 0; }
.brand { display: inline-flex; align-items: center; gap: 10px; text-decoration: none; font: 800 1.15rem/1 Figtree, ui-sans-serif, system-ui, sans-serif; }
.brand svg { display: block; color: var(--accent); }
.top a.small { text-decoration: none; color: var(--muted); }

.heroband { background: var(--band); }
.hero { display: grid; gap: 20px; padding-top: 22px; padding-bottom: 40px; grid-template-areas: "text" "window" "actions"; }
.hero-text { grid-area: text; } .window { grid-area: window; } .actions { grid-area: actions; }
.lede { font-size: 1.05rem; line-height: 1.5; margin: 0; color: var(--ink); }
@media (max-width: 600px) { .actions .ghost { display: none; } }
.actions { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
@media (min-width: 940px) {
  .hero { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); grid-template-areas: "text window" "actions window"; column-gap: 64px; row-gap: 28px; align-items: end; padding-top: 64px; padding-bottom: 80px; }
  .actions { align-self: start; }
  .lede { font-size: 1.3rem; }
}

/* The chat window. It is a picture of an assistant working, so none of it is announced; the caption says what it shows. */
.window { margin: 0; border-radius: 16px; background: var(--theirs); border: 1px solid var(--rule); box-shadow: 0 1px 1px rgba(0,0,0,.04), 0 20px 44px -14px rgba(20,33,43,.26); overflow: hidden; display: flex; flex-direction: column; height: 460px; }
@media (prefers-color-scheme: dark) { .window { box-shadow: 0 0 0 1px rgba(255,255,255,.05), 0 24px 60px -20px rgba(0,0,0,.7); } }
.titlebar { display: flex; align-items: center; gap: 7px; padding: 13px 14px; border-bottom: 1px solid var(--rule); }
.titlebar i { width: 11px; height: 11px; border-radius: 50%; background: #ff5f57; }
.titlebar i:nth-child(2) { background: #febc2e; }
.titlebar i:nth-child(3) { background: #28c840; }
.titlebar b { flex: 1; text-align: center; margin-right: 47px; font: 600 0.82rem/1 ui-sans-serif, system-ui, sans-serif; color: var(--muted); }
.empty { margin: auto; max-width: 20rem; text-align: center; display: grid; gap: 6px; color: var(--muted); transition: opacity .4s; }
.empty b { color: var(--ink); font-weight: 600; font-size: 1.05rem; line-height: 1.35; }
.empty.gone { opacity: 0; }
.thread { flex: 1; min-height: 0; padding: 22px 20px 12px; display: flex; flex-direction: column; gap: 18px; overflow: hidden; }
.msg { animation: rise .35s ease-out both; }
.msg.me { align-self: flex-end; max-width: 86%; background: var(--mine); border-radius: 18px 18px 4px 18px; padding: 10px 15px; }
.msg.ai { align-self: flex-start; max-width: 94%; }
.tool { display: inline-flex; align-items: center; gap: 9px; padding: 6px 13px 6px 10px; border: 1px solid var(--rule); border-radius: 999px; font-size: 0.85rem; color: var(--muted); margin-bottom: 10px; }
.tool .spin { width: 14px; height: 14px; border-radius: 50%; border: 2px solid var(--rule); border-top-color: var(--action); animation: spin .8s linear infinite; }
.tool .tick { color: var(--action); display: inline-flex; }
.answer { line-height: 1.55; }
.answer .w { animation: fade .25s ease-out both; }
.composer { display: flex; gap: 10px; align-items: center; padding: 12px 14px 14px; border-top: 1px solid var(--rule); }
.field { flex: 1; min-width: 0; height: 44px; display: flex; align-items: center; padding: 0 17px; border: 1.5px solid var(--rule); border-radius: 999px; background: var(--fog); font-size: 0.93rem; white-space: nowrap; overflow: hidden; }
.field .ph { color: var(--muted); }
.field.has .ph { display: none; }
.caret { width: 2px; height: 1.15em; margin-left: 1px; background: var(--ink); animation: blink 1s steps(2, start) infinite; visibility: hidden; }
.field.live .caret { visibility: visible; }
.send { flex: none; width: 44px; height: 44px; border-radius: 50%; border: 0; background: var(--rule); color: var(--muted); display: grid; place-items: center; transition: background .2s, color .2s, transform .15s; }
.send.on { background: var(--action); color: var(--action-ink); }
.send.press { transform: scale(.9); }
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes blink { to { visibility: hidden; } }
@keyframes rise { from { opacity: 0; transform: translateY(8px); } }
@keyframes fade { from { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .msg, .answer .w { animation: none; } .tool .spin { animation: none; } .caret { animation: none; } }


.window { height: 394px; box-shadow: 0 1px 1px rgba(0,0,0,.04), 0 18px 40px -16px rgba(60,40,10,.28); }
@media (min-width: 940px) { .window { height: 460px; } }
.thread { padding: 14px 14px 6px; gap: 10px; font-size: 15.5px; line-height: 1.45; }
@media (min-width: 940px) { .thread { font-size: 16.5px; padding: 20px 20px 10px; gap: 14px; } }
.empty b { font-size: 1.05rem; }
.composer { padding: 10px 12px 12px; }

.section { padding-top: clamp(56px, 8vw, 104px); }
.ba { display: grid; gap: 44px; }
@media (min-width: 940px) { .ba { grid-template-columns: 1fr 1fr; gap: 72px; } }
.ba .after h2 { color: var(--accent); }
.steps { list-style: none; padding: 0; margin: 8px 0 0; display: grid; gap: 36px; counter-reset: step; }
@media (min-width: 940px) { .steps { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 48px; } }
.steps > li { counter-increment: step; }
.steps > li::before { content: counter(step); display: grid; place-items: center; width: 44px; height: 44px; border-radius: 50%; background: var(--accent); color: var(--accent-ink); font: 800 1.2rem/1 Figtree, ui-sans-serif, system-ui, sans-serif; margin-bottom: 16px; }
.steps p { margin: 0 0 12px; }
.cmd { margin: 4px 0 10px; }
.cmd code { display: block; padding: 12px 14px; border-radius: 10px; font-size: 15px; overflow-wrap: anywhere; }
.steps .alt code { overflow-wrap: anywhere; }
.facts { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 28px; }
@media (min-width: 720px) { .facts { grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 56px; } }
.facts strong { display: block; font: 700 1.15rem/1.3 Figtree, ui-sans-serif, system-ui, sans-serif; margin-bottom: 4px; }
.closingband { background: var(--band); margin-top: clamp(56px, 8vw, 104px); }
.closing { padding-top: clamp(48px, 7vw, 88px); padding-bottom: clamp(48px, 7vw, 88px); display: grid; gap: 24px; justify-items: start; }
.closing h2 { margin: 0; max-width: 20ch; }
.pair-list { margin-top: 4px; display: grid; gap: 14px; max-width: 36rem; }
.pair { display: grid; gap: 4px; padding: 20px 22px; border: 2px solid var(--rule); border-radius: 16px; text-decoration: none; color: inherit; }
.pair:hover { border-color: var(--accent); }
.pair strong { font: 700 1.15rem/1.3 Figtree, ui-sans-serif, system-ui, sans-serif; }
footer { margin-top: clamp(64px, 9vw, 120px); padding-top: 24px; padding-bottom: 48px; border-top: 1px solid var(--rule); color: var(--muted); }
footer p { margin: 0; max-width: none; }
`;

function chatScript(): string {
  return `
(function () {
  var SCENE = ${JSON.stringify(COPY.scene)}, STATUS = ${JSON.stringify(COPY.scene.status)}, CHECK = ${JSON.stringify(checkIcon)};
  var $ = function (id) { return document.getElementById(id); };
  // ---- the chat ----
  var thread = $('thread'), typed = $('typed'), field = $('field'), send = $('send');
  if (!thread) return;
  var empty = $('empty');
  function el(cls, html) { var d = document.createElement('div'); d.className = cls; if (html) d.innerHTML = html; return d; }
  function esc(s) { return s.replace(/[&<>]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]; }); }
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    thread.innerHTML = '';
    thread.appendChild(el('msg me', esc(SCENE.q)));
    thread.appendChild(el('msg ai', '<div class="tool"><span class="tick">' + CHECK + '</span>' + esc(SCENE.found) + '</div><div class="answer">' + esc(SCENE.a) + '</div>'));
    return;
  }

  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var seen = true;
  if ('IntersectionObserver' in window) new IntersectionObserver(function (e) { seen = e[0].isIntersecting; }).observe(thread);
  // wait while the tab is hidden or the chat is off screen, so it doesn't run its clock for nobody
  var visible = function () { return new Promise(function (r) { (function check() { (!document.hidden && seen) ? r() : setTimeout(check, 300); })(); }); };
  var pause = function (ms) { return visible().then(function () { return sleep(ms); }); };

  async function play(s) {
    typed.textContent = ''; field.className = 'field live'; send.className = 'send';
    await pause(900);
    for (var i = 0; i < s.q.length; i++) {
      typed.textContent += s.q[i]; field.className = 'field live has'; send.className = 'send on';
      await pause(34 + Math.random() * 58 + (s.q[i] === ' ' ? 40 : 0));
    }
    await pause(520);
    send.className = 'send on press'; await pause(150);
    typed.textContent = ''; field.className = 'field'; send.className = 'send';
    empty.className = 'empty gone'; await pause(400); thread.removeChild(empty);
    thread.appendChild(el('msg me', esc(s.q)));
    await pause(650);
    var ai = el('msg ai'), tool = el('tool', '<span class="spin"></span><span class="t">' + esc(STATUS) + '</span>'), ans = el('answer');
    ai.appendChild(tool); ai.appendChild(ans); thread.appendChild(ai);
    await pause(2100);
    tool.innerHTML = '<span class="tick">' + CHECK + '</span>' + esc(s.found);
    await pause(350);
    var words = s.a.split(' ');
    for (var j = 0; j < words.length; j++) {
      var w = document.createElement('span'); w.className = 'w'; w.textContent = (j ? ' ' : '') + words[j]; ans.appendChild(w);
      await pause(55 + Math.random() * 45);
    }
  }
  play(SCENE);
})();`;
}

function page(): string {
  const c = COPY;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(c.title)}</title>
<meta name="description" content="${esc(c.description)}">
<meta property="og:title" content="${esc(c.title)}">
<meta property="og:description" content="${esc(c.description)}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Figtree:wght@400;700;800&display=swap" rel="stylesheet">
<style>${CSS}</style>
</head>
<body>
<main>
<div class="heroband">
<header class="wrap top">
  <a class="brand" href="/">${pyramidIcon}Pyramid</a>
  <a class="small" href="${REPO}" rel="noopener">GitHub</a>
</header>
<section class="wrap hero">
  <div class="hero-text">
    <h1>${esc(c.headline)}</h1>
    <p class="lede">${esc(c.subhead)}</p>
  </div>
  <figure class="window" aria-label="An example of an assistant using Pyramid">
    <div class="titlebar" aria-hidden="true"><i></i><i></i><i></i><b>${esc(c.window.title)}</b></div>
    <div class="thread" id="thread" aria-hidden="true">
      <div class="empty" id="empty"><b>${esc(c.window.empty)}</b><span>${esc(c.window.emptyQuiet)}</span></div>
    </div>
    <div class="composer" aria-hidden="true">
      <div class="field" id="field"><span id="typed"></span><span class="caret"></span><span class="ph">${esc(c.window.placeholder)}</span></div>
      <button class="send" id="send" type="button" tabindex="-1">${sendIcon}</button>
    </div>
    <figcaption class="sr">An example. In a new conversation, someone asks "${esc(c.scene.q)}", the assistant checks its memory and answers: ${esc(c.scene.a)}</figcaption>
  </figure>
  <div class="actions">
    <a class="button" href="#connect">${esc(c.button)}</a>
    <a class="ghost" href="${REPO}" rel="noopener">Open source</a>
  </div>
</section>
</div>

<section class="wrap section">
  <div class="ba">
    <div class="before"><h2>${esc(c.before.h)}</h2>${c.before.p.map((p) => `<p>${esc(p)}</p>`).join('')}</div>
    <div class="after"><h2>${esc(c.after.h)}</h2>${c.after.p.map((p) => `<p>${esc(p)}</p>`).join('')}</div>
  </div>
</section>

<section class="wrap section" id="connect">
  <h2>${esc(c.bridge.h)}</h2>
  <ol class="steps">
    ${c.bridge.steps.map((s, i) => `<li><h3>${esc(s.h)}</h3><p>${esc(s.p)}</p>${i === 0 ? `<div class="cmd"><code>${esc(MCP)}</code></div><p class="muted alt">In Claude Code, run <code>${esc(CLAUDE_CODE)}</code>, then type <code>/mcp</code>.</p>` : ''}</li>`).join('\n    ')}
  </ol>
</section>

<section class="wrap section">
  <h2>${esc(c.worth.h)}</h2>
  <ul class="facts">
    ${c.worth.items.map((w) => `<li><strong>${esc(w.h)}</strong>${esc(w.p)}</li>`).join('\n    ')}
  </ul>
</section>

<div class="closingband">
  <section class="wrap closing">
    <h2>${esc(c.closing)}</h2>
    <a class="button" href="#connect">${esc(c.button)}</a>
  </section>
</div>

<section class="wrap section" aria-labelledby="pairs-h">
  <h2 id="pairs-h">Pairs well with</h2>
  <div class="pair-list">
    <a class="pair" href="https://whatsapp.finereli.com" rel="noopener"><strong>WhatsApp MCP</strong><span class="muted">Connect ChatGPT, Claude or Grok to your WhatsApp.</span></a>
  </div>
</section>

<footer class="wrap">
  <p><a href="${REPO}">Source on GitHub</a>. <a href="${REPO}/blob/main/SETUP.md">Run your own</a>.</p>
</footer>
</main>
<script>${chatScript()}</script>
</body>
</html>`;
}

const LANDING_HTML = page();

export function landingResponse(): Response {
  return new Response(LANDING_HTML, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' },
  });
}
