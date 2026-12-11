/**
 * landing.ts - the page served at GET /: Pyramid's words, on the Fleet's shared page (page.ts
 * and fleet.ts, from the pwa kit's landing item).
 */
import { renderLanding, landingResponse as respond, type LandingContent } from './page.js';

const MCP = 'https://pyramid.finereli.com/mcp';
const CLAUDE_CODE = `claude mcp add --transport http pyramid ${MCP}`;
const REPO = 'https://github.com/finereli/pyramid-mcp';
const pyramidIcon = '<svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true"><path d="M16 4 29 27H3Z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/><path d="M9.6 16h12.8M6.3 21.8h19.4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export const CONTENT: LandingContent = {
  name: 'Pyramid',
  icon: pyramidIcon,
  theme: { accent: '#9a5a00', accentDark: '#f0a845', band: '#fbf3e4', bandDark: '#1d1912' },
  title: 'Pyramid - Long-term encrypted memory for personal AI agents',
  description: "Long-term encrypted memory for personal AI agents. A memory that gets better the longer you use it. Pyramid is an MCP server, so if you switch from Claude to Grok, or from ChatGPT to Gemini, the new agent will know everything the old one did.",
  headline: 'Long-term encrypted memory for personal AI agents',
  subhead: [
    "A memory that gets better the longer you use it. Your agent can keep up as your plans, projects and the people in your life change over months and years.",
    "Pyramid is an MCP server, so if you switch from Claude to Grok, or from ChatGPT to Gemini, the new agent will know everything the old one did.",
  ],
  install: { label: 'Add Pyramid to', tabs: [
    { tab: 'Claude', how: 'Go to Settings, Connectors, Add custom connector. Paste this and sign in with Google:', code: MCP },
    { tab: 'ChatGPT', how: 'Go to Settings, Connectors, and add a custom MCP server (you may need to turn on developer mode). Paste this and sign in with Google:', code: MCP },
    { tab: 'Grok', how: 'Add this as a custom connector (a remote MCP server) and sign in with Google:', code: MCP },
    { tab: 'Claude Code', how: 'Run this, then type /mcp and sign in with Google:', code: CLAUDE_CODE },
  ] },
  picture: {
    kind: 'claude',
    connector: 'Pyramid',
    caption: 'An example of Claude using Pyramid, in a new conversation',
    q: 'Maya said yes to the trip!! Can you help me plan the first day?',
    a: "That's great news. Last week you weren't sure she'd get the time off. She's not a morning person, so maybe start slow: the market you wanted to see opens at ten, and that bakery near your rental is on the way.",
  },
  before: { h: 'Good for the first month or two', p: [
    "In the first few weeks, your assistant remembers plenty: Maya, the Lisbon trip, that she's not a morning person.",
    "A few months in, your assistant still thinks the trip is in April, has lost track of Maya's new job, and when you try ChatGPT, you have to explain who she is all over again.",
  ] },
  after: { h: 'Pick up where you left off', p: [
    "You type \u201cMaya said yes to the trip!\u201d Your assistant already knows who Maya is, that she's not a morning person, and which market you wanted to see.",
    "Your assistant knows how the last few months went, too: Maya started a new job in the spring, the two of you kept putting the trip off, and last week you weren't sure she'd get the time off at all. So the answer starts from where things stand today.",
  ] },
  bridge: { h: 'Set it up once, then just talk', steps: [
    { h: 'Add Pyramid to your assistant', p: 'In Claude, ChatGPT or Grok, add this address as a connector and sign in with Google.',
      extra: `<div class="cmd"><code>${esc(MCP)}</code></div><p class="muted alt">In Claude Code, run <code>${esc(CLAUDE_CODE)}</code>, then type <code>/mcp</code>.</p>` },
    { h: 'Talk the way you always do', p: "Your assistant writes down what matters as you talk. Recent notes stay word for word. Older ones are summarized into the story of how things went, and those summaries are summarized again. The summaries are always loaded, so your assistant has the gist in mind without looking anything up, the way you do. For an exact detail, like a link from the spring, your assistant can look through the notes the way you'd check a notebook." },
    { h: "Correct your assistant when something's wrong", p: "The correction gets written down like anything else, and what you say more than once counts for more in the summaries. So you shouldn't have to fix the same mistake over and over." },
  ] },
  explain: { h: 'What long-term means', p: [
    "Your life changes. You switch jobs, drop projects and change your mind. In Pyramid, the last few weeks stay word for word and the months before become the story of how things changed. With both, your assistant can tell what's true now from what used to be.",
    "Your memory grows, but what your assistant reads at the start of a conversation stays about the same size. Ten months of daily use, about 5 MB of notes, comes to roughly 5,000 tokens.",
    "Your memory isn't tied to one assistant. Claude, ChatGPT and Grok can all use the same one, and when you move to another assistant or to your own copy on Cloudflare, you take it with you.",
    "Your assistant decides what's worth remembering, so the memory gets better as the models do. Summaries are written once and never rewritten, and the original notes stay as they were, so small mistakes don't build up over time.",
  ], link: { label: 'The five layers of AI memory', href: '/five-layers' } },
  worth: { h: 'Worth knowing', items: [
    { h: 'Encrypted', p: 'Your memory is encrypted at rest with a key of your own.' },
    { h: 'Free for now', p: 'The hosted copy is free. I may charge a small fee later to cover hosting.' },
    { h: 'Open source', p: "Use the hosted copy or run your own on Cloudflare. There's no API key to bring." },
    { h: 'Made for assistants you talk to', p: "It's for assistants you talk to every day, not unattended bots doing code review or bug fixes. I've been building it for years, through dozens of versions, and a handful of people use it every day." },
  ] },
  closing: { h: 'A memory that gets better the longer you use it.', button: 'Add it to your assistant', href: '#install' },
  more: { h: 'One more thing', p: 'Pyramid works really well with this too.', products: [
    { name: 'WhatsApp MCP', why: 'Your assistant can read your chats to learn who the people in them are. With Pyramid, your assistant can still remember them in the next conversation.' },
  ] },
  nav: [{ label: 'Five layers of memory', href: '/five-layers' }],
  topLink: { label: 'GitHub', href: REPO },
  footer: [{ label: 'Source on GitHub', href: REPO }, { label: 'Run your own', href: `${REPO}/blob/main/SETUP.md` }],
};

const LANDING_HTML = renderLanding(CONTENT);

export function landingResponse(): Response {
  return respond(LANDING_HTML);
}
