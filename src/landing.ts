/**
 * landing.ts - the page served at GET /.
 *
 * The shared design for the family of services (WhatsApp MCP, Pyramid):
 * white ground, Figtree in four sizes set far apart, one accent per product. Above the fold, before any persuasion, the reader learns what this
 * is, what's new and why it matters (headline, subhead, a chat window playing
 * one scene). Then before / after / how to start, a few facts worth knowing,
 * the button again, and one more thing: the other products, each with the headline
 * and subhead from its own page.
 *
 * The chat window follows the landing-animation skill: one scene, played once,
 * server-rendered empty state, reduced motion respected, paused off screen.
 */

const COPY = {
  title: 'Pyramid - Long-term encrypted memory for your personal AI agent',
  description: 'Long-term encrypted memory for your personal AI agent, so it can remember you the way a friend would: this week in sharp detail, the months before as the story of how things unfolded.',
  headline: 'Long-term encrypted memory for your personal AI agent',
  subhead: "Add Pyramid so your agent can remember you the way a friend would: this week in sharp detail, the months before as the story of how things unfolded. It works with Claude, ChatGPT and any assistant that takes an MCP connector.",
  install: [
    { tab: 'Claude Code', how: 'Run this, then type /mcp and sign in with Google:', code: 'claude mcp add --transport http pyramid https://pyramid.finereli.com/mcp' },
    { tab: 'Claude', how: 'Settings, Connectors, Add custom connector. Paste this and sign in with Google:', code: 'https://pyramid.finereli.com/mcp' },
    { tab: 'ChatGPT', how: 'Settings, Connectors, add a custom MCP server (it may need developer mode). Paste this and sign in with Google:', code: 'https://pyramid.finereli.com/mcp' },
    { tab: 'Other', how: 'Add this as a remote MCP server or connector, then sign in with Google:', code: 'https://pyramid.finereli.com/mcp' },
  ],
  button: 'Add it to your assistant',
  window: { title: 'Claude', empty: 'How can I help you today?', placeholder: 'Reply to Claude...', connector: 'Pyramid' },
  scene: {
    q: 'Maya said yes to the trip!! Can you help me plan the first day?',
    a: "That's great news. Last week you were worried she wouldn't get the time off. She's not a morning person, so maybe start slow: the market you wanted to see opens at ten, and that bakery near your rental is on the way.",
  },
  before: { h: 'Every chat starts from zero', p: [
    "You open a new chat to plan the first day in Lisbon. Before you can ask anything, you're explaining it all again: that you're going with your partner, Maya, that she's not a morning person, which market you wanted to see.",
    "You told ChatGPT half of this yesterday, and Claude the other half last month. All your assistant's built-in memory has is a note that you once asked about sourdough.",
  ] },
  after: { h: 'Pick up where you left off', p: [
    "You type \u201cMaya said yes to the trip!\u201d Your assistant already knows who Maya is, that she's not a morning person, and which market you wanted to see.",
    "It knows how the last few months went, too: her new job took over the spring, the two of you kept putting the trip off, and last week you weren't sure she'd get the time off at all. So it answers like someone who was there the whole time.",
  ] },
  bridge: { h: 'Set it up once, then just talk', steps: [
    { h: 'Add Pyramid to your assistant', p: 'Add this address as a connector (an MCP server) and sign in with Google.' },
    { h: 'Talk the way you always do', p: "Your assistant writes down what matters in its own words. Recent notes stay word for word, and older ones get folded into summaries of how things went. The summaries are always loaded, so your assistant knows the gist without looking anything up, the way you do. When the details matter, it thinks back and finds the exact notes." },
    { h: 'Tell it when it gets something wrong', p: "The correction gets written down like anything else, and what you say more than once counts for more in the summaries. So a mistake you've corrected doesn't keep coming back, and the things you keep returning to stick." },
  ] },
  worth: { h: 'Worth knowing', items: [
    { h: 'Encrypted', p: 'Your memory is encrypted at rest with a key of your own.' },
    { h: 'Yours to take with you', p: "Ask your assistant for an export and you'll get a one-use link to a full copy." },
    { h: 'One memory for all your assistants', p: 'Claude in the morning and ChatGPT at night share one memory of you, and each keeps its own personality.' },
    { h: "Doesn't get worse with time", p: 'What your assistant reads at the start of a conversation stays about the same size as your memory grows, a year in or five.' },
    { h: 'Open source', p: "Use the hosted copy or run your own on Cloudflare. There's no API key to bring." },
    { h: 'Made for assistants you talk to', p: "It's not for unattended bots doing code review or bug fixes. I've been building it for years, through dozens of versions, and a handful of people use it every day." },
  ] },
  closing: 'Your next conversation can start where the last one ended.',
  more: { h: 'One more thing', p: 'Pyramid works really well with this too.' },
};

