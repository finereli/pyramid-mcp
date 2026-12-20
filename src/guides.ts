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

interface Guide { slug: string; content: ArticleContent }

const claudeToAstra: Guide = {
  slug: 'claude-to-chatgpt',
  content: {
    name: CONTENT.name,
    icon: CONTENT.icon,
    theme: CONTENT.theme,
    title: 'Switching from Claude to ChatGPT (GPT-6.3 Astra) without starting over - Pyramid',
    description: 'How to try GPT-6.3 Astra in ChatGPT or Codex with everything Claude knows about you, and switch back to Claude any time without losing anything.',
    headline: 'Try GPT-6.3 Astra without leaving Claude behind',
    deck: 'Connect Claude and ChatGPT to the same memory, and Astra starts out knowing what Claude knew. If it doesn\'t work out, go back to Claude, and nothing is lost on either side.',
    body: `
<h2>Why switching usually hurts</h2>
<p>Claude's memory stays with Claude. When you open ChatGPT to try Astra, you start from zero: who you are, what you're working on, the people in your life, how you like things done. So the new model gets a toy question, seems not to know you, and you go back.</p>
<p>Going back has the same problem the other way. A week spent with Astra is a week Claude never heard about.</p>

<h2>Move the memory, not yourself</h2>
<p>Pyramid is a long-term memory that sits outside both assistants. Claude and ChatGPT both connect to it as an MCP server, so they read the same history and add to the same notes. Switching isn't a move anymore. You just pick which model to talk to today.</p>
<p>Once it's set up, the next switch costs nothing either. When Gemini or the next Claude makes a splash, connect it the same way and it starts out knowing you.</p>

<h2>1. Add Pyramid to Claude</h2>
<p>In Claude, go to Settings, Connectors, Add custom connector. Paste this address and sign in with Google:</p>
${cmd(MCP)}
<p class="muted">In Claude Code, run <code>${esc(`claude mcp add --transport http pyramid ${MCP}`)}</code>, then type <code>/mcp</code> and sign in.</p>

<h2>2. Bring over what Claude already knows</h2>
<p>Claude can look through its own memory and your past chats. Start a new chat in Claude and ask:</p>
${cmd('Look through what you remember about me and our past conversations, and save what matters to Pyramid: the people in my life, my projects, what I care about and how I like things done. Include when things happened.')}
<p>It takes a few minutes. To check, ask "What does Pyramid know about me?" in a new chat. From then on, Claude can add notes to Pyramid as you talk.</p>

<h2>3. Add Pyramid to ChatGPT</h2>
<p>On the web, go to <a href="https://chatgpt.com/plugins" rel="noopener">chatgpt.com/plugins</a>, select +, then Add custom MCP server. Name it Pyramid, paste the address, choose OAuth, and create it. Then install it and sign in with Google.</p>
${cmd(MCP)}
<p>OpenAI's help pages disagree on which plans can add custom servers today. If you don't see the option, Codex works on any plan:</p>
${cmd(`codex mcp add pyramid --url ${MCP}`)}
<p class="muted">Then run <code>codex mcp login pyramid</code> and sign in.</p>

<h2>4. Talk to Astra</h2>
<p>Pick GPT-6.3 Astra and start a new chat. Type @ and choose Pyramid, then ask about something you'd normally have to explain first. Astra can read your memory before it answers. When it saves a note, ChatGPT asks you to confirm, and you can let it save without asking.</p>

<h2>5. Go back whenever you like</h2>
<p>Open Claude. What you told Astra is in the same memory, so Claude can pick up where Astra left off. Keep both connected and use whichever suits the day.</p>

<h2>Worth knowing</h2>
<p><strong>It isn't a copy of your chat history.</strong> Pyramid starts with what Claude can tell it about you, then grows as you talk to either assistant. Recent weeks stay word for word, and older months become the story of how things changed.</p>
<p><strong>Encrypted and free for now.</strong> Your memory is encrypted at rest with a key of your own. The hosted copy is free, and the code is <a href="https://github.com/finereli/pyramid-mcp">open source</a> if you'd rather run your own.</p>
<p><strong>Works with the others too.</strong> Grok, Gemini and any other assistant that supports MCP can use the same memory.</p>
`,
    closing: { h: 'A memory that gets better the longer you use it, whichever model you use.', button: 'Add Pyramid to your assistant', href: '/#install' },
    nav: [{ label: 'What Pyramid is', href: '/' }],
    topLink: CONTENT.topLink,
    footer: CONTENT.footer,
  },
};

const GUIDES = new Map([claudeToAstra].map((g) => [`/switch/${g.slug}`, renderArticle(g.content)]));

/** The guide at this path, or null. */
export function guideResponse(path: string): Response | null {
  const html = GUIDES.get(path.replace(/\/$/, ''));
  return html ? respond(html) : null;
}
