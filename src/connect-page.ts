/**
 * connect-page.ts - how to add Pyramid in each assistant: /connect for people, /connect.txt for an
 * assistant walking someone through it. The guides themselves are the kit's (connect.ts, pwa-kit
 * mcp item), shared with WhatsApp MCP and checked monthly there; this file is Pyramid's page
 * around them.
 */
import { connectText, guideHtml, guides, type ConnectApp } from './connect.js';
import { renderArticle, landingResponse as respond } from './page.js';
import { CONTENT } from './landing.js';

export const APP: ConnectApp = {
  name: 'Pyramid',
  key: 'pyramid',
  mcp: 'https://pyramid.finereli.com/mcp',
  signIn: 'Sign in with Google. Your memory belongs to that Google account, so use the same one in every assistant.',
};

const CHECK = 'To check that it worked, start a new conversation and ask the assistant what it knows about you. If it says it has no memory tools, it isn\'t connected, whatever the app says.';

const page = renderArticle({
  name: CONTENT.name,
  icon: CONTENT.icon,
  theme: CONTENT.theme,
  title: 'Add Pyramid to your assistant',
  description: 'How to add Pyramid to ChatGPT, Claude, Claude Code, Codex, Grok, Cursor or any other app that speaks MCP.',
  headline: 'Add Pyramid to your assistant',
  deck: `Add this address in your assistant and sign in with Google: ${APP.mcp}`,
  body: `<style>.guide ol li, .guide ul li { margin: 6px 0; } .guide code { word-break: break-all; } .apps { display: flex; flex-wrap: wrap; gap: 8px; padding: 0; list-style: none; } .apps a { display: inline-block; padding: 7px 12px; border: 1px solid var(--rule); border-radius: 999px; text-decoration: none; }</style>
<ul class="apps">${guides(APP).map((g) => `<li><a href="#${g.id}">${g.name}</a></li>`).join('')}</ul>
<p>${CHECK}</p>
${guides(APP).map((g) => guideHtml(g, APP)).join('\n')}
<p>Still stuck? Open an <a href="https://github.com/finereli/pyramid-mcp/issues" rel="noopener">issue on GitHub</a> with the app, your plan and what you see.</p>`,
  nav: [{ label: 'What Pyramid is', href: '/' }],
  topLink: CONTENT.topLink,
  footer: CONTENT.footer,
});

const text = connectText(APP, `Pyramid is a long-term memory for assistants. The user signs in with Google, and their memory belongs to that Google account, so they should use the same one in every assistant they connect.\n\n${CHECK}`);

/** /connect and /connect.txt, or null for any other path. */
export function connectResponse(path: string): Response | null {
  if (path === '/connect' || path === '/connect/') return respond(page);
  if (path === '/connect.txt') return new Response(text, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
  return null;
}
