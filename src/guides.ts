/**
 * guides.ts - switching guides, one page per switch people are making (served at /switch/<slug>),
 * in the article look. Each one shows how to move the memory instead of yourself: connect both
 * assistants to Pyramid, and switching (and switching back) stops costing anything. The first
 * one is Claude to GPT-6.3 Astra (Dec 2026). See ROADMAP.md, "Migration guides".
 */
import { renderArticle, landingResponse as respond, type ArticleContent } from './page.js';
import { CONTENT } from './landing.js';

const MCP = 'https://pyramid.finereli.com/mcp';
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const cmd = (s: string) => `<div class="cmd"><code>${esc(s)}</code></div>`;

interface Guide { slug: string; content: ArticleContent; /** Not ready to be found: served with noindex. */ draft?: boolean }

const claudeToAstra: Guide = {
  slug: 'claude-to-chatgpt',
  // Describes the full import (docs/IMPORT.md on branch import-history), which isn't live yet:
  // kept out of search engines until it is.
  draft: true,
  content: {
    name: CONTENT.name,
    icon: CONTENT.icon,
    theme: CONTENT.theme,
    title: 'How to switch from Claude to ChatGPT without starting over - Pyramid',
    description: 'Try GPT-6.3 Astra with everything you told Claude. Upload a Claude export to Pyramid, and an AI model reads every conversation into a memory that ChatGPT and Claude can both use. Go back to Claude any time with nothing lost.',
    headline: 'How to switch from Claude to ChatGPT without starting over',
    deck: 'Try GPT-6.3 Astra with everything you told Claude. Upload your Claude export, and an AI model reads every conversation in the order it happened and writes a memory that ChatGPT and Claude can both use. If Astra isn\'t for you, go back to Claude with nothing lost.',
    body: `
<h2>Why switching usually means starting over</h2>
<p>Everything you've told Claude is in your Claude conversations: the projects, the people, the decisions, the times you corrected it. None of that is in ChatGPT. So when you try Astra, you either explain yourself all over again, or you ask it a toy question and go back to Claude.</p>
<p>There are a few ways to carry some of it over, and each gets you a small part:</p>
<ul>
<li><strong>With a memory import tool,</strong> you get the short list of facts one assistant saved about you: a page of notes, not your conversations.</li>
<li><strong>If you ask Claude to sum you up,</strong> you get a compressed copy of what Claude's memory already holds.</li>
<li><strong>If you paste old chats into a new one,</strong> they're gone when that conversation ends.</li>
<li><strong>From the data export,</strong> you get every conversation in a zip file. You can't hand a zip file to an assistant as memory, and no provider lets you import conversations into its history.</li>
</ul>

<h2>The last time you migrate</h2>
<p>With Pyramid, you move your history once, into a memory that doesn't belong to any one assistant. An AI model reads your Claude conversations in the order they happened and writes dated notes about what mattered. The last few weeks stay in detail, and the months before become the story of how things changed. The original conversations are kept too, so the exact words are there when a detail matters.</p>
<p>Then you connect ChatGPT and Claude to that memory. Pyramid is an MCP server, so you can do the same with Grok, Gemini or whatever comes out next month. From then on, switching means picking a model for the day. When everyone's talking about the next release, you can try it with everything you've built up, and go back if it isn't better.</p>

<h2>1. Export your Claude history</h2>
<p>In Claude, go to Settings, Privacy, Export data. You'll get an email with a file that lists your download links. Keep it open for the next step, since each link works only once.</p>

<h2>2. Upload it to Pyramid</h2>
<p>Go to <a href="/import?from=claude&amp;to=chatgpt">pyramid.finereli.com/import</a> and sign in with Google. Upload the file from the email, and you'll see which link to download: the conversations. Upload that zip. Before anything is sent, you'll see how many conversations it holds, from when to when, and whether they all fit.</p>

<h2>3. Wait for the email</h2>
<p>Importing a heavy user's history takes a while, so you can close the page. You'll get an email when your memory is ready. An import holds up to about 6 million characters, roughly a year of daily use. For a longer history, only the most recent part goes in.</p>

<h2>4. Connect ChatGPT</h2>
<p>On the web, go to <a href="https://chatgpt.com/plugins" rel="noopener">chatgpt.com/plugins</a>, select +, then Add custom MCP server. Name it Pyramid, paste the address, choose OAuth, and sign in with Google.</p>
${cmd(MCP)}
<p>In Codex, run <code>${esc(`codex mcp add pyramid --url ${MCP}`)}</code>, then <code>codex mcp login pyramid</code>.</p>

<h2>5. Try Astra, and go back whenever you like</h2>
<p>Pick GPT-6.3 Astra, type @, choose Pyramid, and ask about something you'd normally have to explain first. Add Pyramid to Claude too (Settings, Connectors, Add custom connector, same address). Whatever you tell either one goes into the same memory, so you can use whichever suits the day.</p>

<h2>Yours to keep, wherever you want it</h2>
<p>Pyramid is open source. You can use the hosted copy or run your own on a Cloudflare account. To move from the hosted copy to your own, ask your assistant for a backup of your memory and restore it into your copy, as the <a href="https://github.com/finereli/pyramid-mcp/blob/main/SETUP.md" rel="noopener">setup guide</a> describes. So your memory doesn't depend on any one assistant, or on my service.</p>
<p>The hosted copy is free for personal use, and so is an import of up to 6 million characters. Later, I plan to charge businesses and teams.</p>

<h2>What happens to your conversations</h2>
<p>The export opens in your browser, and only the text of the conversations that fit goes to Pyramid. Claude Haiku 5.5 reads them to write the notes, through OpenRouter, and neither Anthropic nor OpenRouter trains on what's sent through their APIs. The notes and the original conversations are encrypted with a key of your own. Nothing else is kept, and you can delete all of it whenever you want. The details are in the <a href="/privacy">privacy policy</a>.</p>
`,
    closing: { h: 'Move your history once, then switch models as often as you like.', button: 'Bring your Claude history', href: '/import?from=claude&to=chatgpt' },
    nav: [{ label: 'What Pyramid is', href: '/' }],
    topLink: CONTENT.topLink,
    footer: CONTENT.footer,
  },
};

const GUIDES = new Map([claudeToAstra].map((g) => [`/switch/${g.slug}`, { html: renderArticle(g.content), draft: !!g.draft }]));

/** The guide at this path, or null. */
export function guideResponse(path: string): Response | null {
  const g = GUIDES.get(path.replace(/\/$/, ''));
  if (!g) return null;
  const res = respond(g.html);
  if (g.draft) res.headers.set('x-robots-tag', 'noindex');
  return res;
}