/** The other products, each with the headline and subhead from its own page. */
const PAIRS = [
  {
    name: 'WhatsApp MCP',
    url: 'https://whatsapp.finereli.com',
    color: 'light-dark(#128c4a, #3ccf7a)',
    headline: 'Read-only WhatsApp access for your personal AI agent',
    subhead: 'Ask Claude, ChatGPT or Grok what Dana said about Friday, or who sent the address. Nothing to install and nothing running on your laptop. Free, and encrypted at rest.',
    why: 'When your assistant reads your chats, it learns who the people in them are. With Pyramid, it still knows them in the next conversation.',
  },
];

const MCP = 'https://pyramid.finereli.com/mcp';
const CLAUDE_CODE = `claude mcp add --transport http pyramid ${MCP}`;
const REPO = 'https://github.com/finereli/pyramid-mcp';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const pyramidIcon = '<svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true"><path d="M16 4 29 27H3Z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/><path d="M9.6 16h12.8M6.3 21.8h19.4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
/** Brand marks (from simple-icons), so the picture reads as Pyramid inside the assistant people already use. */
const claudeMark = (size: number) => `<svg class="mark claude" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"/></svg>`;
const openaiMark = (size: number) => `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/></svg>`;
const TAB_MARKS: Record<string, string> = { 'Claude Code': claudeMark(15), Claude: claudeMark(15), ChatGPT: openaiMark(15) };
const sendIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
const arrowIcon = '<svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';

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
h1 { font: 800 clamp(2.3rem, 8.2vw, 3.3rem)/1.03 Figtree, ui-sans-serif, system-ui, sans-serif; letter-spacing: -0.03em; margin: 0 0 18px; }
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
.hero { display: grid; gap: 18px; padding-top: 20px; padding-bottom: 40px; grid-template-areas: "text" "install" "window"; }
.hero-text { grid-area: text; } .window { grid-area: window; } .install { grid-area: install; }
.lede { font-size: 1.05rem; line-height: 1.5; margin: 0; color: var(--ink); }

