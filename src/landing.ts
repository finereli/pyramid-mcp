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

const CONTENT: LandingContent = {
  name: 'Pyramid',
  icon: pyramidIcon,
  theme: { accent: '#9a5a00', accentDark: '#f0a845', band: '#fbf3e4', bandDark: '#1d1912' },
  title: 'Pyramid - Long-term encrypted memory for your personal AI agent',
  description: "Long-term encrypted memory for your personal AI agent. Your agent starts every conversation already knowing the people in your life, the projects you're in the middle of and what you're working toward, so it can bring up what matters before you think to mention it.",
  headline: 'Long-term encrypted memory for your personal AI agent',
  subhead: "Add Pyramid and your agent starts every conversation already knowing the people in your life, the projects you're in the middle of and what you're working toward, so it can bring up what matters before you think to mention it. It works with Claude, ChatGPT and any assistant that takes an MCP connector.",
  install: { label: 'Add Pyramid to', tabs: [
    { tab: 'Claude Code', how: 'Run this, then type /mcp and sign in with Google:', code: CLAUDE_CODE },
    { tab: 'Claude', how: 'Settings, Connectors, Add custom connector. Paste this and sign in with Google:', code: MCP },
    { tab: 'ChatGPT', how: 'Settings, Connectors, add a custom MCP server (it may need developer mode). Paste this and sign in with Google:', code: MCP },
    { tab: 'Other', how: 'Add this as a remote MCP server or connector, then sign in with Google:', code: MCP },
  ] },
  picture: {
    kind: 'claude',
    connector: 'Pyramid',
    caption: 'An example of Claude using Pyramid, in a new conversation',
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
    { h: 'Add Pyramid to your assistant', p: 'Add this address as a connector (an MCP server) and sign in with Google.',
      extra: `<div class="cmd"><code>${esc(MCP)}</code></div><p class="muted alt">In Claude Code, run <code>${esc(CLAUDE_CODE)}</code>, then type <code>/mcp</code>.</p>` },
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
  closing: { h: 'Your next conversation can start where the last one ended.', button: 'Add it to your assistant', href: '#install' },
  more: { h: 'One more thing', p: 'Pyramid works really well with this too.', products: [
    { name: 'WhatsApp MCP', why: 'When your assistant reads your chats, it learns who the people in them are. With Pyramid, it still knows them in the next conversation.' },
  ] },
  topLink: { label: 'GitHub', href: REPO },
  footer: [{ label: 'Source on GitHub', href: REPO }, { label: 'Run your own', href: `${REPO}/blob/main/SETUP.md` }],
};

const LANDING_HTML = renderLanding(CONTENT);

export function landingResponse(): Response {
  return respond(LANDING_HTML);
}
