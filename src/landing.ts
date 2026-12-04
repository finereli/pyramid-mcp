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
  description: "Long-term encrypted memory for personal AI agents. With Pyramid, your agent can start every conversation already knowing your partner's name, how you like your posts written and why last month's plan changed, so each time you have less to explain.",
  headline: 'Long-term encrypted memory for personal AI agents',
  subhead: [
    "With Pyramid, your agent can start every conversation already knowing your partner's name, how you like your posts written and why last month's plan changed, so each time you have less to explain.",
    'Works with Claude, ChatGPT, Grok and any other assistant that supports MCP.',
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
  before: { h: 'Every chat starts from zero', p: [
    "You open a new chat to plan the first day in Lisbon. Before you can ask anything, you're explaining it all again: that you're going with your partner, Maya, that she's not a morning person, which market you wanted to see.",
    "You told ChatGPT half of this yesterday, and Claude the other half last month. All your assistant's built-in memory has is a note that you once asked about sourdough.",
  ] },
  after: { h: 'Pick up where you left off', p: [
    "You type \u201cMaya said yes to the trip!\u201d Your assistant already knows who Maya is, that she's not a morning person, and which market you wanted to see.",
    "Your assistant knows how the last few months went, too: Maya started a new job in the spring, the two of you kept putting the trip off, and last week you weren't sure she'd get the time off at all. So the answer starts from where things stand today.",
  ] },
  bridge: { h: 'Set it up once, then just talk', steps: [
    { h: 'Add Pyramid to your assistant', p: 'In Claude, ChatGPT or Grok, add this address as a connector and sign in with Google.',
      extra: `<div class="cmd"><code>${esc(MCP)}</code></div><p class="muted alt">In Claude Code, run <code>${esc(CLAUDE_CODE)}</code>, then type <code>/mcp</code>.</p>` },
    { h: 'Talk the way you always do', p: "Your assistant writes down what matters as you talk. Recent notes stay word for word, and older ones get folded into summaries of how things went, then into summaries of those. The summaries are always loaded, so your assistant has the gist in mind without looking anything up, the way you do. For an exact detail, like a link from the spring, your assistant can look through the notes the way you'd check a notebook." },
    { h: "Correct your assistant when something's wrong", p: "The correction gets written down like anything else, and what you say more than once counts for more in the summaries. So you shouldn't have to fix the same mistake over and over." },
  ] },
  explain: { h: 'Memory works differently from a database', p: [
    "Most AI memory systems work like databases. Your assistant saves facts as you talk, then searches them when something seems relevant. That's great for finding the name of a restaurant, and for the first few weeks it's all you need.",
    "Then your life changes. You switch jobs, drop a project or change your mind. In a database, the old facts and the new ones have the same weight, so after a month or two your assistant starts bringing up things that stopped being true, and missing what matters now.",
    "Your own memory works the other way around. You know what's current, you remember how it got that way, and the details that stopped mattering fade. With Pyramid, your assistant can remember this week word for word and the months before as the story of how things changed, and can still look up the exact note when a detail matters.",
  ], link: { label: 'The five layers of AI memory', href: '/five-layers' } },
  worth: { h: 'Worth knowing', items: [
    { h: 'Encrypted', p: 'Your memory is encrypted at rest with a key of your own.' },
    { h: 'Yours to take with you', p: "Ask your assistant for an export and you'll get a one-use link to a full copy." },
    { h: 'One memory for all your assistants', p: 'Claude in the morning and ChatGPT at night share one memory of you, and each keeps its own personality.' },
    { h: "Doesn't get worse with time", p: 'What your assistant reads at the start of a conversation stays about the same size as your memory grows, months in or years.' },
    { h: 'Open source', p: "Use the hosted copy or run your own on Cloudflare. There's no API key to bring." },
    { h: 'Made for assistants you talk to', p: "It's not for unattended bots doing code review or bug fixes. I've been building it for years, through dozens of versions, and a handful of people use it every day." },
  ] },
  closing: { h: 'Months and years from now, your assistant can still keep up with you.', button: 'Add it to your assistant', href: '#install' },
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