.actions { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
@media (min-width: 940px) {
  .hero { grid-template-columns: minmax(0, 1.08fr) minmax(0, 0.92fr); grid-template-areas: "text window" "install window"; column-gap: 64px; row-gap: 28px; align-items: end; padding-top: 64px; padding-bottom: 80px; }
  .install { align-self: start; }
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
.dots { display: flex; gap: 5px; padding: 10px 2px; }
.dots i { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); opacity: .35; animation: blink 1s infinite; }
.dots i:nth-child(2) { animation-delay: .15s; } .dots i:nth-child(3) { animation-delay: .3s; }
@keyframes blink { 50% { opacity: 1; } }

/* Inside the window it looks like Claude: its cream ground, serif replies, rounded input and orange mark. */
.window { --cl-bg: light-dark(#faf9f5, #262624); --cl-ink: light-dark(#141413, #f5f4ef); --cl-me: light-dark(#f0eee6, #141413); --cl-line: light-dark(#e8e5dc, #3a3935); --cl-orange: #d97757; background: var(--cl-bg); color: var(--cl-ink); border-color: var(--cl-line); }
.window .titlebar { border-bottom-color: var(--cl-line); }
.window .titlebar b { display: inline-flex; align-items: center; justify-content: center; gap: 6px; color: var(--cl-ink); }
.mark.claude { color: var(--cl-orange, #d97757); flex: none; }
.empty { color: var(--cl-ink); justify-items: center; gap: 12px; }
.empty b { font: 400 1.35rem/1.3 Georgia, 'Times New Roman', serif; }
.msg.me { background: var(--cl-me); color: var(--cl-ink); border-radius: 14px; }
.msg.ai .answer { font-family: Georgia, 'Times New Roman', serif; font-size: 1.04em; line-height: 1.6; }
.msg.ai > .mark { display: block; margin-top: 10px; }
.thinking { padding: 6px 0; } .thinking .mark { animation: pulse 1.1s ease-in-out infinite; }
@keyframes pulse { 50% { transform: scale(.82) rotate(20deg); opacity: .6; } }
.window .composer { border-top: 0; padding: 4px 12px 12px; }
.box { flex: 1; min-width: 0; border: 1px solid var(--cl-line); border-radius: 18px; background: light-dark(#ffffff, #30302e); padding: 10px 10px 8px 14px; box-shadow: 0 2px 8px -4px rgba(0,0,0,.12); }
.box .field { height: 26px; padding: 0; border: 0; background: none; border-radius: 0; }
.boxrow { display: flex; align-items: center; gap: 8px; margin-top: 6px; }
.plus { width: 28px; height: 28px; display: grid; place-items: center; border: 1px solid var(--cl-line); border-radius: 8px; color: var(--muted); font-size: 18px; line-height: 1; }
.chip { display: inline-flex; align-items: center; gap: 5px; padding: 0 9px; height: 28px; border: 1px solid var(--cl-line); border-radius: 8px; font-size: 13px; font-weight: 600; color: var(--accent); }
.box .send { margin-left: auto; width: 32px; height: 32px; border-radius: 9px; background: light-dark(#e3c8bb, #6b4436); color: #fff; }
.box .send svg { width: 16px; height: 16px; }
.box .send.on { background: var(--cl-orange); color: #fff; }
.tab { display: inline-flex; align-items: center; gap: 5px; }
@media (max-width: 480px) { .install .tabs { flex-wrap: nowrap; gap: 0; } .install .tab { padding: 8px 6px; font-size: 13px; gap: 4px; white-space: nowrap; } .install .tab .mark { width: 13px; height: 13px; } }
.tab .mark:not(.claude) { color: var(--ink); }
@media (prefers-reduced-motion: reduce) { .msg, .answer .w { animation: none; } .tool .spin { animation: none; } .caret { animation: none; } }


.window { height: 362px; box-shadow: 0 1px 1px rgba(0,0,0,.04), 0 18px 40px -16px rgba(60,40,10,.28); }
@media (min-width: 940px) { .window { height: 460px; } }
.thread { padding: 14px 14px 6px; gap: 10px; font-size: 15.5px; line-height: 1.45; }
@media (min-width: 940px) { .thread { font-size: 16.5px; padding: 20px 20px 10px; gap: 14px; } }
.empty b { font-size: 1.05rem; }
.composer { padding: 10px 12px 12px; }

.install { background: var(--theirs); border: 1px solid var(--rule); border-radius: 16px; padding: 12px 14px 14px; }
.tabs { display: flex; flex-wrap: wrap; gap: 2px; margin: 0 0 8px; }
.tab { font: 700 14px/1 Figtree, ui-sans-serif, system-ui, sans-serif; padding: 8px 10px; border-radius: 999px; border: 1px solid transparent; background: none; color: var(--muted); cursor: pointer; }
.tab[aria-selected="true"] { background: var(--band); border-color: var(--rule); color: var(--ink); }
.panel p { font-size: 15px; line-height: 1.45; color: var(--muted); margin: 0 0 10px; max-width: none; }
.copyrow { display: flex; gap: 8px; align-items: stretch; }
.copyrow code { flex: 1; display: block; padding: 10px 11px; border-radius: 10px; font-size: 12.5px; white-space: normal; overflow-x: auto; }
@media (min-width: 940px) { .copyrow code { font-size: 14px; padding: 11px 12px; } }
.copy { flex: none; font: 700 14px/1 Figtree, ui-sans-serif, system-ui, sans-serif; padding: 0 12px; border-radius: 10px; border: 0; background: var(--accent); color: var(--accent-ink); cursor: pointer; }
.section { padding-top: clamp(56px, 8vw, 104px); }
.ba { display: grid; gap: 14px; grid-template-columns: minmax(0, 1fr); }
@media (min-width: 940px) { .ba { grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); gap: 22px; align-items: stretch; } }
.card { border-radius: 22px; padding: 26px 26px 10px; }
.before.card { background: var(--fog); }
.after.card { background: var(--band); }
.card h2 { font-size: clamp(1.6rem, 4.2vw, 2.2rem); }
.tag { display: inline-block; font: 700 14px/1 Figtree, ui-sans-serif, system-ui, sans-serif; padding: 7px 12px; border-radius: 999px; margin-bottom: 14px; }
.before .tag { background: var(--rule); color: var(--muted); }
.after .tag { background: var(--accent); color: var(--accent-ink); }
.arrow { display: grid; place-items: center; color: var(--accent); }
.arrow svg { transform: rotate(90deg); }
@media (min-width: 940px) { .arrow svg { transform: none; } }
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
.more .lead { margin: 0 0 28px; }
.pair-list { display: grid; gap: 18px; max-width: 46rem; }
.pair { display: grid; gap: 10px; padding: 28px 28px 26px; border: 2px solid var(--rule); border-radius: 22px; text-decoration: none; color: inherit; }
.pair:hover { border-color: var(--pc); }
.pname { font: 700 15px/1 Figtree, ui-sans-serif, system-ui, sans-serif; color: var(--pc); }
.pair strong { font: 800 clamp(1.5rem, 4vw, 2rem)/1.1 Figtree, ui-sans-serif, system-ui, sans-serif; letter-spacing: -0.02em; }
.pair .why { font-size: 16px; }
.go { font-weight: 700; color: var(--pc); }
footer.wrap { margin-top: clamp(72px, 10vw, 128px); padding-top: 24px; padding-bottom: 48px; border-top: 1px solid var(--rule); color: var(--muted); }
footer p { margin: 0; max-width: none; }
`;

function chatScript(): string {
  return `
(function () {
  var SCENE = ${JSON.stringify(COPY.scene)}, MARK = ${JSON.stringify(claudeMark(20))};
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
    thread.appendChild(el('msg ai', '<div class="answer">' + esc(SCENE.a) + '</div>' + MARK));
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
    var ai = el('msg ai'), dots = el('thinking', MARK), ans = el('answer');
    ai.appendChild(dots); ai.appendChild(ans); thread.appendChild(ai);
    await pause(1300);
    ai.removeChild(dots);
    ai.insertAdjacentHTML('beforeend', MARK);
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
  <figure class="window" aria-label="An example of Claude using Pyramid">
    <div class="titlebar" aria-hidden="true"><i></i><i></i><i></i><b>${claudeMark(14)}${esc(c.window.title)}</b></div>
    <div class="thread" id="thread" aria-hidden="true">
      <div class="empty" id="empty">${claudeMark(30)}<b>${esc(c.window.empty)}</b></div>
    </div>
    <div class="composer" aria-hidden="true">
      <div class="box">
        <div class="field" id="field"><span id="typed"></span><span class="caret"></span><span class="ph">${esc(c.window.placeholder)}</span></div>
        <div class="boxrow"><span class="plus">+</span><span class="chip">${pyramidIcon.replace('width="30" height="30"', 'width="14" height="14"')}${esc(c.window.connector)}</span><button class="send" id="send" type="button" tabindex="-1">${sendIcon}</button></div>
      </div>
    </div>
    <figcaption class="sr">An example. In a new conversation in Claude, with Pyramid connected, someone writes "${esc(c.scene.q)}", and Claude answers: ${esc(c.scene.a)}</figcaption>
  </figure>
  <div class="install" id="install">
    <div class="tabs" role="tablist" aria-label="Add Pyramid to">
      ${c.install.map((t, i) => `<button class="tab" role="tab" id="tab${i}" aria-controls="panel${i}" aria-selected="${i === 0}" type="button">${TAB_MARKS[t.tab] ?? ''}${esc(t.tab)}</button>`).join('')}
    </div>
    ${c.install.map((t, i) => `<div class="panel" role="tabpanel" id="panel${i}" aria-labelledby="tab${i}"${i ? ' hidden' : ''}><p>${esc(t.how)}</p><div class="copyrow"><code>${esc(t.code)}</code><button class="copy" type="button" data-copy="${esc(t.code)}">Copy</button></div></div>`).join('\n    ')}
  </div>
</section>
</div>

<section class="wrap section">
  <div class="ba">
    <div class="before card"><span class="tag">Without Pyramid</span><h2>${esc(c.before.h)}</h2>${c.before.p.map((p) => `<p>${esc(p)}</p>`).join('')}</div>
    <div class="arrow" aria-hidden="true">${arrowIcon}</div>
    <div class="after card"><span class="tag">With Pyramid</span><h2>${esc(c.after.h)}</h2>${c.after.p.map((p) => `<p>${esc(p)}</p>`).join('')}</div>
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
    <a class="button" href="#install">${esc(c.button)}</a>
  </section>
</div>

<section class="wrap section more" aria-labelledby="more-h">
  <h2 id="more-h">${esc(c.more.h)}</h2>
  <p class="lead">${esc(c.more.p)}</p>
  <div class="pair-list">
    ${PAIRS.map((p) => `<a class="pair" href="${p.url}" style="--pc: ${p.color}"><span class="pname">${esc(p.name)}</span><strong>${esc(p.headline)}</strong><span>${esc(p.subhead)}</span><span class="muted why">${esc(p.why)}</span><span class="go">${esc(p.url.replace('https://', ''))} \u2192</span></a>`).join('\n    ')}
  </div>
</section>

<footer class="wrap">
  <p><a href="${REPO}">Source on GitHub</a>. <a href="${REPO}/blob/main/SETUP.md">Run your own</a>.</p>
</footer>
</main>
<script>${chatScript()}
(function () {
  var tabs = document.querySelectorAll('.tab');
  Array.prototype.forEach.call(tabs, function (t, i) {
    t.onclick = function () {
      Array.prototype.forEach.call(tabs, function (u, j) { u.setAttribute('aria-selected', String(i === j)); document.getElementById('panel' + j).hidden = i !== j; });
    };
  });
  Array.prototype.forEach.call(document.querySelectorAll('.copy'), function (b) {
    b.onclick = function () {
      var done = function (t) { b.textContent = t; setTimeout(function () { b.textContent = 'Copy'; }, 1800); };
      if (navigator.clipboard) navigator.clipboard.writeText(b.getAttribute('data-copy')).then(function () { done('Copied'); }, function () { done('Select it'); }); else done('Select it');
    };
  });
})();</script>
</body>
</html>`;
}

const LANDING_HTML = page();

export function landingResponse(): Response {
  return new Response(LANDING_HTML, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' },
  });
}
