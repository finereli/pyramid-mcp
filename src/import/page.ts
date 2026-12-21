/**
 * import/page.ts - the import page (/import): an account page in the landing page's look
 * (pwa-kit landing, renderAccount). The steps are drawn by client.ts in the browser, which is
 * bundled into client-bundle.ts by `npm run build:import` (scripts/build-import-client.mjs).
 * Rebuild after changing client.ts, parse.ts, select.ts, unzip.ts, manifest.ts or
 * ../client/account-ui.ts.
 */
import { renderAccount } from '../page.js';
import { CONTENT } from '../landing.js';
import { CLIENT_JS } from './client-bundle.js';

const html = renderAccount({
  name: CONTENT.name,
  icon: CONTENT.icon,
  theme: CONTENT.theme,
  title: 'Bring your history to Pyramid',
  description: 'Import your Claude or ChatGPT conversations into a Pyramid memory that any assistant can use.',
  headline: 'Bring your history to Pyramid',
  deck: "Upload an export from Claude or ChatGPT. An AI model reads your conversations in the order they happened and writes them into your memory, so the next assistant you connect starts out knowing what you've talked about.",
  script: CLIENT_JS,
  nav: [{ label: 'What Pyramid is', href: '/' }],
  topLink: CONTENT.topLink,
  footer: CONTENT.footer,
});

export function importPageResponse(): Response {
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
}
