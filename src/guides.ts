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
    title: 'Switching from Claude to ChatGPT (GPT-6.3 Astra) with your whole Claude history - Pyramid',
    description: 'Upload a Claude export, and Pyramid turns every conversation into a long-term memory that GPT-6.3 Astra and Claude can both use. Switch to Astra, and back, without starting over.',
    headline: 'Switch to GPT-6.3 Astra with a year of Claude conversations in memory',
    deck: 'Upload a Claude export, and an AI model reads every conversation in the order it happened, turning them into a long-term memory that ChatGPT and Claude can both use. Astra starts out knowing what Claude knew, and you can switch back any time.',
    body: `
<h2>Why switching usually means starting over</h2>
<p>Everything Claude learned about you lives in your Claude conversations: the projects, the people, the decisions, the things you corrected it on. When you open ChatGPT to try Astra, none of that comes along. You explain yourself again, give the new model a toy question, and go back.</p>
<p>There are a few ways to carry something over, and each carries a sliver:</p>
<ul>
<li><strong>With a memory import tool,</strong> you get the short list of facts one assistant saved about you: a page of notes, not a year of conversations.</li>
<li><strong>If you ask Claude to sum you up,</strong> the new model gets a compressed version of what Claude's memory already holds.</li>
<li><strong>If you paste old chats into a new one,</strong> they fill a single conversation and are gone when it ends.</li>
<li><strong>The data export</strong> has every conversation, but no assistant can use a zip file as memory, and none of them can import conversations into their own history.</li>
</ul>

<h2>Bring the conversations themselves</h2>
<p>With Pyramid, an AI model reads your Claude history the way it happened, conversation by conversation, oldest first, and writes notes about what mattered, each dated when it was said. The last few weeks stay in detail, and the months before become the story of how things changed, the same shape Pyramid gives memory as you go. The original conversations are kept too, so when a detail matters, the assistant can look up exactly what was said.</p>
<p>Then you connect ChatGPT and Claude to the same memory. Switching isn't a move anymore: you pick which model to talk to today, and either one can pick up where the other left off.</p>

<h2>1. Export your Claude history</h2>
<p>In Claude, go to Settings, Privacy, Export data. Claude emails you a file that lists your download links. Keep that email open for the next step: each link works once.</p>

<h2>2. Upload it to Pyramid</h2>
<p>Go to <a href="/import">pyramid.finereli.com/import</a> and sign in with Google. Upload the file from the email, and the page shows you which link to download: the conversations. Upload that zip, and you'll see what's in it before anything is sent: how many conversations, from when to when, and what fits. You can leave out any conversation.</p>

<h2>3. Wait for the email</h2>
<p>It takes a while to get through a heavy user's year, so you can close the page; you'll get an email when your memory is ready. An import holds up to about 6 million characters, roughly a year of daily use. For a longer history, the import takes the most recent year.</p>

<h2>4. Connect ChatGPT</h2>
<p>On the web, go to <a href="https://chatgpt.com/plugins" rel="noopener">chatgpt.com/plugins</a>, select +, then Add custom MCP server. Name it Pyramid, paste the address, choose OAuth, and sign in with Google.</p>
${cmd(MCP)}
<p>In Codex, run <code>${esc(`codex mcp add pyramid --url ${MCP}`)}</code>, then <code>codex mcp login pyramid</code>.</p>

<h2>5. Talk to Astra, and go back whenever you like</h2>
<p>Pick GPT-6.3 Astra, type @ and choose Pyramid, and ask about something you'd normally have to explain first. To keep Claude in the loop, add Pyramid to Claude too (Settings, Connectors, Add custom connector, same address). What you tell either one goes into the same memory, so you can use whichever suits the day, and try the next model the same way.</p>

<h2>What happens to your conversations</h2>
<p>Your browser opens the export, and only the conversations you choose are sent to Pyramid. An AI model reads them to write the notes, under its provider's API terms, which don't allow training on them. The notes and the original conversations are encrypted with a key of your own, nothing else is kept, and you can delete it all whenever you want. The details are in the <a href="/privacy">privacy policy</a>.</p>
`,
    closing: { h: 'A memory that gets better the longer you use it, whichever model you use.', button: 'Bring your Claude history', href: '/import' },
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
