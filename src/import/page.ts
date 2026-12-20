/**
 * import/page.ts - the import page (/import), in the article look. The steps themselves are
 * drawn by client.ts in the browser, which is bundled into client-bundle.ts by
 * `npm run build:import` (scripts/build-import-client.mjs). Rebuild after changing client.ts,
 * parse.ts, select.ts, unzip.ts or manifest.ts.
 */
import { renderArticle } from '../page.js';
import { CONTENT } from '../landing.js';
import { CLIENT_JS } from './client-bundle.js';

const STYLE = `<style>
.imp-step { margin: 0 0 40px; }
.imp-step[hidden] { display: none; }
.imp-step .button { border: 0; cursor: pointer; }
.imp-step .button[disabled] { opacity: .45; cursor: default; filter: none; }
.imp-tabs { display: flex; gap: 8px; margin: 8px 0 16px; }
.imp-tabs button { font: inherit; padding: 8px 14px; border-radius: 10px; border: 0; background: var(--card); color: var(--ink); cursor: pointer; }
.imp-tabs button[aria-selected="true"] { background: var(--ink); color: var(--bg, #fff); }
.imp-file { display: block; margin: 12px 0; font: inherit; }
.imp-links { padding-left: 1.2em; } .imp-links li { margin: 6px 0; word-break: break-word; }
.imp-note { padding: 14px 16px; border-radius: 12px; background: var(--card); }
.imp-error { padding: 14px 16px; border-radius: 12px; background: #fde8e6; color: #7a1a10; }
.imp-list { max-height: 420px; overflow: auto; border-radius: 12px; background: var(--card); padding: 6px 0; margin: 12px 0; }
.imp-list label { display: grid; grid-template-columns: auto 1fr auto; gap: 10px; align-items: baseline; padding: 6px 14px; font-size: 15px; line-height: 1.35; cursor: pointer; }
.imp-list label.out { opacity: .5; }
.imp-list small { white-space: nowrap; opacity: .7; }
.linkish { font: inherit; background: none; border: 0; padding: 0; color: inherit; text-decoration: underline; cursor: pointer; }
.imp-bar { height: 10px; border-radius: 6px; background: var(--card); overflow: hidden; margin: 12px 0; }
.imp-bar div { height: 100%; background: var(--accent); width: 0; transition: width .4s; }
</style>`;

const html = renderArticle({
  name: CONTENT.name,
  icon: CONTENT.icon,
  theme: CONTENT.theme,
  title: 'Bring your history to Pyramid',
  description: 'Import your Claude or ChatGPT conversations into a Pyramid memory that any assistant can use.',
  headline: 'Bring your history to Pyramid',
  deck: "Upload an export from Claude or ChatGPT. An AI model reads your conversations in the order they happened and writes them into your memory, so the next assistant you connect starts out knowing what you've talked about.",
  body: `${STYLE}
<div id="import-app"><p>Loading...</p></div>
<noscript><p>The import page needs JavaScript: your export is opened here in your browser, so nothing is sent until you choose.</p></noscript>
<script>${CLIENT_JS.replace(/<\/script/gi, '<\\/script')}</script>`,
  nav: [{ label: 'What Pyramid is', href: '/' }],
  topLink: CONTENT.topLink,
  footer: CONTENT.footer,
});

export function importPageResponse(): Response {
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
}
